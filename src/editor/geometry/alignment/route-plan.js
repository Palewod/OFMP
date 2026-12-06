import { transitionLength, transitionReferenceRate } from './transition-length.js';
import { buildAlignment, distance, sampleAlignment, wrapAngle, validateAlignment } from './alignment.js';
import { simplifyRailwayPoints } from './partition.js';
import { measuredPath, pathPose } from './turnout.js';

const cross = (a, b) => a.x * b.y - a.y * b.x;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });

export function railwayEndHeadings(points) {
  const heading = (start, step) => {
    const anchor = points[start];
    let closest;
    for (let i = start + step; i >= 0 && i < points.length; i += step) {
      const p = points[i], span = distance(p, anchor);
      if (span <= 0.1) continue;
      closest = Math.atan2((p.y - anchor.y) * step, (p.x - anchor.x) * step);
      if (span >= 2) break;
    }
    return closest;
  };
  return { start: heading(0, 1), end: heading(points.length - 1, -1) };
}

export function railwayHeadingError(alignment, preferences) {
  const start = alignment.pieces[0].heading, end = alignment.endHeading;
  return (preferences.start == null ? 0 : wrapAngle(start - preferences.start) ** 2) +
    (preferences.end == null ? 0 : wrapAngle(end - preferences.end) ** 2);
}
function corner(before, vertex, after, options, radius) {
  const heading = Math.atan2(vertex.y - before.y, vertex.x - before.x),
    out = Math.atan2(after.y - vertex.y, after.x - vertex.x);
  const turn = wrapAngle(out - heading),
    angle = Math.abs(turn);
  if (angle < 1e-5 || angle > Math.PI - 0.01) return null;
  const floor = Math.max(options.minimumRadius, Math.sqrt(1 / (transitionReferenceRate(options) * angle)));
  radius = Math.max(floor, radius);
  const k = Math.sign(turn) / radius,
    spiral = transitionLength(1 / radius, options),
    arc = Math.max(0, radius * angle - spiral);
  const local = buildAlignment(
    { x: 0, y: 0 },
    0,
    [
      { k: 0, length: 0 },
      { k, length: arc },
      { k: 0, length: 0 },
    ],
    options,
  );
  const tail = local.end.y / Math.sin(turn),
    head = local.end.x - tail * Math.cos(turn);
  if (!(head > 0 && tail > 0 && Number.isFinite(head + tail))) return null;
  return { heading, out, turn, radius, floor, k, arc, head, tail };
}

