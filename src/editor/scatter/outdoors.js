import data from './outdoor-profiles-data.js';
import { BoundsIndex } from '../render/bounds-index.js';
import { bounds } from '../geometry/line-math.js';
import { preparedContext, inside, area } from './context-geometry.js';
import { scatterMask } from './mask.js';
import { clip, polygon, points } from '../fill/geometry.js';
import { segmentDistanceSquared } from './segment.js';
export const OUTDOOR_TYPES = Object.keys(data.profiles);
export const OUTDOOR_DATA = data;
const walks = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway']);
const streets = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'street', 'living_street', 'service']);
const cache = new WeakMap();
const landContext = (id) =>
  [
    'park',
    'garden',
    'recreation_ground',
    'village_green',
    'grass',
    'forest',
    'wood',
    'nature_reserve',
    'grassland',
    'scrub',
  ].includes(id)
    ? 'green'
    : ['square', 'plaza', 'pedestrian'].includes(id)
      ? 'plaza'
      : id === 'parking'
        ? 'parking'
        : ['commercial', 'retail'].includes(id)
          ? 'commercial'
          : id === 'residential'
            ? 'residential'
            : null;
function prepare(snapshot, mask) {
  let memo = cache.get(snapshot);
  if (!memo) cache.set(snapshot, (memo = new Map()));
  const key = JSON.stringify(mask.parts);
  if (memo.has(key)) return memo.get(key);
  const landIndex = new BoundsIndex(),
    edges = new BoundsIndex(),
    areas = [],
    lands = [];
  for (const f of snapshot.features) {
    const context = landContext(f.category);
    if (f.geometry !== 'polygon' || !context) continue;
    const entry = { rings: f.rings, context, area: area(f.rings), order: lands.length, box: bounds(f.rings[0]) };
    landIndex.insert(entry, entry.box);
    lands.push(entry);
  }
  // Count each piece of ground once, using the same smallest-land context
  // as point classification. Nested parks and overlapping green polygons
  // must not multiply intensity; a smaller plaza also overrides its park.
  const byContext = new Map();
  for (const entry of lands) {
    if (!['green', 'plaza', 'parking'].includes(entry.context)) continue;
    const overrides = landIndex
      .query(entry.box)
      .filter(
        (other) =>
          other.context !== entry.context &&
          (other.area < entry.area || (other.area === entry.area && other.order < entry.order)),
      );
    let shape = clip.intersection([polygon(entry.rings)], mask.parts.map(polygon));
    if (overrides.length && shape.length)
      shape = clip.difference(
        shape,
        overrides.map((other) => polygon(other.rings)),
      );
    if (!byContext.has(entry.context)) byContext.set(entry.context, []);
    byContext.get(entry.context).push(...shape);
  }
  for (const [context, shapes] of byContext)
    for (const part of points(clip.union(shapes)))
      areas.push({ rings: part, context, area: area(part), box: bounds(part[0]) });
  const contextAt = (p) =>
    landIndex
      .query({ x: p.x, y: p.y, x2: p.x, y2: p.y })
      .filter((f) => inside(f.rings, p))
      .sort((a, b) => a.area - b.area)[0]?.context || 'other';
  const addEdges = (rings) => {
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length];
        if (a.x !== b.x || a.y !== b.y) edges.insert({ a, b }, bounds([a, b]));
      }
  };
  mask.parts.forEach(addEdges);
  for (const f of snapshot.features) if (f.geometry === 'polygon' && landContext(f.category)) addEdges(f.rings);
  const routes = [];
  for (const f of snapshot.features) {
    if (
      f.role !== 'road' ||
      f.geometry !== 'line' ||
      (!walks.has(f.category) && !streets.has(f.category)) ||
      ['private', 'no'].includes(f.access) ||
      f.motorroad === 'yes' ||
      f.indoor === 'yes'
    )
      continue;
    for (let i = 1; i < f.rings[0].length; i++) {
      if ((f.kinds?.[i - 1] || 'ground') !== 'ground' || (f.levels?.[i - 1] ?? f.level ?? 0) !== 0) continue;
      const a = f.rings[0][i - 1],
        b = f.rings[0][i],
        dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy);
      if (!length) continue;
      const ts = [0, 1];
      for (const { a: c, b: d } of edges.query(bounds([a, b]))) {
        const sx = d.x - c.x,
          sy = d.y - c.y,
          den = dx * sy - dy * sx;
        if (Math.abs(den) < 1e-10) continue;
        const vx = c.x - a.x,
          vy = c.y - a.y,
          t = (vx * sy - vy * sx) / den,
          u = (vx * dy - vy * dx) / den;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
      }
      ts.sort((a, b) => a - b);
      for (let j = 1; j < ts.length; j++) {
        const from = ts[j - 1],
          to = ts[j],
          mid = { x: a.x + (dx * (from + to)) / 2, y: a.y + (dy * (from + to)) / 2 };
        if (to - from < 1e-10 || !mask.contains(mid)) continue;
        routes.push({
          a: { x: a.x + dx * from, y: a.y + dy * from },
          b: { x: a.x + dx * to, y: a.y + dy * to },
          length: length * (to - from),
          ux: dx / length,
          uy: dy / length,
          context: contextAt(mid),
          mode: walks.has(f.category) ? 'walk' : 'street',
          radius: walks.has(f.category) ? 0 : (f.widthM || 0) / 2,
        });
      }
    }
  }
  const routeIndex = new BoundsIndex();
  for (const s of routes) routeIndex.insert(s, bounds([s.a, s.b]));
  const prepared = { routes, routeIndex, areas, contextAt, geometry: preparedContext(snapshot) };
  if (memo.size >= 3) memo.delete(memo.keys().next().value);
  memo.set(key, prepared);
  return prepared;
}
const quantile = (values, random) =>
  values.length ? values[Math.min(values.length - 1, Math.floor(random() * values.length))] : 0;
