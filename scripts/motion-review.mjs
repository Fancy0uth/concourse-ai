// Opt-in WebP previews of the exact canvases already scored by the local motion test.
// No webcam, background worker recording or production entry point.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, realpath, lstat } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { project } from './runtime.mjs';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const stamp = '<!doctype html>\n<!-- LiveX motion review 1 -->';
const frameName = (i, j) => 'p' + String(i).padStart(2, '0') + '-' + j + '.webp';
async function directory(path) {
  const dest = await realpath(path);
  const delta = relative(await realpath(project), dest);
  assert(isAbsolute(delta) || /^\.\.(?:[\\/]|$)/.test(delta), 'Use a folder outside the project');
  return dest;
}

export async function recordMotion(page, dir) {
  const dest = await directory(dir);
  const folder = join(dest, 'motion-frames');
  // A second capture must not silently mix new images with a previous run.
  for (const key of ['motion-frames', 'motion-frames.json', 'motion.html', 'fitting-motion.json']) {
    assert(!existsSync(join(dest, key)), 'Use a fresh motion evidence folder');
  }
  await mkdir(folder);
  const steps = [];
  await page.exposeFunction('recordFit', async ({ frame, old, current, mask, images }) => {
    assert.equal(frame, steps.length);
    assert(frame < 65 && typeof mask === 'boolean');
    const ready = !!current;
    assert.equal(images.length, ready ? 9 : 1);
    for (const sample of [old, current])
      if (ready) {
        assert.equal(sample.length, 3);
        assert(sample.every((v) => typeof v === 'boolean'));
      }
    const names = await Promise.all(
      images.map(async (data, k) => {
        const name = frameName(frame, k);
        const prefix = 'data:image/webp;base64,';
        assert(data.startsWith(prefix));
        const bytes = Buffer.from(data.slice(prefix.length), 'base64');
        assert.equal(bytes.subarray(8, 12).toString(), 'WEBP');
        assert(bytes.length > 1000 && bytes.length < 2000000);
        await writeFile(join(folder, name), bytes, { flag: 'wx' });
        return { name, sha256: hash(bytes), bytes: bytes.length };
      })
    );
    steps.push({ frame, ready, old, current, mask, names });
  });
  return async function finish(test, reference) {
    assert.equal(hash(reference), test.reference);
    const annotations = JSON.parse(reference);
    assert.equal(annotations.length, steps.length);
    // Crop both views identically. The focus follows the clip's reference
    // shoulder line and cannot depend on a garment's successful render.
    const shoulder = annotations.map((points) => ((points[11][1] + points[12][1]) * (test.width / 720)) / 2);
    for (const [i, step] of steps.entries()) {
      const middle = shoulder[i];
      const center = ((shoulder[i - 1] ?? middle) + 2 * middle + (shoulder[i + 1] ?? middle)) / 4;
      step.top = Math.max(0, Math.min(test.height - 345, Math.round(center) - 123));
    }
    assert.equal(test.frames, 65);
    assert.equal(test.model, 'full');
    assert.equal(steps.length, 65);
    assert.equal(steps.filter((x) => x.ready).length, test.ready);
    assert(test.ready >= 56);
    assert(test.previous && test.current);
    for (const [i, key] of ['jersey', 'coat', 'shoes'].entries()) {
      assert.equal(steps.filter((x) => x.old?.[i]).length, test.previous[key]);
      assert.equal(steps.filter((x) => x.current?.[i]).length, test.current[key]);
    }
    for (const x of test.state) {
      assert.deepEqual(steps[x.i].current, x.draws);
      assert.equal(steps[x.i].mask, x.mask);
    }
    const files = steps.flatMap((x) => x.names);
    assert.equal((await readdir(folder)).length, files.length);
    const result = {
      sourceHash: test.clip,
      reference: test.reference,
      width: test.width,
      height: test.height,
      browser: page.context().browser().version(),
      rate: 5,
      frames: test.frames,
      model: test.model,
      ready: test.ready,
      tracked: test.tracked,
      recordings: files.length,
      bytes: files.reduce((n, x) => n + x.bytes, 0),
      version: { previous: test.previous, current: test.current },
      steps,
      revision: 'R13',
      priorRevision: test.priorRevision,
      method:
        'Pinned TensorFlow.js Models pose_squats.mp4. After scoring each frame capture raw, prior, R13 and R13 without edge lining and hand shadows. 432x768 WebP 0.98 for local visual review only. No interpolation. Never use the previews for pixel counts.',
    };
    await writeFile(join(dest, 'motion-frames.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    await buildReplay(dest);
  };
}

export async function buildReplay(path, verify = false) {
  const root = await directory(path);
  const loadFile = (f) => readFile(join(root, f));
  const checked = async (name) => {
    const s = await lstat(join(root, name));
    assert(!s.isSymbolicLink() && s.isFile());
  };
  await checked('motion-frames.json');
  await checked('fitting-motion.json');
  assert(!(await lstat(join(root, 'motion-frames'))).isSymbolicLink());

  const info = JSON.parse(await loadFile('motion-frames.json'));
  assert.equal(info.sourceHash, 'ea9151e447b301985d5d65666551ef863b369a2e0f3a71ddd58abef2e722f96a');
  assert.equal(info.reference, 'd951f67aa0bcc69cec683161ed407238a9fc5837d6d7d037a1d4f762a05a39b2');
  assert.equal(info.frames, 65);
  assert.equal(info.steps.length, 65);
  assert.equal(info.width, 432);
  assert.equal(info.height, 768);
  assert.equal(info.model, 'full');
  assert.equal(info.rate, 5);
  assert.equal(info.recordings, 65 + 8 * info.ready);
  for (const [i, x] of info.steps.entries()) {
    assert.equal(x.frame, i);
    assert(Number.isInteger(x.top) && x.top >= 0 && x.top + 345 <= info.height);
    assert.equal(x.names.length, x.ready ? 9 : 1);
    assert.equal(typeof x.mask, 'boolean');
    assert.equal(typeof x.ready, 'boolean');
    for (const a of [x.old, x.current]) {
      if (!x.ready) assert.equal(a, null);
      else assert(Array.isArray(a) && a.length === 3 && a.every((v) => typeof v === 'boolean'));
    }
    for (const [j, file] of x.names.entries()) {
      assert.equal(file.name, 'p' + String(i).padStart(2, '0') + '-' + j + '.webp');
      const rel = join('motion-frames', file.name);
      assert(!(await lstat(join(root, rel))).isSymbolicLink());
      const bytes = await loadFile(rel);
      assert.equal(hash(bytes), file.sha256);
      assert.equal(bytes.length, file.bytes);
    }
  }
  const data = JSON.stringify({
    rate: info.rate,
    ready: info.ready,
    steps: info.steps.map(({ names, ...rest }) => rest),
  });
  assert(!/[<>]/.test(data));
  const template = await readFile(new URL('./motion-view.tpl', import.meta.url), 'utf8');
  assert.equal(template.split('@@DATA@@').length, 2);
  assert.equal(template.split('@@NAV@@').length, 2);
  const links = [
    ['quality.html', '#wear', '试穿指标'],
    ['station.html', '', '车站语音'],
    ['index.html', '', '验收首页'],
  ]
    .filter(([file]) => existsSync(join(root, file)))
    .map(([file, anchor, label]) => '<a href="./' + file + anchor + '">' + label + '</a>')
    .join('');
  const proof = JSON.parse(await loadFile('fitting-motion.json'));
  const latest = info.revision === 'R13';
  if (latest) {
    assert.equal(proof.revision, info.revision);
    assert.equal(info.priorRevision, proof.priorRevision);
    assert(['v2.5 R12 SHA-256 verified', 'v2.4 SHA-256 verified'].includes(proof.priorRevision));
  } else {
    assert.equal(info.revision, undefined);
    assert.equal(proof.revision, undefined);
  }
  const html = template
    .replaceAll('@@BASE@@', latest && info.priorRevision.startsWith('v2.5 R12') ? 'R12' : '2.4')
    .replaceAll('@@CURRENT@@', latest ? 'R13' : '2.5')
    .replace('@@COMPOSITE@@', latest ? '窄边补齐和手臂投影' : '窄边补齐')
    .replace('@@DATA@@', data).replace('@@NAV@@', links).replace('<!doctype html>', stamp);
  assert.equal(proof.clip, info.sourceHash);
  assert.equal(proof.reference, info.reference);
  assert.equal(proof.model, info.model);
  assert.equal(proof.frames, info.steps.length);
  assert.equal(proof.height, info.height);
  assert.equal(proof.width, info.width);
  assert.equal(proof.ready, info.ready);
  assert.deepEqual(info.version, { current: proof.current, previous: proof.previous });
  assert.deepEqual(
    info.steps.filter((x) => x.ready).map((x) => x.frame),
    proof.state.map((x) => x.i)
  );
  for (const x of proof.state) {
    assert.deepEqual(info.steps[x.i].current, x.draws);
    assert.equal(info.steps[x.i].mask, x.mask);
  }
  const output = join(root, 'motion.html');
  if (verify) {
    await checked('motion.html');
    assert.equal((await loadFile('motion.html')).toString('utf8'), html);
  } else {
    if (existsSync(output)) {
      await checked('motion.html');
      assert(
        (await loadFile('motion.html')).toString('utf8').startsWith(stamp),
        'Unrelated file at motion.html'
      );
    }
    await writeFile(output, html, 'utf8');
  }
  return info;
}
