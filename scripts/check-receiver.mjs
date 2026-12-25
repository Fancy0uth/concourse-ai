// Local follow-up to check-webrtc.mjs. Run from the LiveX project root.
// Only the fixed, synthetic demo statement, never a submitted media file.
// Reads the original WebMs and their timestamp metadata without re-encoding them.
import { readFile, writeFile, stat, realpath, lstat, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, relative, isAbsolute, sep } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { chrome, runtime, python } from './test-server.mjs';
import { project } from './runtime.mjs';

// Opt in with the same immutable source and evidence trees used for the paired review.
const self = fileURLToPath(import.meta.url);
async function external(name) {
  assert(process.env[name], 'Set ' + name + ' to an existing independent directory');
  const dir = await realpath(process.env[name]);
  const rel = relative(await realpath(project), dir);
  assert(isAbsolute(rel) || rel.startsWith('..' + sep), name + ' must be outside the project');
  assert((await stat(dir)).isDirectory());
  return dir;
}
const out = await external('LIVEX_EVIDENCE');
const previous = await external('LIVEX_RECEIVER_BASELINE');
const baseline = await external('LIVEX_BASELINE');
const current = join(out, 'compat-media'),
  legacy = join(previous, 'compat-media');
assert.notEqual(out, previous);
assert(!isAbsolute(relative(out, legacy)), 'Both evidence folders must be on the same volume');
for (const dir of [current, legacy]) assert.equal(await realpath(dir), dir);
const templateFile = join(project, 'scripts/receiver-view.tpl');
const decoder = join(project, 'scripts/receiver-frames.py');
const template = await readFile(templateFile, 'utf8');
const programPins = async () => ({
  test: await digest(self),
  decoder: await digest(decoder),
  view: await digest(templateFile),
});
const localVideo = (file) => relative(out, file).split(sep).map(encodeURIComponent).join('/');
const hash = (x) => createHash('sha256').update(x).digest('hex');
const json = async (file) => JSON.parse((await readFile(file, 'utf8')).replace(/^\ufeff/, ''));
const digest = async (file) => hash(await readFile(file));
const assertions = {
  fixture: '6635bd6b9b2c680f2206fa5565c57da451482597ba9c82b06d0a977183f33ccf',
  model: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
};
const modelPath = join(runtime, 'models/face_landmarker.task');
const probe = join(project, 'scripts/check-webrtc.mjs');
const archive = join(baseline, 'scripts/check-webrtc.mjs');
const engines = ['lam_audio', 'lite_avatar'],
  editions = ['2.4', '2.6'];
const source = (engine, edition) => join(edition === '2.4' ? legacy : current, engine + '-rtc.webm');
const report = join(out, 'receiver.json'),
  html = join(out, 'receiver.html');
const clipLine = '您好，欢迎来到二号航站楼。请问您想去哪个登机口？';
const method =
  'Received WebM at video PTS, MediaPipe 13–14 / 33–263, image mode and YUV decoded without resizing. sqrt(RMS), 1/30 s windows centered on audio PTS. Nulls excluded. Repeated timestamps use the last decoded video frame for scoring. Lag scan -5..+5 at 30 Hz with common audio coverage. Positive lag = video later. Independent captures, not frame pairs.';
