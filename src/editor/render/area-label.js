import { bounds } from '../geometry/line-math.js';
import { containsWaterSurface } from '../geometry/water-surfaces.js';

// Work on the very same clipped multipolygon used for water paint/picking.
// Candidate boxes (not just their anchors) must remain inside positive water.
export function waterLabelAnchor(layout, feature, width, height, angle = 0) {
  const surfaces = layout.surfaces.get(feature.id) || [],
    candidates = [],
    rad = (angle * Math.PI) / 180,
    cos = Math.cos(rad),
    sin = Math.sin(rad),
    clip = globalThis.polygonClipping;
  for (const surface of surfaces) {
    const box = bounds(surface[0]),
      cx = (box.x + box.x2) / 2,
      cy = (box.y + box.y2) / 2;
    const add = (x, y) => {
      const q = { x, y };
      if (!containsWaterSurface(layout, feature, q)) return;
      let distance = Infinity;
      for (const ring of surface)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i],
            b = ring[(i + 1) % ring.length],
            dx = b.x - a.x,
            dy = b.y - a.y,
            t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          distance = Math.min(distance, (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2);
        }
      candidates.push({ x, y, distance, centerDistance: (x - cx) ** 2 + (y - cy) ** 2, surface });
    };
    add(cx, cy);
    for (let x = 1; x < 17; x++)
      for (let y = 1; y < 17; y++)
        add(box.x + ((box.x2 - box.x) * x) / 17, box.y + ((box.y2 - box.y) * y) / 17);
  }
  candidates.sort((a, b) => b.distance - a.distance || a.centerDistance - b.centerDistance);
  for (const q of candidates) {
    const corners = [
      [-width / 2, -height / 2],
      [width / 2, -height / 2],
      [width / 2, height / 2],
      [-width / 2, height / 2],
    ].map(([x, y]) => [q.x + x * cos - y * sin, q.y + x * sin + y * cos]);
    if (!corners.every(([x, y]) => containsWaterSurface(layout, feature, { x, y }))) continue;
    // Corners alone miss a small island completely enclosed by the text box.
    const polygon = q.surface.map((r) => r.map((p) => [p.x, p.y]));
    if (clip.difference([[corners]], [polygon]).length) continue;
    return { x: q.x, y: q.y };
  }
  return null;
}
