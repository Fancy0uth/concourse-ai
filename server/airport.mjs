// Fixed, public, read-only feeds. No message, visit token, customer, tenant,
// IP forwarding header, user-entered flight number or venue leaves the app.
const MIN = 60_000;
const DAY = 86400_000;
const HK = 8 * 60 * MIN;
const hk = (ms) => new Date(ms + HK).toISOString().slice(0, 19).replace('T', ' ');
const yesterday = (now) => hk(now - DAY).slice(0, 10);
const sources = {
  rail: {
    title: '港铁公司 · 机场快线机场站',
    url: 'https://data.gov.hk/sc-data/dataset/mtr-data2-nexttrain-data',
    endpoint: () => 'https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=AEL&sta=AIR&lang=tc',
    limit: 64 * 1024,
    refresh: 10_000,
  },
  weather: {
    title: '香港天文台 · 赤鱲角',
    url: 'https://data.gov.hk/sc-data/dataset/hk-hko-rss-current-weather-report',
    endpoint: () => 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=sc',
    limit: 128 * 1024,
    refresh: 5 * MIN,
  },
  flights: {
    title: '香港机场管理局 · 历史客运离港记录',
    url: 'https://data.gov.hk/sc-data/dataset/aahk-team1-flight-info',
    endpoint: (date) =>
      'https://www.hongkongairport.com/flightinfo-rest/rest/flights/past?date=' +
      date +
      '&lang=zh_CN&cargo=false&arrival=false',
    limit: 2 * 1024 * 1024,
    refresh: 30 * MIN,
  },
};
const fault = () => {
  throw new Error('Unavailable public data');
};
function localTime(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\+08:00)?$/.test(text))
    return fault();
  const value = text.replace('T', ' ').slice(0, 19);
  const ms = Date.parse(value.replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(ms) || hk(ms) !== value) return fault();
  return ms;
}
function fresh(ms, now, window) {
  if (ms > now + 15_000 || now - ms > window) return fault();
  return ms;
}
async function read(url, limit) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    headers: { accept: 'application/json', 'user-agent': 'Concourse/1.0 public-data-read-only' },
    signal: AbortSignal.timeout(5200),
  });
  if (
    response.status !== 200 ||
    !/^application\/json\b/i.test(response.headers.get('content-type') || '') ||
    +response.headers.get('content-length') > limit ||
    !response.body
  ) {
    await response.body?.cancel();
    return fault();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) return fault();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

function train(data, now) {
  const station = data?.data?.['AEL-AIR'];
  if (!station || ![1, '1'].includes(data.status)) return fault();
  const time = fresh(localTime(station.curr_time ?? data.curr_time), now, 90_000);
  fresh(localTime(data.curr_time), now, 90_000);
  const trips = [];
  // The data dictionary calls ttnt, source and valid dummy fields. Use
  // the time and destination fields, never turn a marker into an ETA.
  for (const [dir, dest, name] of [
    ['DOWN', 'HOK', '香港站'],
    ['UP', 'AWE', '博览馆站'],
  ]) {
    const items = station[dir];
    if (items == null) continue;
    if (!Array.isArray(items) || items.length > 4) return fault();
    for (const row of items) {
      if (
        row?.dest !== dest ||
        !/^[1-4]$/.test(String(row.seq)) ||
        !/^\d{1,2}(?:\/\d{1,2})?$/.test(String(row.plat))
      )
        return fault();
      const at = localTime(row.time);
      if (at < time - MIN || at > time + 120 * MIN) continue;
      trips.push({ destination: name, platform: String(row.plat), time: hk(at), at });
    }
  }
  if (!trips.length) return fault();
  return {
    asOf: hk(time),
    validUntil: time + 90_000,
    delayed: String(data.isdelay ?? data.Isdelay) === 'Y',
    trips: trips.sort((a, b) => a.at - b.at),
  };
}

function weather(data, now) {
  const temp = data?.temperature;
  const stamp = fresh(localTime(temp?.recordTime), now, 110 * MIN);
  const site = temp.data.find((row) => row.place === '赤鱲角' && row.unit === 'C');
  if (!Number.isFinite(site?.value) || site.value < -20 || site.value > 60) return fault();
  const result = { asOf: hk(stamp), validUntil: stamp + 110 * MIN, celsius: site.value };
  // District rainfall covers a larger area and often a different hour.
  // Do not report this value as rain measured at the terminal.
  const rain = data.rainfall;
  const islands =
    Array.isArray(rain?.data) && rain.data.find((row) => row?.place === '离岛区' && row.unit === 'mm');
  if (islands && Number.isFinite(islands.max) && islands.max >= 0 && islands.max < 1000) {
    try {
      const start = localTime(rain.startTime),
        end = fresh(localTime(rain.endTime), now, 120 * MIN);
      if (start < end && end - start <= 2 * 60 * MIN) {
        result.rain = { max: islands.max, start: hk(start), end: hk(end) };
        result.validUntil = Math.min(result.validUntil, end + 120 * MIN);
      }
    } catch {
      /* Optional district report may be missing. */
    }
  }
  return result;
}

