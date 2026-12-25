import type { NormalizedLandmark } from '@mediapipe/tasks-vision';

export interface Fit {
  x: number;
  y: number;
  width: number;
  angle: number;
  yaw: number;
  turn: number;
  pitch: number;
}

// Only scalar residuals belong to the active fit. Camera-off and
// multi-face resets discard the key and release the tracking state.
const trackState = new WeakMap<Fit, { trend: number; ratio: number }>();

export function estimate(
  points: NormalizedLandmark[],
  w: number,
  h: number,
  last?: Fit,
  elapsedMs = 70
): Fit | undefined {
  if (!Number.isFinite(w + h) || w <= 0 || h <= 0) return;
  const [a, b, l, r, bridge] = [33, 263, 234, 454, 168].map((i) => points[i]);
  if (
    ![a, b, l, r, bridge].every(
      (p) => p && Number.isFinite(p.x + p.y + p.z) && p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1
    )
  )
    return;
  const dx = (b.x - a.x) * w,
    dy = (b.y - a.y) * h;
  const eyeSpan = Math.hypot(dx, dy);
  const face = Math.hypot((l.x - r.x) * w, (l.y - r.y) * h);
  if (eyeSpan < w * 0.065 || face < eyeSpan || face > w * 1.1 || dx <= 0) return;
  // Anchor the bridge in the local eye plane. A roll must rotate both the
  // rim offset and the depth estimate without introducing a sideways turn.
  const c = dx / eyeSpan, s = dy / eyeSpan;
  const midX = ((a.x + b.x) * w) / 2, midY = ((a.y + b.y) * h) / 2;
  const along = (bridge.x * w - midX) * c + (bridge.y * h - midY) * s;
  const yaw = along / eyeSpan;
  if (Math.abs(yaw) > 0.36) return;
  const clamp = (x: number, a: number) => Math.max(-a, Math.min(a, x));
  const turn = clamp(0.71 * Math.atan2((r.z - l.z) * w, face) + 0.72 * yaw, 0.69);
  const [forehead, chin] = [points[10], points[152]];
  const pitch =
    forehead && chin && Number.isFinite(chin.z + forehead.z + chin.y + forehead.y + chin.x + forehead.x)
      ? clamp(Math.atan2((chin.z - forehead.z) * w,
          Math.max(1, (chin.y - forehead.y) * h * c - (chin.x - forehead.x) * w * s)) * 0.74, 0.37)
      : 0;
  const fit = {
    turn,
    pitch,
    x: midX + c * along - s * face * 0.024,
    y: midY + s * along + c * face * 0.024,
    width: Math.max(face * 1.02, eyeSpan * 1.41) / Math.max(0.84, Math.cos(turn)),
    angle: Math.atan2(dy, dx),
    yaw,
  };
  // Eye and temple distances are perturbed differently by a changing
  // detector crop. Calibrate the eye span to this track's frame size,
  // leaving deliberate zoom, turn and a new visitor free to move.
  const span = eyeSpan / Math.max(0.84, Math.cos(turn));
  let ratio = fit.width / span;
  let trend = 0;
  if (
    last &&
    elapsedMs > 0 && elapsedMs <= 250 &&
    Math.abs(last.angle - fit.angle) < 0.38 &&
    Math.hypot(last.x - fit.x, last.y - fit.y) < face * 0.26 &&
    Math.abs(last.width - fit.width) < face * 0.22 &&
    Math.abs(last.turn - turn) < 0.39
  ) {
    // Dampen small landmark fluctuations, follow deliberate motion and
    // discount older estimates when inference slows down.
    const translation = Math.hypot(last.x - fit.x, last.y - fit.y) / face;
    const move = Math.max(
      translation,
      Math.abs(last.turn - fit.turn),
      Math.abs(last.pitch - fit.pitch)
    );
    const ramp = (x: number) => {
      const t = Math.max(0, Math.min(1, x));
      return t * t * (3 - 2 * t);
    };
    const prior = trackState.get(last);
    const age = Math.max(0.5, elapsedMs / 70);
    if (prior && Math.abs(ratio / prior.ratio - 1) < 0.046 && Math.abs(last.turn - turn) < 0.08) {
      ratio += (prior.ratio - ratio) * 0.8 ** age;
      fit.width += (ratio * span - fit.width) * 0.63;
    }
    const drag = (0.76 - 0.73 * ramp((translation - 0.004) / 0.028)) ** (elapsedMs / 70);
    const resize = Math.abs(last.width - fit.width);
    const change = Math.max(move, resize / face, Math.abs(last.angle - fit.angle));
    const keep = (0.76 - 0.68 * ramp((change - 0.012) / 0.063)) ** (elapsedMs / 70);
    // An isolated crop error can look like a change in frame size.
    // Follow a sustained signed residual sooner than a single small
    // measurement. Never extrapolate beyond the calibrated width.
    const memory = 0.8 ** age;
    const drift = clamp((fit.width / last.width - 1) / age, 0.015);
    trend = memory * (prior?.trend ?? 0) + (1 - memory) * drift;
    const scale = Math.max(
      (move - 0.012) / 0.024,
      (resize / last.width - 0.014) / 0.008,
      (Math.abs(trend) - 0.0025) / 0.005
    );
    const keepWidth = (0.88 - 0.85 * ramp(scale)) ** (elapsedMs / 70);
    for (const k of Object.keys(fit) as (keyof Fit)[]) {
      const retain = k === 'width' ? keepWidth : k === 'x' || k === 'y' ? Math.min(keep, drag) : keep;
      fit[k] += (last[k] - fit[k]) * retain;
    }
  }
  trackState.set(fit, { trend, ratio });
  return fit;
}

