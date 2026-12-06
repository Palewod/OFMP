import data from './bus-profiles-data.js';
import { BoundsIndex, DynamicBoundsIndex } from '../render/bounds-index.js';
import { bounds, measure, atDistance } from '../geometry/line-math.js';
import { preparedContext, roadDirection, inside } from './context-geometry.js';
import { signalJunctions } from './signals.js';
import { scatterMask } from './mask.js';
import { projection, segmentDistanceSquared } from './segment.js';
import { gaussian } from './statistical-sampling.js';
import { clearFrontageSegment } from './frontage-geometry.js';
import priorityData from './road-priority-data.js';
import { snapshotRouteBackbone, snapshotRoutePreferences, relativeRoadWidthRanks } from './route-backbone.js';
import { polygonCentroid } from '../../building/src/geometry.mjs';
const cache = new WeakMap(),
  eligible = new Set(['trunk', 'primary', 'secondary', 'tertiary']),
  statistics = data.spatialStatistics;
export { data as BUS_SCATTER_DATA };
export const RAIL_TRANSFER_POINTS = new Set(['rail_station', 'rail_halt', 'metro_station', 'subway_entrance', 'tram_stop']);
const transferBands = [40, 80, 120];
const nearest = (index, p, limit) =>
  index.query({
    x: p.x - limit,
    y: p.y - limit,
    x2: p.x + limit,
    y2: p.y + limit,
  });
