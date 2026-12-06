import { distance, wrapAngle } from './alignment.js';
import { intervalFit } from './segmentation.js';

// Keep the worker's input preparation independent of editor/model services.
export function simplifyRailwayPoints(ps, tolerance) {
  const keep = new Set([0, ps.length - 1]),
    stack = [[0, ps.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let at = -1,
      largest = tolerance;
    const dx = ps[b].x - ps[a].x,
      dy = ps[b].y - ps[a].y;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(
          0,
          Math.min(1, ((ps[i].x - ps[a].x) * dx + (ps[i].y - ps[a].y) * dy) / (dx * dx + dy * dy || 1)),
        ),
        d = Math.hypot(ps[i].x - ps[a].x - t * dx, ps[i].y - ps[a].y - t * dy);
      if (d > largest) {
        largest = d;
        at = i;
      }
    }
    if (at >= 0) {
      keep.add(at);
      stack.push([a, at], [at, b]);
    }
  }
  return [...keep].sort((a, b) => a - b).map((i) => ps[i]);
}

// Cuts belong inside evidenced tangent runs, never at every sketch vertex.
// This bounds optimization size while retaining each mature bend of a route.
export function railwayTangentPartitions(raw, options) {
  const ps = simplifyRailwayPoints(
    raw,
    Math.max(options.partitionTolerance || 0, 0.5, Math.min(1, options.minimumRadius * 0.001)),
  );
  if (ps.length < 30) return null;
  const minimum =
      options.minimumRadius < 200
        ? Math.max(25, options.minimumTangent * 1.5, options.minimumRadius * 0.15)
        : Math.max(60, options.minimumTangent * 3, options.minimumRadius * 0.5),
    tolerance = Math.max(0.5, Math.min(2, options.minimumRadius * 0.006));
  const runs = [];
  for (let i = 0; i < ps.length - 2;) {
    let best = -1;
    for (let j = i + 2; j < ps.length; j++) {
      const a = ps[i],
        b = ps[j],
        length = distance(a, b),
        heading = Math.atan2(b.y - a.y, b.x - a.x);
      let error = 0,
        angle = 0;
      for (let k = i + 1; k < j; k++)
        error = Math.max(
          error,
          Math.abs((ps[k].x - a.x) * (b.y - a.y) - (ps[k].y - a.y) * (b.x - a.x)) / Math.max(1e-9, length),
        );
      for (let k = i; k < j; k++)
        angle = Math.max(
          angle,
          Math.abs(wrapAngle(Math.atan2(ps[k + 1].y - ps[k].y, ps[k + 1].x - ps[k].x) - heading)),
        );
      if (error > tolerance || angle > 0.08) break;
      if (length >= minimum) best = j;
    }
    if (best >= 0) {
      runs.push([i, best]);
      i = best;
    } else i++;
  }
  const cuts = [];
  for (const [a, b] of runs) {
    let length = 0;
    for (let j = a + 1; j <= b; j++) length += distance(ps[j - 1], ps[j]);
    let target = length / 2,
      index = a + 1;
    for (; index <= b; index++) {
      const length = distance(ps[index - 1], ps[index]);
      if (target <= length) {
        const f = target / length;
        cuts.push({
          index,
          point: {
            x: ps[index - 1].x + (ps[index].x - ps[index - 1].x) * f,
            y: ps[index - 1].y + (ps[index].y - ps[index - 1].y) * f,
          },
          heading: Math.atan2(ps[b].y - ps[a].y, ps[b].x - ps[a].x),
        });
        break;
      }
      target -= length;
    }
  }
  const lengths = ps.slice(1).map((p, i) => distance(p, ps[i]));
  for (let i = 1; i < lengths.length - 1; i++) {
    const nearby = lengths
      .slice(Math.max(0, i - 3), Math.min(lengths.length, i + 4))
      .filter((_, j) => j + Math.max(0, i - 3) !== i)
      .sort((a, b) => a - b);
    const typical = nearby[Math.floor(nearby.length / 2)];
    if (lengths[i] < Math.max(150, options.minimumRadius * 2, typical * 3) || cuts.some((c) => c.index === i + 1))
      continue;
    cuts.push({
      index: i + 1,
      point: { x: (ps[i].x + ps[i + 1].x) / 2, y: (ps[i].y + ps[i + 1].y) / 2 },
      heading: Math.atan2(ps[i + 1].y - ps[i].y, ps[i + 1].x - ps[i].x),
    });
  }
  let selected = cuts.filter((c) => c.index > 1 && c.index < ps.length - 2).sort((a, b) => a.index - b.index);
  let sign = 0,
    turn = 0,
    mature = 0;
  const bends = [];
  let run = null;
  for (let i = 1; i < ps.length - 1; i++) {
    const a = ps[i - 1],
      b = ps[i],
      c = ps[i + 1],
      angle = wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
    if (Math.abs(angle) < 0.02) continue;
    if (!run || Math.sign(angle) !== run.sign) {
      if (run) bends.push(run);
      run = { sign: Math.sign(angle), first: i, last: i, turn: 0, nodes: 0 };
    }
    run.last = i;
    run.turn += Math.abs(angle);
    run.nodes++;
    if (sign && Math.sign(angle) !== sign) {
      if (turn > 0.13) mature++;
      turn = 0;
    }
    sign = Math.sign(angle);
    turn += Math.abs(angle);
  }
  if (turn > 0.13) mature++;
  if (run) bends.push(run);
  if (mature >= 3) {
    // A clear inflection between mature bends is a much better bounded
    // subproblem than one optimization spanning an entire winding hillside.
    // Event-count noise and isolated tiny zigzags cannot introduce cuts.
    for (let i = 1; i < bends.length; i++) {
      const a = bends[i - 1],
        b = bends[i];
      if (a.turn < 0.3 || b.turn < 0.3 || a.nodes < 2 || b.nodes < 2) continue;
      const index = Math.floor((a.last + b.first + 1) / 2);
      if (index < 2 || index >= ps.length - 2 || selected.some((c) => Math.abs(c.index - index) < 3)) continue;
      selected.push({
        index,
        point: { x: (ps[index - 1].x + ps[index].x) / 2, y: (ps[index - 1].y + ps[index].y) / 2 },
        heading: Math.atan2(ps[index].y - ps[index - 1].y, ps[index].x - ps[index - 1].x),
      });
    }
    selected.sort((a, b) => a.index - b.index);
    const stations = [0];
    for (let i = 1; i < ps.length; i++) stations.push(stations.at(-1) + distance(ps[i - 1], ps[i]));
    const boundaries = [0, ...selected.map((c) => c.index), ps.length - 1].sort((a, b) => a - b);
    const gaps = boundaries
      .slice(1)
      .map((b, i) => [boundaries[i], b])
      .filter(([a, b]) => stations[b] - stations[a] > Math.max(1200, options.minimumRadius * 10));
    const weights = ps.map(() => 1 / Math.sqrt(ps.length));
    for (let i = 0; i < ps.length - 5;) {
      let best = null;
      if (selected.length >= 3 && !gaps.some(([a, b]) => i >= a && i + 4 <= b)) {
        i++;
        continue;
      }
      for (let j = i + 4; j < Math.min(ps.length, i + 18); j++) {
        const fit = intervalFit(ps, weights, i, j, true);
        if (
          !fit ||
          Math.abs(fit.k) > 1 / (options.minimumRadius * 2) ||
          fit.cost * (ps.length / (j - i + 1)) > Math.max(0.5, options.minimumRadius * 0.015) ** 2
        )
          continue;
        if (fit.length < Math.max(minimum * 2, options.minimumRadius * 0.6)) continue;
        const at = Math.floor((i + j) / 2),
          q = ps[at],
          heading = Math.atan2(q.y - fit.center.y, q.x - fit.center.x) + (Math.sign(fit.k) * Math.PI) / 2;
        if (!selected.some((c) => Math.abs(c.index - at) < 4))
          best = { index: at, point: q, heading, curvature: fit.k, last: j };
      }
      if (best) {
        selected.push(best);
        i = best.last;
      } else i++;
    }
    selected.sort((a, b) => a.index - b.index);
  }
  if (!selected.length) return null;
  const blocks = [];
  let first = 0,
    start = raw[0],
    constraint = null;
  const indices = new Map(raw.map((p, i) => [p, i]));
  for (const cut of selected) {
    const lo = indices.get(ps[cut.index - 1]),
      hi = indices.get(ps[cut.index]);
    let nearest = Infinity,
      rawIndex = hi;
    for (let j = lo; j < hi; j++) {
      const a = raw[j],
        b = raw[j + 1],
        dx = b.x - a.x,
        dy = b.y - a.y,
        t = Math.max(0, Math.min(1, ((cut.point.x - a.x) * dx + (cut.point.y - a.y) * dy) / (dx * dx + dy * dy || 1))),
        d = Math.hypot(cut.point.x - a.x - t * dx, cut.point.y - a.y - t * dy);
      if (d < nearest) {
        nearest = d;
        rawIndex = j + 1;
      }
    }
    // Simplified points identify the cuts; they must never replace all of
    // the user's observations within each bend.
    const points = [start, ...raw.slice(first + 1, rawIndex), cut.point];
    if (points.length < 3) continue;
    const target = cut.curvature
      ? {
          heading: cut.heading,
          radius: 1 / Math.abs(cut.curvature),
          curvature: cut.curvature,
          approximate: true,
        }
      : { heading: cut.heading, endpointCurvature: 0, approximate: true };
    blocks.push({ points, start: constraint, end: target });
    first = rawIndex - 1;
    start = cut.point;
    constraint = target;
  }
  blocks.push({ points: [start, ...raw.slice(first + 1)], start: constraint });
  return blocks.length > 1 ? blocks : null;
}
