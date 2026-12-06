import { close, pointDistance } from './geometry.js';

// Match the original first-removable-corner order. Removing a vertex only
// changes its two neighbours, so earlier unchanged vertices need no rescan.
// The wraparound cases restart at zero because the first corner changed.
export function cleanLandCollinear(ring) {
  const vertices = close(ring).slice(0, -1);
  for (let i = 0; vertices.length > 3 && i < vertices.length;) {
    const a = vertices[(i + vertices.length - 1) % vertices.length],
      b = vertices[i],
      c = vertices[(i + 1) % vertices.length];
    if (pointDistance(b, a, c) < 0.005 && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) >= 0) {
      vertices.splice(i, 1);
      i = i === 0 || i === vertices.length ? 0 : i - 1;
    } else i++;
  }
  return close(vertices);
}
