import { polygonArea, polygonCentroid, cleanRing, selfIntersects } from './geometry.mjs';
const pools = new WeakMap();
const ancillary = new Set([
  'roof',
  'garage',
  'garages',
  'shed',
  'carport',
  'allotment_house',
  'greenhouse',
  'hut',
  'outhouse',
]);
export function sourceRing(building) {
  return cleanRing((building.ring_dm || []).map(([x, y]) => ({ x: x / 10, y: y / 10 })));
}
export function isPrimaryBuilding(building, ring = sourceRing(building)) {
  return !ancillary.has(String(building.tags?.building || '').toLowerCase()) && polygonArea(ring) >= 12;
}
export function sourceBuildings(pack) {
  if (pools.has(pack)) return pools.get(pack);
  const result = [];
  for (const [template, t] of pack.templates.entries()) {
    const boundary = (t.ring_dm || []).map(([x, y]) => ({ x: x / 10, y: y / 10 })),
      streets = [
        boundary,
        ...(t.internal_roads || []).map((r) => (r.points_dm || []).map(([x, y]) => ({ x: x / 10, y: y / 10 }))),
      ];
    for (const [building, b] of t.buildings.entries()) {
      const source = sourceRing(b);
      if (!isPrimaryBuilding(b, source) || selfIntersects(source)) continue;
      const center = polygonCentroid(source),
        ring = source.map((p) => ({ x: p.x - center.x, y: p.y - center.y }));
      let edge = null,
        front = null;
      for (let i = 1; i < source.length; i++) {
        const a = source[i - 1],
          z = source[i],
          length = Math.hypot(z.x - a.x, z.y - a.y);
        if (!edge || length > edge.length) edge = { length, angle: Math.atan2(z.y - a.y, z.x - a.x) };
      }
      for (const street of streets)
        for (let i = 1; i < street.length; i++) {
          const a = street[i - 1],
            z = street[i],
            dx = z.x - a.x,
            dy = z.y - a.y,
            t = Math.max(0, Math.min(1, ((center.x - a.x) * dx + (center.y - a.y) * dy) / (dx * dx + dy * dy || 1))),
            x = a.x + t * dx - center.x,
            y = a.y + t * dy - center.y,
            d = Math.hypot(x, y);
          if (d > 1e-6 && (!front || d < front.d)) front = { d, angle: Math.atan2(y, x) };
        }
      const axis = edge?.angle || 0,
        c = Math.cos(axis),
        s = Math.sin(axis),
        xs = ring.map((p) => p.x * c + p.y * s),
        ys = ring.map((p) => -p.x * s + p.y * c),
        width = Math.max(...xs) - Math.min(...xs),
        height = Math.max(...ys) - Math.min(...ys),
        area = polygonArea(ring);
      const toward = front?.angle ?? axis + Math.PI / 2;
      let wallFront = toward,
        bestAlignment = -Infinity;
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1],
          b = ring[i],
          length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < (edge?.length || 0) * 0.4) continue;
        const normal = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
        for (const angle of [normal, normal + Math.PI]) {
          const alignment = Math.cos(angle - toward);
          if (alignment > bestAlignment) {
            bestAlignment = alignment;
            wallFront = angle;
          }
        }
      }
      result.push({
        ring,
        center,
        area,
        axis,
        frontAngle: wallFront,
        width,
        height,
        aspect: Math.max(width, height) / Math.max(0.1, Math.min(width, height)),
        fill: area / Math.max(0.1, width * height),
        template,
        building,
        tags: { ...b.tags },
      });
    }
  }
  result.sort((a, b) => a.area - b.area || a.template - b.template || a.building - b.building);
  pools.set(pack, result);
  return result;
}

const profiles = new WeakMap();
export function sourceProfile(pack) {
  if (profiles.has(pack)) return profiles.get(pack);
  const pool = sourceBuildings(pack),
    coverage = [];
  for (const template of pack.templates) {
    const boundary = (template.ring_dm || []).map(([x, y]) => ({ x: x / 10, y: y / 10 })),
      plot = polygonArea(boundary);
    if (plot <= 0) continue;
    const occupied = template.buildings.reduce((sum, b) => {
      const ring = sourceRing(b);
      return sum + (isPrimaryBuilding(b, ring) ? polygonArea(ring) : 0);
    }, 0);
    if (occupied > 0) coverage.push(Math.min(0.8, occupied / plot));
  }
  coverage.sort((a, b) => a - b);
  const total = pool.reduce((sum, s) => sum + s.area, 0);
  let accumulated = 0,
    typicalArea = 100;
  for (const s of pool) {
    accumulated += s.area;
    if (accumulated >= total * 0.45) {
      typicalArea = s.area;
      break;
    }
  }
  const profile = {
    typicalArea,
    coverage: Math.max(0.12, Math.min(0.6, coverage[Math.floor(coverage.length / 2)] || 0.3)),
  };
  profiles.set(pack, profile);
  return profile;
}

const rows = new WeakMap();
export function rowSourceBuildings(pack) {
  if (rows.has(pack)) return rows.get(pack);
  const pool = sourceBuildings(pack),
    residential = new Set(['detached', 'house', 'semidetached_house', 'terrace', 'bungalow']);
  const houses =
    pack.styleFamily === 'north-america'
      ? pool.filter((s) => residential.has(s.tags.building) && Math.min(s.width, s.height) >= 4)
      : pool;
  const selected = houses.length >= 8 ? houses : pool;
  const normalized = selected.map((source) => {
    // A row has one visual axis. Source blocks sometimes put a side wall
    // beside their nearest street, so their inferred facade alone can turn
    // alternating houses by ninety degrees. Keep that original facade for
    // single/gap placement; rows normalize the long footprint axis instead.
    const longAxis = source.axis + (source.height > source.width ? Math.PI / 2 : 0),
      rowFrontAngle = longAxis + (Math.cos(longAxis - source.frontAngle) < 0 ? Math.PI : 0);
    return { ...source, rowFrontAngle };
  });
  rows.set(pack, normalized);
  return normalized;
}
