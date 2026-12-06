import { pointInPolygon, bounds } from '../line-math.js';
import { pathBoxSegments } from './turnout.js';
import { railwayPlaneAt } from './turnout-plan.js';

const tolerance = 1e-6;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
function intersectionParameter(a, b, c, d) {
  const ab = subtract(b, a), cd = subtract(d, c), ac = subtract(c, a);
  const denominator = cross(ab, cd);
  if (Math.abs(denominator) < 1e-12 * Math.max(1, Math.hypot(ab.x, ab.y) * Math.hypot(cd.x, cd.y))) return null;
  const t = cross(ac, cd) / denominator, u = cross(ac, ab) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

// Read-only collision policy for ordinary editing. This is deliberately
// separate from the station construction solver: it can never move a rail.
// Use exact segment intersections, not sparse samples or a distance to the
// host, so a short crossing between two distant rail vertices is not missed.
export function platformRailIntrudes(project, platform, rail, surfacePoints = null) {
  if (platform.geometry !== 'polygon' || !rail.path.segments.length) return false;
  const rings = (surfacePoints ? [surfacePoints] : [platform.nodes, ...(platform.holes || [])]
    .map(ring => ring.map(id => project.nodes[id]).filter(Boolean)))
    .filter(ring => ring.length >= 3);
  if (!rings.length) return false;
  const clearance = Math.max(0, Number(platform.extensions?.railwayPlatform?.options?.clearance) || 0);
  const box = bounds(rings.flat(), clearance);
  const inside = q => pointInPolygon(q, rings[0]) && !rings.slice(1).some(ring => pointInPolygon(q, ring));
  const edges = rings.flatMap(ring => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
  const onBoundary = q => edges.some(([a, b]) => pointSegmentDistance(q, a, b) <= tolerance);
  for (const { a, b, index } of pathBoxSegments(rail.path, { minX: box.x, minY: box.y, maxX: box.x2, maxY: box.y2 })) {
    const plane = railwayPlaneAt(rail.feature, index);
    if (plane.level !== (platform.level ?? 0) || plane.structure !== (platform.structure || 'ground')) continue;
    const cuts = [0, 1];
    for (const [c, d] of edges) {
      const t = intersectionParameter(a, b, c, d);
      if (t !== null) cuts.push(t);
      if (clearance > tolerance && Math.min(
        pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d),
        pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b),
      ) < clearance - tolerance) return true;
    }
    cuts.sort((x, y) => x - y);
    for (let i = 1; i < cuts.length; i++) {
      const t = (cuts[i - 1] + cuts[i]) / 2;
      const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (inside(q) && !onBoundary(q)) return true;
    }
  }
  return false;
}
