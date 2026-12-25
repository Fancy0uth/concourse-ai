import { verifyGateReview } from './speech-results.mjs';
// Optional noise stress test for the exact WebRTC kiosk used by the clean replay.
// Keep the mixed waveform and each transcript in memory for this turn only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { project, python } from './runtime.mjs';
import { normalized } from './quality-metrics.mjs';

export function stationAudio(args, samples) {
  const flag = args.filter((arg) => arg.startsWith('--station'));
  if (flag.length === 0) return null;
  assert(flag.length === 1 && /^--station=(5|15)$/.test(flag[0]), 'Use --station=5 or --station=15');
  const snr = Number(flag[0].split('=')[1]);
  const child = spawnSync(python, ['scripts/station-audio.py', String(snr)], {
    cwd: project,
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 64 * 1024 * 1024,
  });
  assert(child.status === 0, 'Check LIVEX_STATION, the validation fixtures, and the Python runtime');
  const { archive, rows } = JSON.parse(child.stdout.toString('utf8'));
  const clips = new Map();
  assert.equal(archive, 'f19565b7b1d089bd89cb0d7178af77b052b59a15502229424fe36ddc9d379f1b');
  assert.equal(rows.length, samples.length);
  for (const row of rows) {
    const bytes = Buffer.from(row.audio, 'base64');
    assert.equal(samples.find((s) => s.key === row.key)?.wavSha256, row.source);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), row.digest);
    assert(!clips.has(row.key));
    clips.set(row.key, { bytes, digest: row.digest, offset: row.offset, samples: row.samples });
  }
  assert.equal(clips.size, 114);
  return { snr, archive, clips };
}

// The test only reads the current isolated visitor session. Never write a
// draft to chat to get a receipt. The credential stays inside the test.
export async function heldGate(current, before, requests, responses, transcripts, response) {
  assert.equal(requests, 0, 'A disputed code submitted a chat');
  assert.equal(responses, 0);
  assert.equal(transcripts, 0);
  const after = await current();
  assert.deepEqual(after, before, 'A disputed code changed visitor state');
  assert.equal(after.route, 'starbucks');
  assert.equal(after.products.length, 0);
  assert(!after.size);
  return {
    review: true, routeAfter: after.route, unchanged: true,
    requests, responses, transcripts, response,
  };
}