// A geometric route model supplies a finite answer when high-dimensional
// fitting cannot converge. Consecutive nodes describing one bend form one PI.
// Infeasible small turns are removed locally, rather than failing the route.
function buildRoutePlan(raw, options, constraints, simplificationScale = 1, bendGapScale = 1, detail = false, minorBend = 0) {
  const points = raw.filter((p, i) => !i || distance(p, raw[i - 1]) > 1e-7);
  const start = points[0],
    end = points.at(-1);
  if (distance(start, end) < 0.01) return simpleRoute(points, options, 0);
  let tolerance = simplificationScale * (options.routePlanTolerance ?? Math.max(0.35, Math.min(4, options.minimumRadius * 0.003))),
    ps = simplifyRailwayPoints(points, tolerance);
  while (ps.length > 2400) {
    tolerance *= 2;
    ps = simplifyRailwayPoints(points, tolerance);
  }
  const runs = [];
  const gap = detail
    ? Math.max(12, options.minimumTangent * 0.85, options.minimumRadius * 0.14) * bendGapScale
    : Math.max(40, options.minimumTangent * 2, options.minimumRadius * 0.35 * bendGapScale);
  let run = null,
    station = 0;
  for (let i = 1; i < ps.length - 1; i++) {
    station += distance(ps[i - 1], ps[i]);
    const a = ps[i - 1],
      b = ps[i],
      c = ps[i + 1],
      turn = wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
    if (Math.abs(turn) < (detail ? 0.0075 : 0.015)) continue;
    const k = (2 * cross(sub(b, a), sub(c, a))) / (distance(a, b) * distance(b, c) * distance(a, c) || 1e-30);
    const radius = Math.abs(k) > 1e-12 ? 1 / Math.abs(k) : Infinity;
    // In a fine fit, a change in radius can split a same-direction bend.
    // The following observation must still turn in the same direction.
    const previousRadius = run?.radii.at(-1);
    const radiusChange = detail && run?.radii.length >= 3 && run.angle > 0.14 &&
      Math.max(radius, previousRadius) > 1.7 * Math.min(radius, previousRadius) && i + 2 < ps.length &&
      Math.sign(cross(sub(c, b), sub(ps[i + 2], b))) === run.sign;
    if (
      !run ||
      run.sign !== Math.sign(turn) ||
      station - run.station > gap || radiusChange
    ) {
      if (run) runs.push(run);
      run = { first: i, last: i, sign: Math.sign(turn), station, radii: [], angle: 0 };
    }
    run.last = i;
    run.station = station;
    run.angle += Math.abs(turn);
    if (Number.isFinite(radius)) run.radii.push(radius);
  }
  if (run) runs.push(run);
  const vertices = [{ ...start, radius: options.minimumRadius }];
  for (const r of runs) {
    // A very small turn confined to a short neighbourhood is usually a
    // digitising kink. Turning it into a minimum-radius fillet creates a
    // conspicuous two-metre railway arc. Leave the surrounding tangent intact;
    // the route planner is explicitly allowed to smooth such noise.
    if (r.angle < 0.1 && distance(ps[r.first - 1], ps[r.last + 1]) < Math.max(2 * options.minimumTangent, 30)) continue;
    const a = ps[r.first - 1],
      b = ps[r.first],
      c = ps[r.last],
      d = ps[r.last + 1],
      u = sub(b, a),
      v = sub(d, c),
      den = cross(u, v);
    if (minorBend > 0 && r.angle < 0.24) {
      const chord = sub(d, a), length = distance(a, d);
      if (length > 1e-9 && ps.slice(r.first, r.last + 1).every((p) =>
        Math.abs(cross(sub(p, a), chord)) <= minorBend * length)) continue;
    }
    let vertex = ps[Math.floor((r.first + r.last) / 2)];
    if (Math.abs(den) > 1e-9) {
      const t = cross(sub(c, a), v) / den,
        p = { x: a.x + t * u.x, y: a.y + t * u.y };
      if (distance(p, vertex) < Math.max(200, distance(a, d) * 3)) vertex = p;
    }
    const radii = r.radii.sort((a, b) => a - b),
      radius = Math.max(options.minimumRadius, radii[Math.floor(radii.length / 2)] || options.minimumRadius);
    // Do not manufacture a tiny circular fillet for a barely perceptible
    // corner. A real alignment changes curvature over a meaningful distance;
    // this branch is the planner's noise suppression, not a hard-radius
    // rejection.
    if (r.angle < 0.2 && distance(a, d) < Math.max(2 * options.minimumTangent, 60)) continue;
    if (distance(vertices.at(-1), vertex) > 0.01) vertices.push({ ...vertex, radius });
  }
  vertices.push({ ...end, radius: options.minimumRadius });
  // Resolving a conflict normally changes only one corner and its immediate
  // neighbours. Reuse the other Euler constructions on long, noisy sketches.
  const corners = new WeakMap();
  let removed = 0;
  for (let attempt = 0; attempt < points.length * 2 + 32; attempt++) {
    for (const [name, index, next] of [
      ['start', 1, 2],
      ['end', vertices.length - 2, vertices.length - 3],
    ]) {
      if (!constraints[name] || vertices.length < 3) continue;
      const anchor = name === 'start' ? start : end,
        vertex = vertices[index],
        neighbor = vertices[next],
        heading = constraints[name].heading + (name === 'end' ? Math.PI : 0);
      const u = { x: Math.cos(heading), y: Math.sin(heading) },
        v = sub(neighbor, vertex),
        den = cross(u, v);
      if (Math.abs(den) < 1e-8) continue;
      const t = cross(sub(vertex, anchor), v) / den,
        candidate = { x: anchor.x + t * u.x, y: anchor.y + t * u.y };
      if (
        t > 0 &&
        distance(candidate, vertex) < Math.max(400, options.minimumRadius * 2) &&
        (neighbor.x - candidate.x) * v.x + (neighbor.y - candidate.y) * v.y > 0 &&
        cross(sub(neighbor, candidate), v) ** 2 < 1e-7
      ) {
        vertices[index] = { ...vertex, ...candidate };
      }
    }
    const cs = vertices.map((p, i) => {
      if (!i || i === vertices.length - 1) return null;
      const before = vertices[i - 1], after = vertices[i + 1], cached = corners.get(p);
      if (cached?.before === before && cached.after === after && cached.radius === p.radius) return cached.curve;
      const curve = corner(before, p, after, options, p.radius);
      corners.set(p, { before, after, radius: p.radius, curve });
      return curve;
    });
    const invalid = cs.findIndex((c, i) => i && i < vertices.length - 1 && !c);
    if (invalid >= 0) {
      vertices.splice(invalid, 1);
      removed++;
      continue;
    }
    let conflict = -1;
    for (let i = 0; i < vertices.length - 1; i++) {
      const gap = distance(vertices[i], vertices[i + 1]) - (cs[i]?.tail || 0) - (cs[i + 1]?.head || 0);
      if (gap < (i && i < vertices.length - 2 ? options.minimumTangent : 0) - 1e-6) {
        conflict = i;
        break;
      }
    }
    if (conflict < 0) {
      const pieces = [];
      let station = 0,
        at = start;
      const append = (a) => {
        for (const p of a.pieces) {
          pieces.push({ ...p, station });
          station += p.length;
        }
        at = a.end;
      };
      const line = (to) => {
        if (distance(at, to) > 1e-7)
          append(
            buildAlignment(
              at,
              Math.atan2(to.y - at.y, to.x - at.x),
              [{ k: 0, length: distance(at, to) }],
              options,
            ),
          );
      };
      for (let i = 1; i < vertices.length - 1; i++) {
        const p = vertices[i],
          c = cs[i],
          a = { x: p.x - c.head * Math.cos(c.heading), y: p.y - c.head * Math.sin(c.heading) };
        line(a);
        append(
          buildAlignment(
            a,
            c.heading,
            [
              { k: 0, length: 0 },
              { k: c.k, length: c.arc },
              { k: 0, length: 0 },
            ],
            options,
          ),
        );
      }
      line(end);
      const last = pieces.at(-1);
      return finish(
        {
          version: 1,
          pieces,
          length: station,
          end: { x: end.x, y: end.y },
          endHeading: last.heading + ((last.k0 + last.k1) * last.length) / 2,
        },
        points,
        options,
        { removedCorners: removed },
      );
    }
    let shrunk = false;
    for (const i of [conflict, conflict + 1])
      if (cs[i]) {
        const c = cs[i],
          minimum = corner(vertices[i - 1], vertices[i], vertices[i + 1], options, c.floor);
        if (minimum && c.head + c.tail > minimum.head + minimum.tail + 1e-5) {
          vertices[i].radius = c.floor;
          shrunk = true;
        }
      }
    if (shrunk) continue;
    const choices = [conflict, conflict + 1].filter((i) => i > 0 && i < vertices.length - 1);
    const significance = (i) => {
      const a = vertices[i - 1],
        b = vertices[i],
        c = vertices[i + 1];
      return detail ? Math.abs(cs[i].turn) * Math.sqrt(Math.min(distance(a, b), distance(b, c)))
        : Math.abs(cross(sub(b, a), sub(c, a))) / Math.max(1e-9, distance(a, c));
    };
    choices.sort((a, b) => significance(a) - significance(b));
    vertices.splice(choices[0], 1);
    removed++;
  }
  return simpleRoute(points, options, removed);
}

