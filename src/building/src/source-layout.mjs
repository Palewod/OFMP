import { sourceBuildings, sourceProfile } from './source-buildings.mjs';
import { polygonArea, polygonCentroid } from './geometry.mjs';
import { area, points, polygon, clip } from './parcel-geometry.mjs';
const layouts = new WeakMap();
function axisOf(ring) {
  let angle = 0,
    length = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1],
      b = ring[i],
      d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > length) {
      length = d;
      angle = Math.atan2(b.y - a.y, b.x - a.x);
    }
  }
  return angle;
}
function sources(pack) {
  if (layouts.has(pack)) return layouts.get(pack);
  const groups = new Map();
  for (const source of sourceBuildings(pack)) {
    const group = groups.get(source.template) || [];
    group.push(source);
    groups.set(source.template, group);
  }
  const result = [];
  for (const [index, buildings] of groups) {
    const ring = pack.templates[index].ring_dm.map(([x, y]) => ({ x: x / 10, y: y / 10 })),
      plot = polygonArea(ring);
    if (plot < 1 || buildings.length < 3) continue;
    const center = polygonCentroid(ring),
      original = buildings.map((b) => {
        return { ...b, local: b.ring.map((p) => ({ x: p.x + b.center.x - center.x, y: p.y + b.center.y - center.y })) };
      });
    result.push({
      index,
      buildings: original,
      area: plot,
      axis: axisOf(ring),
      footprint: buildings.reduce((s, b) => s + b.area, 0),
    });
  }
  layouts.set(pack, result);
  return result;
}
// Coherent rigid layouts are a fallback after complete-source matching fails.
// All retained buildings keep their true source shape and relative placement.
export function matchSourceLayout(
  pack,
  { available, point, environment, random = Math.random, candidatesOnly = false, excludeTemplateIndexes = [] } = {},
) {
  const parts = points(available);
  if (parts.length !== 1 || !environment) return null;
  const excluded = new Set(excludeTemplateIndexes);
  const target = parts[0][0],
    targetArea = area(available),
    center = polygonCentroid(target),
    axis = axisOf(target),
    profile = sourceProfile(pack),
    candidates = sources(pack)
      .filter((s) => !excluded.has(s.index) && s.area * 0.75 * 0.75 <= targetArea * 1.25 && s.area * 1.25 * 1.25 >= targetArea * 0.82)
      .map((s) => ({
        s,
        score: Math.abs(Math.log(s.area / targetArea)) + Math.abs(s.footprint / s.area - profile.coverage),
      }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 32),
    matches = [];
  for (const { s: source } of candidates) {
    const scale = Math.max(0.75, Math.min(1.25, Math.sqrt(targetArea / source.area)));
    for (const turn of [0, Math.PI, Math.PI / 2, -Math.PI / 2]) {
      const angle = axis - source.axis + turn,
        c = Math.cos(angle) * scale,
        s = Math.sin(angle) * scale,
        buildings = [],
        origins = [];
      let footprint = 0;
      for (const b of source.buildings) {
        const ring = b.local.map((p) => ({ x: center.x + p.x * c - p.y * s, y: center.y + p.x * s + p.y * c }));
        if (!environment.fits(ring, true)) continue;
        const box = (r) => ({
            minX: Math.min(...r.map((p) => p.x)),
            minY: Math.min(...r.map((p) => p.y)),
            maxX: Math.max(...r.map((p) => p.x)),
            maxY: Math.max(...r.map((p) => p.y)),
          }),
          bounds = box(ring);
        if (
          buildings.some((other) => {
            const b = box(other);
            return (
              bounds.minX < b.maxX &&
              bounds.maxX > b.minX &&
              bounds.minY < b.maxY &&
              bounds.maxY > b.minY &&
              area(clip.intersection([polygon([ring])], [polygon([other])])) > 0.003
            );
          })
        )
          continue;
        buildings.push(ring);
        origins.push({ template: source.index, building: b.building, tags: { ...b.tags } });
        footprint += b.area * scale * scale;
      }
      const retention = footprint / (source.footprint * scale * scale),
        coverage = footprint / targetArea;
      if (
        buildings.length < 3 ||
        retention < 0.8 ||
        buildings.length < source.buildings.length * 0.7 ||
        coverage < Math.max(0.22, profile.coverage * 0.78)
      )
        continue;
      matches.push({
        buildings,
        source: origins,
        score: Math.abs(Math.log(coverage / profile.coverage)) + (1 - retention) * 2,
        coverage,
        retention,
        scale,
        angle,
      });
    }
  }
  if (!matches.length) return null;
  const best = Math.min(...matches.map((m) => m.score)),
    eligible = matches.filter((m) => m.score < best + 0.18);
  if (candidatesOnly)
    return eligible.map((m) => ({
      buildings: m.buildings,
      source: m.source,
      coverage: m.coverage,
      retention: m.retention,
      strategy: 'source-layout-fallback',
    }));
  const chosen = eligible[Math.floor(Math.max(0, Math.min(0.999999, random())) * eligible.length)];
  return {
    buildings: chosen.buildings,
    source: chosen.source,
    coverage: chosen.coverage,
    retention: chosen.retention,
    strategy: 'source-layout-fallback',
  };
}