function poisson(mean, random) {
  let n = 0;
  while (mean > 20) {
    n += poisson(20, random);
    mean -= 20;
  }
  let p = 1,
    k = 0,
    end = Math.exp(-mean);
  do {
    k++;
    p *= random();
  } while (p > end);
  return n + k - 1;
}
export function scatterOutdoors({
  snapshot,
  rings,
  parts = null,
  category,
  existing = [],
  random,
  seed = '',
  density = 1,
}) {
  const mask = scatterMask(rings, parts),
    prepared = prepare(snapshot, mask),
    profile = data.profiles[category],
    points = [],
    index = new BoundsIndex(),
    present = existing.filter(mask.contains),
    cells = new Map();
  const { geometry, contextAt } = prepared;
  for (const p of present) index.insert(p, { x: p.x, y: p.y, x2: p.x, y2: p.y });
  const buildingAt = (p) =>
    geometry.buildingIndex.query({ x: p.x, y: p.y, x2: p.x, y2: p.y }).some((h) => inside(h.feature.rings, p));
  const existingByCell = new Map();
  for (const p of present) {
    if (buildingAt(p)) continue;
    const context = contextAt(p),
      near = prepared.routeIndex.nearest(p, (s) => segmentDistanceSquared(s, p)),
      route = near?.item,
      distance = near ? Math.max(0, Math.sqrt(segmentDistanceSquared(route, p)) - route.radius) : Infinity,
      mode =
        route && (distance <= (profile.spacing[16] || 0) || !['green', 'plaza', 'parking'].includes(context))
          ? route.mode
          : 'area',
      key = context + ':' + mode;
    existingByCell.set(key, (existingByCell.get(key) || 0) + 1);
  }
  const valid = (p) => mask.contains(p) && !buildingAt(p) && !geometry.obstacleAt(p) && !geometry.roadDeckAt(p);
  const add = (p, context) => {
    if (!valid(p) || contextAt(p) !== context) return;
    const gap = profile.minimumSpacing;
    if (
      index
        .query({ x: p.x - gap, y: p.y - gap, x2: p.x + gap, y2: p.y + gap })
        .some((q) => Math.hypot(p.x - q.x, p.y - q.y) < gap)
    )
      return;
    points.push(p);
    index.insert(p, { x: p.x, y: p.y, x2: p.x, y2: p.y });
  };
  for (const s of prepared.routes) {
    const key = s.context + ':' + s.mode;
    if (!profile.cells[key]) continue;
    if (!cells.has(key)) cells.set(key, { routes: [], areas: [], exposure: 0 });
    const cell = cells.get(key);
    cell.routes.push(s);
    cell.exposure += s.length;
  }
  // Propose with intensity per complete land area, then reject occupied ground.
  // This yields the same intensity per usable area as the observed denominator.
  for (const a of prepared.areas) {
    const key = a.context + ':area';
    if (!profile.cells[key]) continue;
    if (!cells.has(key)) cells.set(key, { routes: [], areas: [], exposure: 0 });
    const cell = cells.get(key);
    cell.areas.push(a);
    cell.exposure += a.area;
  }
  const diagnostics = {
    model: 'outdoor-context-statistical',
    profileVersion: data.version,
    category,
    existing: present.length,
    contexts: {},
  };
  for (const [key, cell] of cells) {
    const [context, mode] = key.split(':'),
      model = profile.cells[key],
      expected = cell.exposure * model.rate * density;
    const base = poisson(expected, random),
      candidates = [];
    for (let n = 0; n < base; n++) {
      let along = random() * cell.exposure,
        selected;
      for (const item of mode === 'area' ? cell.areas : cell.routes) {
        along -= mode === 'area' ? item.area : item.length;
        if (along <= 0) {
          selected = item;
          break;
        }
      }
      if (!selected) continue;
      if (mode === 'area') {
        const { box, rings } = selected,
          p = { x: box.x + random() * (box.x2 - box.x), y: box.y + random() * (box.y2 - box.y) };
        // Rejection sampling must account for a non-rectangular bounding box.
        let q = p,
          tries = 0;
        while (!inside(rings, q) && tries++ < 128)
          q = { x: box.x + random() * (box.x2 - box.x), y: box.y + random() * (box.y2 - box.y) };
        if (inside(rings, q)) candidates.push(q);
      } else {
        const s = selected,
          t = random(),
          sign = random() < 0.5 ? -1 : 1,
          offset = (s.radius + quantile(model.offsets, random)) * sign;
        candidates.push({
          x: s.a.x + (s.b.x - s.a.x) * t - s.uy * offset,
          y: s.a.y + (s.b.y - s.a.y) * t + s.ux * offset,
        });
      }
    }
    const start = points.length,
      localExisting = existingByCell.get(key) || 0;
    // Subtract existing points from the fixed candidate plan, preserving its
    // random draws. Re-running with additional POIs can only suppress output.
    let remaining = Math.max(0, base - localExisting);
    for (const p of candidates) {
      if (remaining <= 0) break;
      const before = points.length;
      add(p, context);
      if (points.length > before) remaining--;
    }
    diagnostics.contexts[key] = {
      expected,
      requested: base,
      existing: localExisting,
      generated: points.length - start,
    };
  }
  diagnostics.generated = points.length;
  return { points, diagnostics, seed, category, source: 'OSM outdoor context statistics' };
}
