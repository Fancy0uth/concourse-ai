// Shared, pure solver for a specific public floor plan. No user/session data here.
export function plan(target, prefs, network, start = 'kiosk') {
  const mode = prefs?.mode || 'fast';
  const closed = new Set(prefs?.closed || []);
  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const previous = new Map(),
    cost = new Map([[start, 0]]);
  const queue = new Set(nodes.keys());
  while (queue.size) {
    let id,
      best = Infinity;
    for (const candidate of queue) {
      if (cost.get(candidate) < best) {
        id = candidate;
        best = cost.get(candidate);
      }
    }
    if (!id || id === target) break;
    queue.delete(id);
    for (const edge of network.edges) {
      if (edge.from !== id && (edge.to !== id || edge.oneWay)) continue;
      if (
        closed.has(edge.id) ||
        edge.closed ||
        (mode === 'accessible' && (edge.kind === 'stairs' || edge.accessible === false))
      )
        continue;
      const next = id === edge.from ? edge.to : edge.from;
      if (!queue.has(next)) continue;
      const travel = edge.meters / 1.15 + (edge.kind === 'lift' ? 30 : edge.kind === 'stairs' ? 12 : 0);
      const value = best + travel + (mode === 'lift' && edge.kind === 'stairs' ? 300 : 0);
      if (value < (cost.get(next) ?? Infinity)) {
        cost.set(next, value);
        previous.set(next, { id, edge, travel });
      }
    }
  }
  const steps = [];
  let at = target,
    distance = 0,
    seconds = 0;
  while (previous.has(at)) {
    const { id, edge, travel } = previous.get(at);
    const node = nodes.get(at);
    steps.unshift({
      edge: edge.id,
      to: at,
      name: node.name,
      floor: node.floor,
      kind: edge.kind || 'walk',
      meters: edge.meters,
    });
    distance += edge.meters;
    seconds += travel;
    at = id;
  }
  if (at !== start || !nodes.has(start)) return { target, unavailable: true, steps: [] };
  let last = nodes.get(start),
    bearing;
  for (const step of steps) {
    const node = nodes.get(step.to);
    if (step.kind !== 'walk') {
      step.turn = step.floor > last.floor ? 'up' : 'down';
      bearing = undefined;
    } else {
      const next = Math.atan2(node.y - last.y, node.x - last.x);
      const diff = bearing === undefined ? 0 : Math.atan2(Math.sin(next - bearing), Math.cos(next - bearing));
      step.turn =
        Math.abs(diff) > 2.65 ? 'around' : Math.abs(diff) < 0.52 ? 'straight' : diff > 0 ? 'right' : 'left';
      bearing = next;
    }
    last = node;
  }
  return {
    target,
    steps,
    distanceMeters: Math.round(distance),
    walkMinutes: Math.max(1, Math.ceil(seconds / 60)),
    path: [start, ...steps.map((s) => s.to)].map((id) => [nodes.get(id).x, nodes.get(id).y]),
  };
}