async function decode(path, sha) {
  const { stdout: buf, stderr } = await promisify(execFile)(python, [decoder, path, sha], {
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer: 180 * 1024 * 1024,
    timeout: 90000,
  });
  if (stderr.length) console.error(stderr.toString().slice(-480));
  let start = 0;
  const take = () => {
    const len = buf.readUInt32BE(start);
    start += 4;
    assert(len > 0 && len < 2400000 && start + len <= buf.length);
    const chunk = buf.subarray(start, start + len);
    start += len;
    return chunk;
  };
  const input = JSON.parse(take().toString('ascii'));
  const pictures = input.pts.map(() => take());
  assert.equal(buf.length, start);
  return { input, pictures };
}
async function measureFrames(browser, pictures) {
  const mp = join(project, 'node_modules/@mediapipe/tasks-vision');
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const host = 'https://receiver.invalid',
    blocked = [];
  try {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === host) {
        const p = url.pathname;
        if (p === '/')
          return route.fulfill({
            headers: {
              'Content-Security-Policy':
                "connect-src 'self';script-src 'self' 'wasm-unsafe-eval';default-src 'none'",
            },
            contentType: 'text/html',
            body: '<!doctype html><title>Offline receiver check</title>',
          });
        if (p === '/model')
          return route.fulfill({ path: modelPath, contentType: 'application/octet-stream' });
        if (/^\/frame\/\d+$/.test(p)) {
          const frame = pictures[Number(p.slice(7))];
          assert(frame);
          return route.fulfill({ body: frame, contentType: 'image/png' });
        }
        if (/^\/(?:vision_bundle\.mjs|wasm\/vision_wasm_(?:module_)?internal\.(?:js|wasm))$/.test(p))
          return route.fulfill({
            path: join(mp, p.slice(1)),
            contentType: p.endsWith('wasm') ? 'application/wasm' : 'text/javascript',
          });
      }
      blocked.push(url.pathname);
      return route.abort();
    });
    await page.goto(host);
    const result = await page.evaluate(async (count) => {
      const { FaceLandmarker, FilesetResolver } = await import('/vision_bundle.mjs');
      const face = await FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks('/wasm'), {
        baseOptions: { modelAssetPath: '/model', delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 1,
      });
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 620;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      const ratios = [];
      try {
        for (let i = 0; i < count; i++) {
          const bmp = await createImageBitmap(await (await fetch('/frame/' + i)).blob());
          if (bmp.width !== 480 || bmp.height !== 620) throw Error('Receiver size mismatch');
          g.drawImage(bmp, 0, 0);
          bmp.close();
          const pt = face.detect(canvas).faceLandmarks[0];
          const distance = (a, b) => Math.hypot((pt[a].x - pt[b].x) * 480, (pt[a].y - pt[b].y) * 620);
          ratios.push(
            pt && distance(33, 263) > 10 ? +(distance(13, 14) / distance(33, 263)).toFixed(7) : null
          );
        }
      } finally {
        face.close();
      }
      return ratios;
    }, pictures.length);
    assert.deepEqual(blocked, []);
    return result;
  } finally {
    await page.close();
  }
}
const mean = (a) => (a.length ? a.reduce((v, x) => v + x, 0) / a.length : null);
const round = (n) => (Number.isFinite(n) ? +n.toFixed(4) : null);
function calc(x, y) {
  if (x.length < 10 || x.length !== y.length) return null;
  const u = mean(x),
    v = mean(y);
  const xx = x.map((t) => t - u),
    yy = y.map((t) => t - v);
  return round(
    mean(xx.map((a, i) => a * yy[i])) / Math.sqrt(mean(xx.map((a) => a * a)) * mean(yy.map((b) => b * b)))
  );
}
function score({ pts, windows }, mouth) {
  assert(pts.length === mouth.length && pts.length === windows.length);
  assert(pts.every((v, i) => Number.isFinite(v) && (!i || v >= pts[i - 1])));
  assert(
    windows.every((s) => s.length === 11 && s.every((v) => v === null || (Number.isFinite(v) && v >= 0)))
  );
  assert(mouth.every((v) => v === null || (Number.isFinite(v) && v >= 0 && v < 1)));
  const peak = Math.max(...windows.map((s) => s[5] || 0));
  assert(peak > 0.0001);
  const all = pts.map((_, i) => i).filter((i) => pts[i] !== pts[i + 1]),
    center = (i) => windows[i][5],
    above = (i) => center(i) > peak * 0.2;
  const acoustics = all.filter(above),
    observed = all.filter((i) => mouth[i] !== null);
  const valid = observed.filter((i) => center(i) !== null),
    active = valid.filter(above),
    silent = valid.filter((i) => center(i) < peak * 0.01);
  const inner = valid.filter((i) => i >= acoustics[0] && i <= acoustics.at(-1));
  const common = valid.filter((i) => windows[i].every((v) => v !== null));
  const stat = (a, idx = 5) =>
    calc(
      a.map((i) => Math.sqrt(windows[i][idx] / peak)),
      a.map((i) => mouth[i])
    );
  const scan = Array.from({ length: 11 }, (_, k) => stat(common, k));
  const best = scan.reduce(
    (max, r, k) => (r !== null && (!max || r > max.r) ? { lag: k - 5, r } : max),
    null
  );
  return {
    frames: pts.length,
    decodedDetections: mouth.filter((x) => x !== null).length,
    duplicateTimestamps: pts.length - all.length,
    observed: observed.length,
    matched: valid.length,
    active: active.length,
    silent: silent.length,
    meanActive: round(mean(active.map((i) => mouth[i]))),
    meanSilent: round(mean(silent.map((i) => mouth[i]))),
    peak,
    r: stat(valid),
    innerFrames: inner.length,
    innerR: stat(inner),
    commonFrames: common.length,
    scan,
    best,
  };
}
async function fixture() {
  assert.equal(await digest(probe), assertions.fixture);
  assert.equal(await digest(archive), assertions.fixture);
  assert((await readFile(probe, 'utf8')).includes("turn: 'demo', text: '" + clipLine + "'"));
  assert.equal(await digest(modelPath), assertions.model);
}
async function validate(data) {
  assert.equal(data.method, method);

  assert.deepEqual(data.pins, assertions);
  assert.deepEqual(data.sources, await programPins());
  assert.equal(data.tests.length, 4);
  for (const engine of engines)
    for (const edition of editions) {
      const file = source(engine, edition);
      const t = data.tests.find((x) => x.engine === engine && x.edition === edition);
      assert(t);
      assert.equal(t.sha256, await digest(file));
      assert.equal(t.url, localVideo(file));
      const sync = await json(file.replace('.webm', '.sync.json'));
      assert.equal(sync.decodedFrames, t.input.pts.length);
      assert.deepEqual(score(t.input, t.mouth), t.summary);
    }
}
async function measure(browser) {
  await fixture();
  const tests = [];
  for (const engine of engines)
    for (const edition of editions) {
      const file = source(engine, edition);
      const info = await lstat(file);
      assert(info.isFile() && info.size > 0 && info.size < 16_000_000);
      const sha256 = await digest(file),
        metadata = await json(file.replace('.webm', '.json'));
      assert.equal(metadata.engine, engine);
      assert(
        metadata.tracks.some((t) => t.kind === 'video' && t.frameWidth === 480 && t.frameHeight === 620)
      );
      const { input, pictures } = await decode(file, sha256);
      const mouth = await measureFrames(browser, pictures);
      const summary = score(input, mouth);
      tests.push({ engine, edition, sha256, url: localVideo(file), input, mouth, summary });
      console.log(engine, edition, JSON.stringify(summary));
    }
  const data = { pins: assertions, sources: await programPins(), method, tests };
  await validate(data);
  await writeFile(report, JSON.stringify(data) + '\n', { flag: 'wx' });
}

