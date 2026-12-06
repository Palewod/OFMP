import {
  parcelIndex,
  faceContains,
  physicalLandFaceAt,
  constrainedLandFaceAt,
  contextualLandFaceAt,
} from './parcels.js';
import { contains } from './geometry.js';
import { snapshotFeaturesNear } from './snapshot-index.js';
const featureBounds = new WeakMap();
function bounds(rings) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of rings)
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  return { minX, minY, maxX, maxY };
}
function featureBox(feature) {
  let b = featureBounds.get(feature);
  if (!b) {
    b = bounds(feature.rings);
    featureBounds.set(feature, b);
  }
  return b;
}
// Full source polylines are retained. A regional face is accepted only when
// its entire bounds fit within the examined neighbourhood: no cropped frame
// or missing road outside the query can masquerade as a complete block.
export function regionalIndex(
  snapshot,
  options,
  mode,
  point,
  {
    rings = null,
    cache = new Map(),
    cacheKey = '',
    graphCache = new Map(),
    onStage = () => {},
    tryBuildingEdge = null,
  } = {},
) {
  const requestedBounds = rings?.length ? bounds(rings) : null;
  const contained = (box, face) => {
    const f = bounds([face.ring]);
    return (
      f.minX >= box.minX - 0.001 &&
      f.maxX <= box.maxX + 0.001 &&
      f.minY >= box.minY - 0.001 &&
      f.maxY <= box.maxY + 0.001
    );
  };
  for (const index of [...cache.values()].reverse()) {
    if (index.queryKey !== cacheKey || !index.coverage) continue;
    const box = index.coverage;
    if (point.x < box.minX || point.x > box.maxX || point.y < box.minY || point.y > box.maxY) continue;
    if (
      requestedBounds &&
      (requestedBounds.minX < box.minX ||
        requestedBounds.maxX > box.maxX ||
        requestedBounds.minY < box.minY ||
        requestedBounds.maxY > box.maxY)
    )
      continue;
    if (index.fullCoverage && !index.physicalOnly) {
      index.options = options;
      return index;
    }
    const face = index.faces
      .filter((face) => faceContains(face, point))
      .sort((a, b) => a.centerlineAreaM2 - b.centerlineAreaM2)[0];
    if (face && contained(box, face)) {
      index.options = options;
      return index;
    }
  }
  const tile = 512,
    tx = Math.floor(point.x / tile),
    ty = Math.floor(point.y / tile),
    range = rings?.length ? bounds(rings) : { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
  let completeTopology;
  for (let grow = 128; ; grow *= 2) {
    const box = {
      minX: Math.max(0, Math.min(tx * tile, range.minX) - grow),
      minY: Math.max(0, Math.min(ty * tile, range.minY) - grow),
      maxX: Math.min(snapshot.extent.width, Math.max((tx + 1) * tile, range.maxX) + grow),
      maxY: Math.min(snapshot.extent.height, Math.max((ty + 1) * tile, range.maxY) + grow),
    };
    const full =
        box.minX === 0 && box.minY === 0 && box.maxX === snapshot.extent.width && box.maxY === snapshot.extent.height,
      key = cacheKey + ':' + [box.minX, box.minY, box.maxX, box.maxY].join(',');
    let index = cache.get(key);
    if (!index) {
      const subset = { ...snapshot, features: snapshotFeaturesNear(snapshot, box) };
      index = parcelIndex(subset, options, mode, onStage, graphCache);
      index.queryKey = cacheKey;
      index.coverage = box;
      index.fullCoverage = full;
      cache.set(key, index);
      while (cache.size > 8) cache.delete(cache.keys().next().value);
    }
    index.options = options;
    let face = index.faces
      .filter((f) => faceContains(f, point))
      .sort((a, b) => a.centerlineAreaM2 - b.centerlineAreaM2)[0];
    if (mode === 'building' && (!face || !contained(box, face)) && tryBuildingEdge?.(index)) return index;
    if ((!face || !contained(box, face)) && mode === 'land') {
      // A complete room bounded by actual road surfaces proves itself locally.
      // Try it before building the entire map's centre-line arrangement. The
      // recovery rejects every room touching a temporary search-window edge.
      const completeLocal = physicalLandFaceAt(index, point);
      if (completeLocal) {
        onStage('local-physical-land-face');
        return index;
      }
      const coarse = face;
      // Physical recovery obeys exactly the same neighbourhood as the normal
      // graph. A complete room larger than the first window only requires
      // expansion; it must not trigger buffering every building on the map.
      // physicalLandFaceAt rejects any result touching an artificial edge.
      {
        const completeKey = cacheKey + ':complete-land-topology';
        completeTopology ??= cache.get(completeKey);
        if (!completeTopology) {
          completeTopology = parcelIndex(snapshot, options, mode, onStage, graphCache, { deferExclusions: true });
          cache.set(completeKey, completeTopology);
        }
        const completeFace = completeTopology.faces
          .filter((f) => faceContains(f, point))
          .sort((a, b) => a.centerlineAreaM2 - b.centerlineAreaM2)[0];
        if (completeFace) {
          // The complete road graph proves the real enclosing face. Retrieve
          // its local objects once; do not rebuild a sequence of increasingly
          // large physical arrangements just to discover the same boundary.
          const b = bounds([completeFace.ring]),
            padding = Math.max(32, index.maxRoadRadius + (Number(options.setback) || 0) + 2),
            coverage = {
              minX: Math.max(0, b.minX - padding),
              minY: Math.max(0, b.minY - padding),
              maxX: Math.min(snapshot.extent.width, b.maxX + padding),
              maxY: Math.min(snapshot.extent.height, b.maxY + padding),
            };
          const subset = { ...snapshot, features: snapshotFeaturesNear(snapshot, coverage) };
          const wide = parcelIndex(subset, options, mode, onStage, graphCache, {
            physicalOnly: true,
            topology: completeTopology.topology,
            roadGeometry: completeTopology,
          });
          wide.faces = [...new Set([...completeTopology.faces.filter((f) => contained(coverage, f)), completeFace])];
          wide.coverage = coverage;
          wide.fullCoverage =
            coverage.minX === 0 &&
            coverage.minY === 0 &&
            coverage.maxX === snapshot.extent.width &&
            coverage.maxY === snapshot.extent.height;
          wide.queryKey = cacheKey;
          cache.set(cacheKey + ':proved-face', wide);
          onStage('proved-land-face');
          return wide;
        }
      }
      let openTopology = options.ignoreLowRoads && !coarse;
      if (!options.ignoreLowRoads && options.excludeBuildings) {
        // Prove whether a real complete block exists before repeatedly
        // buffering larger urban windows. This graph excludes no buildings
        // and is cheap to retain; a locally missing distant road is never
        // enough to classify a genuinely closed block as an open urban site.
        const completeKey = cacheKey + ':complete-land-topology';
        completeTopology ??= cache.get(completeKey);
        if (!completeTopology) {
          completeTopology = parcelIndex(snapshot, options, mode, onStage, graphCache, { deferExclusions: true });
          cache.set(completeKey, completeTopology);
          while (cache.size > 8) cache.delete(cache.keys().next().value);
        }
        const completeFace = completeTopology.faces
          .filter((f) => faceContains(f, point))
          .sort((a, b) => a.centerlineAreaM2 - b.centerlineAreaM2)[0];
        openTopology = !completeFace;
        onStage('complete-land-topology');
      }
      face = options.excludeBuildings
        ? constrainedLandFaceAt(index, point, { contextual: openTopology })
        : physicalLandFaceAt(index, point);
      if (face) return index;
      if (openTopology && options.excludeBuildings && contextualLandFaceAt(index, point)) return index;
    }
    if (full) return index;
    if (face) {
      const f = bounds([face.ring]);
      if (
        f.minX >= box.minX - 0.001 &&
        f.maxX <= box.maxX + 0.001 &&
        f.minY >= box.minY - 0.001 &&
        f.maxY <= box.maxY + 0.001
      )
        return index;
    }
  }
}
