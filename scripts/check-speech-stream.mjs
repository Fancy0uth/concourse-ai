// Public Mandarin speech over a real local Chrome -> WebRTC connection.
// No business chat, real microphone, remote STUN, web page code or transcript logs.
import assert from 'node:assert/strict';
import { summarizeStream } from './speech-results.mjs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { chromium } from 'playwright';
import { project, python } from './runtime.mjs';
import { chrome, testServer } from './test-server.mjs';

const quick = process.argv.includes('--quick');
assert(process.env.LIVEX_MEDIA_KEY && process.env.LIVEX_EVIDENCE, 'Use npm run test:quality:stream');
const dir = await realpath(resolve(process.env.LIVEX_EVIDENCE));
const delta = relative(project, dir);
assert(isAbsolute(delta) || /^\.\.(?:[\\/]|$)/.test(delta), 'Use a separate verification folder');
const file = join(dir, quick ? 'asr-stream-pilot.json' : 'asr-stream.json');
const input = spawnSync(python, ['scripts/stream-input.py', ...(quick ? ['--quick'] : [])], {
  cwd: project,
  windowsHide: true,
  timeout: 120000,
  maxBuffer: 160 * 1024 * 1024,
});
assert.equal(input.status, 0, 'Check the FLEURS test and DEMAND PSTATION archives');
const { rows: audio, ...source } = JSON.parse(input.stdout.toString('ascii'));
assert.equal(audio.length, quick ? 4 : 96);
assert.equal(new Set(audio.map((x) => x.reference)).size, audio.length / 2);