// Project the two rims separately. Yaw shortens the far lens while eye-line roll
// rotates the whole frame. The canvas is mirrored together with the video in CSS.
export function drawFit(
  c: CanvasRenderingContext2D,
  fit: Fit,
  color: string,
  round: boolean,
  size: string,
  ratio?: number
) {
  c.save();
  c.translate(fit.x, fit.y);
  c.rotate(fit.angle);
  const w = fit.width * (ratio ?? (size === 'S' ? 0.94 : size === 'L' ? 1.055 : 1));
  c.scale(w, w);
  c.strokeStyle = color;
  c.lineCap = 'round';
  c.lineWidth = round ? 0.016 : 0.023;
  c.beginPath();
  c.moveTo(-0.066, -0.032);
  c.quadraticCurveTo(0, -0.07, 0.066, -0.032);
  c.stroke();
  for (const s of [-1, 1]) {
    c.save();
    c.scale(s * (1 - s * fit.yaw * 1.26), 1);
    const width = 0.41,
      h = round ? 0.363 : 0.31;
    const shape = new Path2D();
    if (round) shape.ellipse(0.26, 0.012, width / 2, h / 2, 0, 0, Math.PI * 2);
    else shape.roundRect(0.055, -h / 2, width, h, 0.086);
    const tint = c.createLinearGradient(0, -0.18, 0, 0.18);
    tint.addColorStop(0, color + 'ed');
    tint.addColorStop(0.46, color + 'ad');
    tint.addColorStop(1, color + '70');
    c.fillStyle = tint;
    c.fill(shape);
    c.stroke(shape);
    c.beginPath();
    c.moveTo(0.462, -0.052);
    c.lineTo(0.508, -0.068);
    c.stroke();
    c.fillStyle = '#f0cb88';
    c.fillRect(0.475, -0.069, 0.014, 0.012);
    c.clip(shape);
    c.fillStyle = '#ffffff21';
    c.rotate(s * 0.56);
    c.fillRect(0.17, -0.45, 0.036, 0.85);
    c.fillRect(0.23, -0.45, 0.02, 0.85);
    c.restore();
  }
  c.restore();
}
