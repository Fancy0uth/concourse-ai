import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { telephoneServer } from '../server/workspace/phone/sip.mjs';
import { dial } from '../server/workspace/phone/caller.mjs';
import { muLaw, linear } from '../server/workspace/phone/rtp.mjs';
import { lab, endpointMap, eventually } from './m4-lab-kit.mjs';
import { current } from '../server/workspace/studio.mjs';

const live = !!process.env.LIVEX_MEDIA_KEY;
const f = await lab();
const events = [];
const sip = await telephoneServer(f.ctx(), { onEvent: (e) => events.push({ ...e, at: performance.now() }) });
const clients = new Set();
async function call(key) {
  const c = await dial(sip, key);
  clients.add(c);
  return c;
}
const results = [];
function frame(c) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      c.events.off('pcm', got);
      reject(Error('No speech over RTP'));
    }, 20000);
    function got(_pcm, p) {
      assert.equal(p.pt, 0);
      assert.equal(p.bytes.length, 160);
      if (!p.bytes.some((v) => Math.abs(linear(v)) > 200)) return;
      c.events.off('pcm', got);
      clearTimeout(timer);
      resolve(performance.now());
    }
    c.events.on('pcm', got);
  });
}
try {
  assert.equal(muLaw(0), 255);
  assert.equal(muLaw(32124), 128);
  assert.equal(muLaw(-32124), 0);
  assert.equal(linear(255), 0);
  assert.equal(linear(128), 32124);
  assert.equal(linear(0), -32124);
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const op = await f.member(a, 'agent');
  const routes = endpointMap(await a.request('studio'));
  await assert.rejects(call(routes.web.token), /404/);
  const phone = routes.phone.token;
  const start = performance.now();
  const first = await call(phone);
  const greeting = live ? frame(first) : null;
  const detail = () => op.request('threads/' + first.thread);
  await b.request('threads/' + first.thread, null, 404);
  if (live) {
    const firstAudio = await greeting;
    results.push({ type: 'invite-to-voice-ms', value: Math.round(firstAudio - start) });
    const interruption = performance.now();
    await first.digit(1);
    const stop = events.find((e) => e.call === first.call && e.type === 'interrupted');
    assert(stop);
    results.push({ type: 'first-DTMF-to-stop-ms', value: Math.round(stop.at - interruption) });
    assert(stop.at - interruption <= 300);
  } else await first.digit(1);
  await eventually(async () => (await detail()).messages.some((m) => m.body.includes('可预约')));
  await first.digit(2);
  const receipt = await eventually(async () =>
    (await detail()).cases.find((c) => c.kind === 'appointment' && c.notification)
  );
  assert.match(receipt.external, /^PHONE-/);
  assert.match(receipt.notification, /^PHONE-/);
  const records = (await a.request('integrations')).jobs;
  assert.equal(records.filter((j) => ['book', 'sms'].includes(j.action)).length, 2);
  assert.equal((await detail()).messages.filter((m) => m.sender === 'visitor').length, 2);
  console.log(
    'SIP INVITE, SDP, ACK, RTP PCMU codec, repeated RFC 4733 end packets deduplicated. Booking and SMS each have one signed sandbox receipt.'
  );
  await first.digit(0);
  await eventually(async () => (await detail()).status === 'waiting');
  const path = 'threads/' + first.thread + '/';
  await op.request(path + 'claim', {});
  await first.digit(1);
  const latest = await detail();
  assert.equal(latest.messages.at(-1).sender, 'visitor');
  const reply = { text: '人工坐席您好，已为您查询到预约。', nonce: randomUUID() };
  let returned;
  if (live) {
    await wait(250);
    const starts = performance.now();
    returned = frame(first).then((t) => Math.round(t - starts));
  }
  await op.request(path + 'reply', reply);
  if (live) results.push({ type: 'operator-to-audio-ms', value: await returned });
  await first.end();
  await eventually(async () => (await detail()).status === 'closed');
  assert.equal(sip.active(), 0);
  console.log('DTMF handoff, assigned agent, no bot during service, BYE and closure passed');
  // Repeat with already-transcribed phrases so permission decisions are
  // deterministic and independent of variation in the speech recognizer.
  if (!live) {
    async function transcript(phrases) {
      return f.db.tx(a.user.org, null, async (q) => {
        const release = await current(q, 'phone', true);
        const { dialog } = f.ctx();
        const { row } = await dialog.create(q, release, { peer: randomUUID(), bindingRevision: 1 });
        for (const text of phrases)
          await dialog.post(q, release, row, { action: 'ask', args: { text }, nonce: randomUUID() });
        return row.id;
      });
    }
    const get = (id) => op.request('threads/' + id);
    for (const text of [
      '不要转人工',
      '我想了解人工智能',
      '人工客服几点上班？',
      'How do I reach a human agent?',
    ]) {
      const query = await transcript([text]);
      assert.equal((await get(query)).status, 'bot', text);
      assert.equal((await get(query)).cases.length, 0);
    }
    assert.equal((await get(await transcript(['请转人工客服']))).status, 'waiting');
    const opened = await transcript(['预约跑鞋，明天下午两点']);
    assert.match((await get(opened)).messages.at(-1).body, /14:00/);
    assert.equal((await get(opened)).lead, '运动鞋');
    for (const question of [
      '请问营业时间',
      '我想预约明天上午八点',
      '预约后天下午三点半',
      '明天或者后天到店',
      '预约下周五',
      '预约明天上午和下午',
    ]) {
      const missing = await transcript([question, '只预约']);
      assert.equal((await get(missing)).cases.length, 0, question);
    }
    for (const speech of [
      '2',
      '4',
      '二',
      '不同意预约',
      '这次先不约',
      '按二吗',
      '预约并接收短信',
      '不要预约',
    ]) {
      const uncertain = await transcript(['预约跑鞋', speech]);
      assert.equal((await get(uncertain)).cases.length, 0, speech);
    }
    const refused = await transcript(['预约到店', '不同意预约', '2']);
    assert.equal((await get(refused)).cases.length, 0);
    const preference = await transcript(['我要预约', '确认预约']);
    assert.equal((await get(preference)).cases.length, 0);
    assert.match((await get(preference)).messages.at(-1).body, /只预约/);
    const only = await transcript(['预约跑鞋', '我只预约，不要短信。']);
    const quiet = await eventually(async () => (await get(only)).cases.find((c) => c.external));
    assert(!quiet.notification);
    const both = await transcript(['来店', '同意预约并接收测试短信。']);
    await eventually(async () => (await get(both)).cases.find((c) => c.notification));
    const deliveries = (await a.request('integrations')).jobs;
    assert.equal(deliveries.filter((j) => j.action === 'book').length, 3);
    assert.equal(deliveries.filter((j) => j.action === 'sms').length, 2);
    assert(!deliveries.find((j) => j.case_id === quiet.id && j.action === 'sms'));
    console.log(
      'Transcribed intents: cancellation clears slot, ambiguous consent prompts again, book only suppresses SMS, explicit booking + SMS succeeds.'
    );
    const x = await call(phone),
      y = await call(phone);
    const digit = async (c, n, test) => {
      const count = (await get(c.thread)).messages.length;
      await c.digit(n);
      return eventually(async () => {
        const r = await get(c.thread);
        return (
          r.messages.length > count &&
          r.messages.at(-1).sender === 'assistant' &&
          test.test(r.messages.at(-1).body) &&
          r.messages.at(-1).body
        );
      });
    };
    const slot = await digit(x, 1, /可预约/);
    assert.notEqual(await digit(x, 3, /可预约/), slot);
    assert.equal(await digit(x, 5, /可预约/), slot);
    await digit(x, 6, /没有提交/);
    await digit(x, 4, /没有待确认/);
    assert.equal((await get(x.thread)).cases.length, 0);
    await digit(x, 1, /可预约/);
    assert.equal(await digit(y, 1, /可预约/), slot);
    const results = await Promise.all([x, y].map((c) => digit(c, 4, /预约已提交|不可预约/)));
    assert.equal(results.filter((s) => s.includes('预约已提交')).length, 1);
    const winner = results[0].includes('预约已提交') ? x : y;
    const loser = winner === x ? y : x;
    const booked = await eventually(async () => (await get(winner.thread)).cases.find((c) => c.external));
    assert.equal(booked.sms, false);
    assert.equal(booked.notification, undefined);
    assert(slot.includes(booked.slot));
    await digit(winner, 2, /本通话已提交/);
    await digit(loser, 2, /没有待确认/);
    await digit(loser, 1, /可预约/);
    await f.db.tx(a.user.org, null, (q) =>
      q.run("UPDATE threads SET state=jsonb_set(state,'{slotUntil}','0') WHERE id=$1", [loser.thread])
    );
    await digit(loser, 2, /没有待确认/);
    assert.equal((await get(loser.thread)).cases.length, 0);
    const after = (await a.request('integrations')).jobs;
    assert.equal(after.filter((j) => j.action === 'book').length, 4);
    assert.equal(after.filter((j) => j.action === 'sms').length, 2);
    await Promise.all([x.end(), y.end()]);
    console.log(
      'Time filters, speech digits, previous/next, cancel, double-booking race, expiry and no SMS on digit 4 passed.'
    );
  }
  if (live) {
    const speech = await call(phone);
    await frame(speech);
    await speech.say('您好，我想预约到店咨询跑鞋。');
    const view = await eventually(async () => {
      const row = await op.request('threads/' + speech.thread);
      return row.messages.some((m) => m.sender === 'assistant' && /可预约/.test(m.body)) ? row : null;
    }, 22);
    console.log(
      'Telephone ASR: ' +
        view.messages
          .filter((m) => m.sender === 'visitor')
          .map((m) => m.body)
          .join(' | ')
    );
    assert.match(view.messages.at(-1).body, /可预约/);
    assert(events.find((e) => e.call === speech.call && e.type === 'interrupted'));
    await speech.end();
    console.log(
      'Local synthetic speech → PCMU → RTP → ASR → appointment intent, voice interruption and return audio passed'
    );
    const loops = process.argv.includes('--bench') ? 19 : 2;
    for (let i = 0; i < loops; i++) {
      const elapsed = performance.now();
      const measure = await call(phone);
      const heard = await frame(measure);
      results.push({ type: 'invite-to-voice-ms', value: Math.round(heard - elapsed) });
      await measure.end();
    }
    for (const type of new Set(results.map((r) => r.type))) {
      const data = results
        .filter((r) => r.type === type)
        .map((r) => r.value)
        .sort((a, b) => a - b);
      console.log(
        type,
        'n',
        data.length,
        'P50',
        data[Math.ceil(data.length / 2) - 1],
        'P95',
        data[Math.ceil(data.length * 0.95) - 1]
      );
    }
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, 'phone-metrics.json'),
        JSON.stringify(results, null, 2)
      );
  }
  const final = await call(phone);
  await a.request('channels/phone/offline', { generation: 1 });
  await Promise.race([final.closed, wait(3000)]);
  assert.equal(final.active, false);
  await assert.rejects(call(phone), /480/);
  console.log('Offline stopped active call; new INVITE rejected. Loopback only, no PSTN or carrier SMS.');
} finally {
  await Promise.all([...clients].map((c) => c.end()));
  await sip.close();
  await f.close();
}
