// One dedicated resource calendar per organization. No scheduling messages,
// attendee names, contact details, meeting descriptions or free-text URLs.
import { SaxesParser } from 'saxes';
import { check } from './base.mjs';
import { RemoteFailure } from './remote-failure.mjs';

const minute = 60_000;
const duration = 30 * minute;
const offset = 8 * 60 * minute;
const stamp = (t) => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, '');
const dav = 'DAV:';
const caldav = 'urn:ietf:params:xml:ns:caldav';
const ns = 'xmlns:d="DAV:" xmlns:c="' + caldav + '"';
const propfind = '<d:propfind ' + ns + '><d:prop><d:resourcetype/></d:prop></d:propfind>';
const invalid = '日历未返回可核对的完整数据，请检查专用日历的权限和日期格式。';
const unknown = '日历未能确认预约，请按编号只读核对。';
const conflict = '日历已有安排，请另选时段。';
function requireValid(ok) {
  if (!ok) throw new RemoteFailure(invalid);
}

export function calendarSettings(spec, b) {
  check(
    spec.mode === 'sandbox' &&
      spec.actions.length === 1 &&
      spec.actions[0] === 'book' &&
      typeof spec.calendarPath === 'string' &&
      spec.calendarPath.length <= 260 &&
      /^\/(?:[A-Za-z0-9_@-][A-Za-z0-9_.@-]*\/)+$/.test(spec.calendarPath) &&
      !spec.calendarPath.includes('..') &&
      typeof spec.account === 'string' &&
      /^[A-Za-z0-9_@.-]{1,100}$/.test(spec.account),
    400,
    '请配置专用的 CalDAV 测试日历、服务账号与单项预约授权。'
  );
  b.account = spec.account;
  b.calendarPath = spec.calendarPath;
}

async function request(b, method, path, body, ok) {
  const writing = method === 'PUT';
  try {
    await b.register?.();
    const response = await fetch(b.origin + path, {
      method,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(4800),
      headers: {
        Authorization: 'Basic ' + Buffer.from(b.account + ':' + b.secret).toString('base64'),
        ...(body && { 'content-type': (writing ? 'text/calendar' : 'application/xml') + '; charset=utf-8' }),
        ...(method === 'PROPFIND' && { Depth: '0' }),
        ...(method === 'REPORT' && { Depth: '1' }),
        ...(writing && { 'If-None-Match': '*' }),
      },
    });
    const status = response.status;
    if (!ok.includes(status)) {
      await response.body?.cancel();
      if (writing && [409, 412].includes(status)) throw new RemoteFailure(conflict);
      if ([401, 403].includes(status)) throw new RemoteFailure('专用日历未授权。');
      throw new RemoteFailure(writing ? unknown : invalid, !writing && status >= 500, writing);
    }
    if (status !== 207 && !(method === 'GET' && status === 200)) {
      await response.body?.cancel();
      return { status };
    }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    requireValid(status === 207 ? ['text/xml', 'application/xml'].includes(type) : type === 'text/calendar');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      requireValid(size <= 1024 * 1024);
      chunks.push(chunk);
    }
    return { status, body: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch (error) {
    if (error instanceof RemoteFailure) throw error;
    throw new RemoteFailure(writing ? unknown : '未收到日历服务响应。', !writing, writing);
  }
}

// Read only successful DAV property blocks. A truncated or unrecognized
// response must never be interpreted as an empty calendar.
function multistatus(xml, probe = false) {
  const stack = [],
    rows = [];
  let root = false,
    row,
    count = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => requireValid(false));
  parser.on('opentag', (node) => {
    requireValid(++count <= 20000 && stack.length < 20);
    const tag = (node.uri === dav ? 'd:' : node.uri === caldav ? 'c:' : '?:') + node.local;
    stack.push({ tag, content: '' });
    const path = stack.map((x) => x.tag).join('/');
    if (stack.length === 1) {
      requireValid(tag === 'd:multistatus');
      root = true;
    }
    if (stack.length === 2)
      requireValid(['d:response', 'd:responsedescription', 'd:sync-token'].includes(tag));
    if (path === 'd:multistatus/d:response') row = {};
    if (path === 'd:multistatus/d:response/d:propstat/d:prop/d:resourcetype/c:calendar') row.calendar = true;
  });
  function add(text) {
    if (stack.length) stack.at(-1).content += text;
  }
  parser.on('text', add);
  parser.on('cdata', add);
  parser.on('closetag', () => {
    const { content } = stack.at(-1);
    const path = stack.map((x) => x.tag).join('/');
    if (path === 'd:multistatus/d:response/d:propstat/d:status') {
      requireValid(/^HTTP\/\d(?:\.\d+)? 200\b/.test(content.trim()));
      row.success = true;
    }
    if (path === 'd:multistatus/d:response/d:propstat/d:prop/c:calendar-data') {
      requireValid(!row.data && content.length > 0 && content.length <= 131072);
      row.data = content;
    }
    if (path === 'd:multistatus/d:response/d:href') row.href = content.trim();
    if (path === 'd:multistatus/d:response') {
      requireValid(row.success && row.href && (probe ? row.calendar : row.data));
      rows.push(row);
      row = undefined;
    }
    stack.pop();
  });
  try {
    parser.write(xml).close();
  } catch {
    throw new RemoteFailure(invalid);
  }
  requireValid(root && (!probe || rows.length === 1));
  return rows;
}

