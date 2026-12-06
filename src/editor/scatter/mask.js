import { pointInPolygon, bounds } from "../geometry/line-math.js";
import { BoundsIndex } from "../render/bounds-index.js";

const boundaryEpsilon = 1e-7;
function onEdge(p, a, b, epsilon) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)) <= epsilon;
}
const onRing = (p, ring, epsilon = boundaryEpsilon) => {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (onEdge(p, a, b, epsilon)) return true;
  }
  return false;
};
const inRing = (p, ring) => pointInPolygon(p, ring) || onRing(p, ring);
export const inPolygon = (rings, p) =>
  !!rings?.[0]?.length &&
  inRing(p, rings[0]) &&
  !rings.slice(1).some((r) => inRing(p, r));
function prepareRing(ring) {
  if (ring.length <= 32) return (p) => inRing(p, ring);
  const index = new BoundsIndex();
  const box = bounds(ring);
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    // BoundsIndex sorts on its first axis. Put y first so a horizontal ray
    // visits the narrow band of edges whose heights can cross it.
    index.insert({ a, b }, {
      x: Math.min(a.y, b.y), x2: Math.max(a.y, b.y),
      y: Math.min(a.x, b.x), y2: Math.max(a.x, b.x),
    });
  }
  return (p) => {
    let inside = false;
    const epsilon = boundaryEpsilon;
    for (const { a, b } of index.query({
      x: p.y - epsilon, x2: p.y + epsilon, y: p.x - epsilon, y2: box.x2 + epsilon,
    })) {
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      if (p.x + epsilon >= Math.min(a.x, b.x) && p.x - epsilon <= Math.max(a.x, b.x) &&
          onEdge(p, b, a, epsilon)) return true;
    }
    return inside;
  };
}
function prepareHoles(rings) {
  if (rings.length <= 8) {
    const tests = rings.map(prepareRing);
    return (p) => tests.some((test) => test(p));
  }
  const index = new BoundsIndex();
  for (const ring of rings) index.insert(prepareRing(ring), bounds(ring, boundaryEpsilon));
  return (p) => index.query({ x: p.x, y: p.y, x2: p.x, y2: p.y }).some((test) => test(p));
}
const maskCache = new WeakMap();
export function scatterMask(rings, parts = null) {
  const key = parts || rings;
  if (key && maskCache.has(key)) return maskCache.get(key);
  const polygons = parts || [rings],
    box = { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity };
  const entries = polygons
    .filter((r) => r?.[0]?.length)
    .map((r) => ({ rings: r, box: bounds(r[0]), outer: prepareRing(r[0]), inHole: prepareHoles(r.slice(1)) }));
  for (const e of entries) {
    box.x = Math.min(box.x, e.box.x);
    box.y = Math.min(box.y, e.box.y);
    box.x2 = Math.max(box.x2, e.box.x2);
    box.y2 = Math.max(box.y2, e.box.y2);
  }
  const mask = {
    parts: entries.map((e) => e.rings),
    box,
    contains: (p) =>
      entries.some(
        (e) =>
          p.x >= e.box.x &&
          p.x <= e.box.x2 &&
          p.y >= e.box.y &&
          p.y <= e.box.y2 &&
          e.outer(p) && !e.inHole(p),
      ),
  };
  if (key) maskCache.set(key, mask);
  // The prepared parts can themselves be passed on to a model.
  maskCache.set(mask.parts, mask);
  return mask;
}
