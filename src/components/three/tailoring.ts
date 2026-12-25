import type { GarmentScale } from '../../lib/variantScale';
import * as T from 'three';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { fitScale } from '../../lib/uniform';

export type GarmentJoints = T.Vector3[] & { concealed?: boolean[]; ears?: T.Vector2 };

// Coordinates are mirrored into the same camera plane as the final canvas.
// Always retain the association between shoulder, elbow, hip and wrist.
export function garmentJoints(
  pose: NormalizedLandmark[],
  w: number,
  h: number,
  longSleeves: boolean,
  previous?: GarmentJoints
) {
  const ids = longSleeves ? [11, 12, 13, 14, 23, 24, 15, 16] : [11, 12, 13, 14, 23, 24];
  const points: GarmentJoints = [];
  // At a three-quarter angle the far elbow may pass behind the torso.
  // With both shoulders/hips visible, omit only that sleeve. Never carry
  // a wrist or elbow across a tracking loss, or infer the near arm.
  const omitted = [false, false];
  if (pose[11] && pose[12]) {
    const span = Math.abs(pose[11].x - pose[12].x);
    for (const side of [0, 1]) {
      const far = pose[11 + side].z - pose[12 - side].z > span * 0.24;
      const elbow = pose[13 + side],
        wrist = pose[15 + side];
      omitted[side] = far && elbow?.visibility < 0.56 && (!longSleeves || wrist?.visibility < 0.56);
    }
  }
  for (const id of ids) {
    const side = (id - 11) % 2;
    const avoid = id >= 13 && id <= 16 && omitted[side];
    const p = avoid ? pose[11 + side] : pose[id];
    if (
      !p ||
      !Number.isFinite(p.x + p.y + p.z + p.visibility) ||
      p.visibility < 0.56 ||
      p.x <= 0.01 ||
      p.x >= 0.99 ||
      p.y <= 0.01 ||
      p.y >= 0.99
    )
      return;
    points.push(new T.Vector3((1 - p.x) * w, (1 - p.y) * h, -p.z * w * 0.6));
  }
  if (points[0].x > points[1].x) {
    omitted.reverse();
    for (let i = 0; i < points.length; i += 2) [points[i], points[i + 1]] = [points[i + 1], points[i]];
  }
  if (omitted.some(Boolean)) points.concealed = omitted;
  const top = points[0].clone().lerp(points[1], 0.5);
  const base = points[4].clone().lerp(points[5], 0.5);
  const across = points[1].x - points[0].x,
    length = top.distanceTo(base);
  if (
    across < w * 0.06 ||
    length < h * 0.1 ||
    length > h * 0.91 ||
    top.y - base.y < 0.56 * length ||
    across < length * 0.33 ||
    across > 1.59 * length ||
    points[4].x >= points[5].x ||
    points[4].distanceTo(points[5]) < 0.16 * across
  )
    return;
  for (const i of [0, 1]) {
    if (omitted[i]) continue;
    const arm = points[i].distanceTo(points[i + 2]);
    if (arm > length * 1.12 || arm < length * 0.093) return;
    if (longSleeves) {
      const reach = points[i + 2].distanceTo(points[i + 6]);
      if (reach > length * 1.12 || reach < length * 0.093) return;
    }
  }
  // Long, clearly visible limbs already span most of the estimated reach
  // in the image plane. Dampen noisy monocular depth there, but preserve
  // foreshortening when an arm extends towards the lens.
  function limb(a: T.Vector3, b: T.Vector3) {
    const span = Math.hypot(b.x - a.x, b.y - a.y) / length;
    const depth = (b.z - a.z) * (1 - 0.78 * T.MathUtils.smoothstep(span, 0.28, 0.58));
    b.z = a.z + depth;
  }
  for (let i = 0; i < 2; i++) {
    if (omitted[i]) continue;
    const elbow = points[i + 2],
      z = elbow.z;
    limb(points[i], elbow);
    if (longSleeves) {
      const wrist = points[i + 6];
      wrist.z += elbow.z - z;
      limb(elbow, wrist);
    }
  }
  // Stationary landmarks receive stronger damping. Stop smoothing immediately
  // for a large displacement, changed subject, hidden joint or camera resize.
  if (
    previous &&
    previous.length === points.length &&
    !points.concealed &&
    !previous.concealed &&
    points.every((p, i) => p.distanceTo(previous[i]) < 0.55 * length)
  ) {
    points.forEach((p, i) => {
      const speed = p.distanceTo(previous[i]) / length;
      p.lerp(previous[i], 0.668 - 0.643 * T.MathUtils.smoothstep(speed, 0.009, 0.135));
    });
  }
  // Estimate the projected neck axis independently of the hips. Do not
  // infer a head from a missing side or carry it across a tracking loss.
  const ears = [pose[7], pose[8]];
  if (ears.every(p => p?.visibility > 0.68 && p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1)) {
    const center = new T.Vector2(w * (1 - (ears[0].x + ears[1].x) / 2), h * (1 - (ears[0].y + ears[1].y) / 2));
    if (center.y > top.y + across * 0.24 && center.y < top.y + across * 1.3 && Math.abs(center.x - top.x) < across * 0.85) {
      points.ears = center;
    }
  }
  return points;
}