function instant(value, day) {
  const match = day
    ? /^(\d{4})(\d\d)(\d\d)$/.exec(value)
    : /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(value);
  requireValid(match);
  const [, y, m, d, h = 0, i = 0, s = 0] = match;
  const time = Date.UTC(+y, +m - 1, +d, +h, +i, +s);
  requireValid((day ? stamp(time).slice(0, 8) : stamp(time)) === value);
  return time - (day ? offset : 0);
}

export function calendarEvent(text) {
  const lines = text
    .replace(/\r?\n[ \t]/g, '')
    .trim()
    .split(/\r?\n/);
  requireValid(lines.shift() === 'BEGIN:VCALENDAR' && lines.pop() === 'END:VCALENDAR');
  const fields = new Map();
  let opened = false,
    closed = false;
  for (const line of lines) {
    const i = line.indexOf(':');
    requireValid(i > 0);
    const [key, ...params] = line.slice(0, i).toUpperCase().split(';');
    const value = line.slice(i + 1);
    if (key === 'BEGIN') {
      requireValid(!opened && !closed && value === 'VEVENT');
      opened = true;
      continue;
    }
    if (key === 'END') {
      requireValid(opened && !closed && value === 'VEVENT');
      closed = true;
      continue;
    }
    if (!opened || closed) continue;
    requireValid(!['RRULE', 'EXRULE', 'RECURRENCE-ID', 'RDATE', 'EXDATE', 'DURATION'].includes(key));
    if (!['UID', 'DTSTART', 'DTEND', 'TRANSP', 'STATUS'].includes(key)) continue;
    requireValid(
      !fields.has(key) &&
        (!params.length ||
          (['DTSTART', 'DTEND'].includes(key) &&
            params.length === 1 &&
            ['VALUE=DATE', 'VALUE=DATE-TIME'].includes(params[0])))
    );
    fields.set(key, { value, day: params[0] === 'VALUE=DATE' });
  }
  const uid = fields.get('UID')?.value;
  const a = fields.get('DTSTART'),
    z = fields.get('DTEND');
  const status = fields.get('STATUS')?.value || 'CONFIRMED';
  const visibility = fields.get('TRANSP')?.value || 'OPAQUE';
  requireValid(
    closed &&
      uid &&
      a &&
      z &&
      a.day === z.day &&
      ['TENTATIVE', 'CANCELLED', 'CONFIRMED'].includes(status) &&
      ['OPAQUE', 'TRANSPARENT'].includes(visibility)
  );
  const start = instant(a.value, a.day),
    end = instant(z.value, z.day);
  requireValid(end > start);
  return {
    uid,
    start,
    end,
    busy: status !== 'CANCELLED' && visibility !== 'TRANSPARENT',
    confirmed: status === 'CONFIRMED',
  };
}

