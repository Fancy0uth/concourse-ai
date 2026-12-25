import type { NormalizedLandmark as Point } from '@mediapipe/tasks-vision';
import type { LayerMask } from './visionClient';

import { foregroundArms, torsoPanel, visiblePart } from './occlusion';

export type ClothFrame = {
  source: HTMLCanvasElement;
  mask?: LayerMask;
  pose: Point[];
  cut?: 'jersey' | 'coat';
};
type RGB = [number, number, number];
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
function tone(rows: RGB[]): RGB {
  return [median(rows.map((c) => c[0])), median(rows.map((c) => c[1])), median(rows.map((c) => c[2]))];
}
const light = (p: RGB) => (p[0] + p[1] * 2 + p[2]) / 4;
const chroma = (p: RGB) => Math.max(...p) - Math.min(...p);
function distance(data: Uint8ClampedArray, k: number, reference: RGB) {
  const brightness = data[k] + 2 * data[k + 1] + data[k + 2],
    average = light(reference);
  const gain = Math.max(0.6, Math.min(1.38, (4 * average + 128) / (brightness + 128)));
  const x = gain * data[k] - reference[0],
    y = gain * data[k + 1] - reference[1],
    z = gain * data[k + 2] - reference[2];
  return Math.max(x, y, z) - Math.min(x, y, z) + 0.14 * Math.abs(brightness / 4 - average);
}

// A lit fold can gain a nearly white reflection while the rest of a shirt
// is in shadow. Compare the direction of the colour difference as well as
// its magnitude. Achromatic, weak and dissimilar edges keep the strict test.
function fabricDistance(data: Uint8ClampedArray, k: number, reference: RGB, segmented: boolean, width: number) {
  const strict = distance(data, k, reference);
  const saturation = chroma(reference);
  if (strict < 40 || saturation < 105) return strict;
  const r = data[k], g = data[k + 1], b = data[k + 2];
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread < Math.max(segmented ? 64 : 95, saturation * 0.48)) return strict;
  if (!segmented && spread < 135) {
    // An isolated highlight at an arm or the wall is not a seam. Require
    // several adjacent samples of the original, stronger fabric colour.
    const stride = width * 4;
    if (k < stride || k >= data.length - stride || k % stride < 4 || k % stride >= stride - 4) return strict;
    let same = 0;
    for (const step of [-stride, stride, -4, 4]) {
      const j = k + step;
      if (distance(data, j, reference) < 65) {
        same++;
        continue;
      }
      // Consecutive pixels in the same highlight may all be pale. Count
      // a saturated neighbour when its channel ratios still match.
      const dr = data[j], dg = data[j + 1], db = data[j + 2];
      const range = Math.max(dr, dg, db) - Math.min(dr, dg, db);
      if (range < 101 || Math.abs((dr + 2 * dg + db) / 4 - light(reference)) > 52) continue;
      const rr = dr / range - reference[0] / saturation;
      const gg = dg / range - reference[1] / saturation;
      const bb = db / range - reference[2] / saturation;
      if (Math.max(rr, gg, bb) - Math.min(rr, gg, bb) < 0.124) same++;
    }
    if (same < 2) return strict;
  }
  const u = (2 * r - g - b) / spread, v = (g - b) / spread;
  const x = (2 * reference[0] - reference[1] - reference[2]) / saturation;
  const y = (reference[1] - reference[2]) / saturation;
  const hue = Math.sqrt((x - u) ** 2 + 3 * (y - v) ** 2);
  const lightShift = Math.abs((r + 2 * g + b) / 4 - light(reference));
  const adjusted = hue * (segmented ? 86 : 109) + 0.28 * lightShift;
  return Math.min(strict, adjusted);
}