const cleanFlight = (value) => (typeof value === 'string' ? value.toUpperCase().replace(/\s/g, '') : '');
const codePattern = String.raw`(?:[A-Z][A-Z\d]|\d[A-Z]|[A-Z]{3})\d{1,4}[A-Z]?`;
const flightNo = new RegExp('^' + codePattern + '$');
function records(data, now, date) {
  if (date !== yesterday(now) || !Array.isArray(data)) return fault();
  const group = data.find((v) => v?.date === date);
  if (
    !Array.isArray(group?.list) ||
    group.list.length > 5000 ||
    group.arrival !== false ||
    group.cargo !== false
  )
    return fault();
  const update = fresh(localTime(group.lastUpdatedTime), now, DAY);
  if (hk(update).slice(0, 10) < date) return fault();
  const rows = [];
  for (const trip of group.list) {
    if (
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(trip?.time) ||
      !Array.isArray(trip.flight) ||
      !Array.isArray(trip.destination)
    )
      continue;
    const numbers = trip.flight
      .slice(0, 25)
      .map((f) => cleanFlight(f?.no))
      .filter((n) => flightNo.test(n));
    const destinations = trip.destination
      .filter((d) => typeof d === 'string' && /^[A-Z]{3}$/.test(d))
      .slice(0, 4);
    if (!numbers.length || !destinations.length) continue;
    rows.push({
      time: trip.time,
      numbers,
      destinations,
      ...(typeof trip.status === 'string' &&
        /^[\u4e00-\u9fff\d /:()\-]{1,44}$/.test(trip.status) && { status: trip.status }),
    });
  }
  if (!rows.length) return fault();
  return {
    asOf: hk(update),
    validUntil: Math.min(update + DAY, localTime(hk(now).slice(0, 10) + ' 00:00:00') + DAY),
    date,
    rows,
  };
}

export function airportQuery(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    typeof body.topic !== 'string' ||
    !Object.hasOwn(sources, body.topic) ||
    Object.keys(body).some((k) => k !== 'topic' && k !== 'flight')
  )
    return;
  if (
    body.flight !== undefined &&
    (body.topic !== 'flights' ||
      typeof body.flight !== 'string' ||
      body.flight.length > 12 ||
      !flightNo.test(cleanFlight(body.flight)))
  )
    return;
  return { topic: body.topic, flight: cleanFlight(body.flight) };
}
export function airportIntent(text) {
  if (!/(?:香港|赤鱲角|港铁|港鐵|hong kong|\bHKG\b)/i.test(text)) return;
  if (/机场快线|機場快綫|机场站.*(?:车|地铁)|airport express/i.test(text))
    return { topic: 'rail', expo: /博览馆|博覽館|asiaworld/i.test(text) };
  if (/天气|气温|下雨|温度|weather|temperature/i.test(text))
    return {
      topic: /明天|明日|预报|昨天|昨日|tomorrow|yesterday|forecast/i.test(text) ? 'forecast' : 'weather',
    };
  if (/航班|离港|起飞|flight/i.test(text)) {
    if (
      /今天|今日|实时|明天|明日|today|tomorrow|live/i.test(text) ||
      !/昨天|昨日|历史|yesterday|historical/i.test(text)
    )
      return { topic: 'current' };
    const code = text
      .toUpperCase()
      .match(/(?<![A-Z\d])(?:[A-Z][0-9A-Z]|\d[A-Z]|[A-Z]{3})\s*\d{1,4}[A-Z]?(?![A-Z\d])/)?.[0];
    return { topic: 'flights', flight: cleanFlight(code) };
  }
}

