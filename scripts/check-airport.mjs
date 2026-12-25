import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { airportService, airportOpen, airportIntent, airportQuery } from '../server/airport.mjs';
import { testServer } from './test-server.mjs';
import { browserLab, click, noOverflow, capture } from './m4-browser-kit.mjs';
import { guest, endpointMap } from './m4-lab-kit.mjs';

const live = process.argv.includes('--public');
const proof = { time: new Date().toISOString(), public: live };
const real = Date.parse('2026-09-02T08:30:00+08:00');
let now = real;
const rail = {
  status: 1,
  Isdelay: 'Y',
  curr_time: '2026-09-02 08:30:00',
  data: {
    'AEL-AIR': {
      curr_time: '2026-09-02 08:30:00',
      DOWN: [
        { seq: '1', dest: 'HOK', plat: '2/4', time: '2026-09-02 08:29:09' },
        {
          seq: '2',
          dest: 'HOK',
          plat: '2/4',
          time: '2026-09-02 08:33:00',
          source: '-',
          valid: 'N',
          ttnt: '99',
        },
      ],
      UP: [{ seq: '1', dest: 'AWE', plat: '1/3', time: '2026-09-02 08:32:00' }],
    },
  },
};
const weather = {
  temperature: {
    recordTime: '2026-09-02T08:00:00+08:00',
    data: [{ unit: 'C', place: '赤鱲角', value: 23.5 }],
  },
  rainfall: {
    startTime: '2026-09-02T06:45:00+08:00',
    endTime: '2026-09-02T07:45:00+08:00',
    data: [{ place: '离岛区', unit: 'mm', max: 1.5 }],
  },
};
const flights = [
  { date: '2026-08-31', list: [{}] },
  {
    date: '2026-09-01',
    arrival: false,
    cargo: false,
    lastUpdatedTime: '2026-09-02T04:55:13+08:00',
    list: [
      {
        time: '04:35',
        flight: [{ no: 'CX 123' }, { no: 'UO 001' }],
        destination: ['ABC'],
        terminal: 'T1',
        gate: 'B12',
        status: '启航 04:44',
      },
      { time: '12:25', flight: [{ no: '3K 345' }], destination: ['SIN'], status: 'untrusted note' },
    ],
  },
];
const urls = [];
let fail = false;
const service = airportService(
  async (url) => {
    urls.push(url);
    if (fail) throw Error('outage');
    return url.includes('getSchedule') ? rail : url.includes('weather') ? weather : flights;
  },
  () => now
);

assert.equal(airportOpen({ lx: { channel: 'qr', config: { tools: ['hkTravel'] } } }), false);
assert.equal(airportOpen({ lx: { channel: 'kiosk', config: { tools: [] } } }), false);
for (const invalid of [
  null,
  '{}',
  [],
  {},
  { topic: '__proto__' },
  { topic: 'constructor' },
  { topic: 'rail', flight: 'XY123' },
  { topic: 'rail', url: 'wherever' },
  { topic: 'flights', flight: '   ' },
  { topic: 'flights', flight: 123 },
  { topic: 'flights', flight: '123456' },
  { topic: 'flights', flight: 'CX123?' },
])
  assert.equal(airportQuery(invalid), undefined);