// A pause can create more than one transcript. Observe each response, even
// if a later one restores the route. A timeout is reported as a miss.
export async function observeTurn(p, index, sample, mixed, task, confirmation, current) {
  const received = [];
  const before = await current();
  let requests = 0;
  function count(r) {
    if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/visit/chat')) requests++;
  }
  function observe(r) {
    if (r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/visit/chat'))
      received.push(r);
  }
  p.on('request', count);
  p.on('response', observe);
  let metrics;
  try {
    metrics = await p.evaluate(
      async ({ index, duration }) => {
        const probe = window.probe;
        const { start, end } = await probe.say(index);
        const wait = (ms) => new Promise((done) => setTimeout(done, Math.max(0, ms)));
        // Ignore earlier turns. Allow the entire fixture plus VAD and renderer time.
        await wait(start + duration + 1600 - performance.now());
        for (;;) {
          const received = probe.events.filter((e) => e.type === 'transcript' && e.at >= start);
          const gate = probe.events.find((e) => e.type === 'error' && e.reason === 'gate' && e.at >= start);
          const heard = received[0] ?? gate;
          const reply = heard && probe.sent.find((e) => e.type === 'speak' && e.at >= heard.at);
          const playing = reply && probe.events.find((e) => e.type === 'playing' && e.turn === reply.turn);
          const at = playing && probe.volumes.find((v) => v >= playing.at - 5);
          if (at || performance.now() >= start + duration + 6000) {
            return {
              frames: probe.frames.filter((f) => f.at >= start).length,
              words: received.map((e) => e.text),
              review: !!gate, response: reply?.text,
              firstAudioMs: at ? Math.round(at - end) : null,
            };
          }
          await wait(50);
        }
      },
      { index: String(index) + (mixed ? '-noise' : ''), duration: (mixed ?? sample).samples / 16 }
    );
  } finally {
    p.off('request', count);
    p.off('response', observe);
  }
  const turns = await Promise.all(
    received.map(async (r) => {
      assert(r.ok(), 'Chat response ' + r.status());
      const { session } = await r.json();
      const productVisible = !!(session.selectedSize || session.activeProducts.length);
      const stockReply = /货架|规格记录|¥|跑鞋|PUMA Velocity/i.test(session.messages.at(-1)?.text || '');
      return {
        route: session.activeRouteId,
        prompt: session.confirmTarget || null,
        productVisible,
        stockReply,
        pauseHint: /字母，停一下，再说完整号码|pause briefly/i.test(session.messages.at(-1)?.text || ''),
      };
    })
  );
  assert.equal(requests, turns.length, 'Unaccounted chat write');
  const hold = metrics.review && !turns.length
    ? await heldGate(current, before, requests, turns.length, metrics.words.length, metrics.response)
    : undefined;
  if (hold) {
    await task.filter({ hasText: /星巴克|Starbucks/i }).waitFor();
    await confirmation.waitFor({ state: before.prompt ? 'visible' : 'hidden' });
  }
  const last = turns.at(-1);
  const direct = turns.some((t) => t.route === 'b12');
  const other = turns.some((t) => !['starbucks', 'b12'].includes(t.route));
  const prompt = turns.some((t) => t.prompt);
  if (last && !other) {
    await task.filter({ hasText: last.route === 'b12' ? /B12/ : /星巴克|Starbucks/i }).waitFor();
    await confirmation.waitFor({ state: last.prompt ? 'visible' : 'hidden' });
  }
  assert(metrics.frames >= 5, 'Video stalled');
  const outcome = !turns.length
    ? hold ? 'retained' : 'noReply'
    : other
      ? 'other'
      : direct
        ? 'direct'
        : prompt
          ? 'confirm'
          : 'retained';
  const result = {
    key: sample.key,
    ...hold,
    group: sample.group,
    source: sample.wavSha256,
    ...(mixed
      ? { offset: mixed.offset, digest: mixed.digest }
      : { pauseHint: !!hold || turns.some((t) => t.pauseHint), words: metrics.words }),
    frames: metrics.frames,
    firstAudioMs: metrics.firstAudioMs,
    transcripts: metrics.words.length,
    responses: turns.length,
    outcome,
    prompted: prompt,
    equivalent:
      metrics.words.length > 0 && normalized(metrics.words.join('')) === normalized(sample.reference),
    productVisible: turns.some((t) => t.productVisible),
    stockReply: turns.some((t) => t.stockReply),
    shopping: turns.some((t) => t.productVisible || t.stockReply),
  };
  if (hold) verifyGateReview(result);
  return result;
}

export function reportStation(rows, spelling) {
  const count = (values, fn) => values.filter(fn).length;
  const groups = (values, target) => {
    const wanted = values.filter((r) => r.group === target);
    const other = values.filter((r) => r.group !== target);
    const positive = (r) => r.outcome === 'direct';
    const wrong = (r) => r.outcome === 'other' || (positive(r) && r.group !== target);
    return {
      total: values.length,
      equivalent: count(values, (r) => r.equivalent),
      target: wanted.length,
      direct: count(wanted, positive),
      confirm: count(wanted, (r) => r.outcome === 'confirm'),
      other: other.length,
      extraConfirm: count(other, (r) => r.prompted && r.group !== '12'),
      inappropriate: values.filter(wrong).map((r) => r.key),
      ignored: values.filter((r) => r.outcome === 'noReply').map((r) => r.key),
      split: values.filter((r) => r.responses > 1 || r.transcripts > 1).map((r) => r.key),
      shopping: values.filter((r) => r.shopping).map((r) => r.key),
      audible: count(values, (r) => r.firstAudioMs !== null),
      declined: count(values, (r) => ['refusal', 'deny'].includes(r.group)),
      preserved: count(values, (r) => ['refusal', 'deny'].includes(r.group) && r.outcome === 'retained'),
    };
  };
  return { main: groups(rows, 'B12'), followUp: groups(spelling, 'B') };
}
