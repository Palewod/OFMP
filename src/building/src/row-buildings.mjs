import { polygonArea } from './geometry.mjs';
import { prepareSegments, nearbySegments } from './prepared-ring.mjs';
const unit = (r) => Math.max(0, Math.min(0.999999999, Number(r()) || 0));
function along(line, cumulative, distance) {
  let lo = 1,
    hi = line.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] < distance) lo = mid + 1;
    else hi = mid;
  }
  const a = line[lo - 1],
    b = line[lo],
    t = Math.max(0, Math.min(1, (distance - cumulative[lo - 1]) / (cumulative[lo] - cumulative[lo - 1] || 1)));
  return { point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}
function roadAt(q, segments) {
  let best = null;
  for (const { a, b, road, index } of segments) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const x = a.x + t * dx, y = a.y + t * dy, d = (q.x - x) ** 2 + (q.y - y) ** 2;
    if (!best || d < best.d || (d === best.d && index < best.index)) best = { x, y, d, road, index };
  }
  if (best) best.d = Math.sqrt(best.d);
  return best;
}
function choices(pool, desired, previous, similarity, random, sizeSimilarity) {
  let lo = 0,
    hi = pool.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (pool[m].area < desired) lo = m + 1;
    else hi = m;
  }
  // Source pools are sorted once. Sampling a bounded area neighbourhood avoids
  // sorting tens of thousands of footprints for every new house.
  const set = new Set(),
    radius = Math.max(32, Math.ceil(pool.length * 0.035)),
    start = Math.max(0, lo - radius),
    end = Math.min(pool.length - 1, lo + radius);
  for (let i = 0; i < 48; i++) set.add(pool[start + Math.floor(unit(random) * (end - start + 1))]);
  for (let i = 0; i < 8; i++) set.add(pool[Math.min(pool.length - 1, Math.floor(pool.length * (0.02 + i * 0.025)))]);
  const ranked = [...set]
    .map((source) => ({
      source,
      score:
        (1 + sizeSimilarity * 3) * Math.abs(Math.log(source.area / desired)) +
        (previous
          ? similarity *
            (Math.abs(Math.log(source.aspect / previous.aspect)) + Math.abs(source.fill - previous.fill)) *
            0.8
          : 0) -
        Math.log(Math.max(0.0001, unit(random))) * 0.18,
    }))
    .sort((a, b) => a.score - b.score);
  return [...ranked.slice(0, 12), ...ranked.filter((x) => x.source.area < desired * 0.8).slice(-6)].map(
    (x) => x.source,
  );
}

function rowFootprint(candidate, line, cumulative, cursor, rowSign, options, factor, alongShift) {
  const { houseOrientation, nearbyRoad, roadClearance, pathClearance } = options;
  const initial = along(line, cumulative, cursor);
  const frontAngle = houseOrientation === 'source' ? candidate.frontAngle :
    (candidate.rowFrontAngle ?? candidate.frontAngle) + (houseOrientation === 'short-perpendicular' ? Math.PI / 2 : 0);
  const rotate = (angle) => {
    const c = Math.cos(angle) * factor, s = Math.sin(angle) * factor;
    return candidate.ring.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
  };
  const relative = rowSign * Math.PI / 2 - frontAngle;
  const project = (p, angle) => p.x * Math.cos(angle) + p.y * Math.sin(angle);
  const initialRing = rotate(initial.angle + relative);
  const centerS = cursor - Math.min(...initialRing.map((p) => project(p, initial.angle))) + alongShift;
  if (centerS >= cumulative.at(-1)) return null;
  const pose = along(line, cumulative, centerS), angle = pose.angle + relative;
  const local = rotate(angle);
  const nx = -Math.sin(pose.angle) * rowSign, ny = Math.cos(pose.angle) * rowSign;
  const forward = Math.max(...local.map((p) => project(p, pose.angle)));
  const road = nearbyRoad(pose.point);
  let shift = 0;
  if (road) {
    const front = Math.max(...local.map((p) => p.x * nx + p.y * ny));
    const toward = (road.x - pose.point.x) * nx + (road.y - pose.point.y) * ny;
    const clearance = road.road.deadEnd ? 0 : road.road.role === 'path' ? pathClearance : roadClearance;
    shift -= front + Math.max(0, Number(road.road.widthM || 0) / 2 + clearance - toward) + 0.005;
  }
  const ring = local.map((p) => ({ x: pose.point.x + nx * shift + p.x, y: pose.point.y + ny * shift + p.y }));
  return { ring, nx, ny, s: centerS, end: centerS + forward, scale: factor, angle, frontAngle };
}

