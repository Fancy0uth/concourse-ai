// Local, fixed video fixture. This module is bundled only in the probe. The
// reference is a separate pose estimator, not anatomical ground truth.
import { jerseyLayer } from '../src/components/three/Jersey';
import { coatLayer } from '../src/components/three/Outerwear';
import { footLayer } from '../src/components/three/Runner';
import { createOcclusion } from '../src/lib/occlusion';
import { ambientMeter, silhouetteScale } from '../src/lib/sceneFit';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { LayerMask } from '../src/lib/visionClient';

const width = 432,
  height = 768,
  scale = 0.6;
function context(w = width, h = height) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d', { willReadFrequently: true })!;
}
type View = CanvasRenderingContext2D;
type Sample = {
  poseModel: string;
  poseDevice?: string;
  layerDevice?: string;
  mask?: LayerMask;
  points: NormalizedLandmark[][];
};
function percentile(v: number[], p = 0.5) {
  if (!v.length) return null;
  return +[...v].sort((a, b) => a - b)[Math.max(0, Math.ceil(v.length * p) - 1)].toFixed(2);
}

async function decode(encoded: string, n: number) {
  const video = document.createElement('video');
  video.muted = true;
  const clip: View[] = [];
  await new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(Error('Local MP4 decoding unavailable'));
    video.src = 'data:video/mp4;base64,' + encoded;
  });
  if (video.videoWidth !== 720 || video.videoHeight !== 1280 || Math.abs(video.duration - n / 5) > 0.01)
    throw Error('Unexpected fixture');
  for (let i = 0; i < n; i++) {
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(Error('Seek failed'));
      video.currentTime = (i + 0.4) / 5;
    });
    const g = context();
    g.drawImage(video, 0, 0, width, height);
    clip.push(g);
  }
  video.removeAttribute('src');
  video.load();
  return clip;
}

async function track(clip: View[], file: string, cpuOnly: boolean) {
  const worker = new Worker(file, { type: 'module' });
  function send(args: object, transfers: Transferable[] = []) {
    return new Promise<Sample>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Motion worker timeout')), 25000);
      worker.onerror = () => reject(Error('Worker failed'));
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.error) reject(Error('No pose data'));
        else resolve(data.result);
      };
      worker.postMessage(args, transfers);
    });
  }
  const poses: Sample[] = [],
    times: number[] = [],
    spacing: number[] = [];
  let last = 0, startupMs = 0, firstMaskMs: number | undefined;
  const boot = performance.now();
  try {
    await send({ id: 1, kind: 'pose', path: '/api/media/assets', cpuOnly });
    startupMs = Math.round(performance.now() - boot);
    for (const ctx of clip) {
      const delay = last + 200 - performance.now();
      if (delay > 0) await new Promise((done) => setTimeout(done, delay));
      const frame = await createImageBitmap(ctx.canvas);
      const now = performance.now();
      if (last) spacing.push(now - last);
      last = now;
      const result = await send({ id: poses.length + 2, frame, now }, [frame]);
      if (result.mask) firstMaskMs ??= Math.round(performance.now() - boot);
      poses.push(result);
      times.push(performance.now() - now);
    }
  } finally {
    worker.terminate();
  }
  return {
    poses,
    startupMs,
    firstMaskMs,
    analysisMsP50: percentile(times),
    analysisMsP95: percentile(times, 0.95),
    analysisMsMax: percentile(times, 1),
    frameGapMsP95: percentile(spacing, 0.95),
  };
}

function base(view: View) {
  const c = context();
  c.save();
  c.translate(width, 0);
  c.scale(-1, 1);
  c.drawImage(view.canvas, 0, 0);
  c.restore();
  return c;
}
const pixels = (g: View) => g.getImageData(0, 0, width, height).data;
const changed = (source: Uint8ClampedArray, p: Uint8ClampedArray, i: number) =>
  Math.abs(source[i] - p[i]) + Math.abs(source[i + 1] - p[i + 1]) + Math.abs(source[i + 2] - p[i + 2]) > 36;

