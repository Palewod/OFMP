// Pure node simplification shared by interactive editing and fill workers.
// No project/style loading or browser event handlers belong in this module.
import { nativeSimplifyChain, nativeSimplifyIndices } from '../../geometry-native/index.mjs';
function distanceToSegment(q, a, b) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy));
}
export function simplifyChain(p, ids, tolerance, protectedIds = new Set()) {
  if (ids.length <= 2) return [...ids];
  const native = nativeSimplifyChain(p, ids, tolerance, protectedIds);
  if (native) return native;
  const keep = new Set([0, ids.length - 1]);
  ids.forEach((id, i) => {
    if (protectedIds.has(id)) keep.add(i);
  });
  const anchors = [...keep].sort((a, b) => a - b),
    stack = anchors.slice(1).map((end, i) => [anchors[i], end]);
  while (stack.length) {
    const [a, b] = stack.pop();
    let maximum = tolerance,
      index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(p.nodes[ids[i]], p.nodes[ids[a]], p.nodes[ids[b]]);
      if (d > maximum) {
        maximum = d;
        index = i;
      }
    }
    if (index >= 0) {
      keep.add(index);
      stack.push([a, index], [index, b]);
    }
  }
  return ids.filter((_, i) => keep.has(i));
}
export function simplifyRing(p, ids, tolerance, protectedIds) {
  let far = 1;
  const first = p.nodes[ids[0]];
  for (let i = 2; i < ids.length; i++)
    if (
      Math.hypot(p.nodes[ids[i]].x - first.x, p.nodes[ids[i]].y - first.y) >
      Math.hypot(p.nodes[ids[far]].x - first.x, p.nodes[ids[far]].y - first.y)
    )
      far = i;
  return [
    ...simplifyChain(p, ids.slice(0, far + 1), tolerance, protectedIds).slice(0, -1),
    ...simplifyChain(p, [...ids.slice(far), ids[0]], tolerance, protectedIds).slice(0, -1),
  ];
}

export function simplifyPolylinePoints(points, tolerance) {
  if (points.length < 3 || !(tolerance > 0)) return points;
  const closed = Math.hypot(points[0].x - points.at(-1).x,
    points[0].y - points.at(-1).y) < 1e-7;
  if (closed) {
    let far = 1;
    for (let i = 2; i < points.length - 1; i++)
      if (Math.hypot(points[i].x - points[0].x,
        points[i].y - points[0].y) >
        Math.hypot(points[far].x - points[0].x,
          points[far].y - points[0].y)) far = i;
    const first = simplifyPolylinePoints(points.slice(0, far + 1), tolerance);
    const second = simplifyPolylinePoints(points.slice(far), tolerance);
    return [...first.slice(0, -1), ...second];
  }
  const native = nativeSimplifyIndices(points, tolerance);
  if (native) return native.map((index) => points[index]);
  const kept = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let index = -1, maximum = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(points[i], points[from], points[to]);
      if (d > maximum) { maximum = d; index = i; }
    }
    if (index >= 0) {
      kept.add(index);
      stack.push([from, index], [index, to]);
    }
  }
  return points.filter((_, index) => kept.has(index));
}
