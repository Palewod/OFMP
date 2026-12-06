import {
  ringCrossesRoad,
  ringsOverlap,
} from "../../building/src/ofmp-generator.mjs";
import { polygonCentroid } from "../../building/src/geometry.mjs";
import { clip, polygon, area, pointDistance } from "./geometry.js";
import { fillOptions } from "./options.js";
import {
  nativePrepareRoads,
  nativeRoadCollision,
  nativeDisposeRoads,
  nativeNearbyRoads,
} from "../../geometry-native/index.mjs";
const move = (ring, dx, dy) => ring.map((p) => ({ x: p.x + dx, y: p.y + dy }));
const shrink = (ring, factor) => {
  const c = polygonCentroid(ring);
  return ring.map((p) => ({
    x: c.x + (p.x - c.x) * factor,
    y: c.y + (p.y - c.y) * factor,
  }));
};
const rotate = (ring, degrees, centre = polygonCentroid(ring)) => {
  const a = (degrees * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  return ring.map((p) => ({
    x: centre.x + (p.x - centre.x) * c - (p.y - centre.y) * s,
    y: centre.y + (p.x - centre.x) * s + (p.y - centre.y) * c,
  }));
};
export function postMatchBuildings(
  buildings,
  target,
  roads = [],
  obstacles = [],
  settings = {},
  {
    preserveLayout = false,
    preserveDirection = false,
    minimumBuildingArea = 0,
  } = {},
) {
  const options = fillOptions(settings),
    current = buildings.map((r) => r.map((q) => ({ ...q }))),
    adjustments = [],
    deleted = [];
  const extraClearance = (road) => {
    if (road.role === "admin") return 0;
    const base = road.role === "path" ? options.pathClearance : options.roadClearance;
    return base + (road.deadEnd ? options.alleyClearance : 0);
  };
  const barriers = roads.map((r) => ({
    ...r,
    widthM:
      (Number(r.widthM) || 0) + 2 * extraClearance(r),
  }));
  const physicalIndex = nativePrepareRoads(roads),
    clearanceIndex = nativePrepareRoads(barriers),
    crosses = (ring, items, index) =>
      nativeRoadCollision(index, ring) ?? ringCrossesRoad([ring], items, 0);
  const inAvailableLand = (ring) =>
    area([polygon([ring])]) >= minimumBuildingArea &&
    area(clip.difference([polygon([ring])], target)) < 0.0005 &&
    (!obstacles.length ||
      area(clip.intersection([polygon([ring])], obstacles)) < 0.0005) &&
    !crosses(ring, roads, physicalIndex);
  const inside = (ring) =>
    inAvailableLand(ring) && !crosses(ring, barriers, clearanceIndex);
  const fallbackEdges = () =>
      roads.flatMap((road) =>
        road.points
          .slice(1)
          .map((b, i) => ({
            a: road.points[i],
            b,
            road,
            radius: Number(road.widthM || 0) / 2,
          })),
      ),
    searchRadius = Math.max(0, ...barriers.map((road) => road.widthM / 2));
  function clearanceScore(ring) {
    let worst = 1,
      total = 0;
    for (const { a, b, road, radius } of nativeNearbyRoads(
      physicalIndex,
      ring,
      searchRadius,
    ) || fallbackEdges()) {
      const extra = extraClearance(road);
      if (!(extra > 0)) continue;
      let distance = Infinity;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i],
          q = ring[(i + 1) % ring.length];
        distance = Math.min(
          distance,
          pointDistance(p, a, b),
          pointDistance(q, a, b),
          pointDistance(a, p, q),
          pointDistance(b, p, q),
        );
      }
      const ratio = Math.max(0, Math.min(1, (distance - radius) / extra));
      worst = Math.min(worst, ratio);
      total += 1 - ratio;
    }
    return { worst, total };
  }
  const blockers = (ring, index) =>
    current.flatMap((other, i) =>
      i !== index && other && ringsOverlap(ring, other) ? [i] : [],
    );
  const centre = polygonCentroid(target[0][0].map(([x, y]) => ({ x, y })));
  function candidates(ring) {
    const c = polygonCentroid(ring),
      directions = [];
    let nearest = null;
    const adaptive = [];
    const edges =
      nativeNearbyRoads(clearanceIndex, ring, searchRadius) ||
      barriers.flatMap((road) =>
        road.points.slice(1).map((b, i) => ({ a: road.points[i], b, road })),
      );
    for (const { a, b, road } of edges) {
      const d = pointDistance(c, a, b);
      if (!nearest || d < nearest.d) {
        const dx = b.x - a.x,
          dy = b.y - a.y,
          t = Math.max(
            0,
            Math.min(
              1,
              ((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy || 1),
            ),
          );
        nearest = { d, x: c.x - a.x - t * dx, y: c.y - a.y - t * dy };
      }
      const dx = b.x - a.x,
        dy = b.y - a.y,
        l = Math.hypot(dx, dy);
      if (
        l > 1e-8 &&
        ringCrossesRoad([ring], [{ points: [a, b], widthM: road.widthM }], 0)
      ) {
        const sign = (c.x - a.x) * -dy + (c.y - a.y) * dx >= 0 ? 1 : -1,
          nx = (-dy / l) * sign,
          ny = (dx / l) * sign,
          gap = Math.min(
            ...ring.map((p) => (p.x - a.x) * nx + (p.y - a.y) * ny),
          ),
          step = road.widthM / 2 - gap + 0.025;
        if (step > 0 && step <= Math.max(12, options.roadClearance * 3))
          adaptive.push({ x: nx * step, y: ny * step });
      }
    }
    for (const v of [
      nearest,
      { x: centre.x - c.x, y: centre.y - c.y },
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
        x: Math.cos((i * Math.PI) / 4),
        y: Math.sin((i * Math.PI) / 4),
      })),
    ]) {
      const length = v && Math.hypot(v.x, v.y);
      if (length > 1e-8) directions.push({ x: v.x / length, y: v.y / length });
    }
    return [
      { ring, dx: 0, dy: 0 },
      ...adaptive.map((v) => ({
        ring: move(ring, v.x, v.y),
        dx: v.x,
        dy: v.y,
      })),
      ...(adaptive.length > 1
        ? [
            adaptive.reduce((s, v) => ({ x: s.x + v.x, y: s.y + v.y }), {
              x: 0,
              y: 0,
            }),
          ].map((v) => ({ ring: move(ring, v.x, v.y), dx: v.x, dy: v.y }))
        : []),
      ...[0.5, 1, 2.5, 5, 8].flatMap((d) =>
        directions.map((v) => ({
          ring: move(ring, v.x * d, v.y * d),
          dx: v.x * d,
          dy: v.y * d,
        })),
      ),
    ];
  }
  try {
    if (preserveLayout) {
      // A fringe is one rigid source fragment. Moving/shrinking individual
      // houses destroys its street rhythm and the source's intentional gaps.
      const constrained = current.find((ring) => !inside(ring));
      if (constrained) {
        let rigid = null;
        const ps = current.flat(),
          groupCentre = ps.reduce(
            (s, p) => ({ x: s.x + p.x / ps.length, y: s.y + p.y / ps.length }),
            { x: 0, y: 0 },
          ),
          angles = preserveDirection ? [0] : [0, -3, 3, -6, 6, -10, 10];
        const groupStages = [
          { factors: [1], angles: [0] },
          { factors: [0.98, 0.95, 0.92, 0.88], angles: [0] },
          { factors: [1, 0.98, 0.95, 0.92, 0.88], angles },
        ];
        for (const stage of groupStages) {
          for (const factor of stage.factors) {
           for (const angle of stage.angles) {
            const transformed = current.map((r) =>
              rotate(
                r.map((p) => ({
                  x: groupCentre.x + (p.x - groupCentre.x) * factor,
                  y: groupCentre.y + (p.y - groupCentre.y) * factor,
                })),
                angle,
                groupCentre,
              ),
            );
            const bad = transformed.find((r) => !inside(r));
            const shift = bad
              ? candidates(bad).find(({ dx, dy }) =>
                  transformed.every((r) => inside(move(r, dx, dy))),
                )
              : { dx: 0, dy: 0 };
            if (shift) {
              rigid = { ...shift, factor, angle, transformed };
              break;
            }
            }
          }
          if (rigid) break;
        }
        if (rigid) {
          for (let i = 0; i < current.length; i++) {
            current[i] = move(rigid.transformed[i], rigid.dx, rigid.dy);
            adjustments.push({
              index: i,
              dx: rigid.dx,
              dy: rigid.dy,
              factor: rigid.factor,
              angle: rigid.angle,
            });
          }
          return {
            buildings: current,
            indices: current.map((_, i) => i),
            adjustments,
            deleted,
          };
        }
      }
      // Preserve each frontage direction if a rigid correction is impossible;
      // still try individual translation/shrink before relaxing extra clearance.
      preserveDirection = true;
    }
    for (let index = 0; index < current.length; index++) {
      const original = current[index];
      if (inside(original) && !blockers(original, index).length) continue;
      let accepted = null;
      // First translate rigidly. Only then reduce the footprint, preserving its
      // angles and source layout; no per-vertex distortion or random nudging.
      // Correction is deliberately staged: preserve the footprint and move it
      // first, then move a blocking neighbour group, then shrink, and rotate
      // only as a last resort. This keeps a feasible setback from being lost
      // merely because an early rotation happened to score better.
      for (const option of candidates(original)) {
        if (inside(option.ring) && !blockers(option.ring, index).length) {
          accepted = { ...option, factor: 1, angle: 0 };
          break;
        }
      }
      if (!accepted) {
        // A small neighbour relocation is tried after translation and shrinking,
        // before deleting the constrained building. Roll back every failed plan.
        for (const option of candidates(original)) {
          if (!inside(option.ring)) continue;
          const blocked = blockers(option.ring, index);
          if (blocked.length > 2) continue;
          const saved = blocked.map((i) => [i, current[i]]);
          let ok = true;
          for (const other of blocked) {
            const alternative = candidates(current[other]).find(
              (q) =>
                inside(q.ring) &&
                !ringsOverlap(q.ring, option.ring) &&
                !current.some(
                  (r, i) =>
                    r && i !== other && i !== index && ringsOverlap(q.ring, r),
                ),
            );
            if (!alternative) {
              ok = false;
              break;
            }
            current[other] = alternative.ring;
          }
          if (ok) {
            accepted = { ...option, factor: 1 };
            adjustments.push({ index, neighbours: blocked });
            break;
          }
          for (const [i, r] of saved) current[i] = r;
        }
      }
      if (!accepted) {
        for (const factor of [0.98, 0.95, 0.9, 0.85, 0.8]) {
          const candidate = candidates(shrink(original, factor)).find(
            (option) => inside(option.ring) && !blockers(option.ring, index).length,
          );
          if (candidate) {
            accepted = { ...candidate, factor, angle: 0 };
            break;
          }
        }
      }
      if (!accepted) {
        for (const angle of preserveDirection
          ? []
          : [-5, 5, -10, 10, -20, 20, -45, 45, 90]) {
          const candidate = candidates(rotate(original, angle)).find(
            (option) => inside(option.ring) && !blockers(option.ring, index).length,
          );
          if (candidate) {
            accepted = { ...candidate, factor: 1, angle };
            break;
          }
        }
      }
      if (!accepted) {
        // Road clearance is a preference. Keep a valid footprint when the
        // translation/shrink attempts cannot achieve that extra spacing.
        const legal = (q) =>
            inAvailableLand(q.ring) && !blockers(q.ring, index).length,
          trials = candidates(original),
          originLegal = legal(trials[0]);
        let best = null;
        for (const option of trials) {
          let q = option;
          if (!legal(q)) {
            if (!originLegal || Math.hypot(q.dx, q.dy) < 1e-8) continue;
            let low = 0,
              high = 1;
            for (let step = 0; step < 9; step++) {
              const t = (low + high) / 2,
                trial = { ring: move(original, q.dx * t, q.dy * t) };
              if (legal(trial)) low = t;
              else high = t;
            }
            if (low < 0.001) continue;
            q = {
              ring: move(original, option.dx * low, option.dy * low),
              dx: option.dx * low,
              dy: option.dy * low,
            };
          }
          const score = clearanceScore(q.ring),
            distance = Math.hypot(q.dx, q.dy);
          if (
            !best ||
            score.worst > best.score.worst + 1e-8 ||
            (Math.abs(score.worst - best.score.worst) < 1e-8 &&
              (score.total < best.score.total - 1e-8 ||
                (Math.abs(score.total - best.score.total) < 1e-8 &&
                  distance < best.distance)))
          )
            best = { ...q, score, distance };
        }
        if (best) {
          accepted = { ...best, factor: 1 };
          adjustments.push({
            index,
            relaxedRoadClearance: !inside(best.ring),
            achievedClearanceRatio: best.score.worst,
          });
        }
      }
      if (accepted) {
        current[index] = accepted.ring;
        adjustments.push({
          index,
          dx: accepted.dx,
          dy: accepted.dy,
          factor: accepted.factor,
          angle: accepted.angle || 0,
        });
      } else {
        current[index] = null;
        deleted.push(index);
      }
    }
    return {
      buildings: current.filter(Boolean),
      indices: current.flatMap((r, i) => (r ? [i] : [])),
      adjustments,
      deleted,
    };
  } finally {
    nativeDisposeRoads(physicalIndex);
    nativeDisposeRoads(clearanceIndex);
  }
}
