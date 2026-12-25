// Only category IDs and a handful of normalized landmark coordinates survive
// a frame. No recognition vector or camera pixels are cached here.
export type Anchor = { x: number; y: number };
export const movingLimit = 540;
export const stillLimit = 1250;

export function observation(at: number, aspect: number, anchors: Anchor[]) {
  return { at, aspect, anchors, latest: at, seen: 1, still: true };
}
export type Observation = ReturnType<typeof observation>;

export function observe(sample: Observation, at: number, aspect: number, current: Anchor[]) {
  if (
    sample.aspect !== aspect ||
    sample.anchors.length !== current.length ||
    at < sample.latest ||
    at - sample.latest > movingLimit
  )
    return false;
  for (let i = 0; i < current.length; i++) {
    const dist = Math.hypot(current[i].x - sample.anchors[i].x, current[i].y - sample.anchors[i].y);
    if (!Number.isFinite(dist) || dist > 0.11) return false;
    if (dist > 0.013) sample.still = false;
  }
  sample.latest = at;
  sample.seen++;
  return true;
}
export function usable(sample: Observation, now: number) {
  const age = now - sample.at;
  // Under CPU contention a single inference can take >540ms. The longer
  // window is only for stationary positions verified continuously by the
  // faster face/pose worker. Motion tightens the limit immediately.
  return age >= 0 && age <= (sample.still && sample.seen >= 3 ? stillLimit : movingLimit);
}
