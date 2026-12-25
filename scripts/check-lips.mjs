// Independent optical check of the rendered, multiplexed video. Process the
// installed local demo only. No microphone, webcam, service or biometric log.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { chrome, runtime } from './test-server.mjs';
import { project } from './runtime.mjs';

const out = resolve(process.env.LIVEX_EVIDENCE || join(runtime, 'quality-probe'));
const { lite, synthetic, pinnedBaseline } = JSON.parse(await readFile(join(out, 'presence.json'), 'utf8'));
assert(
  synthetic && pinnedBaseline && lite?.compare?.file === 'lite-compare.mp4',
  'First run the paired avatar:lite proof.'
);
const { frames, fps, sha256, audioSamples } = lite.compare;
const media = await readFile(join(out, 'lite-compare.mp4'));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
assert.equal(hash(media), sha256);
const mp = join(project, 'node_modules/@mediapipe/tasks-vision');
const model = await readFile(join(runtime, 'models', 'face_landmarker.task'));
const modelHash = hash(model);
assert.equal(modelHash, '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff');
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const tab = await browser.newPage({ serviceWorkers: 'block' });
  const root = 'https://probe.invalid';
  const blocked = [];
  await tab.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === root) {
      if (url.pathname === '/')
        return route.fulfill({
          headers: {
            'Content-Security-Policy':
              "connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; media-src blob:; default-src 'none'",
          },
          contentType: 'text/html',
          body: '<!doctype html><title>Local video</title>',
        });
      if (url.pathname === '/model')
        return route.fulfill({ contentType: 'application/octet-stream', body: model });
      if (url.pathname === '/movie') return route.fulfill({ contentType: 'video/mp4', body: media });
      if (/^\/(?:vision_bundle\.mjs|wasm\/vision_wasm_(?:module_)?internal\.(?:js|wasm))$/.test(url.pathname))
        return route.fulfill({
          path: join(mp, url.pathname.slice(1)),
          contentType: url.pathname.endsWith('wasm') ? 'application/wasm' : 'text/javascript',
        });
    }
    blocked.push(url.pathname);
    return route.abort();
  });
  await tab.goto(root);
  const result = await tab.evaluate(
    async ({ frames, fps, audioSamples }) => {
      const { FaceLandmarker, FilesetResolver } = await import('/vision_bundle.mjs');
      const loader = await FilesetResolver.forVisionTasks('/wasm');
      const face = await FaceLandmarker.createFromOptions(loader, {
        baseOptions: { modelAssetPath: '/model', delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 1,
      });
      const bytes = await (await fetch('/movie')).arrayBuffer();
      const video = document.createElement('video');
      const objectURL = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      const ctx = new OfflineAudioContext(1, audioSamples, 16000);
      const samples = (await ctx.decodeAudioData(bytes)).getChannelData(0);
      const signal = [];
      const aperture = [[], []];
      try {
        video.src = objectURL;
        video.muted = true;
        await new Promise((yes, no) => {
          video.onloadeddata = yes;
          video.onerror = () => no(Error('MP4 decoding unavailable'));
        });
        const c = document.createElement('canvas');
        c.width = 480;
        c.height = 620;
        if (
          video.videoWidth !== 960 ||
          video.videoHeight !== 660 ||
          Math.abs(video.duration - frames / fps) > 0.1
        )
          throw Error('Unexpected comparison dimensions');
        const g = c.getContext('2d', { willReadFrequently: true });
        for (let i = 0; i < frames; i++) {
          const at = (i + 0.45) / fps;
          await new Promise((yes, no) => {
            video.onseeked = yes;
            video.onerror = () => no(Error('seek failed'));
            video.currentTime = at;
          });
          const block = samples.subarray(
            Math.round((i * 16000) / fps),
            Math.min(audioSamples, Math.round(((i + 1) * 16000) / fps))
          );
          signal.push(Math.sqrt(block.reduce((s, x) => s + x * x, 0) / block.length));
          for (const side of [0, 1]) {
            g.drawImage(video, side * 480, 0, 480, 620, 0, 0, 480, 620);
            // Image mode excludes any smoothing or cross-portrait state.
            const points = face.detect(c).faceLandmarks[0];
            const dist = (a, b) =>
              Math.hypot((points[a].x - points[b].x) * 480, (points[a].y - points[b].y) * 620);
            aperture[side].push(points ? dist(13, 14) / dist(33, 263) : null);
          }
        }
      } finally {
        face.close();
        URL.revokeObjectURL(objectURL);
      }
      const round = (x) => +x.toFixed(4);
      const avg = (values) => values.reduce((a, b) => a + b, 0) / values.length;
      const peak = Math.max(...signal);
      const energy = signal.map((x) => Math.sqrt(x / peak));
      function stats(track) {
        function corr(lag) {
          const pair = energy.flatMap((v, i) => (track[i + lag] == null ? [] : [[v, track[i + lag]]]));
          const x = avg(pair.map(([a]) => a)),
            y = avg(pair.map(([, b]) => b));
          const val =
            avg(pair.map(([a, b]) => (a - x) * (b - y))) /
            Math.sqrt(avg(pair.map(([a]) => (a - x) ** 2)) * avg(pair.map(([, b]) => (b - y) ** 2)));
          return { lag, r: round(val) };
        }
        const window = Array.from({ length: 11 }, (_, i) => corr(i - 5));
        const high = track.filter((v, i) => v !== null && signal[i] > peak * 0.2);
        const quiet = track.filter((v, i) => v !== null && signal[i] < peak * 0.01);
        return {
          observed: track.filter((v) => v !== null).length,
          active: high.length,
          silent: quiet.length,
          meanActive: round(avg(high)),
          meanSilent: round(avg(quiet)),
          r: window[5].r,
          peak: window.reduce((a, b) => (b.r > a.r ? b : a)),
          correlation: window.map((v) => v.r),
        };
      }
      return { audioDecoded: samples.length, previous: stats(aperture[0]), current: stats(aperture[1]) };
    },
    { frames, fps, audioSamples }
  );
  assert.deepEqual(blocked, []);
  console.log('Optical aperture proxy', JSON.stringify(result));
  assert(Math.abs(result.audioDecoded - audioSamples) < 2048);
  for (const run of [result.previous, result.current]) {
    assert(run.observed >= frames * 0.97 && run.active > 10 && run.silent > 5);
    assert(run.meanActive > run.meanSilent && run.r > 0.2);
  }
  await writeFile(
    join(out, 'lip-motion.json'),
    JSON.stringify(
      {
        synthetic: true,
        modelHash,
        sha256,
        frames,
        fps,
        method:
          'MediaPipe 13–14 / 33–263 distances vs sqrt(RMS), lag -5..5 frames. Proxy only. No network or phoneme timing.',
        ...result,
      },
      null,
      2
    ) + '\n'
  );
} finally {
  await browser.close();
}