// A camera pixel on a fold or the shirt outline may contain both fabric
// and light reflected from the room. Only accept a diluted version of the
// same hue next to a strong match. Never propagate from a repaired pixel.
function mixedEdge(data: Uint8ClampedArray, k: number, reference: RGB, width: number) {
  const step = 4 * width;
  if (k < step || k >= data.length - step || k % step < 4 || k % step >= step - 4) return false;
  const saturation = chroma(reference);
  if (saturation < 112) return false;
  const r = data[k], g = data[k + 1], b = data[k + 2];
  const range = Math.max(r, g, b) - Math.min(r, g, b);
  if (range < Math.max(49, saturation * 0.235)) return false;
  const dr = r / range - reference[0] / saturation;
  const dg = g / range - reference[1] / saturation;
  const db = b / range - reference[2] / saturation;
  if (Math.max(dr, dg, db) - Math.min(dr, dg, db) > 0.192) return false;
  for (const d of [step, -step, 4, -4]) {
    const j = k + d;
    if (distance(data, j, reference) < 54 || fabricDistance(data, j, reference, false, width) < 54) return true;
    if (j < step || j >= data.length - step || j % step < 4 || j % step >= step - 4) continue;
    if (fabricDistance(data, j, reference, true, width) < 42 && distance(data, j + d, reference) < 54)
      return true;
  }
  return false;
}

// Soft contact under a crossing arm or hand. The pose supplies the depth
// order. This map contains only shadow opacity on opaque mesh interiors,
// never a camera pixel. Keep the outer silhouette completely unchanged.
function contact(
  cloth: ImageData,
  parts: ReturnType<typeof foregroundArms>,
  span: number,
  side: number
) {
  const { width: w, height: h, data } = cloth;
  if (!parts.length || !Number.isFinite(side)) return;
  const shadow = new ImageData(w, h);
  let lit = false;
  for (const { ax, ay, dx, dy, length2, radius, fromElbow } of parts) {
    if (fromElbow) continue;
    const ox = ax + span * (0.034 * side - 0.014), oy = ay + span * 0.064;
    const r = radius * 1.49;
    const left = Math.max(1, Math.floor(ox + Math.min(0, dx) - r));
    const right = Math.min(w - 2, Math.ceil(ox + Math.max(0, dx) + r));
    const top = Math.max(1, Math.floor(oy + Math.min(0, dy) - r));
    const bottom = Math.min(h - 2, Math.ceil(oy + Math.max(0, dy) + r));
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const k = (y * w + x) * 4 + 3;
        if (data[k] < 250 || data[k + 4] < 250 || data[k - 4] < 250 ||
            data[k - w * 4] < 250 || data[k + w * 4] < 250) continue;
        const u = x - ox, v = y - oy;
        const t = Math.max(0, Math.min(1, (u * dx + v * dy) / length2));
        const d = ((u - t * dx) ** 2 + (v - t * dy) ** 2) / (r * r);
        if (d >= 1) continue;
        shadow.data[k] = Math.max(shadow.data[k], 71 * (1 - d) ** 1.55);
        lit = true;
      }
  }
  return lit ? shadow : undefined;
}