function edits(reference, actual) {
  const target = Array.from(reference);
  let line = Array.from({ length: target.length + 1 }, (_, i) => i);
  for (const c of actual
    .normalize('NFKC')
    .replace(/[\s\p{P}]/gu, '')
    .toUpperCase()) {
    const next = [line[0] + 1];
    for (let i = 1; i < line.length; i++)
      next.push(Math.min(next[i - 1] + 1, line[i] + 1, line[i - 1] + Number(c !== target[i - 1])));
    line = next;
  }
  return line.at(-1);
}
const report = {
  source,
  quick,
  started: new Date().toISOString(),
  dataset:
    'Google FLEURS cmn_hans_cn test (Conneau et al., 2022), CC BY 4.0. DEMAND PSTATION channel 1 (Thiemann, Ito and Vincent, 2013).',
  method:
    'First recording per normalized prompt by SHA-256(seed + record), then first 48 unique prompts. Alternate paired order. PCM16 at 16 kHz via Web Audio, Opus, local WebRTC and visitor ASR only. Join all transcripts per clip and score NFKC, no whitespace/punctuation, uppercase. lastMs is last transcript relative to nominal buffer end, including any recorded silence.',
  rows: [],
};
const app = await testServer();
let browser;
try {
  await app.start();
  const status = await app.api('media/status');
  assert(status.speech && status.contextAsr && status.reviewAsr);
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  report.browser = browser.version();
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const testUrl = app.base + '/speech-test';
  await page.route('**/*', (route) =>
    route.request().url() === testUrl
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local speech test</title>' })
      : route.abort()
  );
  await page.goto(testUrl);
  const sdp = await page.evaluate(async () => {
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const until = async (ok) => {
      const start = performance.now();
      while (!ok()) {
        if (performance.now() - start > 15000) throw Error('Local channel timeout');
        await wait(20);
      }
    };
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.resume();
    const dest = ctx.createMediaStreamDestination();
    const pc = new RTCPeerConnection({ iceServers: [] });
    const sender = pc.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
    const channel = pc.createDataChannel('livex');
    const messages = [];
    channel.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      messages.push({ ...msg, at: performance.now() });
    };
    const mic = async (enabled) => {
      const start = messages.length;
      channel.send(JSON.stringify({ type: 'mic', enabled }));
      channel.send(JSON.stringify({ type: 'ping' }));
      await until(() => messages.slice(start).some((m) => m.type === 'pong'));
    };
    window.runSample = async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      const clip = ctx.createBuffer(1, bytes.length / 2, 16000);
      const data = clip.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = view.getInt16(i * 2, true) / 32768;
      const player = ctx.createBufferSource();
      player.buffer = clip;
      player.connect(dest);
      messages.length = 0;
      await mic(true);
      await wait(320);
      const played = new Promise((resolve) => (player.onended = resolve));
      const end = performance.now() + clip.duration * 1000;
      player.start();
      await played;
      await wait(2400);
      // Allow a long final segment to finish. The microphone epoch is
      // invalidated before moving to the next recording.
      while (performance.now() < end + 5500) {
        const last = messages.filter((x) => ['hearing', 'transcript', 'error'].includes(x.type)).at(-1);
        if (!last || (last.type !== 'hearing' && performance.now() - last.at > 700)) break;
        await wait(100);
      }
      await mic(false);
      player.disconnect();
      const turns = messages.filter((m) => m.type === 'transcript');
      const count = (kind) => turns.filter((m) => m.timing?.ending === kind).length;
      const output = {
        text: turns.map((m) => m.text).join(''),
        transcripts: turns.length,
        lastMs: turns.length ? Math.round(turns.at(-1).at - end) : null,
        vad: count('vad'),
        gap: count('gap'),
        silence: count('silence'),
        starts: messages.filter((m) => m.type === 'hearing').length,
        failures: messages.filter((m) => m.type === 'error').length,
        failedRecognition: messages.filter((m) => m.type === 'error' && m.reason === 'recognition').length,
      };
      messages.length = 0;
      return output;
    };
    window.connect = async ({ type, sdp }) => {
      await pc.setRemoteDescription({ type, sdp });
      await until(() => channel.readyState === 'open' && pc.connectionState === 'connected');
    };
    window.finish = async () => {
      const stats = await sender.getStats();
      const tx = Array.from(stats.values()).find((s) => s.type === 'outbound-rtp' && s.kind === 'audio');
      const info = {
        packets: tx?.packetsSent,
        bytes: tx?.bytesSent,
        codec: stats.get(tx?.codecId)?.mimeType,
      };
      channel.close();
      pc.close();
      for (const track of dest.stream.getTracks()) track.stop();
      await ctx.close();
      return info;
    };
    await pc.setLocalDescription(await pc.createOffer());
    await until(() => pc.iceGatheringState === 'complete');
    return pc.localDescription.sdp;
  });
  const answer = await app.api('media/offer', { sdp });
  await page.evaluate((answer) => window.connect(answer), { sdp: answer.sdp, type: answer.type });
  for (const [i, entry] of audio.entries()) {
    const { pcm, reference, ...meta } = entry;
    if (i % 2) {
      const first = audio[i - 1];
      assert(first.record === entry.record && first.samples === entry.samples && first.snrDb !== entry.snrDb);
    }
    const data = Buffer.from(pcm, 'base64');
    assert.equal(data.length, entry.samples * 2);
    assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256);
    const { text, ...observed } = await page.evaluate((value) => window.runSample(value), pcm);
    assert.equal(observed.vad + observed.silence + observed.gap, observed.transcripts);
    report.rows.push({
      ...meta,
      ...observed,
      chars: Array.from(reference).length,
      edits: edits(reference, text),
    });
    if (report.rows.length % 8 === 0)
      console.log('Local Mandarin WebRTC', report.rows.length, 'of', audio.length);
  }
  report.media = await page.evaluate(() => window.finish());
  assert(report.media.packets > 0 && report.media.bytes > 0 && /^audio\/opus$/i.test(report.media.codec));
  await app.api('media/close', { id: answer.id }, { status: 204 });
  report.summary = {
    quiet: summarizeStream(report.rows.filter((r) => r.snrDb === null)),
    station: summarizeStream(report.rows.filter((r) => r.snrDb === 10)),
  };
  assert.equal(report.summary.quiet.chars, report.summary.station.chars);
  assert(report.summary.quiet.transcripts && report.summary.station.transcripts);
  report.finished = new Date().toISOString();
  await writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report.summary));
} finally {
  try {
    await browser?.close();
  } finally {
    await app.close();
  }
}
