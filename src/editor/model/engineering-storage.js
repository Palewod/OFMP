// Engineering references are document data, independent of generated paths.
// Keep complete support chains when cropping: trimming a support to the crop
// would invalidate its dependent transition curves.
import { geographicCoordinate, projectCoordinate } from '../../planet/coordinates.js';
const scopes = ['road', 'rail'];
const lengths = new Set(['radius', 'length', 'parameter', 'minimumRadius', 'minimumSpiralLength', 'maximumTransitionLength']);
const curvatures = new Set(['k0', 'k1', 'curvature']);

export function transformEngineering(
  value,
  { x = 0, y = 0, scale = 1, pointMap = null, angleMap = null } = {},
) {
  const walk = (v, key = '') => {
    if (Array.isArray(v)) return v.map((item) => walk(item, key));
    if (v && typeof v === 'object') {
      const result = Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
      if (Number.isFinite(v.x) && Number.isFinite(v.y)) {
        const point = pointMap ? pointMap(v) : v;
        result.x = x + point.x * (pointMap ? 1 : scale);
        result.y = y + point.y * (pointMap ? 1 : scale);
      }
      return result;
    }
    if (typeof v === 'number')
      return angleMap && ['angle', 'startAngle', 'endAngle', 'radiusAngle'].includes(key)
        ? angleMap(v)
        : lengths.has(key)
          ? v * scale
          : curvatures.has(key)
            ? v / scale
            : key === 'maximumCurvatureRate'
              ? v / (scale * scale)
            : v;
    return v;
  };
  return walk(value);
}

const frameKeys = ['radius', 'flattening', 'crs', 'editorProjection', 'centralMeridian'];
const frame = (planet) => Object.fromEntries(frameKeys.map((key) => [key, planet[key]]));
function guideInProjection(guide, source, projection) {
  const previous =
    guide.coordinateFrame || source.extensions.engineeringProjection || source.extensions.planet;
  if (!previous || !projection || frameKeys.every((key) => previous[key] === projection[key])) {
    const copy = structuredClone(guide);
    delete copy.coordinateFrame;
    return copy;
  }
  const pointMap = (point) => {
    const geo = geographicCoordinate(point, previous);
    return projectCoordinate(geo.longitude, geo.latitude, projection);
  };
  const anchor = guide.center || guide.a || guide.startPose || guide.points?.[0] || guide.controls?.[0];
  if (!anchor) throw Error('工程参考线缺少坐标，无法转换投影');
  const a = pointMap(anchor),
    x = pointMap({ x: anchor.x + 1, y: anchor.y }),
    y = pointMap({ x: anchor.x, y: anchor.y + 1 });
  const determinant = (x.x - a.x) * (y.y - a.y) - (x.y - a.y) * (y.x - a.x);
  const scale = Math.max(1e-12, Math.sqrt(Math.abs(determinant)));
  const angleMap = (angle) =>
    Math.atan2(
      Math.cos(angle) * (x.y - a.y) + Math.sin(angle) * (y.y - a.y),
      Math.cos(angle) * (x.x - a.x) + Math.sin(angle) * (y.x - a.x),
    );
  const copy = transformEngineering(guide, { pointMap, angleMap, scale });
  delete copy.coordinateFrame;
  if (determinant < 0 && typeof copy.clockwise === 'boolean') copy.clockwise = !copy.clockwise;
  return copy;
}

export function copyEngineering(source, target, transform = {}, featureIds = null) {
  if (!source.extensions?.engineeringGuides) return;
  const projection = transform.projection || source.extensions.planet;
  target.extensions.engineeringGuides = Object.fromEntries(
    scopes.map((scope) => [
      scope,
      (source.extensions.engineeringGuides[scope] || []).map((g) =>
        transformEngineering(guideInProjection(g, source, projection), transform),
      ),
    ]),
  );
  const routes = structuredClone(source.extensions.engineeringRouteIndex || {});
  for (const scope of scopes)
    for (const [id, owners] of Object.entries(routes[scope] || {}))
      routes[scope][id] = owners.flatMap((owner) => featureIds?.get(owner) || (!featureIds ? [owner] : []));
  target.extensions.engineeringRouteIndex = routes;
}

export function importEngineering(source, target, transform, featureIds, preserveIds = false) {
  if (!source.extensions?.engineeringGuides) return;
  const stored = (target.extensions.engineeringGuides ??= { road: [], rail: [] });
  const routes = (target.extensions.engineeringRouteIndex ??= { road: {}, rail: {} });
  const origin = source.extensions.engineeringOrigin;
  const writeback = origin?.projectId === target.id;
  const ids = new Map();
  for (const scope of scopes)
    for (const g of source.extensions.engineeringGuides[scope] || [])
      ids.set(g.id, writeback || preserveIds ? g.id : crypto.randomUUID());
  for (const scope of scopes) {
    stored[scope] ??= [];
    routes[scope] ??= {};
    const baseline = new Map((origin?.baseline?.[scope] || []).map((g) => [g.id, g]));
    const input = source.extensions.engineeringGuides[scope] || [];
    if (writeback) {
      const removed = new Set(
        (origin.guideIds?.[scope] || []).filter((id) => !input.some((g) => g.id === id)),
      );
      stored[scope] = stored[scope].filter((g) => !removed.has(g.id));
      for (const id of removed) delete routes[scope][id];
    }
    for (const original of input) {
      const id = ids.get(original.id),
        index = stored[scope].findIndex((g) => g.id === id);
      const unchanged = writeback && JSON.stringify(original) === JSON.stringify(baseline.get(original.id));
      if (!unchanged || index < 0) {
        const g = transformEngineering(
          guideInProjection(original, source, source.extensions.planet),
          transform,
        );
        const projection = writeback ? origin.projection : target.extensions.planet;
        if (projection) g.coordinateFrame = frame(projection);
        g.id = id;
        for (const key of ['from', 'to', 'sourcePath'])
          if (typeof g[key] === 'string') g[key] = ids.get(g[key]) || featureIds.get(g[key]) || g[key];
        for (const control of g.controls || [])
          if (ids.has(control.guideId)) control.guideId = ids.get(control.guideId);
        if (index < 0) stored[scope].push(g);
        else stored[scope][index] = g;
      }
      if (unchanged && index >= 0 && featureIds.has(original.sourcePath))
        stored[scope][index].sourcePath = featureIds.get(original.sourcePath);
      if (!preserveIds) {
        const owners = source.extensions.engineeringRouteIndex?.[scope]?.[original.id] || [];
        const mapped = owners.flatMap((owner) => featureIds.get(owner) || []);
        routes[scope][id] = [...new Set([...(writeback ? routes[scope][id] || [] : []), ...mapped])];
      }
    }
    if (preserveIds)
      for (const [id, owners] of Object.entries(source.extensions.engineeringRouteIndex?.[scope] || {}))
        routes[scope][id] = [...owners];
  }
  const importedIds = new Set(featureIds.values());
  const liveIds = new Set([
    ...target.features.map((f) => f.id),
    ...Object.keys(target.extensions.planetAtlas?.features || {}),
  ]);
  if (!preserveIds)
    for (const scope of scopes)
      for (const [id, owners] of Object.entries(routes[scope] || {}))
        routes[scope][id] = owners.filter((id) => liveIds.has(id));
  for (const f of target.features) {
    if (!importedIds.has(f.id)) continue;
    if (f.extensions?.engineeringGuideIds)
      f.extensions.engineeringGuideIds = f.extensions.engineeringGuideIds.map((id) => ids.get(id) || id);
  }
}