// At the neckline and along a turning torso a few pixels of the existing
// shirt can remain outside the mesh. Fit a narrow underlayer, never stretch
// the printed front, change the projected hem, or paint over a sleeve.
// All colour samples are from this single camera frame and its lit mesh.
export function garmentLining() {
  const tile = document.createElement('canvas');
  const small = tile.getContext('2d', { willReadFrequently: true });
  function draw(ctx: CanvasRenderingContext2D, mesh: HTMLCanvasElement, frame: ClothFrame, side = 0) {
    if (!small) return;
    const { source, pose, mask } = frame;
    if (!source.width || !source.height || !mesh.width || !mesh.height) return;
    // Retain more detail along a portrait outline with the same total
    // pixel budget. Never resample the classification grid.
    const ratio = Math.min(1, 512 / Math.max(source.width, source.height), 384 / Math.sqrt(source.width * source.height));
    const w = mask?.width ?? Math.floor(source.width * ratio);
    const h = mask?.height ?? Math.floor(source.height * ratio);
    if (
      !Number.isInteger(w) ||
      !Number.isInteger(h) ||
      w < 32 ||
      h < 32 ||
      w * h > 384 * 384 ||
      (mask && mask.pixels.length !== w * h)
    )
      return;
    const panel = torsoPanel(pose, w, h);
    if (!panel) return;
    const { a, b, x0, y0, vx, vy, sx, sy, span, area } = panel;
    if (tile.width !== w || tile.height !== h) {
      tile.width = w;
      tile.height = h;
    }
    const arms = foregroundArms(pose, w, h, true);
    const nose = pose[0],
      mouth = pose[9];
    // Conservative protection for a visitor bending toward the camera.
    const face =
      nose?.visibility > 0.4 &&
      mouth?.visibility > 0.4 &&
      Number.isFinite(nose.x + nose.y + mouth.y) &&
      nose.y * h < y0 + 0.17 * vy;
    const fx = face ? nose.x * w : 0,
      fy = face ? nose.y * h : 0;
    const faceX = span * 0.27,
      faceY = face ? Math.max(span * 0.25, (mouth.y - nose.y) * h + span * 0.1) : 0;
    const get = (pixels: Uint8ClampedArray, k: number): RGB => [pixels[k], pixels[k + 1], pixels[k + 2]];
    try {
      small.drawImage(source, 0, 0, w, h);
      const raw = small.getImageData(0, 0, w, h).data;
      small.clearRect(0, 0, w, h);
      small.setTransform(-1, 0, 0, 1, w, 0);
      small.drawImage(mesh, 0, 0, w, h);
      small.resetTransform();
      const render = small.getImageData(0, 0, w, h);
      const cloth = render.data;
      const shadow = frame.cut
        ? contact(render, frame.cut === 'coat' ? foregroundArms(pose, w, h, false) : arms, span, side)
        : undefined;
      const under: RGB[] = [],
        over: RGB[] = [],
        clear: RGB[] = [],
        surface: RGB[] = [];
      for (const index of panel.chest) {
        if (mask && mask.pixels[index] !== 4) continue;
        if (cloth[4 * index + 3] < 220) continue;
        under.push(get(raw, 4 * index));
        over.push(get(cloth, 4 * index));
        if (!mask && !visiblePart(index % w, Math.floor(index / w), arms)) {
          clear.push(under[under.length - 1]);
          surface.push(over[over.length - 1]);
        }
      }
      const threshold = mask ? 65 : 53;
      const palette = (samples: RGB[], meshSamples: RGB[]) => {
        if (samples.length < 14) return;
        const camera = tone(samples);
        const luma = light(camera);
        // Leave a nearly neutral, patterned or uncertain shirt unchanged.
        if (chroma(camera) < (mask ? 32 : 97) || luma < 32) return;
        const stable = samples.filter(([r, g, b]) => {
          const x = r - camera[0],
            y = g - camera[1],
            z = b - camera[2];
          return Math.max(x, y, z) - Math.min(x, y, z) < threshold;
        }).length;
        if (stable >= samples.length * 0.58) return { camera, luma, rendered: tone(meshSamples) };
      };
      // If a crossing arm split the samples into two colours, retry only
      // on exposed torso points, still enforcing all confidence checks.
      const reference = palette(under, over) ?? palette(clear, surface);
      if (!reference) return shadow;
      const { camera, luma, rendered } = reference;
      if (!mask && !panel.distinct(k => fabricDistance(raw, k, camera, false, w) < threshold * 1.4))
        return shadow;
      const feather = small.createImageData(w, h),
        pixels = feather.data;
      const maxGap = Math.max(2, Math.min(13 * Math.max(1, Math.max(w, h) / 384), span * 0.157));
      const first = Math.max(0, Math.floor(Math.min(x0, x0 + vx) - span * 0.86));
      const last = Math.min(w - 1, Math.ceil(Math.max(x0, x0 + vx) + span * 0.86));
      const top = Math.max(0, Math.floor(Math.min(a.y, b.y) * h - 0.25 * vy));
      const bottom = Math.min(h - 1, Math.ceil(y0 + 0.95 * vy + Math.abs(sy)));
      const attached = (x: number, y: number) =>
        x >= 0 && x < w && y >= 0 && y < h && cloth[(y * w + x) * 4 + 3] > 220;
      let count = 0;
      for (let y = top; y <= bottom; y++)
        for (let x = first; x <= last; x++) {
          const index = y * w + x,
            k = index * 4;
          if (cloth[k + 3] > 210 || (mask && mask.pixels[index] !== 4)) continue;
          const u = Math.abs(((x - x0) * vy - (y - y0) * vx) / area);
          const v = ((y - y0) * sx - (x - x0) * sy) / area;
          // A side seam reaches farther down than the neck insert. Stay
          // clear of the centre panel and never extend beyond the hips.
          const stop = 0.87 + Math.max(0, Math.min(1, (u - 0.38) / 0.12)) * 0.08;
          if (v < -0.24 || v > stop || u > 0.83 || (u < 0.28 && v > 0.125)) continue;
          let delta = fabricDistance(raw, k, camera, !!mask, w);
          const luminance = (raw[k] + raw[k + 1] * 2 + raw[k + 2]) / 4;
          if (delta >= threshold * 1.45 || Math.abs(luma - luminance) > 74) {
            if (Math.abs(luma - luminance) > 97 || !mixedEdge(raw, k, camera, w)) continue;
            delta = threshold * 0.89;
          }
          if (visiblePart(x, y, arms)) continue;
          if (face && ((x - fx) / faceX) ** 2 + ((y - fy) / faceY) ** 2 <= 1) continue;
          // A deep crease may run further than the usual seam allowance.
          // Follow it only if neighbouring pixels match the same top.
          const connected = delta < threshold && y && y + 1 < h && x && x + 1 < w &&
            distance(raw, k - w * 4, camera) < threshold &&
            distance(raw, k + w * 4, camera) < threshold &&
            (distance(raw, k - 4, camera) < threshold || distance(raw, k + 4, camera) < threshold);
          const limit = connected && (v < 0.14 || u > 0.42) ? maxGap * 1.28 : maxGap;
          // Follow the nearest projected seam. Only extend from existing
          // opaque fabric, fading before the distance limit.
          let gap = 1;
          for (; gap <= Math.ceil(limit); gap++) {
            const t = Math.round(gap * 0.707);
            if (
              attached(x - gap, y) ||
              attached(x + gap, y) ||
              attached(x, y - gap) ||
              attached(x, y + gap) ||
              attached(x - t, y - t) ||
              attached(x + t, y - t) ||
              attached(x - t, y + t) ||
              attached(x + t, y + t)
            )
              break;
          }
          if (gap > limit) continue;
          const opacity = Math.max(
            0,
            Math.min(
              1,
              (limit - gap + 1) / 2,
              ((1.45 * threshold - delta) / threshold) * 1.55,
              (stop - v) * 9
            )
          );
          const shade = Math.min(1.12, Math.max(0.57, 0.9 + (luminance - luma) / Math.max(108, luma)));
          for (let j = 0; j < 3; j++) pixels[k + j] = rendered[j] * shade;
          pixels[k + 3] = 255 * opacity;
          count++;
        }
      if (!count) return shadow;
      small.putImageData(feather, 0, 0);
      ctx.save();
      try {
        // Bilinear upsampling mixes the lining into neighbouring hands,
        // hair and background. Keep smooth colour inside the mask, and clip
        // in display pixels so a fractional camera scale cannot reopen it.
        const width = ctx.canvas.width, height = ctx.canvas.height;
        if ((width > w || height > h) && typeof Path2D !== 'undefined') {
          const allowed = new Path2D();
          let strips = 0;
          const inside = mask
            ? (i: number) => mask.pixels[i] === 4
            : (i: number) => pixels[4 * i + 3] > 0;
          for (let y = top; y <= bottom; y++) {
            const start = Math.round(y * height / h), end = Math.round((y + 1) * height / h);
            for (let x = first; x <= last; x++) {
              if (!inside(y * w + x)) continue;
              const right = Math.round((w - x) * width / w);
              while (x < last && inside(y * w + x + 1)) x++;
              const left = Math.round((w - x - 1) * width / w);
              // Never queue an unbounded path for a fragmented mask.
              if (++strips > 2048) return shadow;
              allowed.rect(left, start, right - left, end - start);
            }
          }
          ctx.clip(allowed);
        }
        ctx.translate(ctx.canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(tile, 0, 0, ctx.canvas.width, ctx.canvas.height);
      } finally {
        ctx.restore();
      }
      return shadow;
    } finally {
      small.resetTransform();
      small.clearRect(0, 0, w, h);
    }
  }
  return {
    draw,
    shade(ctx: CanvasRenderingContext2D, shadow: ImageData) {
      if (!small || tile.width !== shadow.width || tile.height !== shadow.height) return;
      ctx.save();
      try {
        small.putImageData(shadow, 0, 0);
        ctx.translate(ctx.canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(tile, 0, 0, ctx.canvas.width, ctx.canvas.height);
      } finally {
        ctx.restore();
        small.clearRect(0, 0, tile.width, tile.height);
      }
    },
    close() {
      tile.width = tile.height = 1;
    },
  };
}
