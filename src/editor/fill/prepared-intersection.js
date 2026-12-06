import { clip, points, contains } from "./geometry.js";
import { bounds } from "../geometry/line-math.js";
import { BoundsIndex } from "../render/bounds-index.js";
import {
  nativePrepareRoads,
  nativeRoadCollision,
  nativeSegmentQuery,
  nativeContains,
  nativeDisposeRoads,
} from "../../geometry-native/index.mjs";

// Both operands are canonical millimetre-grid polygons returned by clipping
// or offsetting. With no mask boundary in the subject's entire bounding box,
// that box belongs to a single inside/outside component. Near any boundary
// (including a hole or an island) retain the complete clipping calculation.
export function prepareCanonicalIntersection(mask) {
  const rings = points(mask),
    edges = [],
    components = new BoundsIndex();
  for (let i = 0; i < rings.length; i++) components.insert(i, bounds(rings[i][0]));
  for (const poly of rings)
    for (const ring of poly)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length];
        if (a.x === b.x && a.y === b.y) continue;
        edges.push({
          a,
          b,
          minX: Math.min(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxX: Math.max(a.x, b.x),
          maxY: Math.max(a.y, b.y),
        });
      }
  const index = nativePrepareRoads(
    rings.flatMap((poly) =>
      poly.map((ring) => ({ points: [...ring, ring[0]], widthM: 0 })),
    ),
  );
  let disposed = false;
  return {
    intersection(subject) {
      if (disposed) throw Error("Intersection index has been released");
      if (!subject.length || !edges.length) return [];
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const poly of subject)
        for (const ring of poly)
          for (const [x, y] of ring) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
      const box = {
          minX: minX - 0.002,
          minY: minY - 0.002,
          maxX: maxX + 0.002,
          maxY: maxY + 0.002,
        },
        touches =
          (index && nativeSegmentQuery(index.index, box, 1)) ??
          edges.some(
            (e) =>
              e.minX <= box.maxX &&
              e.maxX >= box.minX &&
              e.minY <= box.maxY &&
              e.maxY >= box.minY,
          );
      if (touches) {
        if (
          !index ||
          subject.some(
            (poly) =>
              nativeRoadCollision(
                index,
                poly[0].map(([x, y]) => ({ x, y })),
                0.002,
              ) !== false,
          )
        ) {
          const candidates = components.query({ x: box.minX, y: box.minY, x2: box.maxX, y2: box.maxY });
          if (!candidates.length) return [];
          const localMask = candidates.length === mask.length ? mask : candidates.sort((a, b) => a - b).map((i) => mask[i]);
          return clip.intersection(subject, localMask);
        }
      }
      return subject.filter((poly) => {
        const first = poly[0]?.[0];
        if (!first) return false;
        const point = { x: first[0], y: first[1] };
        return (
          (index && nativeContains(index.index, point)) ??
          rings.some((poly) => contains(poly, point))
        );
      });
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        nativeDisposeRoads(index);
      }
    },
  };
}
