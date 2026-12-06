import data from './context-profiles-data.js';
import { inside, area, buildingUse, preparedContext, hostBasis, hostPoint } from './context-geometry.js';
import { nearestOnPoints } from '../geometry/line-math.js';
import { BoundsIndex } from '../render/bounds-index.js';
import { scatterMask } from './mask.js';
import { fitLayout, chooseUnits, indoorStatisticalPoint } from './statistical-layout.js';
import { hostShopOccurrence, hostOccurrenceCell, sampleHostShops, SHOP_OCCURRENCE_DATA } from './host-occurrence.js';
import { FRONTAGE_DATA, usesFrontage, dominantFrontage, frontageRate } from './frontage-model.js';
export { data as CONTEXT_SCATTER_DATA };
export const BUSINESS_TYPES = Object.keys(data.business);
const nonIndoorHosts = new Set(['bridge_area', 'platform_area', 'building_roof', 'building_construction']);
const pools = new Map(), queryCache = new WeakMap(), streetPools = new Map();
for (const h of data.hosts) {
  h.logArea = Math.log1p(h.area);
  h.logRoad = Math.log1p(FRONTAGE_DATA.hosts[h.id]?.distance ?? h.roadDistance);
  for (const key of [
    h.group + ':' + h.land,
    h.group,
    '*',
    ...(h.hasBank && h.group !== 'bank' ? ['bank:' + h.land, 'bank'] : []),
  ]) {
    if (!pools.has(key)) pools.set(key, []);
    pools.get(key).push(h);
  }
}
for (const rows of pools.values()) rows.sort((a, b) => a.logArea - b.logArea);
function neighbours(group, land, host, distance, street, category) {
  const family = pools.get(group) || pools.get(group === 'supermarket' ? 'retail' : 'generic'),
    count = Math.min(32, Math.max(3, Math.ceil(Math.sqrt(family.length)))),
    local = pools.get(group + ':' + land);
  const poolKey = group + ':' + category;
  const frontage = usesFrontage(category);
  if (frontage && !streetPools.has(poolKey)) {
    const map = new Map();
    for (const h of family) {
      const c = dominantFrontage(FRONTAGE_DATA.hosts[h.id]?.faces || [], category, group);
      if (!map.has(c)) map.set(c, []);
      map.get(c).push(h);
    }
    streetPools.set(poolKey, map);
  }
  const contextual = streetPools.get(poolKey)?.get(street),
    rows =
      frontage && contextual?.length >= count
        ? contextual
        : !['mall', 'department_store', 'bank'].includes(group) && local?.length >= count
          ? local
          : family,
    a = Math.log1p(host.area),
    d = distance == null ? null : Math.log1p(distance);
  // Different facility types often select the same physical sample pool.
  // Their ranking is identical for a given host and shortlist length.
  let queries = queryCache.get(host);
  if (!queries) queryCache.set(host, queries = new WeakMap());
  let byCount = queries.get(rows);
  if (!byCount) queries.set(rows, byCount = new Map());
  if (byCount.has(count)) return byCount.get(count);
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].logArea < a) lo = mid + 1;
    else hi = mid;
  }
  // Bounded nearest-neighbour search. These limits bound computation, not
  // placement distances/probabilities; all returned records are real hosts.
  const ranked = rows
    .slice(Math.max(0, lo - 64), lo + 64)
    .map((h) => ({
      h,
      score: (h.logArea - a) ** 2 + (d == null ? 0 : (h.logRoad - d) ** 2),
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, count)
    .map((r) => r.h);
  byCount.set(count, ranked);
  return ranked;
}
export function scatterHosted({
  snapshot,
  rings,
  parts = null,
  category,
  existing = [],
  density = 1,
  seed = '',
  random,
  randomFor,
  layoutRandomFor = randomFor,
  occupied = [],
}) {
  const mask = scatterMask(rings, parts);
  const model = data.business[category],
    prepared = preparedContext(snapshot),
    region = mask.box,
    points = [];
  const present = existing.filter(mask.contains),
    diagnostics = {
      model: 'building-host-statistical',
      profileVersion: data.version,
      frontageVersion: FRONTAGE_DATA.version,
      occurrenceVersion: SHOP_OCCURRENCE_DATA.version,
      category,
      hosts: 0,
      expected: 0,
      existing: present.length,
      generated: 0,
      hostsDetail: [],
    };
  const obstacles = prepared.obstacleAt;
  const occupiedIndex = new BoundsIndex();
  for (const item of occupied)
    if (item.point && Number.isFinite(item.point.x) && Number.isFinite(item.point.y))
      occupiedIndex.insert(item, {
        x: item.point.x,
        y: item.point.y,
        x2: item.point.x,
        y2: item.point.y,
      });
  const nearby = prepared.buildingIndex.query(region);
  for (const host of nearby) {
    if (nonIndoorHosts.has(host.feature.category)) continue;
    if (points.length >= 5000) break;
    const f = host.feature,
      center = host.point || (host.point = hostPoint(f.rings));
    if (!host.info) {
      const contextual = prepared.markerIndex.query(host.box).filter((fac) => inside(f.rings, fac.point));
      const nearest = prepared.nearestFrontage(center),
        basis = hostBasis(f.rings, nearest),
        bank = contextual.some((fac) => fac.category === 'bank');
      const land =
        f.hostLand ||
        prepared.landIndex
          .query({ x: center.x, y: center.y, x2: center.x, y2: center.y })
          .filter((l) => inside(l.rings, center))
          .sort((a, b) => area(a.rings) - area(b.rings))[0]?.category ||
        'other';
      const markers = contextual.filter(
        (fac) => ['mall', 'department_store'].includes(fac.category) && inside(f.rings, fac.point),
      );
      const group = markers.some((fac) => fac.category === 'mall')
        ? 'mall'
        : markers.some((fac) => fac.category === 'department_store')
          ? 'department_store'
          : buildingUse(f);
      host.info = { nearest, basis, bank, land, group };
    }
    const { nearest, basis, bank, land } = host.info;
    if (!basis) continue;
    let group = host.info.group;
    const evaluateBank = bank && category === 'atm' && group !== 'bank';
    const { cell } = hostOccurrenceCell(f, group, category);
    diagnostics.hosts++;
    if (!evaluateBank && !['mall', 'department_store', 'bank', 'hotel'].includes(group) && !cell?.occupied) continue;
    const faces = prepared.frontages(host),
      street = dominantFrontage(faces, category, group),
      hostRandom = randomFor(f.id);
    let rows = neighbours(group, land, host, nearest?.d, street, category);
    const average = (rs) => rs.reduce((n, h) => n + (h.slots[category]?.length || 0), 0) / rs.length;
    if (evaluateBank) {
      const bankRows = neighbours('bank', land, host, nearest?.d, street, category);
      if (average(bankRows) > average(rows)) {
        group = 'bank';
        rows = bankRows;
      }
    }
    const occurrence = hostShopOccurrence(f, group, category, rows),
      mean = occurrence.probability * occurrence.meanWhenPresent * density;
    diagnostics.expected += mean;
    const sampled = sampleHostShops(occurrence, category, density, hostRandom),
      landmark = ['mall', 'department_store'].includes(category),
      target = landmark ? Math.min(1, sampled.target) : sampled.target;
    const detail = {
      id: f.id,
      group,
      area: host.area,
      street,
      neighbourCount: rows.length,
      occupiedNeighbours: rows.reduce((count, h) => count + Number(Boolean(h.slots[category]?.length)), 0),
      occurrenceKind: occurrence.kind,
      occurrenceProbability: occurrence.probability,
      occurrenceSampleHosts: occurrence.sampleHosts || 0,
      sampling: {
        mean: occurrence.meanWhenPresent,
        variance: occurrence.varianceWhenPresent,
        maximum: occurrence.maximum,
      },
      expected: mean,
      target,
      placed: 0,
    };
    if (target || ['mall', 'department_store', 'bank', 'hotel'].includes(group)) diagnostics.hostsDetail.push(detail);
    if (!target) continue;
    const gap = model.minimumSpacing,
      nearOccupied = occupiedIndex.query({
        x: host.box.x - gap,
        y: host.box.y - gap,
        x2: host.box.x2 + gap,
        y2: host.box.y2 + gap,
      });
    if (usesFrontage(category)) {
      const plan = fitLayout(host, null, faces, prepared, layoutRandomFor(f.id)),
        accepted = chooseUnits(plan, category, target, hostRandom, nearOccupied, gap, group).filter((p) =>
          mask.contains(p),
        );
      for (const p of accepted) points.push({ ...p, host: f.id, group });
      detail.placed = accepted.length;
      detail.layoutSource = plan.model;
      detail.layoutScale = 1;
      if (
        accepted.length ||
        plan.points.some((p) => frontageRate(category, group, { category: p.frontage, distance: p.streetDistance }) > 0)
      )
        continue;
      // A measured positive indoor occurrence must not be erased merely
      // because its small/recessed host has no usable storefront edge. This
      // exception does not add retries to occupied or partly filled frontages.
      detail.layoutFallbackReason = plan.points.length ? 'no-matching-frontage' : 'no-frontage-slots';
    }
    let placed = 0;
    for (let attempt = 0; attempt < Math.max(32, target * 32) && placed < target; attempt++) {
      const p = landmark && attempt === 0 ? center : indoorStatisticalPoint(category, group, basis, hostRandom);
      if (!p || !mask.contains(p) || !inside(f.rings, p) || obstacles(p) || prepared.roadDeckAt(p)) continue;
      if (
        points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < gap) ||
        nearOccupied.some((q) => q.point && Math.hypot(q.point.x - p.x, q.point.y - p.y) < gap)
      )
        continue;
      points.push({
        ...p,
        host: f.id,
        group,
        model: 'indoor-statistics-v1',
        layoutSource: 'statistical-v1:' + f.id,
        sourceUnit: 'indoor:' + attempt,
      });
      placed++;
    }
    detail.placed = placed;
  }
  // Generate one fixed base plan first. Existing POIs only remove candidates,
  // never change random draws and accidentally increase another host's count.
  const counts = new Map();
  // One existing business belongs to one physical host. An occupied storefront
  // must not remove a restaurant from every neighbouring building or a mall.
  for (const p of present) {
    const pad = model.hostDistance90,
      candidates = prepared.buildingIndex.query({
        x: p.x - pad,
        y: p.y - pad,
        x2: p.x + pad,
        y2: p.y + pad,
      });
    const containing = candidates.filter((h) => inside(h.feature.rings, p)).sort((a, b) => a.area - b.area);
    const chosen =
      containing[0] ||
      candidates
        .map((h) => ({
          h,
          d: nearestOnPoints([...h.feature.rings[0], h.feature.rings[0][0]], p).d,
        }))
        .filter((q) => q.d <= pad)
        .sort((a, b) => a.d - b.d)[0]?.h;
    if (chosen) counts.set(chosen.feature.id, (counts.get(chosen.feature.id) || 0) + 1);
  }
  const used = new Map(),
    limits = new Map();
  for (const p of points) limits.set(p.host, (limits.get(p.host) || 0) + 1);
  for (const [id, n] of limits) limits.set(id, Math.max(0, n - (counts.get(id) || 0)));
  const filtered = points.filter((p) => {
    if ((used.get(p.host) || 0) >= (limits.get(p.host) || 0)) return false;
    if (present.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < model.minimumSpacing)) return false;
    used.set(p.host, (used.get(p.host) || 0) + 1);
    return true;
  });
  diagnostics.generated = filtered.length;
  diagnostics.placements = filtered;
  return {
    points: filtered.map(({ x, y }) => ({ x, y })),
    diagnostics,
    seed,
    category,
    source: 'OSM empirical building-host model',
  };
}
