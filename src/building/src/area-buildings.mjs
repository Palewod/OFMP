import { planStreetRow } from './row-buildings.mjs';
import { points, polygon, area, simplifyRing } from './parcel-geometry.mjs';
export function planAreaBuildings(
  pool,
  profile,
  pack,
  available,
  point,
  env,
  { random = Math.random, maxBuildings = 200, houseGap = 3, ...settings } = {},
) {
  const commercial = String(pack.styleFamily || '').includes('commercial'),
    typical = profile.typicalArea;
  const representatives = pool.filter((s) => s.area >= Math.max(20, typical * 0.4) && s.area <= typical * 4);
  if (!representatives.length) return { buildings: [], source: [] };
  const targetArea = area(available),
    limit = Math.min(maxBuildings, Math.max(1, Math.ceil((targetArea * profile.coverage) / Math.max(20, typical)))),
    gap = commercial ? Math.min(0.6, houseGap) : houseGap;
  const buildings = [],
    source = [],
    polys = points(available),
    outer = polys.flatMap((p) => p[0]);
  const addRow = (line, alignment = 'frontage') => {
    if (buildings.length >= limit) return;
    const r = planStreetRow(representatives, line, env, {
      ...settings,
      random,
      averageArea: typical,
      houseGap: gap,
      maxBuildings: limit - buildings.length,
      alignment,
      sizeRandomness: 0.3,
    });
    buildings.push(...r.buildings);
    source.push(...r.source);
  };
  // Put the street fronts first. Interior placement uses one coherent wall
  // frame instead of a random orientation and a full source search per point.
  const frontages = polys
    .flatMap((poly) => {
      const r = simplifyRing(poly[0], 1.5);
      return r.slice(1).map((b, i) => ({ a: r[i], b, length: Math.hypot(b.x - r[i].x, b.y - r[i].y) }));
    })
    .filter((e) => e.length > Math.sqrt(typical) * 2)
    .sort((a, b) => b.length - a.length);
  if (env.roads.length) for (const e of frontages) addRow([e.a, e.b]);
  const axis = frontages[0] ? Math.atan2(frontages[0].b.y - frontages[0].a.y, frontages[0].b.x - frontages[0].a.x) : 0,
    c = Math.cos(axis),
    s = Math.sin(axis),
    local = outer.map((p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c })),
    minX = Math.min(...local.map((p) => p.x)),
    maxX = Math.max(...local.map((p) => p.x)),
    minY = Math.min(...local.map((p) => p.y)),
    maxY = Math.max(...local.map((p) => p.y)),
    spacing = Math.max(5, Math.sqrt(typical) + gap),
    world = (x, y) => ({ x: x * c - y * s, y: x * s + y * c });
  const phase = 0.4 + random() * 0.2;
  for (let y = minY + spacing * phase; y < maxY && buildings.length < limit; y += spacing)
    addRow([world(minX, y), world(maxX, y)], 'center');
  return { buildings, source, truncated: buildings.length >= maxBuildings && limit === maxBuildings };
}
