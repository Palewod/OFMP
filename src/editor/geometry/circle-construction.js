import { circleThroughThreePoints } from './engineering-alignment.js';
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function circleCenters(a, b, radius) {
  const d = distance(a, b);
  if (d < 1e-9 || radius < d / 2) return [];
  const h = Math.sqrt(Math.max(0, radius * radius - d * d / 4));
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const normal = { x: -(b.y - a.y) / d, y: (b.x - a.x) / d };
  return [1, -1].map(sign => ({ x: middle.x + normal.x * h * sign,
    y: middle.y + normal.y * h * sign }));
}

// Both reference circles and map circle objects use this construction. Typed
// radii constrain the same circle that clicking would commit and preview.
export function circleConstruction(pending, cursor, mode = 'center-radius', radiusOverride = null) {
  if (!cursor || pending.length !== (mode === 'three-point' ? 2 : 1)) return null;
  let center, radius, radialPoint, invalid = false;
  if (mode === 'three-point') {
    const found = circleThroughThreePoints(pending[0], pending[1], cursor);
    if (!found) return null;
    center = found.center; radius = found.radius;
    if (radiusOverride !== null) {
      const selected = circleCenters(pending[0], pending[1], radiusOverride)
        .sort((a, b) => distance(a, found.center) - distance(b, found.center))[0];
      if (selected) { center = selected; radius = radiusOverride; }
      else invalid = true;
    }
    radialPoint = pending[1];
  } else {
    center = pending[0]; radius = radiusOverride ?? distance(center, cursor);
    const d = distance(center, cursor);
    radialPoint = d > 1e-9
      ? { x: center.x + (cursor.x - center.x) * radius / d,
        y: center.y + (cursor.y - center.y) * radius / d }
      : { x: center.x + radius, y: center.y };
  }
  return Number.isFinite(radius) && radius >= 0.2 && radius <= 1e8
    ? { center, radius, radialPoint, invalid } : null;
}

export function circleVertices({ center, radius }, count = 96) {
  return Array.from({ length: count }, (_, i) => ({
    x: center.x + radius * Math.cos(i * Math.PI * 2 / count),
    y: center.y + radius * Math.sin(i * Math.PI * 2 / count),
  }));
}
