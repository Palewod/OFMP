import { parcelIndex, buildingFreeChoices, roadsNear, pointOnPhysicalRoute } from './parcels.js';
import { snapshotFeaturesNear } from './snapshot-index.js';
import { majorRoads } from './options.js';
import { polygon, points, clip, area, contains, lineBuffer } from './geometry.js';
import { physicalRooms, differenceInCells } from './physical-rooms.js';
import { previewGenerationTarget } from './generation-target.js';

// A connected free component inside a complete local constraint window is a
// subset of the full component. Its area is a lower bound, so exceeding the
// existing city-edge threshold proves that searching farther is unnecessary.
// Only the real road-led edge patch is returned, never the computation frame.
export function localCityEdge(
  snapshot,
  options,
  point,
  targetSeed,
  { cache = new Map(), cacheKey = '', onStage = () => {}, preparedIndex = null, recoverRooms = false } = {},
) {
  const radius = Math.max(512, options.edgeLength + options.edgeDepth + 220),
    extent = snapshot.extent,
    box = preparedIndex?.coverage || {
      minX: Math.max(0, point.x - radius),
      minY: Math.max(0, point.y - radius),
      maxX: Math.min(extent.width, point.x + radius),
      maxY: Math.min(extent.height, point.y + radius),
    },
    key =
      cacheKey +
      ':edge:' +
      JSON.stringify([
        box,
        options.maxBlockArea,
        options.edgeLength,
        options.edgeDepth,
        options.roadClearance,
        options.pathClearance,
      ]);
  let index = preparedIndex || cache.get(key);
  if (!index) {
    index = parcelIndex(
      {
        ...snapshot,
        features: snapshotFeaturesNear(snapshot, box, options.buildingGap + options.buildingClearance + 20),
      },
      options,
      'building',
      onStage,
      null,
      { physicalOnly: true },
    );
    cache.set(key, index);
    while (cache.size > 8) cache.delete(cache.keys().next().value);
  }
  index.options = options;
  index.cityEdgeUnavailable = false;
  if (pointOnPhysicalRoute(index, point, new Set(['road', 'path', 'rail', 'waterLine'])))
    return { index, target: null, plan: null, blocked: true };
  // These are the same exclusions parcelAt applies later. A component which
  // contains the pointer cannot reappear by inspecting more distant roads.
  // Commit still gets its existing single-building fallback against actual
  // footprints; a soft cluster gap is not treated as a physical building.
  if ([...index.groups, ...index.wet, ...index.existing].some((poly) => contains(points([poly])[0], point)))
    return { index, target: null, plan: null, blocked: true };
  if (!index.cityFree) {
    const masks = [];
    for (const road of index.roads) {
      if (options.ignoreLowRoads && (road.role === 'path' || (road.role === 'road' && !majorRoads.has(road.category))))
        continue;
      masks.push(
        ...lineBuffer(road.points, Math.max(0.001, road.widthM / 2), { startCap: road.startCap, endCap: road.endCap }),
      );
    }
    let free = physicalRooms(box.maxX - box.minX, box.maxY - box.minY, masks, 512, { x: box.minX, y: box.minY });
    if (index.wet.length) free = differenceInCells(free, index.wet);
    if (index.existing.length) free = differenceInCells(free, index.existing);
    if (index.groups.length) free = differenceInCells(free, index.groups);
    index.cityFree = free;
  }
  const component = points(index.cityFree).find((r) => contains(r, point));
  if (!component) {
    onStage('edge-proof-no-free-component');
    return null;
  }
  const complete = (geometry) =>
    !points(geometry)
      .flat(2)
      .some(
        (p) =>
          p.x <= box.minX + (box.minX > 0 ? options.minWidth + 1 : 0.002) ||
          p.x >= box.maxX - (box.maxX < extent.width ? options.minWidth + 1 : 0.002) ||
          p.y <= box.minY + (box.minY > 0 ? options.minWidth + 1 : 0.002) ||
          p.y >= box.maxY - (box.maxY < extent.height ? options.minWidth + 1 : 0.002),
      );
  const rawComplete = complete([polygon(component)]),
    rawArea = area([polygon(component)]);
  if (rawArea <= options.maxBlockArea && !(recoverRooms && rawComplete)) {
    onStage('edge-proof-partial-small-component');
    return null;
  }
  // Apply the same occupied-room and ignored-road rules before using this
  // lower bound. A narrow link to a distant garden cannot inflate the proof.
  const occupied = index.buildingFootprints.some((b) => area(clip.intersection([polygon(component)], b.shape)) > 0.01),
    choices = buildingFreeChoices(index, [polygon(component)], occupied),
    selected = choices.find((g) => points(g).some((r) => contains(r, point)));
  if (!selected) {
    onStage('edge-proof-no-usable-component');
    return recoverRooms && rawComplete ? { index, target: null, plan: null, blocked: true } : null;
  }
  const parts = points(selected),
    rings = parts.flat(),
    target = { geometry: selected, rings, parts, area: area(selected), sourceArea: rawArea, roads: roadsNear(index, rings) },
    plan = previewGenerationTarget(index, target, point, targetSeed);
  if (recoverRooms && complete(selected)) {
    onStage('physical-building-room');
    return { index, target, plan };
  }
  if (rawArea <= options.maxBlockArea) {
    onStage('edge-proof-split-small-component');
    return null;
  }
  if (!plan?.edge) {
    index.cityEdgeUnavailable = true;
    onStage('edge-proof-no-fringe');
    return null;
  }
  for (const p of plan.target.rings.flat())
    if (p.x <= box.minX + 0.01 || p.x >= box.maxX - 0.01 || p.y <= box.minY + 0.01 || p.y >= box.maxY - 0.01)
      return null;
  onStage('local-city-edge-proof');
  return { index, target, plan };
}
