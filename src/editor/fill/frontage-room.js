import { clip, close, contains, points, polygon, pointDistance, area } from './geometry.js';
import { prepareSegments, nearbySegments, containsPreparedPolygon } from '../../building/src/prepared-ring.mjs';

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
export function frontageEnvelope(input) {
  const ps = [...new Map(input.map((p) => [p.x + ',' + p.y, p])).values()].sort((a, b) => a.x - b.x || a.y - b.y);
  const side = (a) => {
    const out = [];
    for (const p of a) {
      while (out.length > 1 && cross(out.at(-2), out.at(-1), p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return close([...side(ps), ...side(ps.slice().reverse())]);
}
// A truly open urban void may have no separating neck at any clearance.
// Infer a site from surrounding visible frontages. Search limits select
// observations only: every emitted corner belongs to a real constraint.
export function frontageRoom(
  free,
  q,
  { buildings, roads = [], coverage, extent, setback = 1, minWidth = 8, onStage = () => {} } = {},
) {
  const artificial = (p) =>
    coverage &&
    ((coverage.minX > 0 && p.x <= coverage.minX + setback + 0.02) ||
      (coverage.minY > 0 && p.y <= coverage.minY + setback + 0.02) ||
      (coverage.maxX < extent.width && p.x >= coverage.maxX - setback - 0.02) ||
      (coverage.maxY < extent.height && p.y >= coverage.maxY - setback - 0.02));
  const edges = free
    .flatMap((r) =>
      close(r)
        .slice(1)
        .map((b, i) => ({ a: r[i], b })),
    )
    .filter((e) => !artificial(e.a) && !artificial(e.b));
  if (!edges.length || buildings.length < 3) return null;
  const prepared = prepareSegments(edges),
    inside = prepareSegments(
      free.flatMap((r) =>
        close(r)
          .slice(1)
          .map((b, i) => ({ a: r[i], b })),
      ),
    );
  const nearest = edges.reduce((d, e) => Math.min(d, pointDistance(q, e.a, e.b)), Infinity),
    range = Math.max(192, Math.min(256, nearest * 3));
  const clearance = (p) => {
    const near = nearbySegments(prepared, {
      minX: p.x - range,
      minY: p.y - range,
      maxX: p.x + range,
      maxY: p.y + range,
    });
    return near.reduce((d, e) => Math.min(d, pointDistance(p, e.a, e.b)), range);
  };
  let seed = containsPreparedPolygon(inside, q) ? { ...q, score: Infinity, clearance: clearance(q) } : null;
  // Sampling finds a stable interior observation point; it never samples or
  // coarsens the output boundary. Penalise travel so a remote open plain does
  // not steal a click from a nearby urban room.
  for (let y = -4; y <= 4; y++)
    for (let x = -4; x <= 4; x++) {
      const p = { x: q.x + (x * range) / 5, y: q.y + (y * range) / 5 },
        d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d > range || !containsPreparedPolygon(inside, p)) continue;
      const c = clearance(p),
        score = c - d * 0.35;
      if (!seed || score > seed.score) seed = { ...p, score, clearance: c };
    }
  if (!seed) return null;
  const observations = edges.slice();
  // Ignored streets do not cut the land. Their local frontages can still
  // indicate where an otherwise unbounded settlement opens into countryside.
  // They supply observations, never exclusion masks or topological cuts.
  for (const road of roads)
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1],
        b = road.points[i],
        dx = b.x - a.x,
        dy = b.y - a.y,
        l = Math.hypot(dx, dy);
      if (!l) continue;
      const sign = (seed.x - a.x) * -dy + (seed.y - a.y) * dx >= 0 ? 1 : -1,
        r = (road.widthM || 0) / 2 + setback + 0.02,
        nx = (-dy / l) * r * sign,
        ny = (dx / l) * r * sign;
      observations.push({
        a: { x: a.x + nx, y: a.y + ny },
        b: { x: b.x + nx, y: b.y + ny },
      });
    }
  const bins = new Map();
  for (const e of observations) {
    const dx = e.b.x - e.a.x,
      dy = e.b.y - e.a.y,
      t = Math.max(0, Math.min(1, ((seed.x - e.a.x) * dx + (seed.y - e.a.y) * dy) / (dx * dx + dy * dy || 1)));
    for (const p of [{ x: e.a.x + dx * t, y: e.a.y + dy * t }, e.a, e.b]) {
      const d = Math.hypot(p.x - seed.x, p.y - seed.y);
      if (d < 0.01 || d > range) continue;
      if (
        ![0.2, 0.5, 0.8, 0.99].every((t) =>
          containsPreparedPolygon(inside, {
            x: seed.x + (p.x - seed.x) * t,
            y: seed.y + (p.y - seed.y) * t,
          }),
        )
      )
        continue;
      const angle = Math.atan2(p.y - seed.y, p.x - seed.x),
        bin = Math.floor(((angle + Math.PI) * 8) / Math.PI) % 16;
      if (!bins.has(bin) || d < bins.get(bin).d) bins.set(bin, { ...p, d, angle });
    }
  }
  const anchors = [...bins.values()].sort((a, b) => a.angle - b.angle);
  onStage('frontage-anchors', { seed, anchors, range });
  if (
    anchors.length < 5 ||
    anchors.some(
      (p, i) => (anchors[(i + 1) % anchors.length].angle - p.angle + Math.PI * 2) % (Math.PI * 2) > Math.PI * 0.8,
    )
  )
    return null;
  const outline = frontageEnvelope(anchors);
  const result = points(clip.intersection([polygon(free)], [polygon([outline])]))
    .filter((r) => contains(r, q) || contains(r, seed))
    .sort((a, b) => Number(contains(b, q)) - Number(contains(a, q)) || area([polygon(b)]) - area([polygon(a)]))[0];
  return result?.[0].length >= 4 ? result : null;
}