const routePlans = new Map();
const groupings = [
  [0.25, 1, true], [0.45, 1.5, true], [0.7, 2, true],
  [1.1, 1.8, true], [1.75, 2, true], [2.75, 2.4, true], [4, 3, true],
  [0.7, 2, true, 4], [0.7, 2, true, 8], [1.75, 2, true, 6],
  [0.4, 0], [0.75, 0], [1, 1], [1, 0], [2.5, 0],
  [1, 1.7], [3.5, 0], [4, 1], [6, 2], [9, 2.5],
];

export function railwayRoutePlan(raw, options, constraints = {}) {
  const { overview, ...geometryOptions } = options;
  const preferences = railwayEndHeadings(raw);
  const preferred = { ...constraints };
  for (const name of ['start', 'end']) {
    if (constraints[name]) delete preferences[name];
    else if (preferences[name] != null) preferred[name] = { heading: preferences[name] };
  }
  const key = JSON.stringify([raw, geometryOptions, constraints]);
  let candidates = routePlans.get(key);
  if (!candidates) {
    candidates = [];
    const add = (simplification, gap, detail, minorBend, targets) => {
      try {
        const route = buildRoutePlan(raw, options, targets, simplification, gap, detail, minorBend);
        const { max, p95 } = route.sourceError;
        const headingError = railwayHeadingError(route, preferences);
        const violations = Object.entries(constraints).filter(([name, c]) => {
          if (!c) return false;
          const actual = name === 'start' ? route.pieces[0].heading : route.endHeading;
          return Math.abs(wrapAngle(actual - c.heading)) > 1e-4;
        }).length;
        candidates.push({
          route, max, violations,
          detailCost: route.rms + p95 * 0.28 + max * 0.18 + 7 * headingError,
          pieces: route.pieces.filter((p) => p.type !== 'spiral').length,
        });
      } catch {
        // A numerical join failure leaves the other candidate groupings available.
      }
    };
    const variants = raw.length >= 8 ? groupings : [[1, 1]];
    for (const [simplification, gap, detail, minorBend] of variants) add(simplification, gap, detail, minorBend, preferred);
    // Keep the ordinary grouping available if following a sketch tangent
    // would consume the only room for a nearby bend.
    if (preferred.start !== constraints.start || preferred.end !== constraints.end)
      for (const [simplification, gap] of [[1, 1], [1, 0], [2.5, 0], [1, 1.7]]) add(simplification, gap, false, 0, constraints);
    routePlans.set(key, candidates);
    if (routePlans.size > 20) routePlans.delete(routePlans.keys().next().value);
  }
  if (!candidates.length) return simpleRoute(raw, options, Math.max(0, raw.length - 2));
  const minViolations = Math.min(...candidates.map((c) => c.violations));
  const viable = candidates.filter((c) => c.violations === minViolations);
  const bestMax = Math.min(...viable.map((c) => c.max));
  const maxDeparture = bestMax + Math.max(10, Math.min(25, options.minimumRadius * 0.14));
  const price = -0.055 + 2.5 * overview ** 3.6;
  let best = null, bestScore = Infinity;
  for (const candidate of viable) {
    if (candidate.max > maxDeparture) continue;
    const score = candidate.detailCost + candidate.pieces * price;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  // A permissive tangent plan must never turn a valid route into a failure
  // merely because every candidate exceeded the soft departure window. Keep
  // the least-bad analytical candidate; the caller can expose its measured
  // departure as a warning and continue comparing it with other strategies.
  if (!best)
    best = viable.slice().sort((a, b) =>
      a.detailCost - b.detailCost || a.pieces - b.pieces || a.max - b.max,
    )[0];
  if (options.debugRoutePlans)
    return { ...best.route, options, recovery: { ...best.route.recovery }, debugCandidates: viable.map((candidate) => ({
      max: candidate.max, violations: candidate.violations, detailCost: candidate.detailCost,
      pieces: candidate.pieces, route: candidate.route,
    })) };
  return { ...best.route, options, recovery: { ...best.route.recovery } };
}

function simpleRoute(points, options, removedCorners) {
  const start = points[0],
    end = points.at(-1);
  if (distance(start, end) < 0.01) {
    const next = points[1] || start,
      heading = Math.atan2(next.y - start.y, next.x - start.x),
      radius = Math.max(options.minimumRadius, distance(start, points[Math.floor(points.length / 2)]) / 2);
    const circle = buildAlignment(start, heading, [{ k: 1 / radius, length: Math.PI * 2 * radius }], options);
    return finish(circle, points, options, { closed: true, removedCorners });
  }
  const alignment = buildAlignment(
    start,
    Math.atan2(end.y - start.y, end.x - start.x),
    [{ k: 0, length: distance(start, end) }],
    options,
  );
  return finish(alignment, points, options, { removedCorners });
}

export function railwayRouteWithContacts(raw, options, constraints = {}) {
  let points = raw.map((p) => ({ ...p })),
    targets = { ...constraints },
    result = railwayRoutePlan(points, options, targets),
    changes = [];
  const boundary = (a) =>
    Object.keys(targets).filter(
      (name) =>
        Math.abs(wrapAngle((name === 'start' ? a.pieces[0].heading : a.endHeading) - targets[name].heading)) > 1e-4,
    );
  const movable = Object.keys(targets)
    .filter((name) => targets[name].host)
    .sort((a, b) => Number(targets[a].host.isEndpoint) - Number(targets[b].host.isEndpoint));
  for (const name of movable) {
    if (!boundary(result).includes(name)) continue;
    const c = targets[name],
      host = c.host,
      path = measuredPath(host.points),
      index = name === 'start' ? 0 : points.length - 1,
      reach = Math.max(30, options.minimumRadius * 1.5);
    let best = {
      result,
      points,
      targets,
      pose: null,
      score: [
        boundary(result).length,
        Math.abs(wrapAngle((name === 'start' ? result.pieces[0].heading : result.endHeading) - c.heading)),
        result.rms,
      ],
    };
    for (const fraction of [-1, -0.5, -0.2, 0.2, 0.5, 1]) {
      const station = Math.max(0, Math.min(path.length, host.station + reach * fraction));
      if (Math.abs(station - host.station) < 1e-5) continue;
      const pose = pathPose(path, station),
        trialPoints = points.slice();
      trialPoints[index] = { x: pose.x, y: pose.y };
      const trialTargets = { ...targets, [name]: { ...c, heading: pose.angle + (host.direction < 0 ? Math.PI : 0) } },
        a = railwayRoutePlan(trialPoints, options, trialTargets);
      const relaxed = Object.keys(trialTargets).filter(
          (n) =>
            Math.abs(wrapAngle((n === 'start' ? a.pieces[0].heading : a.endHeading) - trialTargets[n].heading)) > 1e-4,
        ),
        angle = Math.abs(
          wrapAngle((name === 'start' ? a.pieces[0].heading : a.endHeading) - trialTargets[name].heading),
        );
      const score = [relaxed.length, angle, a.rms + Math.abs(station - host.station) * 0.04];
      const wins =
        score[0] < best.score[0] ||
        (score[0] === best.score[0] &&
          (score[1] < best.score[1] - 1e-5 || (Math.abs(score[1] - best.score[1]) < 1e-5 && score[2] < best.score[2])));
      if (wins)
        best = {
          result: a,
          points: trialPoints,
          targets: trialTargets,
          pose: { name, id: host.id, station, x: pose.x, y: pose.y },
          score,
        };
    }
    result = best.result;
    points = best.points;
    targets = best.targets;
    if (best.pose) changes.push(best.pose);
  }
  result.recovery.relaxedEndpoints = boundary(result);
  result.recovery.relaxedCurvature = Object.keys(targets).filter(
    (n) =>
      targets[n].inherited &&
      Math.abs((n === 'start' ? result.pieces[0].k0 : result.pieces.at(-1).k1) - targets[n].curvature) > 1e-8,
  );
  if (changes.length) result.contactChanges = changes;
  return result;
}
function finish(alignment, source, options, extra) {
  validateAlignment(alignment, options);
  // Retain the analytic pieces for long routes while keeping the editor's
  // sampled node list within its normal rendering budget.
  const curvedLength = alignment.pieces.reduce(
    (s, p) => s + p.length * Math.sqrt(Math.max(Math.abs(p.k0), Math.abs(p.k1))),
    0,
  );
  const samplingError = Math.max(0.06, (curvedLength / (11990 - alignment.pieces.length)) ** 2 / 8);
  const points = sampleAlignment(alignment, samplingError);
  const errors = routePointErrors(source, points).sort((a, b) => a - b);
  const rms = Math.sqrt(errors.reduce((s, v) => s + v * v, 0) / errors.length);
  return {
    ...alignment,
    options,
    points,
    curves: alignment.pieces.filter((p) => p.type === 'arc').length,
    straightLength: alignment.pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
    rms,
    score: rms * rms,
    candidates: 1,
    recovery: { method: 'tangent-plan', ...extra },
    sourceError: { max: errors.at(-1), p95: errors[Math.floor(errors.length * 0.95)], rms },
    ...(extra.closed ? { closed: true } : {}),
  };
}

export function routePointErrors(source, points) {
  const groups = [];
  for (let i = 0; i < points.length - 1; i += 16) {
    const group = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, segments: [] };
    for (let j = i; j < Math.min(i + 16, points.length - 1); j++) {
      const a = points[j], b = points[j + 1], dx = b.x - a.x, dy = b.y - a.y;
      group.minX = Math.min(group.minX, a.x, b.x);
      group.minY = Math.min(group.minY, a.y, b.y);
      group.maxX = Math.max(group.maxX, a.x, b.x);
      group.maxY = Math.max(group.maxY, a.y, b.y);
      group.segments.push({ x: a.x, y: a.y, dx, dy, lengthSquared: dx * dx + dy * dy || 1 });
    }
    groups.push(group);
  }
  let prior = 0;
  return source.map((p) => {
    let nearest = Infinity;
    const measure = (group, index) => {
      const x = Math.max(0, group.minX - p.x, p.x - group.maxX);
      const y = Math.max(0, group.minY - p.y, p.y - group.maxY);
      if (x * x + y * y >= nearest) return;
      for (const s of group.segments) {
        const dx = p.x - s.x, dy = p.y - s.y;
        const t = Math.max(0, Math.min(1, (dx * s.dx + dy * s.dy) / s.lengthSquared));
        const d = (dx - t * s.dx) ** 2 + (dy - t * s.dy) ** 2;
        if (d < nearest) {
          nearest = d;
          prior = index;
        }
      }
    };
    const seed = prior;
    if (groups.length) measure(groups[seed], seed);
    for (let i = 0; i < groups.length; i++) if (i !== seed) measure(groups[i], i);
    return Math.sqrt(nearest);
  });
}