export function placeTorso(
  body: T.Object3D,
  joints: GarmentJoints,
  size: string,
  shoulder = 0.704,
  visibleRatio = 1,
  chart?: GarmentScale
) {
  const [left, right, , , hipA, hipB] = joints;
  const top = left.clone().lerp(right, 0.5),
    hip = hipA.clone().lerp(hipB, 0.5);
  const x = right.clone().sub(left),
    y = top.clone().sub(hip);
  const width = x.length(),
    height = y.length(),
    scale = chart?.width ?? fitScale(size);
  x.normalize();
  y.normalize();
  const z = new T.Vector3().crossVectors(x, y);
  if (z.z < 0.35 || Math.abs(x.dot(y)) > 0.71 || !Number.isFinite(width + height)) return;
  // A non-orthogonal basis preserves lateral hip shift as well as shoulder
  // tilt. Match the collar height of the selected cut to its shoulder seams.
  const ease = T.MathUtils.clamp((hipA.distanceTo(hipB) / width - 0.78) * 0.155, -0.045, 0.068);
  x.multiplyScalar((width * (1 + ease) * scale * visibleRatio) / 1.32);
  y.multiplyScalar((height * (chart?.length ?? 1 + (scale - 1) * 0.38)) / (1.026 + shoulder));
  z.normalize().multiplyScalar(width * 0.612 * scale);
  body.matrixAutoUpdate = false;
  body.matrix.makeBasis(x, y, z).setPosition(top.clone().addScaledVector(y, -shoulder));
  body.matrixWorldNeedsUpdate = true;
  // The upper chest can tip forward while the neck stays upright. Project
  // the line to the ears into this (sheared) panel, and compensate the
  // apparent drop of the facing when the fabric projects towards the lens.
  let neckX = 0, neckY = 0;
  const area = x.x * y.y - x.y * y.x;
  if (joints.ears && area > 1) {
    const dx = joints.ears.x - top.x;
    const dy = joints.ears.y - top.y;
    const along = (x.x * dy - x.y * dx) / area;
    if (along > 0.22) {
      neckX = T.MathUtils.clamp((dx * y.y - dy * y.x) / area / along * 1.65, -1, 1);
      neckY = T.MathUtils.smoothstep((x.y * z.x - x.x * z.y) / area, 0.06, 0.51)
        * T.MathUtils.smoothstep(along, 0.33, 0.62);
    }
  }
  return { width, scale, neckX, neckY, unit: scale * Math.min(width / 1.46, height * 0.59) };
}

/** Two local deformations in garment units. Keep shoulder caps, chest
 * print, waist and measured widths fixed. Seams share the same weight. */
export function collarDeltas(geometry: T.BufferGeometry) {
  const p = geometry.getAttribute('position');
  const shift = new Float32Array(p.count * 3);
  const lift = new Float32Array(p.count * 3);
  let moving = false;
  for (let i = 0; i < p.count; i++) {
    const influence = T.MathUtils.smoothstep(p.getY(i), 0.767, 1.038)
      * (1 - T.MathUtils.smoothstep(Math.abs(p.getX(i)), 0.218, 0.628));
    if (!influence) continue;
    moving = true;
    shift[3 * i] = 0.096 * influence;
    lift[3 * i + 1] = 0.096 * influence;
  }
  return moving ? [shift, lift] : [];
}
