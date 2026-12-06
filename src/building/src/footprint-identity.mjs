import { polygon, clip, area } from './parcel-geometry.mjs';
const bounds = (ring) =>
  ring.reduce(
    (box, q) => ({
      minX: Math.min(box.minX, q.x),
      maxX: Math.max(box.maxX, q.x),
      minY: Math.min(box.minY, q.y),
      maxY: Math.max(box.maxY, q.y),
    }),
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
  );
// Compare final geometry, independent of source IDs, ring start vertex and
// direction. Duplicate records in a template library are common.
export function sameBuildingFootprint(a, b) {
  if (!a?.length || !b?.length) return false;
  const x = bounds(a),
    y = bounds(b);
  if (Object.keys(x).some((key) => Math.abs(x[key] - y[key]) > 0.01)) return false;
  const left = [polygon([a])],
    right = [polygon([b])];
  return area(clip.difference(left, right)) + area(clip.difference(right, left)) < 0.01;
}