function slotStart(slot) {
  const match = / · (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(slot);
  requireValid(match);
  return instant(match[1] + match[2] + match[3] + 'T' + match[4] + match[5] + '00Z', false) - offset;
}

async function probe(b) {
  const get = () => request(b, 'PROPFIND', b.calendarPath, propfind, [207, 404]);
  let r = await get();
  if (r.status === 404 && b.lab) {
    await request(b, 'PROPFIND', '/' + b.account + '/', propfind, [207]);
    await request(b, 'MKCALENDAR', b.calendarPath, undefined, [201, 405]);
    r = await get();
  }
  requireValid(r.status === 207);
  multistatus(r.body, true);
}

async function busy(b, start, end) {
  const report =
    '<c:calendar-query ' +
    ns +
    '><d:prop><c:calendar-data/></d:prop><c:filter>' +
    '<c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="' +
    stamp(start) +
    '" end="' +
    stamp(end) +
    '"/>' +
    '</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>';
  const data = await request(b, 'REPORT', b.calendarPath, report, [207]);
  return multistatus(data.body)
    .map((row) => calendarEvent(row.data))
    .filter((event) => event.busy);
}

export async function verifyCalendar(b) {
  await probe(b);
  const now = Date.now();
  await busy(b, now, now + 8 * 86400000);
}
const overlaps = (t, event) => t < event.end && t + duration > event.start;

export async function calendarSlots(b, slots, held) {
  if (!slots.length) return [];
  if (b.lab) await probe(b);
  const times = slots.map(slotStart);
  const events = await busy(b, Math.min(...times), Math.max(...times) + duration);
  for (const slot of held) {
    const start = slotStart(slot);
    events.push({ start, end: start + duration });
  }
  return slots.filter((_, i) => !events.some((event) => overlaps(times[i], event)));
}

export async function bookCalendar(b, { reference, slot }, recoverOnly = false) {
  requireValid(/^[a-f0-9-]{36}$/.test(reference));
  const start = slotStart(slot),
    end = start + duration;
  const path = b.calendarPath + 'lx-' + stamp(start) + '.ics';
  const uid = 'lx-' + reference + '@livex.local';
  async function readBack() {
    try {
      const read = await request(b, 'GET', path, undefined, [200]);
      const event = calendarEvent(read.body);
      if (event.uid !== uid || event.start !== start || event.end !== end || !event.busy || !event.confirmed)
        throw Error();
      // A third-party writer can choose a different resource path for an
      // overlapping slot. Verify occupancy as well as our own object, even
      // after a previous success. Never delete or resubmit on uncertainty.
      const matching = (await busy(b, start, end)).filter((item) => overlaps(start, item));
      const [only] = matching;
      if (
        matching.length !== 1 ||
        only.uid !== uid ||
        !only.confirmed ||
        only.start !== start ||
        only.end !== end
      )
        throw Error();
    } catch {
      throw new RemoteFailure(unknown, false, true);
    }
    return { id: 'CAL-' + reference, mode: b.mode, action: 'book', status: 'accepted' };
  }
  // On a lost lease or an operator reconciliation there must be no provisioning,
  // replacement, invitation, notification or other external write.
  if (recoverOnly) return readBack();
  requireValid(start > Date.now() && start < Date.now() + 9 * 86400000);
  if ((await busy(b, start, end)).some((event) => overlaps(start, event))) throw new RemoteFailure(conflict);
  const body = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LiveX//Appointment//EN',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + stamp(Date.now()),
    'DTSTART:' + stamp(start),
    'DTEND:' + stamp(end),
    'SUMMARY:Store consultation',
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  await request(b, 'PUT', path, body, [201]);
  return readBack();
}