// On the squat clip the feet stay planted. Track each rendered footprint
// above the existing RGB difference threshold, independent of model joints.
// The reference heel/toe midpoint bisects the two shoe regions. Keep the
// raw motion and the residual after subtracting reference motion separate.
function shoeTrace() {
  type Mark = { i: number; cx: number; cy: number; x: number; y: number; area: number };
  const previous: (Mark | undefined)[] = [];
  const shift: number[] = [], residual: number[] = [], areaChange: number[] = [];
  function sample(i: number, target: number[][], input: Uint8ClampedArray, layer: Uint8ClampedArray) {
    const marks = [0, 1].map(side => {
      const heel = target[29 + side], toe = target[31 + side];
      return {
        i, cx: width - (heel[0] + toe[0]) * scale / 2, cy: (heel[1] + toe[1]) * scale / 2,
        x: 0, y: 0, area: 0,
      };
    });
    const left = Math.max(0, Math.floor(Math.min(...marks.map(m => m.cx)) - 60));
    const right = Math.min(width, Math.ceil(Math.max(...marks.map(m => m.cx)) + 60));
    const top = Math.max(0, Math.floor(Math.min(...marks.map(m => m.cy)) - 50));
    const bottom = Math.min(height, Math.ceil(Math.max(...marks.map(m => m.cy)) + 50));
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        if (!changed(input, layer, 4 * (y * width + x))) continue;
        const a = (x - marks[0].cx) ** 2 + (y - marks[0].cy) ** 2;
        const b = (x - marks[1].cx) ** 2 + (y - marks[1].cy) ** 2;
        const m = a < b ? marks[0] : marks[1];
        m.area++;
        m.x += x;
        m.y += y;
      }
    for (const [side, m] of marks.entries()) {
      if (!m.area) continue;
      m.x /= m.area;
      m.y /= m.area;
      const last = previous[side];
      if (last && last.i === i - 1) {
        const dx = m.x - last.x, dy = m.y - last.y;
        shift.push(Math.hypot(dx, dy));
        residual.push(Math.hypot(dx - (m.cx - last.cx), dy - (m.cy - last.cy)));
        areaChange.push(100 * Math.abs(1 - m.area / last.area));
      }
      previous[side] = m;
    }
  }
  return { sample, summary: () => ({
    pairs: shift.length, stepMedianPx: percentile(shift), stepP95Px: percentile(shift, .95),
    residualP95Px: percentile(residual, .95), areaChangeP95Percent: percentile(areaChange, .95),
  }) };
}

function sheet(name: string, paired: boolean) {
  const g = context(4 * 276, 3 * 342);
  g.canvas.id = name;
  g.fillStyle = '#101923';
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
  g.font = '16px system-ui';
  g.fillStyle = '#eff7ff';
  document.body.append(g.canvas);
  return (i: number, views: View[]) => {
    const k = [5, 10, 22, 37].indexOf(i);
    if (k < 0) return;
    for (const [j, view] of views.entries()) {
      const x = k * 276,
        y = j * 342;
      g.drawImage(view.canvas, 73, 85, 290, 331, x + 4, y + 4, 268, 306);
      g.fillText(
        ['原始测试帧', paired ? 'R12' : '2.4', 'R13'][j] + '   /   ' + String(i + 1).padStart(2, '0'),
        x + 10,
        y + 332
      );
    }
  };
}
type Snapshot = {
  frame: number;
  old: boolean[] | null;
  current: boolean[] | null;
  mask: boolean;
  images: string[];
};
type Receiver = (value: Snapshot) => Promise<void>;

// Separate from the live path. Reuse every decoded frame and every pose,
// waiting for the real segmentation result from that exact frame, then
// repeat with no mask at all. Never pass masks from this probe to the app.
async function sameFrameMasks(file: string, clip: View[], poses: Sample[], cpuOnly: boolean) {
  const worker = new Worker(file, { type: 'module' });
  const masks: LayerMask[] = [];
  async function request(id: number, frame?: ImageBitmap) {
    return new Promise<LayerMask | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Layer timeout')), 25000);
      worker.onerror = () => { clearTimeout(timer); reject(Error('Layer worker failed')); };
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (!data.ready || data.error || data.id !== id || (frame && !data.mask))
          reject(Error('Missing foreground classes'));
        else resolve(data.mask);
      };
      worker.postMessage({ id, layersOnly: true, now: id * 200, frame, accelerate: !cpuOnly,
        path: frame ? undefined : '/api/media/assets' }, frame ? [frame] : []);
    });
  }
  try {
    await request(1);
    for (const [i, view] of clip.entries()) {
      if (poses[i].points.length !== 1) throw Error('Need a solo frame to compare segmentation');
      const mask = await request(i + 2, await createImageBitmap(view.canvas));
      if (!mask || mask.width * mask.height !== mask.pixels.length) throw Error('Invalid segmentation');
      masks.push(mask);
    }
    return masks;
  } finally {
    worker.terminate();
  }
}