function fitRowFootprint(candidates, line, cumulative, cursor, rowSign, env, options, desired) {
  const { adaptToSpace } = options;
  const maxShift = Math.min(24, Math.sqrt(desired) * 1.5);
  const positions = [[0, 0]];
  if (adaptToSpace) {
    for (const step of [0.15, 0.35, 0.65, 1].map((fraction) => fraction * maxShift)) {
      positions.push([0, step], [step, 0], [step / 2, step / 2], [0, -step]);
    }
  }
  const find = (sources, factor) => {
    const bases = new Map(sources.map((source) => [source, new Map()]));
    for (const [alongShift, sideShift] of positions) for (const candidate of sources) {
      const cache = bases.get(candidate);
      if (!cache.has(alongShift)) cache.set(alongShift, rowFootprint(candidate, line, cumulative, cursor, rowSign, options,
        typeof factor === 'number' ? factor : factor(candidate), alongShift));
      const footprint = cache.get(alongShift);
      if (!footprint || (adaptToSpace && footprint.end > cumulative.at(-1) + 0.002)) continue;
      const { ring, nx, ny } = footprint;
      const shifted = sideShift ? ring.map((p) => ({ x: p.x - nx * sideShift, y: p.y - ny * sideShift })) : ring;
      if (env.fits(shifted, true)) return { ...footprint, ring: shifted, candidate };
    }
    return null;
  };
  if (!adaptToSpace) return find(candidates, 1);
  const full = candidates.filter((candidate) => candidate.area >= desired * 0.78);
  const fitted = find(full, 1);
  if (fitted) return fitted;
  // Try progressively smaller areas using complete source footprints. A
  // small native footprint at that size competes with a scaled larger one.
  for (const ratio of [0.85, 0.7, 0.55, 0.4, 0.28, 0.18]) {
    const target = Math.max(12, desired * ratio);
    const sources = candidates.filter((candidate) => candidate.area >= target * 0.82 && candidate.area <= target * 5.5);
    const result = find(sources, (candidate) => Math.min(1, Math.sqrt(target / candidate.area)));
    if (result) return result;
    if (target === 12) break;
  }
  return find(candidates.filter((candidate) => candidate.area < desired * 0.78), 1);
}

export function planStreetRow(
  pool,
  line,
  env,
  {
    random = Math.random,
    houseGap = 4,
    averageArea = 125,
    sizeRandomness = 0.25,
    similarity = 0.75,
    sizeSimilarity = 0,
    roadClearance = 2,
    pathClearance = 0.5,
    alignment = 'frontage',
    houseOrientation = 'long-perpendicular',
    maxBuildings = 5000,
    adaptToSpace = false,
  } = {},
) {
  const cumulative = [0];
  for (let i = 1; i < line.length; i++)
    cumulative.push(cumulative.at(-1) + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
  const length = cumulative.at(-1),
    buildings = [],
    source = [],
    placements = [];
  const segments = env.roads.flatMap((road) => road.points.slice(1).map((b, i) => ({ a: road.points[i], b, road })));
  segments.forEach((segment, index) => { segment.index = index; });
  const roadRadius = Math.max(40, Math.sqrt(averageArea) * 3);
  const roadIndex = alignment === 'frontage' && segments.length ? prepareSegments(segments) : null;
  const nearbyRoad = (point) => {
    if (!roadIndex) return null;
    const radius = roadRadius, { x, y } = point;
    const nearest = roadAt(point, nearbySegments(roadIndex, { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius }));
    return nearest?.d < radius ? nearest : null;
  };
  // Lock the side for the whole guide. Nearest roads can alternate at a
  // junction or between two parallel streets; that must not flip a row.
  let sideVote = 0;
  for (let i = 0; i < 9; i++) {
    const pose = along(line, cumulative, (length * i) / 8),
      near = roadAt(pose.point, segments);
    if (!near) continue;
    const side = (near.x - pose.point.x) * -Math.sin(pose.angle) + (near.y - pose.point.y) * Math.cos(pose.angle);
    if (Math.abs(side) > 0.01) sideVote += Math.sign(side) / (1 + near.d);
  }
  const rowSign = sideVote < 0 ? -1 : 1;
  let cursor = 0,
    previous = null,
    candidates = null,
    desired = averageArea,
    attempts = 0,
    failed = 0;
  while (cursor < length && buildings.length < maxBuildings && attempts++ < length + 20) {
    if (!candidates) {
      const variation = sizeRandomness * (1 - sizeSimilarity);
      desired = Math.max(12, averageArea * Math.exp((unit(random) - 0.5) * variation * 2));
      candidates = choices(pool, desired, previous, similarity, random, sizeSimilarity);
    }
    const placed = fitRowFootprint(candidates, line, cumulative, cursor, rowSign, env, {
      adaptToSpace, nearbyRoad, houseOrientation, roadClearance, pathClearance,
    }, desired);
    if (placed) {
      const { ring, candidate, s, end, scale, angle, frontAngle } = placed;
      buildings.push(ring);
      source.push({ template: candidate.template, building: candidate.building, tags: { ...candidate.tags } });
      placements.push({ s, scale, angle, frontAngle });
      env.add(ring);
      previous = candidate;
      cursor = end + houseGap;
      candidates = null;
      failed = 0;
    } else {
      cursor += Math.max(1.5, Math.min(4, houseGap * 0.6));
      if (++failed % 8 === 0) candidates = null;
    }
  }
  return { buildings, source, placements, truncated: cursor < length && buildings.length >= maxBuildings };
}