const contactOnSegment = (segment, p, q = projection(segment, p)) => ({
  ...q,
  d: Math.sqrt(q.d2),
  ux: segment.ux,
  uy: segment.uy,
  distance: segment.station + q.t * segment.length,
});
function prepare(snapshot) {
  if (cache.has(snapshot)) return cache.get(snapshot);
  const roads = [],
    segments = new BoundsIndex(),
    partnerSegments = new DynamicBoundsIndex(2 ** Math.ceil(Math.log2(statistics.carriagewaySeparation95 * 2))),
    allRoads = new BoundsIndex(),
    junctions = new BoundsIndex(),
    transfers = new BoundsIndex();
  const transferPoints = (snapshot.facilities || [])
    .filter(f => RAIL_TRANSFER_POINTS.has(f.category)).map(f => f.point);
  for (const f of snapshot.features)
    if (f.category === 'building_train_station' && f.rings[0]?.length >= 3)
      transferPoints.push(polygonCentroid(f.rings[0]));
  for (const p of transferPoints)
    if (Number.isFinite(p.x) && Number.isFinite(p.y))
      transfers.insert(p, { x: p.x, y: p.y, x2: p.x, y2: p.y });
  const junctionPoints = [];
  const networkJunctions = signalJunctions(snapshot),
    routeRoles = snapshotRouteBackbone(snapshot, networkJunctions),
    routePreferences = snapshotRoutePreferences(snapshot, networkJunctions, routeRoles),
    widthRanks=relativeRoadWidthRanks(snapshot.features);
  for (const j of networkJunctions)
    for (const p of j.members) {
      junctionPoints.push(p);
      junctions.insert(p, { x: p.x, y: p.y, x2: p.x, y2: p.y });
    }
  for (const f of snapshot.features.filter((f) => f.role === 'road' && f.geometry === 'line')) {
    for (let i = 1; i < f.rings[0].length; i++)
      if ((f.kinds?.[i - 1] || 'ground') === 'ground')
        allRoads.insert(
          { a: f.rings[0][i - 1], b: f.rings[0][i], feature: f },
          bounds([f.rings[0][i - 1], f.rings[0][i]], f.widthM / 2),
        );
    if (
      !eligible.has(f.category) ||
      f.roundabout ||
      f.motorroad === 'yes' ||
      ['yes', 'corridor', 'room'].includes(f.indoor) ||
      ['private', 'no'].includes(f.access)
    )
      continue;
    let points = [],
      part = 0;
    const flush = () => {
      if (points.length > 1) {
        const direction = roadDirection(f),
          line = measure(direction < 0 ? points.slice().reverse() : points),
          road = {
            feature: f,
            line,
            oneway: !!direction,
            key: f.id + ':' + part++,
            routeRole: routeRoles.get(f.id) || 'branch',
            routePreference: routePreferences.get(f.id) ?? 1,
            widthRank:widthRanks.get(f.id)??.5,
          };
        roads.push(road);
        for (let i = 1; i < line.points.length; i++) {
          const segment = {
              a: line.points[i - 1],
              b: line.points[i],
              road,
              station: line.stations[i - 1],
            },
            box = bounds([segment.a, segment.b]);
          segment.length = Math.hypot(segment.b.x - segment.a.x, segment.b.y - segment.a.y);
          segment.ux = (segment.b.x - segment.a.x) / segment.length;
          segment.uy = (segment.b.y - segment.a.y) / segment.length;
          if (road.oneway) partnerSegments.insert(road.key + ':' + i, segment, box);
          segments.insert(segment, box);
        }
      }
      points = [];
    };
    for (let i = 1; i < f.rings[0].length; i++)
      if ((f.kinds?.[i - 1] || 'ground') === 'ground') {
        if (!points.length) points.push(f.rings[0][i - 1]);
        points.push(f.rings[0][i]);
      } else flush();
    flush();
  }
  const junctionsByRoad = new Map();
  for (const p of junctionPoints)
    for (const id of new Set(p.arms.map((a) => a.feature.id))) {
      if (!junctionsByRoad.has(id)) junctionsByRoad.set(id, []);
      junctionsByRoad.get(id).push(p);
    }
  for (const road of roads) {
    road.minStation = 0;
    road.maxStation = road.line.length;
    const connected = (p) => {
      const index = road.feature.rings[0].indexOf(p);
      if (index > 0 && index < road.feature.rings[0].length - 1) return true;
      return allRoads
        .query({ x: p.x, y: p.y, x2: p.x, y2: p.y })
        .some(
          (s) =>
            s.feature.id !== road.feature.id &&
            segmentDistanceSquared(s, p) <= ((s.feature.widthM || 0) / 2) ** 2 + 1e-8,
        );
    };
    const startConnected = connected(road.line.points[0]),
      endConnected = connected(road.line.points.at(-1));
    if (startConnected === endConnected) continue;
    const cuts = [];
    for (const p of junctionsByRoad.get(road.feature.id) || []) {
      const hit = segments.nearest(p, (s) => (s.road === road ? segmentDistanceSquared(s, p) : Infinity), 1e-4);
      if (hit) {
        const station = contactOnSegment(hit.item, p).distance;
        if (station > 1e-5 && station < road.line.length - 1e-5) cuts.push(station);
      }
    }
    // A definite connected entrance and a blind opposite endpoint identify a
    // cul-de-sac tail. Preserve the through section when more junctions exist.
    // Both-unconnected fragments remain usable because the map may be partial.
    if (!startConnected) road.minStation = cuts.length ? Math.min(...cuts) : road.line.length;
    if (!endConnected) road.maxStation = cuts.length ? Math.max(...cuts) : 0;
  }
  const context = preparedContext(snapshot);
  const parallelLimit = -Math.cos(statistics.parallelDeviation95);
  const findPartner = (road, p, ux, uy) => {
    if (!road.oneway) return null;
    const reach = statistics.carriagewaySeparation95 + road.feature.widthM,
      side = road.feature.drivingSide === 'left' ? -1 : 1;
    const candidates = new Map(),
      name = road.feature.name || road.feature.ref;
    for (const segment of partnerSegments.query({ x: p.x - reach, y: p.y - reach, x2: p.x + reach, y2: p.y + reach })) {
      const other = segment.road;
      if (other === road || !other.oneway) continue;
      const otherName = other.feature.name || other.feature.ref;
      if (name && otherName && name !== otherName) continue;
      if (segment.ux * ux + segment.uy * uy > parallelLimit) continue;
      const q = projection(segment, p),
        gap = (other.feature.widthM + road.feature.widthM) / 2;
      const station = segment.station + q.t * segment.length;
      if (station < other.minStation || station > other.maxStation) continue;
      if (q.d2 <= gap * gap || q.d2 > (statistics.carriagewaySeparation95 + gap) ** 2) continue;
      if (((q.x - p.x) * -uy + (q.y - p.y) * ux) * side >= 0) continue;
      if (Math.abs((q.x - p.x) * ux + (q.y - p.y) * uy) > Math.max(road.feature.widthM, other.feature.widthM) / 2)
        continue;
      if (!candidates.has(other) || q.d2 < candidates.get(other).q.d2) candidates.set(other, { segment, q });
    }
    // Many sampled curve segments belong to the same road. Test the exact
    // nearest contact once per road, rather than repeating polygon checks for
    // every nearby vertex of that carriageway.
    for (const { segment, q } of [...candidates.values()].sort(
      (a, b) => a.q.d2 - b.q.d2 || a.segment.road.key.localeCompare(b.segment.road.key),
    )) {
      if (!clearFrontageSegment(p, q, context.buildingIndex, inside)) continue;
      const midpoint = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      if (
        context.obstacleIndex
          .query({ x: midpoint.x, y: midpoint.y, x2: midpoint.x, y2: midpoint.y })
          .some((f) =>
            f.role === 'water'
              ? context.waterBlocked(f, midpoint)
              : f.role === 'waterLine' &&
                segmentDistanceSquared({ a: f.rings[0][0], b: f.rings[0][1] }, midpoint) < ((f.widthM || 0) / 2) ** 2,
          )
      )
        continue;
      const contact = contactOnSegment(segment, p, q);
      return { road: segment.road, contact, d: contact.d };
    }
    return null;
  };

  const partner = (road, p, ux, uy) => {
    const result = findPartner(road, p, ux, uy);
    if (!result) return null;
    const other = result.contact;
    return findPartner(result.road, other, other.ux, other.uy)?.road === road ? result : null;
  };
  const value = { roads, segments, allRoads, junctions, transfers, context, partner, scopes: new Map() };
  cache.set(snapshot, value);
  return value;
}
const junctionDistanceEdges = data.junctionDistanceEdges.slice(1);
function splitInterval(a, b, junctions, transfers, maskEdges, mask) {
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    edges = maskEdges.query(bounds([a, b], 1e-7));
  // Without a boundary anywhere along this segment, all subdivisions have
  // the same membership. Test that once before computing junction cuts.
  if (!edges.length && !mask.contains(middle)) return [];
  const halfLength = Math.hypot(b.x - a.x, b.y - a.y) / 2,
    near = nearest(junctions, middle, halfLength + junctionDistanceEdges.at(-1)),
    stations = transfers.query(bounds([a, b], transferBands.at(-1))),
    dx = b.x - a.x,
    dy = b.y - a.y,
    l2 = dx * dx + dy * dy,
    times = [0, 1];
  for (const edge of edges) {
    const ex = edge.b.x - edge.a.x,
      ey = edge.b.y - edge.a.y,
      den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const rx = edge.a.x - a.x,
      ry = edge.a.y - a.y,
      t = (rx * ey - ry * ex) / den,
      u = (rx * dy - ry * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) times.push(t);
  }
  for (const [contacts, radii] of [[near, junctionDistanceEdges], [stations, transferBands]])
    for (const j of contacts)
      for (const radius of radii) {
        const px = a.x - j.x,
          py = a.y - j.y,
          B = 2 * (px * dx + py * dy),
          C = px * px + py * py - radius * radius,
          disc = B * B - 4 * l2 * C;
        if (disc <= 0) continue;
        for (const t of [(-B - Math.sqrt(disc)) / (2 * l2), (-B + Math.sqrt(disc)) / (2 * l2)])
          if (t > 0 && t < 1) times.push(t);
      }
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 1; i < sorted.length; i++) {
    const start = sorted[i - 1], end = sorted[i],
      t = (start + end) / 2,
      p = { x: a.x + dx * t, y: a.y + dy * t };
    if (edges.length && !mask.contains(p)) continue;
    const
      d = near.reduce((d, j) => Math.min(d, Math.hypot(p.x - j.x, p.y - j.y)), Infinity),
      bin = junctionDistanceEdges.filter((e) => d >= e).length;
    let transferWeight = 1;
    if (stations.length) {
      const stationDistance = stations.reduce((d, station) =>
        Math.min(d, Math.hypot(p.x - station.x, p.y - station.y)), Infinity);
      const band = transferBands.findIndex(radius => stationDistance < radius);
      if (band >= 0) transferWeight = 2.5 - band * 0.5;
    }
    parts.push({ start, end, bin, transferWeight });
  }
  return parts;
}
const poisson = (mean, random) => {
  let total = 0;
  while (mean > 0) {
    const chunk = Math.min(20, mean),
      limit = Math.exp(-chunk);
    let n = 0,
      p = 1;
    do {
      n++;
      p *= random();
    } while (p > limit);
    total += n - 1;
    mean -= chunk;
  }
  return total;
};
const fitted = (model, random) => {
  for (let i = 0; i < 16; i++) {
    const value = Math.exp(model.logMean + model.logSigma * gaussian(random));
    if (value >= model.q10 && value <= model.q90) return value;
  }
  return model.q50;
};
function countDistribution(type, nearJunction) {
  return Object.entries(statistics.groupCounts[type])
    .map(([count, weight]) => ({ count: Number(count), weight }))
    .filter((row) => (type !== 'bidirectional' || row.count >= 2) && (nearJunction || row.count <= 2));
}
function sampleCount(rows, random) {
  let value = random() * rows.reduce((n, r) => n + r.weight, 0);
  for (const row of rows) {
    value -= row.weight;
    if (value <= 0) return row.count;
  }
  return rows.at(-1)?.count || 1;
}
export function scatterBusStops({ snapshot, rings, parts = null, existing = [], density = 1, seed = '', random }) {
  const mask = scatterMask(rings, parts),
    prepared = prepare(snapshot),
    scopeKey = JSON.stringify(mask.parts);
  let cachedScope = prepared.scopes.get(scopeKey),
    intervals = cachedScope?.intervals || [],
    baseWeight = cachedScope?.weight || 0;
  const maskEdges = new BoundsIndex();
  if (!cachedScope) {
    for (const polygon of mask.parts)
      for (const ring of polygon)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i],
            b = ring[(i + 1) % ring.length];
          if (a.x !== b.x || a.y !== b.y) maskEdges.insert({ a, b }, bounds([a, b]));
        }
    let weight = 0,referenceWeight=0;
    for (const road of prepared.roads) {
      const b = bounds(road.line.points);
      if (b.x > mask.box.x2 || b.x2 < mask.box.x || b.y > mask.box.y2 || b.y2 < mask.box.y) continue;
      for (let i = 1; i < road.line.points.length; i++) {
        const a = road.line.points[i - 1],
          b = road.line.points[i],
          length = road.line.stations[i] - road.line.stations[i - 1];
        if (length < 1e-8) continue;
        for (const part of splitInterval(a, b, prepared.junctions, prepared.transfers, maskEdges, mask)) {
          const start = Math.max(road.minStation, road.line.stations[i - 1] + part.start * length),
            end = Math.min(road.maxStation, road.line.stations[i - 1] + part.end * length);
          if(end<=start)continue;
          const anchor=atDistance(road.line,(start+end)/2),paired=road.oneway?prepared.partner(road,anchor,anchor.ux,anchor.uy)?.road:null;
          if(paired&&road.key>paired.key)continue;
          const bidirectional=!road.oneway||!!paired,
            wide=Math.max(0,Math.min(1,(road.widthRank-.75)/.25)),directionWeight=bidirectional?1:.55+.55*wide*wide;
          // Pool observed exposure across direction types. Otherwise the OSM
          // sample's unequal one-way/two-way mapping coverage can overwhelm
          // the route preference and put more stops on ordinary one-way roads.
          const priority=['bidirectional','oneway'].reduce((n,type)=>n+(priorityData.cells[[type,road.feature.category,road.routeRole].join(':')]?.multiplier??1),0)/2,
            intensity=(data.models.bidirectional.platformsPerM[part.bin]+data.models.oneway.platformsPerM[part.bin])/2;
          const base=(end-start)*intensity*priority*road.routePreference,
            w=base*directionWeight*part.transferWeight;
          if (!(w > 0)) continue;
          weight += w;
          referenceWeight+=base;
          intervals.push({ road, start, end, type:bidirectional?'bidirectional':'oneway',weight: w, cumulative: weight });
        }
      }
    }
    // Preferences redistribute the measured stop exposure; a map containing
    // only one-way roads must not lose most of its stops merely for that fact.
    const normalization=weight?referenceWeight/weight:1;
    weight=0;for(const interval of intervals){interval.weight*=normalization;weight+=interval.weight;interval.cumulative=weight;}
    baseWeight = weight;
    cachedScope = { intervals, weight };
    prepared.scopes.set(scopeKey, cachedScope);
    while (prepared.scopes.size > 6) prepared.scopes.delete(prepared.scopes.keys().next().value);
  }
  const averages = Object.fromEntries(
    ['oneway', 'bidirectional'].map((type) => {
      const rows = countDistribution(type, true);
      return [type, rows.reduce((n, r) => n + r.count * r.weight, 0) / rows.reduce((n, r) => n + r.weight, 0)];
    }),
  );
  const weight = baseWeight * density;
  const target = Math.min(10000, poisson(weight, random)),
    groups = [],
    placed = [];
  const obstacles = (p, host, contact) => {
    if (prepared.context.obstacleAt(p)) return true;
    if (
      prepared.context.buildingIndex.query({ x: p.x, y: p.y, x2: p.x, y2: p.y }).some((h) => inside(h.feature.rings, p))
    )
      return true;
    const endClearance = host.feature.widthM / 2;
    if (contact.distance < host.minStation || contact.distance > host.maxStation) return true;
    if (contact.distance < endClearance || contact.distance > host.line.length - endClearance) return true;
    return nearest(prepared.allRoads, p, statistics.curb.q50).some((s) => {
      const extra = s.feature.id === host.feature.id ? 0 : statistics.curb.q50;
      return segmentDistanceSquared(s, p) < Math.max(0, (s.feature.widthM || 0) / 2 + extra - 1e-7) ** 2;
    });
  };
  const place = (road, paired, station, reverse, offset, curb) => {
    const distance = station + offset;
    if (distance < 0 || distance > road.line.length) return null;
    let contact = atDistance(road.line, distance),
      host = road;
    if (reverse && paired) {
      host = paired;
      const nearest = prepared.segments.nearest(
        contact,
        (s) => (s.road === host ? segmentDistanceSquared(s, contact) : Infinity),
        statistics.carriagewaySeparation95 + (road.feature.widthM + host.feature.widthM) / 2,
      );
      if (!nearest) return null;
      contact = contactOnSegment(nearest.item, contact);
      if (contact.d > statistics.carriagewaySeparation95 + (road.feature.widthM + host.feature.widthM) / 2) return null;
      const own = atDistance(road.line, distance);
      if (prepared.partner(road, own, own.ux, own.uy)?.road !== paired) return null;
    } else if (reverse) contact = { ...contact, ux: -contact.ux, uy: -contact.uy };
    const side = host.feature.drivingSide === 'left' ? -1 : 1,
      r = host.feature.widthM / 2 + curb;
    const p = {
      x: contact.x - contact.uy * r * side,
      y: contact.y + contact.ux * r * side,
      ux: contact.ux,
      uy: contact.uy,
      roadId: host.feature.id,
    };
    return { point: p, host, contact };
  };
  let attempts = 0;
  for (; attempts < target && placed.length < 5000; attempts++) {
    const pick = random() * baseWeight;
    let low = 0,
      high = intervals.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (intervals[middle].cumulative >= pick) high = middle;
      else low = middle + 1;
    }
    const interval = intervals[low];
    if (!interval) break;
    const { road } = interval,
      station = interval.start + random() * (interval.end - interval.start),
      anchor = atDistance(road.line, station);
    const pair = prepared.partner(road, anchor, anchor.ux, anchor.uy),
      paired = pair?.road,
      type = !road.oneway || paired ? 'bidirectional' : 'oneway';
    if (
      groups.some(
        (g) =>
          Math.hypot(g.anchor.x - anchor.x, g.anchor.y - anchor.y) < data.stationSpacing10 &&
          Math.abs(g.anchor.ux * anchor.ux + g.anchor.uy * anchor.uy) > Math.SQRT1_2,
      )
    )
      continue;
    // The fitted distance belongs to the nearest platform in a group, rather
    // than its randomly chosen anchor. Search the observed group extent first,
    // then verify an actual platform is near the junction before keeping extras.
    const junction = prepared.junctions.nearest(
      anchor,
      (j) => (j.x - anchor.x) ** 2 + (j.y - anchor.y) ** 2,
      data.largeGroupJunction90 + data.groupRadius90,
    );
    const distribution = countDistribution(type, !!junction);
    const average =
      distribution.reduce((n, r) => n + r.count * r.weight, 0) / distribution.reduce((n, r) => n + r.weight, 0);
    if (random() > 1 / average) continue;
    const count = sampleCount(distribution, random),
      offsets = [0];
    if (type === 'bidirectional') offsets.push((random() < 0.5 ? -1 : 1) * fitted(statistics.pairOffset, random));
    while (offsets.length < count) {
      const index = offsets.length;
      offsets.push(
        (type === 'bidirectional' ? offsets[index - 2] : offsets[index - 1]) + fitted(statistics.sameSideGap, random),
      );
    }
    let accepted = null;
    for (const shift of [0, data.withinGroupSpacing10, -data.withinGroupSpacing10]) {
      const made = [];
      let requiredFailed = false;
      for (let i = 0; i < count; i++) {
        const reverse = type === 'bidirectional' && i % 2 === 1;
        let best = null,
          outside = false;
        for (const curb of [fitted(statistics.curb, random), statistics.curb.q10, statistics.curb.q50]) {
          const candidate = place(road, paired, station + shift, reverse, offsets[i], curb);
          if (!candidate) continue;
          const p = candidate.point;
          if (!mask.contains(p)) {
            outside = true;
            continue;
          }
          if (obstacles(p, candidate.host, candidate.contact)) continue;
          if (
            placed.some(
              (q) =>
                Math.hypot(q.x - p.x, q.y - p.y) < data.withinGroupSpacing10 ||
                (q.ux * p.ux + q.uy * p.uy > Math.SQRT1_2 && Math.hypot(q.x - p.x, q.y - p.y) < data.stationSpacing10),
            )
          )
            continue;
          if (made.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < data.withinGroupSpacing10)) continue;
          best = p;
          break;
        }
        if (best) made.push(best);
        else if (i < (type === 'bidirectional' ? 2 : 1) && !outside) {
          requiredFailed = true;
          break;
        }
      }
      if (!requiredFailed && made.length) {
        accepted = made;
        break;
      }
    }
    if (!accepted) continue;
    if (
      accepted.length > 2 &&
      !accepted.some((p) =>
        prepared.junctions.nearest(p, (j) => (j.x - p.x) ** 2 + (j.y - p.y) ** 2, data.largeGroupJunction90),
      )
    )
      accepted = accepted.slice(0, type === 'bidirectional' ? 2 : 1);
    const actualAnchor = atDistance(road.line, station);
    groups.push({ anchor: actualAnchor, points: accepted, type });
    placed.push(...accepted);
  }
  const present = existing.filter(mask.contains);
  const nearbyExisting = existing.filter(
    (p) =>
      p.x >= mask.box.x - data.stationSpacing10 &&
      p.x <= mask.box.x2 + data.stationSpacing10 &&
      p.y >= mask.box.y - data.stationSpacing10 &&
      p.y <= mask.box.y2 + data.stationSpacing10,
  );
  const existingDirections = nearbyExisting.map((p) => {
    const entry = prepared.segments.nearest(p, (s) => segmentDistanceSquared(s, p));
    let best = null;
    if (entry) {
      const s = entry.item,
        q = projection(s, p),
        length = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      best = { road: s.road, contact: { ...q, ux: (s.b.x - s.a.x) / length, uy: (s.b.y - s.a.y) / length } };
    }
    if (!best) return { ...p, ux: 0, uy: 0 };
    const { road, contact } = best,
      side = road.feature.drivingSide === 'left' ? -1 : 1;
    const reverse = !road.oneway && ((p.x - contact.x) * -contact.uy + (p.y - contact.y) * contact.ux) * side < 0;
    return { ...p, ux: contact.ux * (reverse ? -1 : 1), uy: contact.uy * (reverse ? -1 : 1) };
  });
  const accepted = groups
    .map((g) => ({
      ...g,
      points: g.points.filter(
        (q) =>
          !existingDirections.some((p) => {
            const distance = Math.hypot(p.x - q.x, p.y - q.y);
            return (
              distance < data.withinGroupSpacing10 ||
              (distance < data.stationSpacing10 && p.ux * q.ux + p.uy * q.uy > Math.SQRT1_2)
            );
          }),
      ),
    }))
    .filter((g) => g.points.length);
  const points = accepted.flatMap((g) => g.points.map(({ x, y }) => ({ x, y })));
  return {
    points,
    seed,
    category: 'bus_stop',
    source: 'OSM fitted passenger-platform statistics',
    diagnostics: {
      model: 'bus-road-curbs',
      profileVersion: data.version,
      layoutModel: 'statistical-curb-groups-v2',
      roadPriorityVersion: priorityData.version,
      routeRoles: Object.fromEntries(prepared.roads.map((road) => [road.feature.id, road.routeRole])),
      expectedByRoadClass: intervals.reduce((out, interval) => {
        const key = interval.road.feature.category;
        out[key] = (out[key] || 0) + interval.weight * density;
        return out;
      }, {}),
      expectedPlatforms: weight,
      expectedGroups:
        density * intervals.reduce((n, r) => n + r.weight / averages[r.type], 0),
      requestedProposals: target,
      attempts,
      groups: accepted.length,
      groupSizes: accepted.map((g) => g.points.length),
      onewayGroups: accepted.filter((g) => g.type === 'oneway').length,
      bidirectionalGroups: accepted.filter((g) => g.type === 'bidirectional').length,
      placements: accepted.flatMap((g, i) =>
        g.points.map((p) => ({ x: p.x, y: p.y, roadId: p.roadId, group: i, direction: { x: p.ux, y: p.uy } })),
      ),
      existing: present.length,
      generated: points.length,
    },
  };
}
