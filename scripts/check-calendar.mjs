import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { telephoneServer } from '../server/workspace/phone/sip.mjs';
import { dial } from '../server/workspace/phone/caller.mjs';
import {
  calendarEvent,
  calendarSlots,
  calendarSettings,
  verifyCalendar,
  bookCalendar,
} from '../server/workspace/calendar.mjs';
import { registry, dispatch, reconcile } from '../server/workspace/adapters.mjs';
import { target } from '../server/workspace/connections.mjs';
import { lab, endpointMap, eventually } from './m4-lab-kit.mjs';
import { hasCalendar } from './calendar-lab.mjs';

assert(hasCalendar(), 'Install the optional isolated calendar with npm run setup:m4:calendar');
const date = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10);
const day = date.replaceAll('-', '');
const slot = (time, subject = '到店咨询') => subject + ' · ' + date + ' ' + time;
const silent = 'Other desk blocked';
function appointment(begin, until, uid = randomUUID(), extra = '') {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CalDAV client//EN',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + day + 'T000000Z',
    'DTSTART:' + day + 'T' + begin + '00Z',
    'DTEND:' + day + 'T' + until + '00Z',
    ...(extra ? [extra] : []),
    'SUMMARY:' + silent,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
async function client(b, method, name, body, ok = [200]) {
  await b.register();
  const res = await fetch(b.origin + b.calendarPath + name, {
    method,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(7500),
    headers: {
      Authorization: 'Basic ' + Buffer.from(b.account + ':' + b.secret).toString('base64'),
      ...(body && { 'content-type': 'text/calendar; charset=utf-8' }),
    },
  });
  assert(ok.includes(res.status), method + ' returned ' + res.status);
  return res.text();
}
const spec = { account: 'desk', calendarPath: '/scheduling/desk/', actions: ['book'], mode: 'sandbox' };
const options = {};
calendarSettings(spec, options);
for (const bad of ['//evil/', '/a/../', '/a/%2e%2e/', '/a?q=x/', '/a/#x/', '/a\\b/', '/a//'])
  assert.throws(() => calendarSettings({ ...spec, calendarPath: bad }, {}));
for (const bad of [{ mode: 'production' }, { actions: ['book', 'sms'] }, { account: 'a:test' }])
  assert.throws(() => calendarSettings({ ...spec, ...bad }, {}));
const normal = {
  ...options,
  id: 'desk',
  kind: 'phone',
  driver: 'native',
  actions: ['book'],
  mode: 'sandbox',
  origin: 'https://calendar.invalid',
};
assert.notEqual(target(normal), target({ ...normal, calendarPath: '/scheduling/other/' }));
assert.notEqual(target(normal), target({ ...normal, account: 'desk2' }));
assert.equal(target(normal), target({ ...normal, secret: 'rotated' }));
for (const extra of [
  'RRULE:FREQ=DAILY',
  'DTSTART:20010101T120000Z',
  'DTEND:20010101T121500Z',
  'BEGIN:VALARM',
])
  assert.throws(() => calendarEvent(appointment('0200', '0230', undefined, extra)));
assert.throws(() =>
  calendarEvent(appointment('0200', '0230').replace('DTSTART:', 'DTSTART;TZID=Asia/Shanghai:'))
);
assert(!calendarEvent(appointment('0200', '0230', undefined, 'STATUS:CANCELLED')).busy);
console.log('Strict sandbox destination, fixed authority, dedicated event format and rotation passed.');
const f = await lab({ caldav: true });
const people = [];
let sip;
const getBinding = (org) =>
  registry({ partner: f.partner(), calendar: f.calendar() })
    .bindings(org)
    .find((x) => x.id === 'lab-radicale');
const proof = {
  sandbox: true,
  provider: 'Radicale 3.9.3',
  protocol: 'CalDAV',
  appointmentMinutes: 30,
  sms: 'local signed sandbox only',
};
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const op = await f.member(a, 'agent');
  const aa = getBinding(a.user.org),
    bb = getBinding(b.user.org);
  const connector = async () => (await a.request('integrations')).connectors.find((x) => x.kind === 'phone');
  const ready = await connector();
  assert.equal(ready.binding, 'lab-radicale');
  assert(!JSON.stringify(ready).includes(aa.secret));
  await op.request('connectors/phone/bind', { binding: 'lab-phone', revision: ready.revision }, 403);
  const result = await a.request('connectors/phone/verify', { revision: ready.revision });
  assert.equal(result.status, 'authenticated', result.detail);
  await verifyCalendar(bb);
  assert.equal(aa.account, a.user.org);
  assert.notEqual(aa.account, bb.account);
  await client(aa, 'PUT', 'blocked.ics', appointment('0150', '0215'), [201]);
  await client({ ...bb, calendarPath: aa.calendarPath }, 'GET', 'blocked.ics', undefined, [403, 404]);
  assert.deepEqual(await calendarSlots(aa, [slot('10:00'), slot('10:15'), slot('10:30')], []), [
    slot('10:15'),
    slot('10:30'),
  ]);
  assert.deepEqual(await calendarSlots(aa, [slot('11:00'), slot('11:30')], [slot('11:15', '验光')]), []);
  assert.deepEqual(await calendarSlots(bb, [slot('10:00')], []), [slot('10:00')]);
  await client(aa, 'PUT', 'transparent.ics', appointment('0600', '0900', undefined, 'TRANSP:TRANSPARENT'), [
    201,
  ]);
  assert.deepEqual(await calendarSlots(aa, [slot('14:00')], []), [slot('14:00')]);
  console.log(
    'Independent calendar busy data, adjacent slots, overlap, transparency, tenant access and roles passed.'
  );
  sip = await telephoneServer(f.ctx());
  const route = endpointMap(await a.request('studio')).phone.token;
  async function call() {
    const c = await dial(sip, route);
    people.push(c);
    const thread = () => op.request('threads/' + c.thread);
    const press = async (digit, re) => {
      const n = (await thread()).messages.length;
      await c.digit(digit);
      return eventually(async () => (await thread()).messages.slice(n).find((m) => re.test(m.body)));
    };
    return { c, thread, press };
  }
  const first = await call();
  const offered = await first.press(1, /可预约/);
  assert(offered.body.includes(slot('14:00')));
  assert(!offered.body.includes(silent));
  // Another client fills the offered time before the caller confirms.
  await client(aa, 'PUT', 'later.ics', appointment('0610', '0630'), [201]);
  await first.press(2, /已不可预约/);
  assert.equal((await first.thread()).cases.length, 0);
  assert.equal((await a.request('integrations')).jobs.filter((x) => x.kind === 'phone').length, 0);
  assert((await first.press(1, /可预约/)).body.includes(slot('16:00')));
  const second = await call();
  assert((await second.press(1, /可预约/)).body.includes(slot('16:00')));
  await Promise.all([first.c.digit(4), second.c.digit(4)]);
  const calls = [first, second];
  const winner = await eventually(async () => {
    for (const entry of calls) if ((await entry.thread()).cases.some((c) => c.external)) return entry;
  });
  const loser = calls.find((x) => x !== winner);
  await eventually(async () => (await loser.thread()).messages.some((m) => m.body.includes('已不可预约')));
  const saved = (await winner.thread()).cases[0];
  assert.equal(saved.slot, slot('16:00'));
  assert.equal(saved.sms, false);
  assert.equal(saved.external, 'CAL-' + saved.id);
  assert(!saved.notification);
  await b.request('threads/' + winner.c.thread, null, 404);
  const filename = 'lx-' + day + 'T080000Z.ics';
  const raw = await client(aa, 'GET', filename);
  assert(!/ATTENDEE|ORGANIZER|TEL:|EMAIL:|DESCRIPTION:|[一-龥]/i.test(raw));
  const event = calendarEvent(raw);
  assert.equal(event.uid, 'lx-' + saved.id + '@livex.local');
  assert.equal(event.end - event.start, 30 * 60000);
  const jobs = async () => (await a.request('integrations')).jobs.filter((x) => x.kind === 'phone');
  const [job] = await jobs();
  assert.equal((await jobs()).length, 1);
  assert.equal(job.status, 'succeeded');
  assert.equal(job.attempts, 1);
  assert(job.readable);
  await a.request('jobs/' + job.id + '/reconcile', {});
  await client(aa, 'DELETE', 'later.ics', undefined, [200, 204]);
  const third = await call();
  assert((await third.press(1, /可预约/)).body.includes(slot('14:00')));
  await third.c.digit(2);
  const withSms = await eventually(async () => (await third.thread()).cases.find((x) => x.notification));
  assert.match(withSms.external, /^CAL-/);
  assert.match(withSms.notification, /^PHONE-/);
  const booked = await jobs();
  assert.deepEqual(booked.map((x) => x.action).sort(), ['book', 'book', 'sms']);
  assert(booked.every((x) => x.status === 'succeeded' && x.attempts === 1));
  Object.assign(proof, {
    accounts: 2,
    blockedAtOffer: true,
    blockedAfterOffer: true,
    calls: 3,
    bookings: 2,
    notifications: 1,
    appointmentDuration: (event.end - event.start) / 60000,
    concurrentConfirmations: 2,
    concurrentReceipts: 1,
  });
  console.log(
    'Three SIP calls, occupied after offer, competing confirmations, two CalDAV events, one opted-in signed test SMS passed.'
  );
  await Promise.all(people.map((c) => c.end()));
  people.length = 0;
  await sip.close();
  sip = undefined;
  const payload = { reference: saved.id, slot: saved.slot, lead: 'Never forward' };
  await assert.rejects(bookCalendar(aa, { reference: randomUUID(), slot: saved.slot }), /已有安排/);
  assert.equal(await client(aa, 'GET', filename), raw);
  // Simultaneous independent writers at a new time are guarded by If-None-Match.
  const racing = await Promise.allSettled(
    [1, 2].map(() => bookCalendar(bb, { reference: randomUUID(), slot: slot('11:00') }))
  );
  assert.equal(racing.filter((x) => x.status === 'fulfilled').length, 1);
  await f.stop();
  await f.start();
  const resumed = getBinding(a.user.org);
  assert(aa.secret !== resumed.secret);
  assert.equal(await client(resumed, 'GET', filename), raw);
  const again = await dispatch(resumed, a.user.org, { ...job, payload, recoverOnly: true });
  assert.equal(again.id, saved.external);
  const reconciled = await reconcile(resumed, a.user.org, { ...job, payload });
  assert.equal(reconciled.id, saved.external);
  await client(resumed, 'PUT', 'concurrent.ics', appointment('0810', '0845'), [201]);
  await assert.rejects(reconcile(resumed, a.user.org, { ...job, payload }), (e) => e.pending && !e.retry);
  assert.equal(await client(resumed, 'GET', filename), raw);
  await client(resumed, 'DELETE', 'concurrent.ics', undefined, [200, 204]);
  assert.equal((await reconcile(resumed, a.user.org, { ...job, payload })).id, saved.external);
  for (const changed of [
    appointment('0800', '0900', event.uid),
    appointment('0800', '0830', event.uid, 'STATUS:CANCELLED'),
  ]) {
    await client(resumed, 'PUT', filename, changed, [204]);
    await assert.rejects(reconcile(resumed, a.user.org, { ...job, payload }), (e) => e.pending && !e.retry);
  }
  // Radicale forbids overwriting a UID with an unrelated one.
  await client(resumed, 'PUT', filename, appointment('0800', '0830'), [409]);
  await client(resumed, 'DELETE', filename, undefined, [200, 204]);
  await client(resumed, 'PUT', filename, appointment('0800', '0830'), [201]);
  await assert.rejects(reconcile(resumed, a.user.org, { ...job, payload }), (e) => e.pending && !e.retry);
  await client(resumed, 'DELETE', filename, undefined, [200, 204]);
  await assert.rejects(
    dispatch(resumed, a.user.org, { ...job, payload, recoverOnly: true }),
    (e) => e.pending && !e.retry
  );
  await client(resumed, 'GET', filename, undefined, [404]);
  await f.calendar().stop();
  await assert.rejects(calendarSlots(resumed, [slot('14:00')], []), /未收到/);
  Object.assign(proof, {
    isolated: true,
    redacted: true,
    precondition: true,
    restarted: true,
    readonlyRecovery: true,
    rejected: ['missing', 'moved', 'different UID', 'canceled', 'overlap', 'offline'],
  });
  console.log(
    'Radicale restart, precondition, read-only recovery, cancellation, deletion and offline failure passed.'
  );
  if (process.env.LIVEX_EVIDENCE) {
    await mkdir(process.env.LIVEX_EVIDENCE, { recursive: true });
    await writeFile(join(process.env.LIVEX_EVIDENCE, 'calendar.json'), JSON.stringify(proof, null, 2) + '\n');
  }
} finally {
  await Promise.all(people.map((c) => c.end()));
  await sip?.close();
  await f.close();
}
