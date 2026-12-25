import type { NormalizedLandmark as Landmark } from '@mediapipe/tasks-vision';
import type { LayerMask } from './visionClient';

export type Lighting = { gain: number; side: number };

// Read a few anonymous luminance values, never upload camera pixels or use
// the frame as a texture. Discard the downsampled bitmap after each reading.
export function ambientMeter() {
  const small = document.createElement('canvas');
  small.width = 16;
  small.height = 12;
  const ctx = small.getContext('2d', { willReadFrequently: true })!;
  let last: Lighting | undefined;
  return {
    reset() {
      last = undefined;
    },
    read(source: HTMLCanvasElement): Lighting | undefined {
      try {
        ctx.drawImage(source, 0, 0, 16, 12);
        const bytes = ctx.getImageData(0, 0, 16, 12).data;
        let left = 0,
          right = 0,
          n = 0;
        // Ignore the top and bottom bands. Letterboxing and the floor
        // should not determine the illumination of a shirt or shoe.
        for (let y = 2; y < 10; y++) {
          for (let x = 1; x < 15; x++) {
            const i = (y * 16 + x) * 4;
            if (bytes[i + 3] < 192) continue;
            const value = 0.2126 * bytes[i] + 0.7152 * bytes[i + 1] + 0.0722 * bytes[i + 2];
            if (x < 8) left += value;
            else right += value;
            n++;
          }
        }
        if (n < 96) return;
        const mean = (left + right) / n;
        const gain = Math.min(1.19, Math.max(0.61, 0.98 + (mean - 124) * 0.0034));
        // The camera is mirrored for try-on.
        const side = Math.min(1, Math.max(-1, (left - right) / (n * 44)));
        last = last
          ? { gain: last.gain * 0.67 + gain * 0.33, side: last.side * 0.67 + side * 0.33 }
          : { gain, side };
        return last;
      } finally {
        ctx.clearRect(0, 0, 16, 12);
      }
    },
  };
}

// Measure the visible garment, not a person's physical dimensions. Only
// coherent central clothing rows contribute. Bare arms, crossed hands,
// an open background, or an absent model leave the landmark fit intact.
export function silhouetteScale(pose: Landmark[], mask?: LayerMask) {
  if (!mask || !mask.width || !mask.height || mask.width * mask.height !== mask.pixels.length) return;
  const { width: w, height: h, pixels } = mask;
  const [a, b, c, d] = [pose[11], pose[12], pose[23], pose[24]];
  if (![a, b, c, d].every((p) => p && p.visibility > 0.65 && Number.isFinite(p.x + p.y))) return;
  const span = Math.abs(a.x - b.x) * w;
  if (span < 16 || span > 0.8 * w || Math.abs(a.y - b.y) * h > span * 0.34) return;
  const widths: number[] = [];
  for (let j = 0; j < 9; j++) {
    const fraction = 0.26 + j * 0.052;
    const x = Math.round(((a.x + b.x) * (1 - fraction) + (c.x + d.x) * fraction) * 0.5 * w);
    const y = Math.round(((a.y + b.y) * (1 - fraction) + (c.y + d.y) * fraction) * 0.5 * h);
    if (x < 1 || x >= w - 1 || y < 1 || y >= h - 1 || pixels[y * w + x] !== 4) continue;
    let left = x,
      right = x;
    while (left > 0 && pixels[y * w + left - 1] === 4) left--;
    while (right < w - 1 && pixels[y * w + right + 1] === 4) right++;
    if (!left || right === w - 1 || Math.abs((left + right) * 0.5 - x) > span * 0.18) continue;
    const ratio = (right - left + 1) / span;
    if (ratio > 0.61 && ratio < 1.46) widths.push(ratio);
  }
  if (widths.length < 5) return;
  widths.sort((a, b) => a - b);
  if (widths[widths.length - 2] - widths[1] > 0.27) return;
  const ratio = widths[Math.floor(widths.length / 2)];
  return Math.min(1.077, Math.max(0.942, 1 + (ratio - 0.97) * 0.26));
}

// Segmentation can run more slowly than pose estimation. Fade only the
// scalar correction during short gaps, never reuse a mask across frames.
export function clothingWidth() {
  const expiry = 300, fade = 180;
  let anchor: { at: number; x: number; y: number; span: number; width: number } | undefined;
  let latest = -1;
  function reset() {
    anchor = undefined;
    latest = -1;
    return 1;
  }
  function read(now: number, pose: Landmark[], mask?: LayerMask) {
    if (!Number.isFinite(now) || now < 0) return reset();
    const [a, b, c, d] = [pose[11], pose[12], pose[23], pose[24]];
    if (![a, b, c, d].every(
      (p) => p && p.visibility > 0.65 && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
    )) return reset();
    const span = a.x - b.x;
    const x = (a.x + b.x + c.x + d.x) / 4, y = (a.y + b.y + c.y + d.y) / 4;
    const height = (c.y + d.y - a.y - b.y) / 2;
    if (Math.abs(span) < 0.06 || height < 0.06) return reset();
    const width = silhouetteScale(pose, mask);
    if (mask && width == null) return reset();
    if (
      anchor && (now <= latest || now - anchor.at >= expiry ||
        Math.abs(span / anchor.span - 1) > 0.19 ||
        Math.hypot(x - anchor.x, y - anchor.y) > Math.min(0.08, 0.32 * Math.abs(span)))
    ) reset();
    const last = latest;
    latest = now;
    // Retain a correction only between nearby pose frames. When a slower
    // tracker misses a mask, fall back to the current shoulder landmarks.
    const previous = anchor ? 1 + (anchor.width - 1) * Math.max(0, 1 - (now - anchor.at) / fade) : 1;
    if (width == null) return previous;
    // One clear mask may be a transient crease or a sleeve crossing
    // the torso. Increase the influence only after consecutive evidence.
    const consecutive = anchor?.at === last ? anchor : undefined;
    const prior = consecutive?.width ?? previous;
    const weight = consecutive ? 0.36 : 0.18;
    const next = prior + Math.max(-0.01, Math.min(0.01, weight * (width - prior)));
    anchor = { at: now, x, y, span, width: next };
    return next;
  }
  return { read, reset };
}
