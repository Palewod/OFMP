import { projectSegment } from './geometry.js';
import { pointInPolygon, polygonArea } from './line-math.js';
import { intersection } from '../model/model.js';
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
export function segmentContact(a, b, c, d) {
  const abC = cross(a, b, c),
    abD = cross(a, b, d),
    cdA = cross(c, d, a),
    cdB = cross(c, d, b),
    eps = 1e-8;
  if (abC * abD < -eps && cdA * cdB < -eps) return true;
  return (
    (Math.abs(abC) < eps && projectSegment(c, a, b).d < eps) ||
    (Math.abs(abD) < eps && projectSegment(d, a, b).d < eps) ||
    (Math.abs(cdA) < eps && projectSegment(a, c, d).d < eps) ||
    (Math.abs(cdB) < eps && projectSegment(b, c, d).d < eps)
  );
}
export function ringCrossings(rings, closed = true, limit = 1) {
  const segments = [];
  for (const [ring, points] of rings.entries())
    for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
      const a = points[i],
        b = points[(i + 1) % points.length];
      segments.push({
        a,
        b,
        ring,
        i,
        n: points.length,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
      });
    }
  segments.sort((a, b) => a.minX - b.minX);
  const active = [],
    found = [];
  for (const s of segments) {
    for (let i = active.length - 1; i >= 0; i--) if (active[i].maxX < s.minX - 1e-8) active.splice(i, 1);
    for (const t of active) {
      if (s.maxY < t.minY || t.maxY < s.minY) continue;
      if (s.ring === t.ring && (Math.abs(s.i - t.i) === 1 || (closed && Math.abs(s.i - t.i) === s.n - 1))) continue;
      if (segmentContact(s.a, s.b, t.a, t.b)) {
        found.push({
          ring: s.ring,
          otherRing: t.ring,
          index: s.i,
          otherIndex: t.i,
          point: intersection(s.a, s.b, t.a, t.b) || s.a,
        });
        if (found.length >= limit) return found;
      }
    }
    active.push(s);
  }
  return found;
}
export function validArea(points) {
  if (
    !points.length ||
    points.some(
      (r) =>
        r.length < 3 ||
        polygonArea(r) < 1e-8 ||
        r.some((q, i) => Math.hypot(q.x - r[(i + 1) % r.length].x, q.y - r[(i + 1) % r.length].y) < 1e-8),
    )
  )
    return false;
  if (ringCrossings(points).length) return false;
  for (let i = 1; i < points.length; i++) {
    if (!pointInPolygon(points[i][0], points[0])) return false;
    for (let j = 1; j < i; j++)
      if (pointInPolygon(points[i][0], points[j]) || pointInPolygon(points[j][0], points[i])) return false;
  }
  return true;
}
