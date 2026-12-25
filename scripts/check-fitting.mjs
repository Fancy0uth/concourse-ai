import { readMotion } from './motion-source.mjs';
import { recordMotion } from './motion-review.mjs';
import { priorFitting } from './fitting-reference.mjs';
import { fittingR12 } from './fitting-r12.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';
import { testServer, chrome, runtime } from './test-server.mjs';
import { project } from './runtime.mjs';

const dest = resolve(process.env.LIVEX_EVIDENCE || join(runtime, 'quality-probe'));
await mkdir(dest, { recursive: true });
const pose = await readFile(process.env.LIVEX_POSE_FIXTURE);
assert.equal(
  createHash('sha256').update(pose).digest('hex'),
  'c8a830ed683c0276d713dd5aeda28f415f10cd6291972084a40d0d8b934ed62b'
);
const assets = await readdir(join(project, 'dist/assets'));
const file = assets.find((x) => /^vision\.worker-[\w-]+\.js$/.test(x));
assert(file, 'Run npm run build before the camera probe');
const baseline = process.env.LIVEX_FIT_BASELINE;
const r12 = process.argv.includes('--r12');
const gpu = process.argv.includes('--gpu');
if (r12) assert(baseline && process.argv.includes('--motion'), 'R12 is a paired motion comparison');
const priorRevision = baseline ? (r12 ? 'v2.5 R12 SHA-256 verified' : 'v2.4 SHA-256 verified') : undefined;
const cpuOnly = process.argv.includes('--cpu-models');
if (cpuOnly) assert(process.argv.includes('--motion'), 'CPU control is for motion only');
const capture = process.argv.includes('--frames');
if (capture) assert(baseline && process.argv.includes('--motion'), 'Use --motion and LIVEX_FIT_BASELINE');
const result = await build({
  plugins: await (r12 ? fittingR12(baseline) : priorFitting(baseline)),
  root: project,
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false,
    target: 'es2022',
    minify: false,
    lib: {
      entry: join(project, 'scripts/fitting-probe.ts'),
      name: 'FittingProbe',
      formats: ['iife'],
    },
  },
});
const chunk = (Array.isArray(result) ? result[0] : result).output.find(
  (x) => x.type === 'chunk' && x.isEntry
);
const t = await testServer();
let browser;
try {
  await t.start();
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: gpu ? ['--enable-gpu', '--force-high-performance-gpu'] :
      ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1760, height: 900 } });
  const unexpected = [];
  const seen = new Set();
  let missing = false;
  await page.context().route('**/*', (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() !== 'GET' || url.origin !== t.base || url.search) {
      unexpected.push(url.origin);
      return route.abort();
    }
    seen.add(url.pathname);
    if (url.pathname === '/measure')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="UTF-8"><body style="margin:0"></body>',
      });
    if (
      ['/api/media/assets/layers.tflite', '/api/media/assets/pose_landmarker_full.task'].includes(
        url.pathname
      ) &&
      missing
    )
      return route.fulfill({ status: 204 });
    return route.continue();
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.warn('Browser:', m.text().slice(0, 145));
  });
  await page.goto(t.base + '/measure');
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  });
  console.log('Browser WebGL2', renderer);
  if (gpu) assert(renderer && !/swiftshader|llvmpipe|software|warp|basic render/i.test(renderer),
    'Hardware WebGL2 required');
  await page.addScriptTag({ content: chunk.code });
  if (process.argv.includes('--mask-pair')) {
    assert(r12 && !capture, 'Use --motion --r12 --mask-pair without --frames');
    const [clip, ref] = await readMotion();
    const results = await page.evaluate(
      ([worker, video, annotations, cpu]) => window.FittingProbe.maskPair(worker, video, annotations, cpu),
      ['/assets/' + file, clip.toString('base64'), JSON.parse(ref), cpuOnly]
    );
    assert.deepEqual(unexpected, []);
    assert.equal(results.withMasks.masks, 65);
    assert.equal(results.withoutMasks.masks, 0);
    for (const result of Object.values(results)) {
      assert.equal(result.ready, 63);
      assert.equal(result.model, 'full');
      for (const k of ['shirtPixels', 'neckPixels', 'armPixels', 'headPixels', 'feetPixels'])
        assert.equal(result.current[k], result.previous[k]);
      for (const k of ['jersey', 'coat', 'shoes'])
        assert.equal(result.current[k], result.ready);
      assert.equal(result.plantedShoes.current.pairs, 124);
      assert(result.current.shirtHead <= result.previous.shirtHead);
      assert(result.current.headHidden <= result.previous.headHidden);
      console.log('Frame masks', result.masks, result.previous, result.current, result.residualByMaskLabel);
    }
    const proof = {
      method: 'Offline segmentation sensitivity. Same pinned video and pose arrays, full masks vs none. Excludes inference time and mask reuse. Proxy differences only.',
      clip: createHash('sha256').update(clip).digest('hex'),
      reference: createHash('sha256').update(ref).digest('hex'),
      renderer, priorRevision, revision: 'R13', ...results,
    };
    await writeFile(join(dest, 'fitting-mask-pair.json'), JSON.stringify(proof, null, 2));
  } else if (process.argv.includes('--motion')) {
    const [clip, ref] = await readMotion();
    const digest = (b) => createHash('sha256').update(b).digest('hex');
    const finish = capture ? await recordMotion(page, dest) : undefined;
    const data = await page.evaluate(
      ([worker, video, annotations, record, cpu]) =>
        window.FittingProbe.motion(worker, video, annotations, record ? window.recordFit : undefined, cpu),
      ['/assets/' + file, clip.toString('base64'), JSON.parse(ref), capture, cpuOnly]
    );
    const { state, ...metrics } = data;
    console.log('Motion', JSON.stringify(metrics));
    if (baseline)
      for (const key of ['move-jersey', 'move-coat']) {
        await page.locator('#' + key).screenshot({ path: join(dest, key + '.png') });
      }
    const proof = {
      ...data,
      clip: digest(clip),
      reference: digest(ref),
      priorRevision, renderer, revision: 'R13',
      method:
        '65 frames at 5 Hz rescaled to 432x768, asynchronous worker, offline render from identical tracks. Reference model points and fixture colour regions are proxies.',
    };
    console.log('Motion compute', data.poseDevices, data.layerDevices, data.startupMs, data.firstMaskMs,
      data.analysisMsP50, data.analysisMsP95, data.analysisMsMax, data.masks);
    if (r12 && (gpu || cpuOnly)) {
      const expected = cpuOnly ? 'CPU' : 'GPU';
      assert.deepEqual(data.poseDevices, [expected]);
      assert.deepEqual(data.layerDevices, [expected]);
    }
    assert.equal(data.frames, 65);
    assert.equal(data.model, 'full');
    assert.deepEqual(unexpected, []);
    assert(data.tracked >= 61 && data.ready >= 56 && data.masks >= 6);
    assert(data.pointDrift.p95 < 35);
    const mesh = data.meshOnly,
      final = data.current;
    for (const k of ['shirtPixels', 'armPixels', 'headPixels', 'jersey', 'coat'])
      assert.equal(mesh[k], final[k]);
    assert(final.shirtHidden > mesh.shirtHidden && final.coatHidden > mesh.coatHidden);
    assert(final.shirtHead <= mesh.shirtHead && final.headHidden <= mesh.headHidden);
    assert(final.armHidden - mesh.armHidden < 0.001 * mesh.armPixels);
    for (const k of ['shirtBeyond', 'coatBeyond']) assert(final[k] < mesh[k] * 1.01, 'Unexpected spill ' + k);
    const { current, previous } = data;
    assert(
      current.jersey >= data.ready - 1 && current.coat >= data.ready - 1 && current.shoes >= data.ready - 1
    );
    assert(current.armPixels > 60000 && current.armHidden < 0.14 * current.armPixels);
    assert(
      current.headHidden < 0.01 * current.headPixels && current.shirtHidden > 0.89 * current.shirtPixels
    );
    if (previous && r12) {
      for (const key of ['shirtPixels', 'neckPixels', 'armPixels', 'headPixels', 'feetPixels'])
        assert.equal(current[key], previous[key], 'Matched input ' + key);
      for (const key of ['jersey', 'coat', 'shoes'])
        assert(current[key] >= previous[key], 'Lost render ' + key);
      assert.equal(state.length, data.ready);
      assert(state.every(item => item.paired));
      assert(current.armHidden <= previous.armHidden * 0.7, 'Forearm occlusion did not improve');
      assert(current.shirtHead <= previous.shirtHead && current.headHidden <= previous.headHidden);
      assert(current.shirtHidden > previous.shirtHidden, 'Jersey coverage did not improve');
      for (const key of ['shirtBeyond', 'coatBeyond'])
        assert(current[key] <= previous[key] * 1.01, 'Extra background coverage ' + key);
    } else if (previous) {
      assert(current.armHidden < previous.armHidden * 0.5 && current.shirtHidden > previous.shirtHidden);
      assert(current.feetHidden > previous.feetHidden * 0.95);
    }
    await writeFile(join(dest, 'fitting-motion.json'), JSON.stringify(proof, null, 2));
    if (finish) await finish(proof, ref);
  } else {
    const geometry = await page.evaluate(() => window.FittingProbe.geometry());
    console.log('Geometry', JSON.stringify(geometry));
    assert(geometry.responses.lining.alpha > 196 && geometry.responses.lining.nonClothingClasses === 5);
    assert.equal(geometry.responses.foreground.colours, 4);
    assert.equal(geometry.responses.fabric.length, 5);
    assert(geometry.responses.fabric.every(x => x.change > 12 && x.light > x.dark));
    const samples = [];
    for (const available of [true, false]) {
      missing = !available;
      for (const kind of ['pose', 'eyewear']) {
        const one = await page.evaluate(
          ([worker, kind, src, expected]) => window.FittingProbe.exercise(worker, kind, src, expected),
          [
            '/assets/' + file,
            kind,
            kind === 'pose' ? 'data:image/jpeg;base64,' + pose.toString('base64') : '/lx-guide-lan.webp',
            available,
          ]
        );
        if (kind === 'pose') assert.equal(one.poseModel, available ? 'full' : 'lite');
        assert(!one.env || Object.keys(one.env).every((k) => ['light', 'width'].includes(k)));
        console.log('Mask', JSON.stringify(one));
        samples.push(one);
      }
    }
    assert.deepEqual(unexpected, []);
    assert(seen.has('/api/media/assets/layers.tflite'));
    const images = ['clothes', 'glasses', 'top', 'shoes'];
    if (baseline) {
      assert(samples[0].baseline && samples[1].baseline);
      images.push('compare-top', 'compare-shoes');
    }
    for (const id of images) {
      await page.locator('#' + id).screenshot({ path: join(dest, 'fit-' + id + '.png') });
    }
    await writeFile(
      join(dest, 'fitting.json'),
      JSON.stringify(
        {
          samples,
          priorRevision, renderer,
          geometry,
          worker: file,
          network: 'local GET only',
          segments: 'MediaPipe multi-class and missing-model fallback',
          source:
            'pinned pose.jpg and local demo face; shifted and paired frames, empty scene, synthetic depth, sizes and joint motion',
        },
        null,
        2
      )
    );
    console.log(
      'Verified 3D composites, segmentation, occlusion, missing model, size, movement and low confidence'
    );
  }
} finally {
  await browser?.close();
  await t.close();
}