assert.equal(airportIntent('T2 的 B12 怎么去'), undefined);
assert.equal(airportIntent('天气怎么样'), undefined);
assert.equal(airportIntent('昨天航班 CX123'), undefined);
assert.equal(airportIntent('香港机场今天航班 CX123').topic, 'current');
assert.equal(airportIntent('香港机场昨天航班 CX 123').flight, 'CX123');
assert.match(await service.answer(airportIntent('香港明天气温')), /暂不提供/);
assert.match(await service.answer(airportIntent('香港机场今天航班 CX123')), /最新公告/);
assert.equal(urls.length, 0);
const [schedule, temp, one, two, unknown] = await Promise.all([
  service.lookup({ topic: 'rail' }),
  service.lookup({ topic: 'weather' }),
  service.lookup(airportQuery({ topic: 'flights', flight: 'cx 123' })),
  service.lookup(airportQuery({ topic: 'flights', flight: '3K345' })),
  service.lookup(airportQuery({ topic: 'flights', flight: 'ZY012' })),
]);
assert.equal(urls.length, 3);
for (const u of urls) {
  assert.match(u, /^https:\/\//);
  assert.doesNotMatch(u, /CX123|ZY012|3K345/);
}
assert.equal(schedule.trips.length, 2);
assert.equal(schedule.trips[0].remainingMs, 120000);
assert.equal(schedule.delayed, true);
assert.match(await service.answer(airportIntent('港铁机场快线去博览馆')), /08:32/);
assert.match(await service.answer(airportIntent('香港机场快线')), /香港站.*08:33/);
assert.equal(temp.celsius, 23.5);
assert.equal(temp.rain.max, 1.5);
assert.match(await service.answer(airportIntent('香港机场气温')), /离岛区.*1.5/);
assert.equal(one.rows[0].number, 'CX123');
assert.equal(one.total, 2);
assert.equal(one.count, 1);
assert.equal(two.rows[0].number, '3K345');
assert(!two.rows[0].status);
assert.equal(unknown.count, 0);
assert.equal(unknown.rows.length, 0);
assert.doesNotMatch(JSON.stringify(one), /B12|T1|gate|UO/i);
assert.match(await service.answer(airportIntent('香港昨日离港航班 UO001')), /历史.*UO001.*ABC/);
assert.equal(urls.length, 3);
now += 11000;
fail = true;
await assert.rejects(service.lookup({ topic: 'rail' }));
await assert.rejects(service.lookup({ topic: 'rail' }));
assert.equal(urls.length, 4);
assert.match(await service.answer({ topic: 'rail' }), /暂时不可用/);
fail = false;
now = real + 95_000;
await assert.rejects(service.lookup({ topic: 'rail' }));
now = real + 3 * 3600_000;
await assert.rejects(service.lookup({ topic: 'weather' }));
now = real + 86400_000;
await assert.rejects(service.lookup({ topic: 'flights' }));
assert(urls.at(-1).includes('2026-09-02'));
now = real;
for (const [topic, data] of [
  ['rail', { ...rail, status: 0 }],
  ['rail', { ...rail, data: {} }],
  ['rail', { ...rail, curr_time: '2026-09-02 08:30:17' }],
  ['rail', { ...rail, curr_time: '2026-02-30 08:30:00' }],
  ['flights', [{ ...flights[1], arrival: true }]],
  ['flights', [{ ...flights[1], cargo: true }]],
  ['flights', [{ ...flights[1], list: [] }]],
  ['weather', { temperature: { ...weather.temperature, data: [{ place: '赤鱲角', unit: 'F', value: 48 }] } }],
])
  await assert.rejects(
    airportService(
      async () => data,
      () => real
    ).lookup({ topic })
  );
const originalFetch = globalThis.fetch;
try {
  const json = { 'content-type': 'application/json' };
  for (const reply of [
    () => new Response('{}', { status: 403, headers: json }),
    () => new Response(JSON.stringify(rail), { headers: { 'content-type': 'text/html' } }),
    () => new Response(' '.repeat(65 * 1024) + JSON.stringify(rail), { headers: json }),
    () => new Response('[]', { headers: { ...json, 'content-length': '17000000' } }),
    () => new Response(new Uint8Array([255, 254]), { headers: json }),
    () => {
      throw Error('timeout');
    },
  ]) {
    globalThis.fetch = async (url, options) => {
      assert.equal(new URL(url).hostname, 'rt.data.gov.hk');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert(options.signal);
      return reply();
    };
    await assert.rejects(airportService(undefined, () => real).lookup({ topic: 'rail' }));
  }
} finally {
  globalThis.fetch = originalFetch;
}
proof.guards = [
  'freshness',
  'fixed URLs',
  'read limit',
  'local filters',
  'concurrent cache',
  'no stale on outage',
  'no synthetic fallback',
  'no live flight claims',
  'separate station and district',
];

const t = await testServer();
try {
  await t.start({ LIVEX_AIRPORT_DATA: '0' });
  assert.equal((await t.api('visit/network')).hkTravel, undefined);
  const { secret: key } = await t.api('visit/start', {});
  await t.api('visit/airport', { topic: 'rail' }, { key, status: 403 });
  await t.stop();
  await t.start({ LIVEX_AIRPORT_DATA: '1' });
  assert.equal((await t.api('visit/network')).hkTravel, true);
  const { secret } = await t.api('visit/start', {});
  await t.api('visit/airport', { topic: 'rail' }, { status: 410 });
  await t.api('visit/airport', { topic: 'flights', url: 'x' }, { key: secret, status: 400 });
  const board = await t.api('visit/product', { assetId: 'qr-boarding-pass' });
  assert.equal(board.product.sku, 'T2-GUIDE');
  assert(board.product.guide);
  assert.doesNotMatch(JSON.stringify(board.product), /UA858/);
  assert.match(board.session.messages[0].text, /测试路线/);
  const between = await t.api(
    'visit/chat',
    { message: '从 B12 到星巴克要走多少米？' },
    { key: board.secret }
  );
  assert.equal(between.session.activeRouteId, 'b12');
  assert.match(between.session.messages.at(-1).text, /129 米/);
  await t.api('visit/airport', { topic: 'rail' }, { key: board.secret, status: 403 });
  const noCurrent = await t.api('visit/chat', { message: '香港机场今天航班 CX123' }, { key: secret });
  assert.match(noCurrent.session.messages.at(-1).text, /今天的航班/);
  const { code } = await t.api('visit/issue', {}, { key: secret });
  const phone = await t.api('visit/claim', { code });
  await t.api('visit/airport', { topic: 'rail' }, { key: secret, status: 410 });
  await t.api('visit/airport', { topic: 'fake' }, { key: phone.secret, status: 400 });
  if (live) {
    const result = await t.api('visit/airport', { topic: 'weather' }, { key: phone.secret });
    assert.equal(result.topic, 'weather');
    const chat = await t.api('visit/chat', { message: '香港机场的气温' }, { key: phone.secret });
    assert(chat.session.messages.at(-1).text.includes(result.celsius + ' 摄氏度'));
  }
  proof.controls = [
    'disabled',
    'requires visit',
    'bad query',
    'product denied',
    'claim invalidates screen',
    'continued on phone',
  ];
} finally {
  await t.close();
}

await browserLab(async ({ f, page }) => {
  const owner = f.client();
  await owner.request('trial', {});
  const studio = await owner.request('studio');
  assert(studio.draft.tools.includes('hkTravel'));
  const { kiosk, qr } = endpointMap(studio);
  const desk = guest(f.origin, kiosk);
  assert.equal((await desk.request('visit/network')).hkTravel, true);
  assert.equal((await guest(f.origin, qr).request('visit/network')).hkTravel, undefined);
  await desk.request('visit/start', { generation: kiosk.generation });
  const chat = async (message) =>
    (await desk.request('visit/chat', { message })).session.messages.at(-1).text;
  assert.match(await chat('香港机场今日航班信息'), /昨天|昨日/);
  if (live) {
    const [rail, temperature, flights] = await Promise.all(
      ['rail', 'weather', 'flights'].map((topic) => desk.request('visit/airport', { topic }))
    );
    assert(rail.trips.length && rail.trips[0].remainingMs > 0);
    assert(Number.isFinite(temperature.celsius));
    assert(flights.rows.length > 0 && flights.total >= flights.rows.length);
    for (const item of [rail, temperature, flights]) {
      assert(item.expiresInMs > 0 && item.sourceUrl.startsWith('https://data.gov.hk/'));
      assert.match(item.attribution, /DATA.GOV.HK/);
    }
    const { number } = flights.rows[0];
    const match = await desk.request('visit/airport', { topic: 'flights', flight: number });
    assert.equal(match.rows[0].number, number);
    assert(!match.rows.some((t) => 'gate' in t || 'terminal' in t));
    const flightAnswer = await chat('香港机场昨天航班 ' + number);
    assert(flightAnswer.includes(number) && flightAnswer.includes(flights.date));
    assert.match(await chat('香港机场快线下一班'), /机场快线机场站/);
    proof.publication = {
      rail,
      temperature,
      history: { ...flights, rows: match.rows.slice(0, 1) },
      queryResult: match.count,
      gateProvided: false,
    };
    const k = await page('travel', 1366, 880);
    let calls = 0;
    const external = [];
    k.on('request', (r) => {
      if (r.url().endsWith('/api/visit/airport')) calls++;
      if (!r.url().startsWith(f.origin + '/') && !/^(blob|data):/.test(r.url()))
        external.push(new URL(r.url()).hostname);
    });
    await k.goto(desk.base);
    const panel = k.locator('details').filter({ hasText: '香港机场公开资料' });
    await panel.locator('summary').click();
    assert.equal(calls, 0);
    for (const [name, source] of [
      ['机场快线', '港铁公司'],
      ['赤鱲角气温', '香港天文台'],
      ['昨日离港', '香港机场管理局'],
    ]) {
      await click(panel, name);
      await panel.getByRole('link', { name: new RegExp(source) }).waitFor();
      await noOverflow(k, name);
      assert.match(await panel.innerText(), /DATA.GOV.HK/);
      if (name === '机场快线') {
        await panel.getByText('刷新记录').scrollIntoViewIfNeeded();
        await capture(k, 'airport-rail');
      }
    }
    await panel.getByLabel('昨日离港航班号').fill(number);
    await click(panel, '查询');
    await panel.getByRole('link', { name: /香港机场管理局/ }).waitFor();
    assert.match(await panel.innerText(), /仅供回顾/);
    assert((await panel.innerText()).includes(number));
    await panel.getByRole('link').scrollIntoViewIfNeeded();
    await capture(k, 'airport-history');
    await panel.locator('summary').click();
    await panel.getByRole('link').waitFor({ state: 'detached' });
    await panel.locator('summary').click();
    assert.equal(await panel.locator('input').count(), 0);
    assert.equal(calls, 4);
    assert.deepEqual(external, []);
    proof.screen = { calls, external };
    await k.close();
  }
  const { revision } = await owner.request('draft', {
    revision: studio.revision,
    draft: { ...studio.draft, tools: studio.draft.tools.filter((v) => v !== 'hkTravel') },
  });
  await owner.request('preview', { revision, query: '路线' });
  await owner.request('publish', {
    revision,
    channels: ['kiosk'],
    generations: { kiosk: kiosk.generation },
    note: '关闭公开机场数据',
  });
  await desk.request('visit/airport', { topic: 'rail' }, 410);
  const after = guest(f.origin, endpointMap(await owner.request('studio')).kiosk);
  assert.equal((await after.request('visit/network')).hkTravel, undefined);
  await after.request('visit/start', { generation: kiosk.generation + 1 });
  await after.request('visit/airport', { topic: 'weather' }, 403);
  proof.controls.push('QR excluded', 'revoked after publish', 'disabled on new release');
});
if (process.env.LIVEX_EVIDENCE) {
  const dir = process.env.LIVEX_EVIDENCE;
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, live ? 'airport-public.json' : 'airport-guards.json'),
    JSON.stringify(proof, null, 2) + '\n'
  );
}
console.log(
  'Airport controls passed.',
  live
    ? [
        'Public records',
        proof.publication.rail.trips.length,
        proof.publication.temperature.celsius,
        proof.publication.history.total,
      ]
    : 'Offline fixtures only.'
);