function render(data) {
  const tests = data.tests.map(({ engine, edition, url, input, mouth, summary }) => ({
    engine,
    edition,
    url,
    pts: input.pts.filter((v, i) => v !== input.pts[i + 1]),
    sound: input.windows
      .filter((v, i) => input.pts[i] !== input.pts[i + 1])
      .map((x) => (x[5] === null ? null : +Math.sqrt(x[5] / summary.peak).toFixed(5))),
    mouth: mouth.filter((v, i) => input.pts[i] !== input.pts[i + 1]),
    summary,
  }));
  return template
    .replace('__DEMO_LINE__', clipLine)
    .replace('__LIVE_RECEIVER__', () => JSON.stringify(tests).replaceAll('<', '\\u003c'));
}

async function checkPage(browser, data) {
  const sizes = [1366, 1024, 768, 390, 360, 320],
    tests = [];
  const errors = [],
    outside = [],
    links = new Set();
  for (const width of sizes) {
    const page = await browser.newPage({
      viewport: { width, height: width > 700 ? 912 : 812 },
      serviceWorkers: 'block',
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => {
      if (!req.url().startsWith('file:')) outside.push(new URL(req.url()).protocol);
    });
    await page.goto(pathToFileURL(html).href, { waitUntil: 'domcontentloaded' });
    try {
      const media = page.locator('video');
      for (const d of data.tests) {
        const model = page.locator('[data-model="' + d.engine + '"]'),
          ed = page.locator('[data-version="' + d.edition + '"]');
        if ((await model.getAttribute('aria-pressed')) !== 'true') await model.click();
        if ((await ed.getAttribute('aria-pressed')) !== 'true') await ed.click();
        await page.waitForFunction(
          (url) => {
            const v = document.querySelector('video');
            return v.getAttribute('src') === url && (v.error || v.readyState > 0);
          },
          d.url,
          { timeout: 10000 }
        );
        const check = await media.evaluate((v) => ({
          ok: !v.error,
          w: v.videoWidth,
          h: v.videoHeight,
          src: v.getAttribute('src'),
          paused: v.paused,
          scroll: document.documentElement.scrollWidth,
          rows: document.querySelectorAll('tbody tr').length,
          selection: document.querySelectorAll('tbody tr.selected').length,
          curve: document.getElementById('audio').getAttribute('d').length,
        }));
        assert(
          check.ok &&
            check.w === 480 &&
            check.h === 620 &&
            check.src === d.url &&
            check.scroll <= width + 1 &&
            check.rows === 4 &&
            check.selection === 1 &&
            check.curve > 100 &&
            check.paused,
          JSON.stringify(check)
        );
        assert.equal(await page.locator('#valid').innerText(), d.summary.matched + ' / ' + d.summary.frames);
        assert.equal(
          await page.locator('#r').innerText(),
          d.summary.r == null ? '—' : d.summary.r.toFixed(4)
        );
        links.add(d.url);
        if (width === 1366 || width === 390) {
          await media.evaluate(async (v) => {
            v.muted = true;
            await v.play();
          });
          await page.waitForFunction(() => document.querySelector('video').currentTime > 0.32, null, {
            timeout: 8000,
          });
          await media.evaluate((v) => v.pause());
          assert(await page.locator('#clock').evaluate((el) => parseFloat(el.textContent) > 0));
          if (d.engine === 'lite_avatar' && d.edition === '2.6') {
            await page.evaluate(() => scrollTo(0, 0));
            await writeFile(
              join(out, 'receiver-' + width + '.png'),
              await page.screenshot({ fullPage: true }),
              { flag: 'wx' }
            );
          }
        }
      }
      for (const href of await page.locator('a').evaluateAll((a) => a.map((x) => x.getAttribute('href'))))
        links.add(href);
      tests.push({ width, versions: 4, played: width === 1366 || width === 390 });
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  assert.equal(links.size, 8);
  for (const url of links) {
    assert((await stat(join(out, decodeURIComponent(url)))).size > 80, url);
  }
  const ok = { tests, errors, outside, links: [...links] };
  console.log('Receiver playback', JSON.stringify(ok));
  await writeFile(join(out, 'receiver-browser.json'), JSON.stringify(ok, null, 2) + '\n', { flag: 'wx' });
}
const mode = process.argv[2] || '--run';
assert(['--run', '--verify', '--browser'].includes(mode));
if (mode === '--run') {
  await access(join(out, 'quality.html'));
  for (const name of [
    'receiver.json',
    'receiver.html',
    'receiver-browser.json',
    'receiver-1366.png',
    'receiver-390.png',
  ]) {
    await lstat(join(out, name)).then(
      () => {
        throw Error('Use fresh receiver evidence: ' + name);
      },
      (err) => {
        if (err.code !== 'ENOENT') throw err;
      }
    );
  }
}
if (mode === '--verify') {
  await fixture();
  const data = await json(report);
  await validate(data);
  assert.equal(await readFile(html, 'utf8'), render(data));
  const review = await json(join(out, 'receiver-browser.json'));
  assert.deepEqual(review.errors, []);
  assert.deepEqual(review.outside, []);
  assert.deepEqual(
    review.tests.map((x) => x.width),
    [1366, 1024, 768, 390, 360, 320]
  );
  for (const check of review.tests)
    assert(check.versions === 4 && check.played === [1366, 390].includes(check.width));
  for (const link of review.links) assert((await stat(join(out, decodeURIComponent(link)))).size > 80, link);
  console.log('WebM hashes, frames, score recomputation, fixture, model and offline report matched');
} else {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  try {
    if (mode === '--run') {
      await measure(browser);
      const data = await json(report);
      await writeFile(html, render(data), { flag: 'wx' });
    }
    const data = await json(report);
    await validate(data);
    assert.equal(await readFile(html, 'utf8'), render(data));
    await checkPage(browser, data);
  } finally {
    await browser.close();
  }
}
