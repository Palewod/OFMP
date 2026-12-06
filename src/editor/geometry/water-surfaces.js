import '../../vendor/polygon-clipping.js';
import { BoundsIndex } from '../render/bounds-index.js';
import { bounds, pointInPolygon, polygonArea } from './line-math.js';
import { ringPoints, boxRegion, geometryInRegion } from './rings.js';
import { paintClass } from './paint-order.js';

const clip = globalThis.polygonClipping;
export const isLandSurface = (feature) => feature?.geometry === 'polygon' && feature.category === 'island';
export function isWaterCutout(project, feature, zoom = null) {
  return isLandSurface(feature) && paintClass(feature, project, zoom) === 'water';
}
export function waterDragDependencies(project,features) {
  return features.some(f=>isLandSurface(f)||isWaterSurface(f))
    ? project.features.filter(f=>isLandSurface(f)||isWaterSurface(f))
    : [];
}
// These are the polygon selectors used by OSM Carto's water-areas and
// marinas-area layers.  Keeping them in the same surface path makes their
// shoreline clipping, interior hit testing and island subtraction identical
// to natural=water polygons.
const WATER_SURFACE_CATEGORIES = new Set([
  'water', 'sea', 'reservoir', 'basin', 'reservoir_land', 'riverbank', 'dock', 'marina',
]);
export const isWaterSurface = (feature) =>
  feature?.geometry === 'polygon' && WATER_SURFACE_CATEGORIES.has(feature.category);

const open = (geometry) =>
  geometry.map((surface) =>
    surface.map((ring) => {
      const first = ring[0],
        last = ring.at(-1),
        closed = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
      return (closed ? ring.slice(0, -1) : ring).map(([x, y]) => ({ x, y }));
    }),
  );
function subtractLand(surface, lands) {
  let geometry = [surface];
  for (let start = 0; start < lands.length && geometry.length; start += 256)
    geometry = clip.difference(geometry, ...lands.slice(start, start + 256).map(land => land.polygon));
  return geometry;
}
const record = (project, feature) => {
  const rings = ringPoints(project, feature),
    outer = rings[0] || [];
  return {
    feature,
    polygon: rings.map(ring => ring.map(point => [point.x, point.y])),
    area: polygonArea(outer),
    box: bounds(outer),
  };
};

// Land is a negative water surface. The result is real multipolygon geometry,
// shared by painting and hit-testing, rather than an SVG mask laid over a
// separately selectable sea. A smaller water surface inside land (a lake on
// an island) paints later as its own positive surface and is therefore not
// removed by the containing, larger land polygon.
export function waterSurfaceLayout(project, features = project.features, zoom = null, { forHit = false } = {}) {
  const lands = features.filter(feature => isWaterCutout(project, feature, zoom))
    .map((feature) => record(project, feature));
  const index = new BoundsIndex();
  for (const land of lands) index.insert(land, land.box);
  const result = new Map();
  const uncut = new Set();
  // Editing gaps belong to the boundary editor, not the physical water area.
  for (const feature of features.filter(isWaterSurface)) {
    if (forHit && !lands.length && !feature.openPath && !feature.extensions?.boundaryGaps?.length) {
      uncut.add(feature.id);
      continue;
    }
    const source = record(project, feature);
    // Sweep the water boundary once. Repeating the same sweep for every
    // island dominates a shoreline node drag in a populated coastal map.
    const cuts = paintClass(feature, project, zoom) === 'water'
      ? index.query(source.box).filter(land => land.area < source.area - 1e-7)
      : [];
    if (forHit && !cuts.length && !feature.openPath && !feature.extensions?.boundaryGaps?.length) {
      uncut.add(feature.id);
      continue;
    }
    result.set(feature.id, open(subtractLand(source.polygon, cuts)));
  }
  return { surfaces: result, lands, uncut };
}

export function oceanSurface(project, layout) {
  const outer = [
    [0, 0],
    [project.extent.width, 0],
    [project.extent.width, project.extent.height],
    [0, project.extent.height],
  ];
  return open(subtractLand([outer], layout.lands));
}

export function surfacePath(geometry) {
  return (geometry || [])
    .map((surface) =>
      surface
        .map((ring) => ring.map((point, index) => `${index ? 'L' : 'M'}${point.x},${point.y}`).join(' ') + ' Z')
        .join(' '),
    )
    .join(' ');
}

export function containsWaterSurface(layout, feature, point) {
  const surfaces = layout.surfaces.get(feature.id);
  if (!surfaces) return false;
  return surfaces.some(
    (surface) => pointInPolygon(point, surface[0]) && !surface.slice(1).some((hole) => pointInPolygon(point, hole)),
  );
}

export function waterSurfaceInBox(layout, feature, box, fullyInside = false) {
  return waterSurfaceInRegion(layout, feature, boxRegion(box), fullyInside);
}
export function waterSurfaceInRegion(layout, feature, region, fullyInside = false) {
  const surfaces = layout.surfaces.get(feature.id) || [];
  const test = (surface) => geometryInRegion(surface, region, { closed: true, filled: true, fullyInside });
  return surfaces.length > 0 && (fullyInside ? surfaces.every(test) : surfaces.some(test));
}

// Land has no selectable interior: it is the boundary of a negative water
// surface. This keeps click and box selection consistent with the geometry
// that is actually painted.
export function landBoundaryInBox(project, feature, box, fullyInside = false) {
  return landBoundaryInRegion(project, feature, boxRegion(box), fullyInside);
}
export function landBoundaryInRegion(project, feature, region, fullyInside = false) {
  return geometryInRegion(ringPoints(project, feature), region, { closed: true, fullyInside });
}
