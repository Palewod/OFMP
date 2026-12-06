import { rings, containsPoint } from '../geometry/rings.js';
import { bounds, nearestOnPoints, polygonArea } from '../geometry/line-math.js';
const cache = new WeakMap();
export function areaIconArea(project, feature) {
  const paths = rings(feature).map(ring => ring.map(id => project.nodes[id]).filter(Boolean));
  return Math.max(0, polygonArea(paths[0]) - paths.slice(1).reduce((sum, ring) => sum + polygonArea(ring), 0));
}
export function areaIconVisible(project, feature, marker, zoom) {
  if (!marker?.enabled || !marker.svg || Number(marker.opacity ?? 1) <= 0 || zoom > Number(marker.maxZoom ?? Infinity)) return false;
  if (zoom < Number(marker.minZoom ?? 17)) return false;
  const minimumArea = Number(marker.minAreaPx ?? 0);
  if (!(minimumArea > 0)) return true;
  // OSM Carto way_pixels is area at the authored map zoom, independent of
  // output resolution (e.g. an export's pixel width).
  return areaIconArea(project, feature) * (2 ** zoom / 156543.033928) ** 2 >= minimumArea;
}
// Scan interior intervals, including holes. The symbol's complete footprint
// must fit: a valid centre alone does not keep an icon out of a courtyard.
export function areaIconAnchor(project, feature, size, revision = 0) {
  let memo = cache.get(project);
  if (!memo) cache.set(project, (memo = new Map()));
  const key = feature.id + ':' + revision + ':' + size;
  if (revision != null && memo.has(key)) return memo.get(key);
  if (memo.size > 512) memo.clear();
  const paths = rings(feature).map((r) => r.map((id) => project.nodes[id]).filter(Boolean));
  const b = bounds(paths[0]),
    ys = [...new Set(paths.flat().map((p) => p.y))].sort((a, b) => a - b),
    candidates = [];
  const half = size / 2;
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i - 1] + ys[i]) / 2,
      xs = [];
    for (const ring of paths)
      for (let j = 0; j < ring.length; j++) {
        const a = ring[j],
          c = ring[(j + 1) % ring.length];
        if (a.y > y !== c.y > y) xs.push(a.x + ((y - a.y) * (c.x - a.x)) / (c.y - a.y));
      }
    xs.sort((a, b) => a - b);
    for (let j = 1; j < xs.length; j += 2) candidates.push({ x: (xs[j - 1] + xs[j]) / 2, y });
  }
  candidates.unshift({ x: (b.x + b.x2) / 2, y: (b.y + b.y2) / 2 });
  const fits = (q) => {
    if (!containsPoint(project, feature, q)) return false;
    const corners = [
      { x: q.x - half, y: q.y - half },
      { x: q.x + half, y: q.y - half },
      { x: q.x + half, y: q.y + half },
      { x: q.x - half, y: q.y + half },
    ];
    if (!corners.every((c) => containsPoint(project, feature, c))) return false;
    // Any boundary passing through the footprint invalidates the candidate,
    // including a hole completely enclosed by it.
    for (const ring of paths)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          c = ring[(i + 1) % ring.length];
        let lo = 0,
          hi = 1;
        for (const [v, d, min, max] of [
          [a.x, c.x - a.x, q.x - half, q.x + half],
          [a.y, c.y - a.y, q.y - half, q.y + half],
        ]) {
          if (Math.abs(d) < 1e-12) {
            if (v <= min || v >= max) {
              lo = 2;
              break;
            }
          } else {
            let u = (min - v) / d,
              w = (max - v) / d;
            if (u > w) [u, w] = [w, u];
            lo = Math.max(lo, u);
            hi = Math.min(hi, w);
          }
        }
        if (lo < hi) return false;
      }
    return true;
  };
  const scored = candidates
    .filter(fits)
    .map((q) => ({ ...q, d: Math.min(...paths.map((r) => nearestOnPoints([...r, r[0]], q).d)) }));
  scored.sort((a, b) => b.d - a.d);
  const result = scored[0] || null;
  if (revision != null) memo.set(key, result);
  return result;
}
