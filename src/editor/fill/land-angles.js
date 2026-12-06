import { close, polygon, area, clip, contains, pointDistance } from './geometry.js';
import { selfIntersects, segmentsIntersect } from '../../building/src/geometry.mjs';
import { prepareSegments, nearbySegments } from '../../building/src/prepared-ring.mjs';
import { cleanLandCollinear } from './land-linear-cleanup.js';
const angleAt = (r, i) => {
  const b = r[i],
    a = r[(i + r.length - 1) % r.length],
    c = r[(i + 1) % r.length],
    ux = a.x - b.x,
    uy = a.y - b.y,
    vx = c.x - b.x,
    vy = c.y - b.y;
  return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy)))));
};
const penalty = (r) => r.reduce((sum, _, i) => sum + Math.max(0, Math.PI * 0.4 - angleAt(r, i)) ** 2, 0);
function straight(r) {
  return cleanLandCollinear(r);
}
// Prefer broad corners by removing dispensable acute spikes, never by
// appending bevel samples or forcing genuine triangular parcels to be square.
export function preferLandAngles(rings, available, { point, buildings, buildingFit = 0.5 } = {}) {
  if (buildings?.length && buildingFit >= 0.8) return rings;
  const originalArea = area([polygon(rings)]);
  let result = rings;
  for (let pass = 0; pass < 8; pass++) {
    const raw = close(result[0]).slice(0, -1);
    if (raw.length <= 3) break;
    const orientation = Math.sign(
        raw.reduce((s, a, i) => {
          const b = raw[(i + 1) % raw.length];
          return s + a.x * b.y - b.x * a.y;
        }, 0),
      ),
      oldPenalty = penalty(raw),
      edges = prepareSegments(
        result.flatMap((r, ri) =>
          close(r)
            .slice(1)
            .map((b, i) => ({ a: r[i], b, ri })),
        ),
      );
    let changed = false;
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i],
        a = raw[(i + raw.length - 1) % raw.length],
        c = raw[(i + 1) % raw.length],
        cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (cross * orientation <= 0 || angleAt(raw, i) >= Math.PI * 0.4 || Math.abs(cross) / 2 > originalArea * 0.1)
        continue;
      const ring = straight([...raw.slice(0, i), ...raw.slice(i + 1)]),
        candidate = [ring, ...result.slice(1)];
      if (
        penalty(ring.slice(0, -1)) >= oldPenalty - 0.01 ||
        selfIntersects(ring) ||
        area([polygon(candidate)]) < originalArea * 0.9 ||
        (point && !contains(candidate, point)) ||
        !contains([result[0]], { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }) ||
        nearbySegments(edges, {
          minX: Math.min(a.x, c.x),
          maxX: Math.max(a.x, c.x),
          minY: Math.min(a.y, c.y),
          maxY: Math.max(a.y, c.y),
        }).some((edge) => segmentsIntersect(a, c, edge.a, edge.b))
      )
        continue;
      // The old holes were entirely inside the old outline. The replacement
      // chord crosses no edge; without a boundary contact each hole stays on
      // one side, so testing its first vertex proves containment for the hole.
      // Keep the conservative full test at touching vertices.
      const touchesHole = nearbySegments(edges, {
        minX: Math.min(a.x, c.x) - 1e-7,
        maxX: Math.max(a.x, c.x) + 1e-7,
        minY: Math.min(a.y, c.y) - 1e-7,
        maxY: Math.max(a.y, c.y) + 1e-7,
      }).some(
        (e) =>
          e.ri > 0 &&
          (pointDistance(e.a, a, c) <= 1e-7 ||
            pointDistance(e.b, a, c) <= 1e-7 ||
            pointDistance(a, e.a, e.b) <= 1e-7 ||
            pointDistance(c, e.a, e.b) <= 1e-7),
      );
      if (result.slice(1).some((h) => (touchesHole ? h.some((v) => !contains([ring], v)) : !contains([ring], h[0]))))
        continue;
      if (area(clip.difference([polygon(candidate)], available)) > 0.005) continue;
      result = candidate;
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return result;
}