export async function maskPair(file: string, encoded: string, ref: number[][][], cpuOnly = false) {
  const clip = await decode(encoded, ref.length);
  try {
    const { poses } = await track(clip, file, cpuOnly);
    const masks = await sameFrameMasks(file, clip, poses, cpuOnly);
    const exact = poses.map((item, i) => ({ ...item, mask: masks[i] }));
    const none = poses.map(item => ({ ...item, mask: undefined }));
    const withMasks = await drawClip(clip, exact, ref, undefined, true);
    const withoutMasks = await drawClip(clip, none, ref, undefined, true);
    return { withMasks, withoutMasks };
  } finally {
    for (const frame of clip) frame.canvas.width = 1;
  }
}

export async function motion(file: string, encoded: string, ref: number[][][], receive?: Receiver, cpuOnly = false) {
  const clip = await decode(encoded, ref.length);
  try {
    const { poses, ...timing } = await track(clip, file, cpuOnly);
    return { ...(await drawClip(clip, poses, ref, receive)), ...timing };
  } finally {
    for (const frame of clip) frame.canvas.width = 1;
  }
}

async function drawClip(clip: View[], poses: Sample[], ref: number[][][], receive?: Receiver, split = false) {
  // Only this pinned test video may be replayed. Capture is opt-in and happens
  // after all pixel counts. Keep the unsmoothed source for every warm-up frame.
  const record = receive
    ? (
        frame: number,
        mask: boolean,
        views: View[],
        old: boolean[] | null = null,
        current: boolean[] | null = null
      ) =>
        receive({
          frame,
          old,
          current,
          mask,
          images: views.map((v) => v.canvas.toDataURL('image/webp', 0.98)),
        })
    : undefined;
  const prior = (window as any).previousFitting;

  const newTop = jerseyLayer(),
    newCoat = coatLayer(),
    // Duplicate filters ensure both R13 passes see exactly one render per pose.
    plainTop = jerseyLayer(),
    plainCoat = coatLayer(),
    newShoes = footLayer();
  const oldTop = prior?.jersey?.(),
    oldOcc = prior?.occlusion?.(),
    oldCoat = prior?.coat(),
    oldShoes = prior?.shoes();
  const jerseySheet = split ? undefined : sheet('move-jersey', !!oldTop),
    coatSheet = split ? undefined : sheet('move-coat', !!oldTop);
  const occ = createOcclusion(),
    meter = ambientMeter();
  const kit = { category: 'Apparel', family: 'PUFFER', tint: '#1a509b', sku: 'MOVING' } as any;
  const trainer = { category: 'Running', tint: '#194b90', sku: 'MOVING-2' } as any;
  const errors: number[] = [],
    sizes: number[] = [],
    hidden: number[] = [];
  let ratio = 1,
    solo = 0,
    tracked = 0,
    masks = 0,
    ready = 0;
  const newTrace = shoeTrace(), oldTrace = shoeTrace();
  const stats = () => ({
    jersey: 0,
    coat: 0,
    shoes: 0,
    shirtPixels: 0,
    shirtHidden: 0,
    coatHidden: 0,
    shirtBeyond: 0,
    coatBeyond: 0,
    shirtHead: 0,
    neckPixels: 0,
    jerseyNeck: 0,
    coatNeck: 0,
    armPixels: 0,
    armHidden: 0,
    headPixels: 0,
    headHidden: 0,
    feetPixels: 0,
    feetHidden: 0,
  });
  const previous = stats(),
    meshOnly = stats(),
    current = stats();
  const misses = () => ({ jersey: Array(6).fill(0), coat: Array(6).fill(0) });
  const residual = { previous: misses(), current: misses() };
  const state: any[] = [];
  let last;
  try {
    for (const [i, s] of poses.entries()) {
      const source = clip[i],
        target = ref[i];
      if (s.points.length !== 1) {
        if (s.mask) throw Error('Foreground survived missing person');
        solo = 0;
        last = undefined;
        ratio = 1;
        for (const layer of [newTop, newCoat, plainTop, plainCoat, newShoes, oldTop, oldCoat, oldShoes])
          layer?.reset();
        meter.reset();
        if (record) await record(i, false, [source]);
        continue;
      }
      tracked++;
      if (s.mask) masks++;
      const p = s.points[0];
      for (const id of [11, 12, 23, 24, 27, 28]) {
        errors.push(
          Math.hypot(p[id].x * width - target[id][0] * scale, p[id].y * height - target[id][1] * scale)
        );
      }
      if (++solo < 3) {
        if (record) await record(i, !!s.mask, [source]);
        continue;
      }
      ready++;
      const measure = silhouetteScale(p, s.mask);
      ratio = measure == null ? 1 : 0.56 * ratio + 0.44 * measure;
      const env = {
        width: ratio,
        light: meter.read(source.canvas),
        frame: { source: source.canvas, mask: s.mask },
      };
      const raw = base(source),
        input = pixels(raw);
      const views = () => [base(source), base(source), base(source)];
      const before = views(),
        after = views();
      const [top, jacket, shoes] = after;
      const active = [
        newTop.draw(top, p, kit, 'M', '07', env),
        newCoat.draw(jacket, p, kit, 'M', undefined, env),
        newShoes.draw(shoes, p, trainer, '42', undefined, env),
      ];
      if (active[0]) occ.restore(top, source.canvas, s.mask, p, 'jersey');
      if (active[1]) occ.restore(jacket, source.canvas, s.mask, p, 'coat');
      const plain = [base(source), base(source), shoes];
      const light = { width: ratio, light: env.light };
      const plainActive = [
        plainTop.draw(plain[0], p, kit, 'M', '07', light),
        plainCoat.draw(plain[1], p, kit, 'M', undefined, light),
        active[2],
      ];
      if (plainActive[0]) occ.restore(plain[0], source.canvas, s.mask, p, 'jersey');
      if (plainActive[1]) occ.restore(plain[1], source.canvas, s.mask, p, 'coat');
      const beforeActive = [];
      if (oldTop) {
        beforeActive.push(
          oldTop.draw(before[0], p, kit, 'M', '07', env),
          oldCoat.draw(before[1], p, kit, 'M', undefined, env),
          oldShoes.draw(before[2], p, trainer, '42', undefined, env)
        );
        if (beforeActive[0]) oldOcc.restore(before[0], source.canvas, s.mask, p, 'jersey');
        if (beforeActive[1]) oldOcc.restore(before[1], source.canvas, s.mask, p, 'coat');
      } else if (prior) {
        last = prior.place(p, width, height, last);
        if (last) prior.uniform(before[0], last, kit.tint, 'M', '07');
        beforeActive.push(
          !!last,
          prior.coat && oldCoat.draw(before[1], p, kit, 'M'),
          oldShoes.draw(before[2], p, trainer, '42')
        );
      }
      if (prior) {
        jerseySheet?.(i, [raw, before[0], top]);
        coatSheet?.(i, [raw, before[1], jacket]);
      }
      const distance = (x: number, y: number, id: number) =>
        Math.hypot(x - (width - target[id][0] * scale), y - target[id][1] * scale);
      const yStart = Math.floor(Math.min(target[11][1], target[12][1]) * scale - 55);
      const yEnd = Math.round(Math.max(target[23][1], target[24][1]) * scale - 7);
      const ankle = Math.floor(Math.min(target[27][1], target[28][1]) * scale);
      const forearm = (x: number, y: number, id: number) => {
        const [ax, ay] = target[id],
          [bx, by] = target[id + 2];
        const dx = bx - ax,
          dy = by - ay;
        const along = Math.min(1, Math.max(0.18, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(x - ax - along * dx, y - ay - along * dy) < 17;
      };
      function score(report: typeof previous, layers: View[], valid: boolean[]) {
        report.jersey += +!!valid[0];
        report.coat += +!!valid[1];
        report.shoes += +!!valid[2];
        const [shirt, coat, foot] = layers.map(pixels);
        if (oldTop && beforeActive[2] && active[2] && report !== meshOnly)
          (report === current ? newTrace : oldTrace).sample(i, target, input, foot);
        let changedTop = 0,
          covered = 0,
          total = 0;
        for (let y = Math.max(yStart - 80, 0); y <= ankle + 49; y++) {
          for (let x = 45; x < width - 45; x++) {
            const k = (y * width + x) * 4;
            const a = input[k],
              b = input[k + 1],
              c = input[k + 2];
            if (y < yEnd && changed(input, shirt, k)) changedTop++;
            // The bright pink jersey is the only colour key in the upper
            // torso of this fixed clip. No production colour classifier.
            if (y >= yStart && y < yEnd && a > 110 && a - b > 86 && a - c > 39 && c > b + 10) {
              total++;
              report.shirtPixels++;
              if (split && s.mask && report !== meshOnly) {
                const mx = Math.floor((width - x - .5) * s.mask.width / width);
                const my = Math.floor((y + .5) * s.mask.height / height);
                const label = s.mask.pixels[my * s.mask.width + mx];
                const bins = report === previous ? residual.previous : residual.current;
                if (!changed(input, shirt, k)) bins.jersey[label]++;
                if (!changed(input, coat, k)) bins.coat[label]++;
              }
              // Fixed upper band from the fixture annotation, independent
              // of the detected pose and of the two garment meshes.
              const shoulderRow = (target[11][1] + target[12][1]) * 0.5;
              const hipRow = (target[23][1] + target[24][1]) * 0.5;
              if (y < (shoulderRow + 0.08 * (hipRow - shoulderRow)) * scale) {
                report.neckPixels++;
                if (!changed(input, shirt, k)) report.jerseyNeck++;
                if (!changed(input, coat, k)) report.coatNeck++;
              }
              if (changed(input, coat, k)) report.coatHidden++;
              if (changed(input, shirt, k)) {
                covered++;
                report.shirtHidden++;
              }
            }
            // A rough count of covered light grey background on this clip.
            // Include both passes, so more coverage cannot hide extra spill.
            if (y < yEnd && a > 104 && a < 232 && Math.abs(a - b) < 11 && Math.abs(a - c) < 15) {
              if (changed(input, shirt, k)) report.shirtBeyond++;
              if (changed(input, coat, k)) report.coatBeyond++;
            }
            // Only count unambiguous skin-coloured samples in narrow
            // reference forearm strips. This test does not label camera users.
            if (
              y >= yStart &&
              y < yEnd &&
              a > b + 12 &&
              a - b < 68 &&
              b > 87 &&
              b >= c - 3 &&
              (forearm((width - x) / scale, y / scale, 13) || forearm((width - x) / scale, y / scale, 14))
            ) {
              report.armPixels++;
              if (changed(input, shirt, k)) report.armHidden++;
            }
            if (y < yEnd && distance(x, y, 0) < 13) {
              report.headPixels++;
              if (changed(input, shirt, k)) report.shirtHead++;
              if (changed(input, coat, k)) report.headHidden++;
            }
            if (
              y > ankle &&
              a >= 186 &&
              b >= 186 &&
              c >= 186 &&
              Math.max(a, b, c) - Math.min(a, b, c) < 36 &&
              [29, 30, 31, 32].some((id) => distance(x, y, id) < 16)
            ) {
              report.feetPixels++;
              if (changed(input, foot, k)) report.feetHidden++;
            }
          }
        }
        if (report === current) {
          sizes.push(changedTop);
          hidden.push(total ? covered / total : 0);
        }
      }
      const previousTotals = { ...previous }, currentTotals = { ...current };
      if (prior) score(previous, before, beforeActive);
      score(meshOnly, plain, plainActive);
      score(current, after, active);
      const counts = (end: typeof previous, start: typeof previous) => Object.fromEntries(
        Object.keys(end).map(key => [key, end[key as keyof typeof end] - start[key as keyof typeof end]])
      );
      state.push({
        i,
        paired: oldTop ? { previous: counts(previous, previousTotals), current: counts(current, currentTotals) } : undefined,
        mask: !!s.mask,
        draws: active,
        shirt: percentile(hidden.slice(-1)),
        area: sizes.at(-1),
      });
      if (record)
        await record(i, !!s.mask, [raw, ...before, ...after, plain[0], plain[1]], beforeActive, active);
      for (const v of [raw, ...before, ...after, plain[0], plain[1]]) v.canvas.width = 1;
    }
  } finally {
    for (const layer of [newTop, newCoat, plainTop, plainCoat, newShoes, oldTop, oldCoat, oldShoes, occ, oldOcc])
      layer?.close();
  }
  return {
    frames: clip.length,
    model: poses[0].poseModel,
    poseDevices: [...new Set(poses.flatMap(p => p.poseDevice || []))],
    layerDevices: [...new Set(poses.flatMap(p => p.layerDevice || []))],
    tracked,
    masks,
    ready,
    width,
    height,
    pointDrift: { median: percentile(errors), p95: percentile(errors, 0.95) },
    residualByMaskLabel: split && masks ? residual : undefined,
    plantedShoes: oldTop ? { previous: oldTrace.summary(), current: newTrace.summary() } : undefined,
    previous: prior ? previous : undefined,
    current,
    meshOnly,
    state,
  };
}
