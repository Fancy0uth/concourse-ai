import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { monitor } from './rtc-probe.mjs';
import { runPython, runtime } from './test-server.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { browserLab, btn, click, has, capture, navigate } from './m4-browser-kit.mjs';

const measured = process.argv.includes('--bench') || process.argv.includes('--record');
const evidence = process.env.LIVEX_EVIDENCE;
const samples = [],
  turns = [];
const scenarios = [
  ['manual', /蓝鲸七号/],
  ['cafe', /橙色拱门/],
  ['stock', /可以比较|一款符合/],
  ['lounge', /紫色座椅/],
  ['manual-noise', /蓝鲸七号/],
];
function summary(key, rows = turns) {
  const seq = rows
    .map((row) => row[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const at = (p) => seq[Math.ceil(seq.length * p) - 1] ?? null;
  return { n: seq.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

// Measure inbound audio over the entire turn. These are deltas of
// cumulative receiver counters, separate from first-audible latency.
async function inboundAudio() {
  const stats = await window.probe.pc.getStats();
  const row = [...stats.values()].find((s) => s.type === 'inbound-rtp' && s.kind === 'audio');
  if (!row) return null;
  const keys = [
    'ssrc',
    'jitterBufferDelay',
    'jitterBufferTargetDelay',
    'jitterBufferEmittedCount',
    'packetsReceived',
    'packetsLost',
    'concealedSamples',
    'silentConcealedSamples',
    'removedSamplesForAcceleration',
    'insertedSamplesForDeceleration',
  ];
  return Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));
}
function receiverChange(before, after) {
  if (!before || !after || before.ssrc !== after.ssrc) return null;
  const delta = (k) => (before[k] == null || after[k] == null ? null : after[k] - before[k]);
  const n = delta('jitterBufferEmittedCount');
  const average = (key) => (n > 0 && delta(key) != null ? Math.round((1000 * delta(key)) / n) : null);
  return {
    averageBufferMs: average('jitterBufferDelay'),
    targetBufferMs: average('jitterBufferTargetDelay'),
    packetsReceived: delta('packetsReceived'),
    packetsLost: delta('packetsLost'),
    concealedSamples: delta('concealedSamples'),
    silentConcealedSamples: delta('silentConcealedSamples'),
    removedSamplesForAcceleration: delta('removedSamplesForAcceleration'),
    insertedSamplesForDeceleration: delta('insertedSamplesForDeceleration'),
  };
}
assert(process.env.LIVEX_MEDIA_KEY, 'Use npm run test:m4:live');
await browserLab(async ({ f, page }) => {
  const voice = process.env.LIVEX_TEST_VOICE || join(f.root, 'voice');
  if (!process.env.LIVEX_TEST_VOICE) await runPython([resolve('scripts/make-speech.py'), voice], runtime);
  const a = f.client();
  await a.request('trial', {});
  await a.request('knowledge', {
    type: 'text',
    title: '演练咖啡店',
    content: '演练中的咖啡店在橙色拱门旁。',
  });
  await a.request('knowledge', {
    type: 'text',
    title: '演练贵宾休息室',
    content: '演练中的贵宾休息室在紫色座椅对面。',
  });
  const m = endpointMap(await a.request('studio'));
  const base = (ch) => f.origin + '/p/' + m[ch].token;
  const media = await (await fetch(base('web') + '/api/media/status')).json();
  console.log('M4 media', media.engines, media.ttsDevice);
  assert(
    media.embeddings &&
      media.speech &&
      media.video &&
      media.engines.length === 1 &&
      media.engines[0].id === 'lam_audio'
  );
  for (const ch of ['web', 'app']) {
    const p =
      ch === 'web' ? await page(ch, 1380, 860) : await page(ch, 390, 844, { isMobile: true, hasTouch: true });
    p.setDefaultTimeout(26000);
    await p.addInitScript(monitor);
    await p.route(/\/fixture\/[a-z-]+\.wav$/, (r) =>
      r.fulfill({
        path: join(voice, new URL(r.request().url()).pathname.split('/').at(-1)),
        contentType: 'audio/wav',
      })
    );
    await p.goto(base(ch));
    await btn(p, '视频').waitFor();
    const start = await p.evaluate(() => performance.now());
    await click(p, '视频');
    await p.waitForFunction(() => window.probe.frames.length > 8 && window.probe.volumes.length > 4);
    const first = await p.evaluate((start) => {
      const v = document.querySelector('video'),
        r = window.probe;
      return {
        width: v.videoWidth,
        height: v.videoHeight,
        firstFrameMs: Math.round(r.frames[0].at - start),
        firstSoundMs: Math.round(r.volumes[0] - start),
        connection: r.pc.connectionState,
      };
    }, start);
    assert.equal(first.connection, 'connected');
    assert(first.width >= 300 && first.height >= 300);
    console.log('First frame ' + ch, first);
    await click(p, '打开麦克风');
    await btn(p, '关闭麦克风').waitFor();
    const list = process.argv.includes('--bench') ? [...scenarios, ...scenarios] : scenarios.slice(0, 1);
    for (const [i, [clip, expected]] of list.entries()) {
      const before = await p.evaluate(inboundAudio);
      const times = await p.evaluate((name) => window.probe.say(name), clip);
      await p.waitForFunction(
        ({ start, measured }) => {
          const r = window.probe;
          const answer = r.sent.find((e) => e.type === 'speak' && e.at > start);
          const playing = answer && r.events.find((e) => e.type === 'playing' && e.turn === answer.turn);
          return playing && r.volumes.some((t) => t >= playing.at - 5) && (!measured || r.pose(answer.turn));
        },
        { start: times.start, measured }
      );
      const metrics = await p.evaluate(({ start, onset, end }) => {
        const r = window.probe;
        const asr = r.events.find((e) => e.type === 'transcript' && e.at > start);
        const answer = r.sent.find((e) => e.type === 'speak' && e.at > start);
        const playing = r.events.find((e) => e.type === 'playing' && e.turn === answer.turn);
        const sound = r.volumes.find((t) => t >= playing.at - 5);
        const pose = r.pose(answer.turn);
        const cut = r.mutes.find((e) => e.muted && e.at > start && e.at < answer.at);
        const vad = r.events.find(
          (e) => e.type === 'interrupted' && e.reason === 'vad' && e.at > start && e.at < answer.at
        );
        return {
          transcript: asr.text,
          answer: answer.text,
          msToFirstSound: Math.round(sound - end),
          asrMs: Math.round(asr.at - end),
          recognition: asr.timing,
          logicMs: Math.round(answer.at - asr.at),
          synthesisMs: playing.firstPacketMs,
          playbackMs: Math.round(sound - playing.at),
          newPoseMs: pose && Math.round(pose.at - end),
          frameSkip: pose?.skip,
          msToMute: vad && cut ? Math.round(cut.at - onset) : null,
          frames: r.frames.length,
        };
      }, times);
      metrics.receiver = receiverChange(before, await p.evaluate(inboundAudio));
      const correct = expected.test(metrics.answer);
      turns.push({ channel: ch, clip, index: i, correct, ...metrics });
      console.log(
        'Browser voice',
        ch,
        clip,
        metrics.transcript,
        correct ? 'matched' : 'REVIEW',
        metrics.answer.slice(0, 23),
        'audio / display / mute',
        metrics.msToFirstSound,
        metrics.newPoseMs,
        metrics.msToMute
      );
      if (!i) {
        assert.match(metrics.answer, /蓝鲸七号/);
        await has(p, /第 2 页/);
        await has(p, /混合检索/);
        await capture(p, 'live-' + ch);
        samples.push({ channel: ch, ...first, ...metrics });
      }
      await p.waitForTimeout(440);
    }
    await click(p, '关闭麦克风');
    await click(p, '语音');
    await has(p, '实时语音');
    await has(p, /蓝鲸七号/);
    const prev = await p.evaluate(() => performance.now());
    await p.waitForFunction((t) => window.probe.volumes.some((v) => v > t), prev);
    assert.equal(
      await p.evaluate(() => window.probe.pc.getReceivers().some((r) => r.track.kind === 'video')),
      false
    );
    if (ch === 'web') {
      await click(p, '文字');
      await p.waitForFunction(() => window.probe.pc.connectionState === 'closed');
      await p.getByLabel('发送消息').fill('摄像机无法配网');
      await click(p, '发送');
      await btn(p, 'WYZE-CAM-V4').waitFor();
      await has(p, /蓝鲸七号/);
    } else {
      await a.request('channels/app/offline', { generation: m.app.generation });
      await has(p, '当前会话已失效');
      await p.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    }
    await p.close();
  }
  console.log(
    'M4 video → voice → text with retained context, and forced shutdown on channel withdrawal passed'
  );
  const phone = await page('browser-phone', 1420, 1040);
  await phone.goto(f.origin);
  await click(phone, '创建试用空间');
  await navigate(phone, 'phone');
  await click(phone, '发起本机呼入');
  await has(phone, '已接通');
  await has(phone, /已收 [1-9]\d* 个音频包/);
  await click(phone, '播放来电语音');
  await has(phone, /可预约到店/);
  await click(phone, /下一时段/);
  await has(phone, /可预约到店咨询.*14:00/);
  await click(phone, /只预约$/);
  await has(phone, /按来电人选择，不发送短信/);
  await has(phone, /预约回执 PHONE-/);
  await capture(phone, 'live-phone');
  await click(phone, '挂断');
  await has(phone, '已挂断');
  console.log(
    'Browser SIP: signed single-use pass, incoming PCMU, synthesized caller, speech recognition and voice appointment passed'
  );
  const distribution = {
    audio: summary('msToFirstSound'),
    visible: summary('newPoseMs'),
    interrupt: summary('msToMute'),
    web: summary(
      'msToFirstSound',
      turns.filter((t) => t.channel === 'web')
    ),
    app: summary(
      'msToFirstSound',
      turns.filter((t) => t.channel === 'app')
    ),
    correct: turns.filter((t) => t.correct).length,
    total: turns.length,
  };
  console.log('M4 measured browser turns', JSON.stringify(distribution));
  if (evidence)
    await writeFile(
      join(evidence, 'm4-media.json'),
      JSON.stringify({ device: media.ttsDevice, samples, distribution, turns }, null, 2)
    );
  if (measured) assert.equal(distribution.visible.n, turns.length);
  assert(turns.every((t) => t.msToFirstSound > 0 && (!measured || t.newPoseMs > 0)));
  assert(
    turns.every((t) => t.correct),
    'Review incorrect synthetic utterances in browser evidence'
  );
});
if (!process.argv.includes('--browser-only')) {
  await import('./check-m4-knowledge.mjs');
  await import('./check-m4-phone.mjs');
}
