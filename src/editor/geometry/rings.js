import { pointInPolygon, nearestOnPoints } from './line-math.js';
export const rings = (f) => [f.nodes, ...(f.holes || [])];
export const allNodes = (f) => rings(f).flat();
export const ringOf = (f, id) => rings(f).find((r) => r.includes(id));
export const ringPoints = (p, f) => rings(f).map((r) => r.map((id) => p.nodes[id]));
export function containsPoint(p, f, q) {
  return (
    f.geometry === 'polygon' &&
    pointInPolygon(
      q,
      f.nodes.map((id) => p.nodes[id]),
    ) &&
    !(f.holes || []).some((r) =>
      pointInPolygon(
        q,
        r.map((id) => p.nodes[id]),
      ),
    )
  );
}
export function nearestBoundary(p, f, q) {
  let best = null;
  for (const [index, ids] of rings(f).entries()) {
    const pts = ids.map((id) => p.nodes[id]);
    if ((f.geometry === 'polygon' && !f.openPath) || index > 0) pts.push(pts[0]);
    const gaps = f.extensions?.boundaryGaps;
    if (index === 0 && gaps?.length) {
      const omitted = new Set(gaps.flatMap(([a, b]) => [a + '|' + b, b + '|' + a]));
      for (let i = 1; i < pts.length; i++) {
        if (omitted.has(ids[i - 1] + '|' + ids[i])) continue;
        const hit = nearestOnPoints([pts[i - 1], pts[i]], q);
        if (hit && (!best || hit.d < best.d)) best = { ...hit, ring: index, index: i - 1 };
      }
    } else {
      const hit = nearestOnPoints(pts, q);
      if (hit && (!best || hit.d < best.d)) best = { ...hit, ring: index };
    }
  }
  return best;
}
export function featureInBox(p, f, box, fullyInside = false) {
  return featureInRegion(p, f, boxRegion(box), fullyInside);
}
export const boxRegion = (box) => [
  { x: box.x, y: box.y }, { x: box.x2, y: box.y },
  { x: box.x2, y: box.y2 }, { x: box.x, y: box.y2 },
];

// Lasso selection keeps the hand-drawn boundary in world coordinates instead
// of reducing it to a rectangle. This lets the same object-in-region rules
// work while the canvas is zoomed or panned.
function regionEdges(region) {
  const edges = [];
  for (let i = 0; i < region.length; i++) edges.push([region[i], region[(i + 1) % region.length]]);
  return edges;
}
function orientation(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function onSegment(a, b, p) {
  return Math.min(a.x, b.x) - 1e-9 <= p.x && p.x <= Math.max(a.x, b.x) + 1e-9 &&
    Math.min(a.y, b.y) - 1e-9 <= p.y && p.y <= Math.max(a.y, b.y) + 1e-9;
}
function segmentsCross(a, b, c, d) {
  const ab = orientation(a, b, c), ab2 = orientation(a, b, d), cd = orientation(c, d, a), cd2 = orientation(c, d, b);
  if (Math.abs(ab) < 1e-9 && onSegment(a, b, c)) return true;
  if (Math.abs(ab2) < 1e-9 && onSegment(a, b, d)) return true;
  if (Math.abs(cd) < 1e-9 && onSegment(c, d, a)) return true;
  if (Math.abs(cd2) < 1e-9 && onSegment(c, d, b)) return true;
  return (ab > 0) !== (ab2 > 0) && (cd > 0) !== (cd2 > 0);
}
function regionContains(region, q, edges = regionEdges(region)) {
  return pointInPolygon(q, region) || edges.some(([a, b]) => Math.abs(orientation(a, b, q)) < 1e-9 && onSegment(a, b, q));
}
export function featureInRegion(p, f, region, fullyInside = false) {
  return geometryInRegion(ringPoints(p, f).map((ring) => ring.filter(Boolean)), region,
    { closed: f.geometry === 'polygon', filled: f.geometry === 'polygon', fullyInside });
}

// Both box and lasso selection use the same geometry. Points (including
// place names), open lines and filled rings differ only in their topology.
export function geometryInRegion(pointRings, region, { closed = false, filled = false, fullyInside = false } = {}) {
  if (!Array.isArray(region) || region.length < 3) return false;
  const points = pointRings.flat();
  if (!points.length) return false;
  const edges = regionEdges(region);
  if (fullyInside && !points.every((q) => regionContains(region, q, edges))) return false;
  if (!fullyInside && points.some((q) => regionContains(region, q, edges))) return true;
  for (const ring of pointRings) {
    if (ring.length < 2) continue;
    for (let i = 0; i < ring.length - (closed ? 0 : 1); i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (!fullyInside) {
        if (edges.some(([c, d]) => segmentsCross(a, b, c, d))) return true;
      } else {
        // A concave lasso can contain both endpoints while excluding the
        // middle of a segment. Check every interval between boundary hits.
        const dx = b.x - a.x, dy = b.y - a.y, cuts = [0, 1];
        for (const [c, d] of edges) {
          const ex = d.x - c.x, ey = d.y - c.y, den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den;
          const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
        }
        cuts.sort((a, b) => a - b);
        for (let j = 1; j < cuts.length; j++) {
          const t = (cuts[j - 1] + cuts[j]) / 2;
          if (!regionContains(region, { x: a.x + t * dx, y: a.y + t * dy }, edges)) return false;
        }
      }
    }
  }
  if (fullyInside) return true;
  return filled && pointInPolygon(region[0], pointRings[0]) &&
    !pointRings.slice(1).some((ring) => pointInPolygon(region[0], ring));
}
export function clearUnusedNodes(p, removed = null) {
  // Avoid flattening the entire map into temporary arrays on every geometry
  // commit. Holes share the same node ownership rules as outer boundaries.
  const used = new Set();
  for (const feature of p.features) {
    for (const id of feature.nodes) used.add(id);
    for (const hole of feature.holes || []) for (const id of hole) used.add(id);
  }
  for (const id of Object.keys(p.nodes)) if (!used.has(id)) { removed?.add(id); delete p.nodes[id]; }
}