// One process-wide snapshot per public source. A request waits on the same
// pending I/O, then applies its own filter without caching it or a search term.
export function airportService(load = read, clock = Date.now) {
  const cache = new Map();
  async function lookup(query) {
    const { topic, flight } = query;
    if (!Object.hasOwn(sources, topic)) return fault();
    const { title, url, endpoint, limit, refresh } = sources[topic];
    const start = clock(),
      date = yesterday(start);
    const key = endpoint(date);
    let slot = cache.get(topic);
    if (!slot || slot.key !== key || (!slot.pending && start >= slot.until)) {
      slot = { key, until: start + refresh };
      cache.set(topic, slot);
      slot.pending = (async () => {
        try {
          const response = await load(key, limit);
          const stamp = clock();
          const parse = { rail: train, weather, flights: records }[topic];
          const value = parse(response, stamp, date);
          slot.data = { ...value, checkedAt: hk(stamp) };
          slot.until = Math.min(stamp + refresh, value.validUntil);
        } catch {
          slot.until = clock() + 8000;
        }
      })().finally(() => {
        delete slot.pending;
      });
    }
    if (slot.pending) await slot.pending;
    const at = clock(),
      snapshot = slot.data;
    if (!snapshot || snapshot.validUntil <= at || snapshot.asOf > hk(at + 15_000)) return fault();
    const { rows, trips, validUntil, ...fields } = snapshot;
    const result = {
      topic,
      source: title,
      sourceUrl: url,
      attribution:
        '资料来自香港特区政府、' + title.split(' · ')[0] + '及 DATA.GOV.HK。知识产权归政府及相关机构所有。',
      fetched: hk(at),
      expiresInMs: validUntil - at,
      ...fields,
    };
    if (topic === 'rail') {
      const next = trips.filter((t) => t.at > at);
      if (!next.length) return fault();
      result.trips = next.map(({ at: ms, ...rest }) => ({ ...rest, remainingMs: Math.max(0, ms - at) }));
    } else if (topic === 'flights') {
      if (snapshot.date !== yesterday(at)) return fault();
      const matches = flight ? rows.filter((row) => row.numbers.includes(flight)) : rows;
      result.total = rows.length;
      result.count = matches.length;
      result.rows = matches.slice(0, 6).map(({ time, numbers, destinations, status }) => ({
        time,
        number: flight || numbers[0],
        destinations: [...destinations],
        status,
      }));
    }
    return result;
  }
  async function answer(intent) {
    if (intent.topic === 'forecast')
      return '可以查询香港天文台赤鱲角站最近一次的气温观测，暂不提供历史天气或预报。';
    if (intent.topic === 'current')
      return '目前只能查询香港国际机场昨日的历史离港记录。今天的航班、航站楼和登机口，请以机场或航司最新公告为准。';
    try {
      const data = await lookup(intent);
      const when = data.asOf.slice(11, 16);
      let answer;
      if (data.topic === 'rail') {
        const direction = intent.expo ? '博览馆站' : '香港站';
        const first = data.trips.find((x) => x.destination === direction);
        answer =
          '截至香港时间' +
          when +
          '，机场快线机场站往' +
          direction +
          (first ? '下一班列车预计 ' + first.time.slice(11, 16) + ' 到站。' : '暂无可用班次。') +
          (data.delayed ? '港铁提示有延误。' : '') +
          '请以车站显示为准。';
      } else if (data.topic === 'weather') {
        answer =
          '香港天文台 ' +
          when +
          ' 在赤鱲角录得 ' +
          data.celsius +
          ' 摄氏度。' +
          (data.rain
            ? '离岛区从 ' +
              data.rain.start.slice(11, 16) +
              ' 到 ' +
              data.rain.end.slice(11, 16) +
              ' 的最高雨量为 ' +
              data.rain.max +
              ' 毫米。'
            : '');
      } else {
        const row = data.rows[0];
        answer =
          '香港国际机场 ' +
          data.date +
          ' 历史离港记录。' +
          (intent.flight
            ? row
              ? row.number +
                '，记录时间 ' +
                row.time +
                '，目的地 ' +
                row.destinations.join('、') +
                '。' +
                (row.status || '')
              : '未找到该航班。'
            : '共有 ' + data.total + ' 条，可按航班号查询。') +
          ' 仅供回顾。';
      }
      return answer + '\n' + data.attribution;
    } catch {
      return '香港机场的公开数据暂时不可用或已过期。请核对现场公告，稍后再查。';
    }
  }
  return { lookup, answer };
}

export const airport = airportService();
export const airportOpen = (req) =>
  process.env.LIVEX_AIRPORT_DATA !== '0' &&
  (!req.lx || (req.lx.channel === 'kiosk' && req.lx.config.tools.includes('hkTravel')));
