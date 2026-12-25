export { createFaceDetector } from './visionClient';

// Do not infer distance or identity. Require a centered, sufficiently large
// face in a sequence of distinct frames. A stalled camera cannot wake the UI.
export function dwellWindow() {
  let first = -1,
    last = -1,
    missing = -1,
    awake = false;
  return (now: number, faces: { x: number; y: number }[][]) => {
    if (now <= last || now - last > 700) {
      first = -1;
      missing = -1;
    }
    last = now;
    const face = faces[0];
    const nose = face?.[1];
    const span = face?.[454] && face?.[234] ? Math.abs(face[454].x - face[234].x) : 0;
    const near =
      faces.length === 1 &&
      nose &&
      nose.x >= 0.21 &&
      nose.x <= 0.79 &&
      nose.y > 0.1 &&
      nose.y < 0.9 &&
      span >= 0.13;
    if (!near) {
      first = -1;
      if (missing < 0) missing = now;
      if (awake && now - missing >= 3500) return 'leave';
      return faces.length > 1 ? 'many' : 'empty';
    }
    missing = -1;
    if (awake) return 'present';
    if (first < 0) first = now;
    if (now - first < 1500) return 'arriving';
    awake = true;
    return 'wake';
  };
}
