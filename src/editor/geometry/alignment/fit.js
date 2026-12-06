import { transitionLength } from './transition-length.js';
import { radiusStep, steppedRadius } from './radius-step.js';
import { fitClosedRailway } from './closed.js';
import {
  advance,
  alignmentPoint,
  buildAlignment,
  sampleAlignment,
  validateAlignment,
  distance,
  wrapAngle,
  joinAlignmentParts,
  alignmentStates,
} from './alignment.js';
import { measuredPath, pathPose } from './turnout.js';
import { selfIntersects } from '../engineering-connector.js';
import { groupedRailwaySeeds, intervalFit, curvatureRailwaySeed } from './segmentation.js';
import { railwayTangentPartitions, simplifyRailwayPoints } from './partition.js';
import {
  nativeRailwayAvailable,
  nativeRailwayOptimize,
  nativeRailwayStats,
} from '../../../geometry-native/index.mjs';
import { railwayBendEvidence, preservesRailwayBends, addBendObservations, representsBendSigns } from './intent.js';
import { tangentCurveCandidates } from './tangent-fit.js';
import { fitAutomaticRailway, railwayCandidateQuality } from './automatic.js';
import { railwayEndHeadings, railwayHeadingError, railwayRoutePlan, railwayRouteWithContacts, routePointErrors } from './route-plan.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const point = (p) => ({ x: p.x, y: p.y });
const lengthOf = (ps) => ps.reduce((s, p, i) => s + (i ? distance(p, ps[i - 1]) : 0), 0);
export const railwayFitScale = (overview, minimumRadius, noise = 0) =>
  Math.max(0.35, noise, minimumRadius * 0.005) * (1 + 0.2 * Math.min(1.5, Math.max(0, overview)));
const modelCache = new Map();
const refinementCache = new Map();
const exhaustedRouteSearches = new Set();
let activeFitGuard = null;
const complexityPrice = (options, noise) =>
  (1e-5 + Math.expm1(Math.min(1, options.overview) * 8) * 0.08 + Math.max(0, options.overview - 1) * 15) +
  Math.min(1, (noise / Math.max(0.35, options.minimumRadius * 0.005)) ** 2);
const shallowArcPenalty = (alignment, options) => alignment.pieces.reduce((sum, piece) => {
  if (piece.type !== 'arc' || !Number.isFinite(piece.k0) || Math.abs(piece.k0) < 1e-14) return sum;
  const radius = 1 / Math.abs(piece.k0), sweep = Math.abs(piece.k0 * piece.length);
  return radius > options.minimumRadius * 8 && sweep < 0.12
    ? sum + 100 * (1 - options.overview) * (0.12 - sweep) / 0.12
    : sum;
}, 0);

export function railwayOptions(value = {}) {
  const out = {
    minimumRadius: Number(value.minimumRadius ?? 1200),
    curvatureRate: Number(value.curvatureRate ?? 0.000005),
    transitionControl: value.transitionControl === 'length' ? 'length' : 'rate',
    minimumTangent: Number(value.minimumTangent ?? 80),
    overview: Number(value.overview ?? 0.5),
  };
  const step = radiusStep(value.radiusStep);
  if (step) out.radiusStep = step;
  if (!(out.minimumRadius >= 5 && out.minimumRadius <= 1e7)) throw Error('最小半径应为 5–10000000 米');
  if (!(out.curvatureRate >= 1e-12 && out.curvatureRate <= 0.1))
    throw Error('缓和曲线变化率应为 0.000001–100000 ×10⁻⁶ m⁻²');
  const defaultLength = Math.min(1e6, 1 / (out.minimumRadius * out.curvatureRate));
  out.maximumTransitionLength = Number(value.maximumTransitionLength ?? defaultLength);
  if (!(out.maximumTransitionLength > 0 && out.maximumTransitionLength <= 1e6))
    throw Error('最大缓和曲线长度应大于 0 米且不超过 1000000 米');
  if (!(out.minimumTangent >= 0 && out.minimumTangent <= 1e6)) throw Error('最小夹直线长度应为 0–1000000 米');
  if (!(out.overview >= 0 && out.overview <= 1)) throw Error('线形概括程度应为 0–100%');
  return out;
}

function uniform(ps, count, arcs = null) {
  const station = [0];
  for (let i = 1; i < ps.length; i++) station.push(station.at(-1) + distance(ps[i], ps[i - 1]));
  let j = 1;
  return Array.from({ length: count }, (_, i) => {
    const s = (station.at(-1) * i) / (count - 1);
    while (j < station.length - 1 && station[j] < s) j++;
    const f = (s - station[j - 1]) / Math.max(1e-12, station[j] - station[j - 1]);
    const arc = arcs?.[j - 1];
    if (arc) {
      const p = advance({ x: ps[j - 1].x, y: ps[j - 1].y, angle: arc.heading }, f * arc.length, arc.k);
      return { x: p.x, y: p.y };
    }
    return {
      x: ps[j - 1].x + f * (ps[j].x - ps[j - 1].x),
      y: ps[j - 1].y + f * (ps[j].y - ps[j - 1].y),
    };
  });
}

// Only measured, coherent circular runs receive curved interpolation.
// This keeps support on the intended arc instead of demanding its chords.
function observationArcs(ps, noise, minimumRadius) {
  const arcs = Array(ps.length - 1).fill(null);
  if (ps.length < 4) return arcs;
  for (let i = 0; i < arcs.length; i++) {
    let fit = null;
    // At the tangent/arc boundary the evidence may all lie on one side of
    // this edge. Check every four-node window containing it, rather than
    // letting one adjacent tangent turn an exact circle back into a chord.
    for (let from = Math.max(0, i - 2); from <= Math.min(i, ps.length - 4); from++) {
      const points = ps.slice(from, from + 4), ks = [];
      for (let j = 1; j < 3; j++) {
        const a = points[j - 1], b = points[j], c = points[j + 1];
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        ks.push(2 * cross / (distance(a, b) * distance(b, c) * distance(a, c) || 1e-30));
      }
      if (ks[0] * ks[1] <= 0 || Math.max(...ks.map(Math.abs)) > 3 * Math.min(...ks.map(Math.abs))) continue;
      const candidate = intervalFit(points, [0.5, 0.5, 0.5, 0.5], 0, 3, true);
      const tolerance = Math.max(0.1, noise * 2, Math.min(1, minimumRadius * 0.0002));
      if (candidate && candidate.cost <= tolerance * tolerance && (!fit || candidate.cost < fit.cost)) fit = candidate;
    }
    if (!fit) continue;
    const a = ps[i],
      b = ps[i + 1],
      chord = distance(a, b);
    if (chord > 2 * fit.radius) continue;
    const phi = Math.sign(fit.k) * 2 * Math.asin(chord / (2 * fit.radius));
    arcs[i] = { k: fit.k, length: phi / fit.k, heading: Math.atan2(b.y - a.y, b.x - a.x) - phi / 2 };
  }
  return arcs;
}

function pointSegment(p, a, b) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return { x: a.x + dx * t, y: a.y + dy * t, t };
}

function simplify(ps, tolerance) {
  const keep = new Set([0, ps.length - 1]),
    stack = [[0, ps.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let largest = tolerance,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distance(ps[i], pointSegment(ps[i], ps[a], ps[b]));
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

// Collapse exactly redundant vertices before deciding whether this is a sparse
// sketch or a hand gesture. Adding collinear nodes must not change its meaning.
export function prepareRailwaySketch(raw, options) {
  const ps = [];
  for (const p of raw) {
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) throw Error('草图中有无效节点');
    if (ps.length && distance(p, ps.at(-1)) < 1e-7) continue;
    while (ps.length >= 2) {
      const a = ps.at(-2),
        b = ps.at(-1),
        v = pointSegment(b, a, p);
      if (v.t <= 0 || v.t >= 1 || distance(v, b) > 1e-7) break;
      ps.pop();
    }
    ps.push(point(p));
  }
  if (ps.length < 2 || lengthOf(ps) < 0.1) throw Error('请选择有足够长度的草图线');
  if (distance(ps[0], ps.at(-1)) < 0.01) throw Error('请在闭合线路上断开一个位置后再调整线形');
  const reversed = ps[0].x > ps.at(-1).x || (ps[0].x === ps.at(-1).x && ps[0].y > ps.at(-1).y);
  if (reversed) ps.reverse();
  let observations = ps,
    noiseScale = 0;
  const steps = ps
    .slice(1)
    .map((p, i) => distance(p, ps[i]))
    .sort((a, b) => a - b);
  const turns = ps
    .slice(1, -1)
    .map((p, i) =>
      wrapAngle(Math.atan2(ps[i + 2].y - p.y, ps[i + 2].x - p.x) - Math.atan2(p.y - ps[i].y, p.x - ps[i].x)),
    );
  const alternating = turns.slice(1).filter((t, i) => t * turns[i] < 0).length / Math.max(1, turns.length - 1);
  if (ps.length >= 12) {
    const probe = ps.length <= 256 ? ps : uniform(ps, 256),
      fit = intervalFit(
        probe,
        probe.map(() => 1 / Math.sqrt(probe.length)),
        0,
        probe.length - 1,
        true,
      );
    if (fit) {
      const residuals = probe.map((p) => distance(p, fit.center) - fit.radius),
        switches = residuals.slice(1).filter((v, i) => v * residuals[i] < 0).length / Math.max(1, residuals.length - 1),
        absolute = residuals.map(Math.abs).sort((a, b) => a - b),
        sigma = absolute[Math.floor(absolute.length / 2)] * 1.4826;
      if (switches > 0.45 && sigma < options.minimumRadius * 0.05) noiseScale = Math.max(noiseScale, sigma);
    }
  }
  if (steps[Math.floor(steps.length / 2)] < options.minimumRadius * 0.2 && alternating > 0.4) {
    const even = uniform(ps, Math.min(4000, ps.length));
    const tremor = even
      .slice(3)
      .map((p, i) =>
        Math.hypot(
          p.x - 3 * even[i + 2].x + 3 * even[i + 1].x - even[i].x,
          p.y - 3 * even[i + 2].y + 3 * even[i + 1].y - even[i].y,
        ),
      )
      .sort((a, b) => a - b);
    noiseScale = Math.max(noiseScale, (tremor[Math.floor(tremor.length / 2)] || 0) / 3.5);
  }
  if (ps.length > 28 || (options.groupObservations && ps.length > 4)) {
    const reduced = simplify(ps, Math.max(0.5, Math.min(1, options.minimumRadius * 0.001)));
    const handGesture = steps[Math.floor(steps.length / 2)] < options.minimumRadius * 0.2 && noiseScale > 0.4;
    observations = uniform(
      reduced,
      Math.min(
        options.groupObservations ? 96 : 180,
        Math.max(36, reduced.length, Math.ceil(lengthOf(reduced) / Math.max(6, options.minimumRadius * 0.1))),
      ),
      handGesture ? null : observationArcs(reduced, noiseScale, options.minimumRadius),
    );
    const step = lengthOf(observations) / (observations.length - 1);
    const sigma = clamp(Math.max(1, options.minimumRadius * 0.006, noiseScale * 2) / step, 0.15, 2.5);
    const radius = Math.ceil(3 * sigma);
    // Reflect by linear extrapolation at the ends, preserving endpoint position
    // and removing tremor without adding fictitious end turns.
    for (let pass = 0; handGesture && pass < 2; pass++) {
      const source = observations;
      const get = (j) =>
        j < 0
          ? {
              x: 2 * source[0].x - source[-j].x,
              y: 2 * source[0].y - source[-j].y,
            }
          : j >= source.length
            ? {
                x: 2 * source.at(-1).x - source[2 * source.length - 2 - j].x,
                y: 2 * source.at(-1).y - source[2 * source.length - 2 - j].y,
              }
            : source[j];
      observations = source.map((p, i) => {
        if (!i || i === source.length - 1) return point(p);
        let x = 0,
          y = 0,
          sum = 0;
        for (let d = -radius; d <= radius; d++) {
          const w = Math.exp(-0.5 * (d / sigma) ** 2),
            q = get(i + d);
          x += w * q.x;
          y += w * q.y;
          sum += w;
        }
        return { x: x / sum, y: y / sum };
      });
    }
  }
  const weights = observations.map(
    (p, i) =>
      ((i ? distance(p, observations[i - 1]) : 0) + (observations[i + 1] ? distance(p, observations[i + 1]) : 0)) / 2,
  );
  const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
  const sum = weights.reduce((a, b) => a + Math.min(b, mean * 2), 0);
  const normalized = weights.map((w) => Math.sqrt(Math.min(w, mean * 2) / sum));
  // An isolated sharp corner is a tangent-intersection hint. Broad, coherent
  // turns retain their point evidence, so sparsely drawn arcs still fit arcs.
  for (let i = 1; i < observations.length - 1; i++) {
    const a = observations[i - 1],
      b = observations[i],
      c = observations[i + 1];
    const turn = Math.abs(wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)));
    normalized[i] *= clamp(1 - Math.max(0, turn - 0.4) * 0.7, 0.18, 1);
  }
  return {
    observations,
    weights: normalized,
    reversed,
    length: lengthOf(observations),
    noiseScale,
  };
}

let matchingWorkspace = { links: new Uint16Array(0), a: new Float64Array(0), b: new Float64Array(0) };
function nearestErrors(ps, weights, alignment, fittingError, ordered = false) {
  const path = sampleAlignment(alignment, fittingError, 3000),
    errors = [];
  let first = 0;
  if (ordered && ps.length > 6 && path.length > 2) {
    const m = path.length - 1,
      n = ps.length,
      size = m * n;
    if (matchingWorkspace.links.length < size) matchingWorkspace.links = new Uint16Array(size);
    if (matchingWorkspace.a.length < m) {
      matchingWorkspace.a = new Float64Array(m);
      matchingWorkspace.b = new Float64Array(m);
    }
    const links = matchingWorkspace.links;
    let previous = matchingWorkspace.a,
      current = matchingWorkspace.b;
    previous.fill(0, 0, m);
    for (let i = 0; i < n; i++) {
      let best = Infinity,
        index = 0;
      for (let j = 0; j < m; j++) {
        if (previous[j] < best) {
          best = previous[j];
          index = j;
        }
        const p = pointSegment(ps[i], path[j], path[j + 1]);
        current[j] = best + ((p.x - ps[i].x) ** 2 + (p.y - ps[i].y) ** 2) * weights[i] ** 2;
        links[i * m + j] = index;
      }
      [previous, current] = [current, previous];
    }
    let at = 0;
    for (let j = 1; j < m; j++) if (previous[j] < previous[at]) at = j;
    const matches = new Uint16Array(n);
    for (let i = n - 1; i >= 0; i--) {
      matches[i] = at;
      at = links[i * m + at];
    }
    for (let i = 0; i < n; i++) {
      const j = matches[i],
        p = pointSegment(ps[i], path[j], path[j + 1]);
      errors.push((p.x - ps[i].x) * weights[i], (p.y - ps[i].y) * weights[i]);
    }
    return errors;
  }
  for (let i = 0; i < ps.length; i++) {
    let best = Infinity,
      match = path[0],
      index = first;
    for (let j = first; j < path.length - 1; j++) {
      const p = pointSegment(ps[i], path[j], path[j + 1]),
        d = (p.x - ps[i].x) ** 2 + (p.y - ps[i].y) ** 2;
      if (d < best) {
        best = d;
        match = p;
        index = j;
      }
    }
    first = index;
    errors.push((match.x - ps[i].x) * weights[i], (match.y - ps[i].y) * weights[i]);
  }
  return errors;
}

function solveLinear(matrix, rhs) {
  const a = matrix.map((row, i) => [...row, rhs[i]]),
    n = rhs.length;
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    if (Math.abs(a[pivot][c]) < 1e-15) return null;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    const f = a[c][c];
    for (let j = c; j <= n; j++) a[c][j] /= f;
    for (let r = 0; r < n; r++)
      if (r !== c) {
        const factor = a[r][c];
        for (let j = c; j <= n; j++) a[r][j] -= factor * a[c][j];
      }
  }
  return a.map((row) => row[n]);
}

const squareSum = (es) => es.reduce((a, b) => a + b * b, 0);
function optimize(seed, evaluate, iterations = 18) {
  let values = seed.slice(),
    current = evaluate(values),
    damping = 0.001;
  if (!current) return null;
  for (let iteration = 0; iteration < iterations; iteration++) {
    activeFitGuard?.();
    const columns = values.map((v, i) => {
      const step = 0.0001 * Math.max(0.01, Math.abs(v));
      let trial = values.slice();
      trial[i] += step;
      let next = evaluate(trial),
        used = step;
      if (!next) {
        trial = values.slice();
        trial[i] -= step;
        next = evaluate(trial);
        used = -step;
      }
      return next ? next.errors.map((e, j) => (e - current.errors[j]) / used) : current.errors.map(() => 0);
    });
    const normal = columns.map((a, i) =>
      columns.map(
        (b, j) =>
          a.reduce((sum, v, r) => sum + v * b[r], 0) + (i === j ? damping * (1 + a.reduce((s, v) => s + v * v, 0)) : 0),
      ),
    );
    const delta = solveLinear(
      normal,
      columns.map((a) => -a.reduce((s, v, r) => s + v * current.errors[r], 0)),
    );
    if (!delta) break;
    let accepted = false;
    for (const factor of [1, 0.5, 0.2]) {
      const trial = values.map((v, i) => clamp(v + factor * delta[i], 0, 4));
      const next = evaluate(trial);
      if (next && next.cost < current.cost - 1e-8) {
        values = trial;
        current = next;
        damping = Math.max(1e-7, damping * 0.4);
        accepted = true;
        break;
      }
    }
    if (!accepted) damping *= 10;
    if (damping > 1e7 || (accepted && Math.max(...delta.map(Math.abs)) < 1e-5)) break;
  }
  return { ...current, values: values.slice() };
}

function profileAlignment(states, start, end, rate, sourceLength) {
  const chord = distance(start, end),
    endAngle = Math.atan2(end.y - start.y, end.x - start.x);
  const at = (t) => {
    let pose = { x: 0, y: 0, angle: 0 },
      total = 0;
    for (let i = 0; i < states.length; i++) {
      const s = states[i];
      if (i) {
        const l = transitionLength(s.k - states[i - 1].k, rate);
        pose = advance(pose, l, states[i - 1].k, s.k);
        total += l;
      }
      const l = s.floor + t * s.free;
      pose = advance(pose, l, s.k);
      total += l;
    }
    return { pose, f: Math.hypot(pose.x, pose.y) - chord, total };
  };
  let near = 1,
    local = at(near);
  for (let i = 0; i < 12 && Math.abs(local.f) > 1e-6; i++) {
    const next = at(near + 1e-5),
      gradient = (next.f - local.f) / 1e-5;
    if (Math.abs(gradient) < 1e-8) break;
    const step = clamp(local.f / gradient, -0.3, 0.3),
      trial = near - step;
    if (trial < 0 || trial > 8) break;
    near = trial;
    local = at(near);
  }
  if (Math.abs(local.f) < 1e-6 && local.total <= sourceLength * 2.5) {
    const heading = endAngle - Math.atan2(local.pose.y, local.pose.x);
    return buildAlignment(
      start,
      heading,
      states.map((s) => ({ k: s.k, length: s.floor + near * s.free })),
      rate,
    );
  }
  let low = 0,
    a = at(0),
    high = 1,
    b = at(1);
  if (a.f > 1e-6) return null;
  while (b.f < 0 && high < 32 && b.total < sourceLength * 3) {
    high *= 2;
    b = at(high);
  }
  if (b.f < 0 || !Number.isFinite(b.f)) return null;
  let t = high,
    result = b;
  for (let i = 0; i < 22; i++) {
    t = clamp(low + ((high - low) * -a.f) / (b.f - a.f || 1), low + (high - low) * 0.03, high - (high - low) * 0.03);
    result = at(t);
    if (Math.abs(result.f) < 1e-6) break;
    if (result.f > 0) {
      high = t;
      b = result;
    } else {
      low = t;
      a = result;
    }
  }
  if (Math.abs(result.f) > 1e-4 || result.total > sourceLength * 2.5) return null;
  const heading = endAngle - Math.atan2(result.pose.y, result.pose.x);
  return buildAlignment(
    start,
    heading,
    states.map((s) => ({ k: s.k, length: s.floor + t * s.free })),
    rate,
  );
}

function seedsFromSkeleton(ps, options, sourceLength, tight = false, collapse = false) {
  let turns = [];
  for (let i = 1; i < ps.length - 1; i++) {
    const before = distance(ps[i - 1], ps[i]),
      after = distance(ps[i], ps[i + 1]);
    const angle = wrapAngle(
      Math.atan2(ps[i + 1].y - ps[i].y, ps[i + 1].x - ps[i].x) -
        Math.atan2(ps[i].y - ps[i - 1].y, ps[i].x - ps[i - 1].x),
    );
    if (Math.abs(angle) < 0.015) continue;
    const radius = tight
      ? options.minimumRadius
      : Math.max(options.minimumRadius, Math.min(before, after) / Math.max(0.01, 2 * Math.sin(Math.abs(angle) / 2)));
    const k = Math.sign(angle) / radius,
      spiral = transitionLength(k, options);
    turns.push({
      angle,
      k,
      arc: Math.max(0.1, radius * Math.abs(angle) - spiral),
      tangent: radius * Math.tan(Math.abs(angle) / 2) + spiral / 2,
      firstVertex: i,
      vertex: i,
    });
  }
  if (!turns.length || turns.length > 40) return null;
  if (collapse) {
    const grouped = [];
    for (const turn of turns) {
      const last = grouped.at(-1);
      if (!last || last.k * turn.k <= 0) {
        grouped.push({ ...turn });
        continue;
      }
      const angle = last.angle + turn.angle;
      const radius = (Math.abs(last.angle / last.k) + Math.abs(turn.angle / turn.k)) / Math.abs(angle);
      const k = Math.sign(angle) / Math.max(options.minimumRadius, radius),
        spiral = transitionLength(k, options);
      Object.assign(last, {
        angle,
        k,
        arc: Math.max(0.1, Math.abs(angle / k) - spiral),
        tangent: Math.abs(Math.tan(angle / 2) / k) + spiral / 2,
        vertex: turn.vertex,
      });
    }
    if (grouped.length === turns.length) return null;
    turns = grouped;
  }
  const states = [],
    seed = [];
  const append = (k, length, interior = false) => {
    states.push({
      sign: Math.sign(k),
      floor: interior && !k ? options.minimumTangent : 0,
    });
    if (k) seed.push(Math.abs(k) * options.minimumRadius);
    seed.push(Math.max(0.001, length / sourceLength));
  };
  append(0, Math.max(1, lengthOf(ps.slice(0, turns[0].firstVertex + 1)) - turns[0].tangent));
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    append(turn.k, turn.arc);
    if (turns[i + 1]) {
      const span = lengthOf(ps.slice(turn.vertex, turns[i + 1].firstVertex + 1));
      append(0, Math.max(1, span - turn.tangent - turns[i + 1].tangent - options.minimumTangent), true);
    }
  }
  append(0, Math.max(1, lengthOf(ps.slice(turns.at(-1).vertex)) - turns.at(-1).tangent));
  return { states, seed, curves: turns.length };
}

export function fitRailway(raw, value = {}) {
  const { overview, ...options } = railwayOptions({ ...value, overview: 0.35 });
  if (options.radiusStep) {
    const seed = fitRailway(raw, { ...value, radiusStep: null });
    return fitSteppedRailway(raw, seed, options, value.constraints || {});
  }
  if (raw.length < 2 || raw.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)))
    throw Error('请选择包含有效节点的路径');
  // Very long traces are dominated by the combinatorial partition search.
  // Start with the bounded geometric route planner; this avoids spending the
  // entire budget in a local optimum before a usable whole-route result is
  // available. Stored/attached alignments and constrained ends still use the
  // full solver because those contacts carry stronger requirements.
  const matureBends = raw.length > 220
    ? railwayBendEvidence(raw, { ...options, minimumRadius: Math.max(5, options.minimumRadius * 0.25) }).length
    : 0;
  const longRoutePlan = raw.length > 220 && (options.minimumRadius < 200 || matureBends >= 3);
  if (longRoutePlan && !value.existingAlignment && !value.constraints?.start && !value.constraints?.end) {
    try {
      // Reduce dense OSM traces before the bounded planner. Feeding every
      // survey vertex makes the planner chase microscopic noise and can push
      // a hairpin into an outward local optimum. Preserve endpoints and use a
      // metre-scale tolerance tied to the design radius.
      const fineTolerance = Math.max(0.35, Math.min(2, options.minimumRadius * 0.004));
      const coarseTolerance = Math.max(1, Math.min(3, options.minimumRadius * 0.01));
      const routeCandidates = [];
      for (const routePlanTolerance of [...new Set([fineTolerance, coarseTolerance])]) {
        const plannedSource = simplifyRailwayPoints(raw, routePlanTolerance);
        for (const overview of [0.08, 0.35, 0.72]) {
          const planned = railwayRoutePlan(plannedSource, {
            ...options,
            overview,
            routePlanTolerance,
          }, value.constraints || {});
          validateAlignment(planned, planned.options || options);
          const quality = railwayCandidateQuality(raw, planned, { ...options, overview }, 0);
          routeCandidates.push({ planned, quality });
        }
      }
      // The long-route gate already uses a quarter-radius bend detector to
      // distinguish mature turns from survey noise. Use the same evidence
      // here; the full minimum-radius detector treats small OSM vertex jitter
      // as mandatory bends and can reject a materially better route plan.
      const bendEvidence = railwayBendEvidence(raw, {
        ...options,
        minimumRadius: Math.max(5, options.minimumRadius * 0.25),
      });
      const eligible = routeCandidates.filter(({ planned }) => preservesRailwayBends(planned, bendEvidence));
      const bestOverall = routeCandidates.slice().sort((a, b) => a.quality.score - b.quality.score)[0];
      const bestPreserved = eligible.slice().sort((a, b) => a.quality.score - b.quality.score)[0];
      // Bend evidence is a guard against flattening an explicit turn, not a
      // license to keep a visibly worse local optimum. If the preserved
      // candidate is materially worse, use the lower-error route and expose
      // its measured quality in the selection metadata.
      const pool = bestPreserved && bestPreserved.quality.score <= bestOverall.quality.score * 1.15
        ? eligible
        : routeCandidates;
      pool.sort((a, b) => a.quality.score - b.quality.score || a.quality.pieces - b.quality.pieces);
      const { planned, quality } = pool[0];
      return {
        ...planned,
        options: { ...options, overview: 0.35 },
        selection: {
          method: 'automatic', ...quality, candidates: routeCandidates.length, boundedPlan: true,
          candidates: routeCandidates.map((candidate) => ({ ...candidate.quality, selected: candidate.planned === planned })),
        },
      };
    } catch {
      // Fall through to the analytical candidate search for unusual traces.
    }
  }
  const result = fitAutomaticRailway(raw, { ...value, ...options, _automatic: true }, fitRailwayCandidate, prepareRailwaySketch);
  if (!result.reused && !result.closed && result.curves <= 12 && !value.constraints?.start && !value.constraints?.end) {
    const sketch = prepareRailwaySketch(raw, { ...result.options, groupObservations: false });
    const refined = refineJoined(result, sketch, railwayBendEvidence(raw, result.options, sketch.noiseScale));
    if (refined) {
      const quality = railwayCandidateQuality(raw, refined, options, sketch.noiseScale);
      const original = railwayCandidateQuality(raw, result, options, sketch.noiseScale);
      if (quality.score < original.score) return { ...refined, selection: { ...result.selection, ...quality, jointlyRefined: true } };
    }
  }
  return result;
}

// Use the unconstrained model only to identify the route's line/arc topology.
// Refit lengths and transitions with discrete radii fixed during evaluation;
// rounding curvature after fitting would move endpoints and break joins.
function fitSteppedRailway(raw, seed, options, constraints) {
  if (seed.closed) return fitClosedRailway(raw, { ...seed.options, ...options });
  const states = alignmentStates([seed]);
  if (!states.some(state => state.k)) return { ...seed, options };
  const step = options.radiusStep, settings = { ...seed.options, ...options };
  const radii = states.map(state => state.k ? steppedRadius(1 / Math.abs(state.k), step, options.minimumRadius) : 0);
  const length = lengthOf(raw), observations = uniform(raw, Math.min(100, Math.max(24, raw.length)));
  const weights = observations.map(() => 1 / Math.sqrt(observations.length));
  const lengths = states.map(state => state.length / length);
  const evaluate = (values, chosen) => {
    const trial = states.map((state, i) => ({
      k: state.k ? Math.sign(state.k) / chosen[i] : 0,
      floor: !state.k && i > 0 && i < states.length - 1 ? options.minimumTangent : 0,
      free: Math.max(0, values[i]) * length,
    }));
    const alignment = profileAlignment(trial, raw[0], raw.at(-1), settings, length);
    if (!alignment) return null;
    const errors = nearestErrors(observations, weights, alignment, Math.max(.05, Math.min(.2, step * .005)));
    for (const [key, actual] of [['start', alignment.pieces[0].heading], ['end', alignment.endHeading]])
      if (constraints[key]?.heading != null) errors.push(wrapAngle(actual - constraints[key].heading) * length * 10);
    return { alignment, errors, cost: squareSum(errors) };
  };
  let best = optimize(lengths, values => evaluate(values, radii), 28);
  if (!best) throw Error('当前半径步长无法拟合此线形，请减小半径步长');
  // Discrete coordinate search considers neighbouring allowed radii, always
  // fitting lengths again before judging the geometry.
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (let i = 0; i < states.length; i++) if (radii[i]) {
      for (const delta of [-step, step]) {
        const trial = radii.slice(); trial[i] += delta;
        if (trial[i] < options.minimumRadius || trial[i] <= 0) continue;
        const result = optimize(best.values, values => evaluate(values, trial), 12);
        if (result && result.cost < best.cost - 1e-6) { best = result; radii[i] = trial[i]; improved = true; }
      }
    }
    if (!improved) break;
  }
  return steppedResult(best.alignment);

  function steppedResult(alignment) {
    validateAlignment(alignment, settings);
    for (const [key, piece, actual] of [['start', alignment.pieces[0], alignment.pieces[0].heading],
      ['end', alignment.pieces.at(-1), alignment.endHeading]]) {
      const contact = constraints[key];
      if (contact?.heading != null && Math.abs(wrapAngle(actual - contact.heading)) > 1e-5)
        throw Error('当前半径步长无法拟合此线形，请减小半径步长');
      const curvature = contact?.endpointCurvature ?? contact?.curvature;
      if (curvature != null && Math.abs((key === 'start' ? piece.k0 : piece.k1) - curvature) > 1e-10)
        throw Error('当前半径步长无法拟合此线形，请减小半径步长');
    }
    const quality = railwayCandidateQuality(raw, alignment, settings);
    return { ...seed, ...alignment, options: settings, points: sampleAlignment(alignment),
      reused: false, curves: alignment.pieces.filter(piece => piece.type === 'arc').length,
      rms: quality.rms, selection: { ...seed.selection, ...quality, radiusStep: step, discreteRefit: true } };
  }
}

function fitRailwayCandidate(raw, value = {}) {
  if (value._fitContext) return fitRailwayCore(raw, value);
  const options = railwayOptions(value);
  if (raw.length < 2 || raw.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)))
    throw Error('请选择包含有效节点的路径');
  const searchKey = raw.length >= 50 && JSON.stringify([
    raw, options, value.constraints, value.existingAlignment?.options,
  ]);
  if (searchKey && exhaustedRouteSearches.has(searchKey)) {
    const result = railwayRouteWithContacts(raw, options, value.constraints);
    result.recovery.reason = 'work-limit';
    return result;
  }
  // A many-bend route needs a choice of whole-route groupings. Avoid solving
  // dozens of independent blocks first just to lose their results at a join.
  if (raw.length >= 180 && !value.existingAlignment && !value.constraints?.start && !value.constraints?.end &&
      distance(raw[0], raw.at(-1)) > 0.01 && (railwayTangentPartitions(raw, options)?.length || 0) > 12) {
    const plan = railwayRoutePlan(raw, options);
    if (plan.sourceError.p95 <= Math.max(30, options.minimumRadius * 0.09) && plan.sourceError.max <= Math.max(55, options.minimumRadius * 0.16))
      return plan;
  }
  const began = performance.now(),
    fits = nativeRailwayStats.fits,
    evaluations = nativeRailwayStats.evaluations,
    previousGuard = activeFitGuard;
  const guard = () => {
    if (
      performance.now() - began > (raw.length < 50 ? 8000 : 4000) ||
      nativeRailwayStats.fits - fits > 160 ||
      nativeRailwayStats.evaluations - evaluations > 45000
    ) {
      const error = Error('bounded railway search');
      error.railwayBudget = true;
      throw error;
    }
  };
  activeFitGuard = guard;
  try {
    let result = fitRailwayCore(raw, { ...value, _fitContext: true });
    // Partitioned joins can be numerically excellent while still encoding a
    // nearly straight tail as a huge-radius arc. Re-solve that case as one
    // route at the detail end; a valid straight candidate must win there.
    if (options.overview < 0.25 && shallowArcPenalty(result, options) > 0) {
      try {
        const whole = fitFixedRailway(raw, { ...value, _fitContext: true, _partitioned: true });
        if (shallowArcPenalty(whole, options) === 0) result = whole;
      } catch {}
    }
    return generalizedRailwayAlternative(raw, options, value.constraints, result);
  } catch (error) {
    // A relaxed-radius retry is still part of this bounded solve. Clearing
    // the guard here let difficult attached routes spend minutes retrying.
    activeFitGuard = guard;
    if (searchKey && error.railwayBudget) {
      exhaustedRouteSearches.add(searchKey);
      if (exhaustedRouteSearches.size > 20) exhaustedRouteSearches.delete(exhaustedRouteSearches.values().next().value);
    }
    // The requested minimum radius is a warning threshold, not a reason to
    // abandon fitting.  A hand drawn route may contain a tighter bend; retry
    // the same overview-driven solve with a bounded soft radius, then expose
    // the requested value so the UI can show the warning.
    try {
      const softFactor = 0.25,
        softRadius = Math.max(5, options.minimumRadius * softFactor),
        relaxed = fitRailwayCore(raw, { ...value, minimumRadius: softRadius, _fitContext: true });
      relaxed.options = { ...relaxed.options, minimumRadius: options.minimumRadius, radiusWarning: true };
      return relaxed;
    } catch {}
    const result = railwayRouteWithContacts(raw, options, value.constraints);
    result.recovery.reason = error.railwayBudget ? 'work-limit' : 'non-convergent';
    return result;
  } finally {
    activeFitGuard = previousGuard;
  }
}

function generalizedRailwayAlternative(raw, options, constraints = {}, result) {
  if (options.overview < 0.65 || raw.length < 50 || result.reused || result.closed || result.curves < 3 ||
      result.contactChanges?.length || Object.values(constraints).some((c) => c?.inherited || c?.radius)) return result;
  const plan = railwayRoutePlan(raw, options, constraints);
  const modelSize = (alignment) => alignment.pieces.filter((piece) => piece.type !== 'spiral').length;
  if (modelSize(plan) >= modelSize(result) - 1) return result;
  for (const [name, contact] of Object.entries(constraints)) {
    if (!contact) continue;
    const first = name === 'start';
    const heading = first ? plan.pieces[0].heading : plan.endHeading;
    if (Math.abs(wrapAngle(heading - contact.heading)) > 1e-4) return result;
    if (contact.endpointCurvature === 0 && Math.abs(first ? plan.pieces[0].k0 : plan.pieces.at(-1).k1) > 1e-10) return result;
  }
  const errors = routePointErrors(raw, result.points);
  const maximum = errors.reduce((max, error) => Math.max(max, error), 0);
  const rms = Math.sqrt(squareSum(errors) / errors.length);
  const preference = Math.min(1, (options.overview - 0.45) * 2.5);
  if (plan.sourceError.max > maximum + Math.max(2, options.minimumRadius * 0.2) * preference ||
      plan.rms > rms + Math.max(1, options.minimumRadius * 0.06) * preference) return result;
  const bends = railwayBendEvidence(raw, options);
  return preservesRailwayBends(plan, bends) && !selfIntersects(plan.points) ? plan : result;
}

function fitRailwayCore(raw, value = {}) {
  activeFitGuard?.();
  value.onStage?.('start', raw.length);
  if (!value._denoised && raw.length > 120) {
    const opts = railwayOptions(value),
      steps = raw
        .slice(1)
        .map((p, i) => distance(p, raw[i]))
        .sort((a, b) => a - b),
      spacing = steps[Math.floor(steps.length / 2)];
    if (spacing > 0 && spacing < Math.min(5, Math.max(3, opts.minimumRadius * 0.12))) {
      const departures = raw
        .slice(1, -1)
        .map((p, i) => distance(p, pointSegment(p, raw[i], raw[i + 2])))
        .sort((a, b) => a - b);
      if (departures[Math.floor(departures.length * 0.7)] < 0.4) {
        const observationNoise = Math.max(value._observationNoise || 0, 0.12, departures[Math.floor(departures.length * 0.7)] * 1.5);
        // At a tight curve, these samples may already be sparse relative to
        // its design radius. Keep their geometry and carry only the measured
        // uncertainty; smoothing that case changes the interpretation.
        if (spacing >= opts.minimumRadius * 0.12)
          return fitRailwayCandidate(raw, { ...value, _denoised: true, _observationNoise: observationNoise });
        const length = lengthOf(raw),
          count = Math.min(
            12000,
            Math.max(3, Math.ceil(length / Math.max(0.5, Math.min(2, opts.minimumRadius * 0.03)))),
          ),
          samples = uniform(raw, count),
          step = length / (count - 1),
          sigma = Math.max(0.7, Math.min(1.5, opts.minimumRadius * 0.01)),
          radius = Math.ceil((sigma * 3) / step);
        const filtered = samples.map((p, i) => {
          if (!i || i === count - 1) return p;
          let x = 0,
            y = 0,
            sum = 0;
          for (let j = Math.max(0, i - radius); j <= Math.min(count - 1, i + radius); j++) {
            const w = Math.exp(-0.5 * (((j - i) * step) / sigma) ** 2);
            x += samples[j].x * w;
            y += samples[j].y * w;
            sum += w;
          }
          return { x: x / sum, y: y / sum };
        });
        return fitRailwayCandidate(simplifyRailwayPoints(filtered, 0.12), {
          ...value,
          _denoised: true,
          _observationNoise: observationNoise,
        });
      }
    }
  }
  const inheritedCircle = fitPinnedCircle(raw, value);
  if (inheritedCircle) return inheritedCircle;
  const stored = value.existingAlignment;
  const requested = railwayOptions(value);
  const sameOptions = Object.entries(requested).every(([key, number]) => stored?.options?.[key] == null || stored.options[key] === number);
  // Reuse exact input geometry. If this route came from a rough sketch,
  // changing the overview must reconsider that retained sketch instead.
  const sketchAlreadyAligned = stored?.result?.length === raw.length &&
    raw.every((p, i) => stored.result[i] && distance(p, stored.result[i]) < 1e-6);
  if (stored?.pieces?.length && (sameOptions || sketchAlreadyAligned)) {
    try {
      const options = requested,
        pieces = structuredClone(stored.pieces),
        last = pieces.at(-1),
        end = alignmentPoint(last, last.length),
        alignment = { version: 1, pieces, length: stored.length, end: { x: end.x, y: end.y }, endHeading: end.angle };
      validateAlignment(alignment, options);
      const closed = distance(pieces[0], end) < 0.01;
      if (!closed)
        for (const name of ['start', 'end'])
          if (
            value.constraints?.[name] &&
            Math.abs(wrapAngle((name === 'start' ? pieces[0].heading : end.angle) - value.constraints[name].heading)) >
              1e-5
          )
            throw Error('接入切线已改变');
      return {
        ...alignment,
        options,
        points: sampleAlignment(alignment),
        closed,
        reused: true,
        curves: pieces.filter((p) => p.type === 'arc').length,
        straightLength: pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
        rms: 0,
        score: 0,
        candidates: 1,
      };
    } catch {}
  }
  if (!value._partitioned && distance(raw[0], raw.at(-1)) > 0.01) {
    const opts = railwayOptions(value),
      sketch = prepareRailwaySketch(raw, opts);
    sketch.noiseScale = Math.max(sketch.noiseScale, value._observationNoise || 0);
    const blocks =
      sketch.noiseScale > Math.max(0.6, opts.minimumRadius * 0.005)
        ? null
        : railwayTangentPartitions(raw, { ...opts, partitionTolerance: value._partitionTolerance });
    if (blocks) {
      activeFitGuard?.();
      value.onStage?.('partitions', blocks.length);
      try {
        const results = [];
        let index = 0,
          retries = 0;
        while (index < blocks.length) {
          const b = blocks[index];
          try {
            results[index] = fitRailwayCandidate(b.points, {
              ...value,
              _partitioned: true,
              constraints: {
                start: index === 0 ? value.constraints?.start : b.start,
                end: index === blocks.length - 1 ? value.constraints?.end : b.end,
              },
            });
            index++;
          } catch (error) {
            if (error.railwayBudget) throw error;
            value.onPartitionBlockError?.({
              index,
              points: b.points,
              start: index === 0 ? value.constraints?.start : b.start,
              end: index === blocks.length - 1 ? value.constraints?.end : b.end,
              error: error.message,
            });
            if (blocks.length === 1 || retries++ >= 8) throw error;
            const from =
              index === 0
                ? 0
                : index === blocks.length - 1
                  ? index - 1
                  : blocks[index - 1].points.length < blocks[index + 1].points.length
                    ? index - 1
                    : index;
            const a = blocks[from],
              nextBlock = blocks[from + 1];
            blocks.splice(from, 2, {
              points: [...a.points.slice(0, -1), ...nextBlock.points],
              start: a.start,
              end: nextBlock.end,
            });
            results.length = from;
            index = from;
          }
        }
        const joined = joinAlignmentParts(
          results,
          raw[0],
          raw.at(-1),
          railwayOptions(value),
          value.minimumTangent ?? railwayOptions(value).minimumTangent,
        );
        if (!joined) throw Error('分区接合未收敛');
        for (const name of ['start', 'end'])
          if (value.constraints?.[name]) {
            const actual = name === 'start' ? joined.pieces[0].heading : joined.endHeading,
              target = value.constraints[name];
            if (Math.abs(wrapAngle(actual - target.heading)) > 1e-4) throw Error('接合后的端点切线需要重新拟合');
          }
        const options = railwayOptions(value);
        for (const name of ['start', 'end'])
          if (value.constraints?.[name]?.inherited)
            options[name === 'start' ? 'pinnedStartCurvature' : 'pinnedEndCurvature'] =
              value.constraints[name].curvature;
        const wholeBends = railwayBendEvidence(raw, opts, sketch.noiseScale);
        const pieces = joined.pieces,
          last = results.at(-1),
          r = {
            ...last,
            ...joined,
            options,
            curves: pieces.filter((p) => p.type === 'arc').length,
            candidates: results.reduce((s, r) => s + r.candidates, 0),
            partitions: results.length,
            ...(value.debug
              ? { partitionFits: blocks.map((b, i) => ({ source: b.points, alignment: results[i] })) }
              : {}),
            straightLength: pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
            rms: Math.sqrt(
              results.reduce((s, r) => s + r.rms ** 2 * r.length, 0) / results.reduce((s, r) => s + r.length, 0),
            ),
            contactChanges: results.flatMap((r, i) =>
              (r.contactChanges || []).filter(
                (c) => (i === 0 && c.name === 'start') || (i === results.length - 1 && c.name === 'end'),
              ),
            ),
          };
        r.points = sampleAlignment(r);
        validateAlignment(r, r.options);
        if (!value.constraints?.start && !value.constraints?.end && r.curves <= 64) {
          const refined = refineJoined(r, sketch, wholeBends);
          if (refined && shallowArcPenalty(refined, opts) === 0 && preservesRailwayBends(refined, wholeBends, sketch.noiseScale)) return refined;
        }
        if (!preservesRailwayBends(r, wholeBends, sketch.noiseScale))
          throw Error('局部分组未保留明确弯道，改用整段拟合');
        const observations = sketch.reversed ? sketch.observations.slice().reverse() : sketch.observations,
          weights = sketch.reversed ? sketch.weights.slice().reverse() : sketch.weights;
        const globalRms = Math.sqrt(squareSum(nearestErrors(observations, weights, r, 0.15, true)));
        if (globalRms > Math.max(r.rms * 2, 1.5, sketch.noiseScale * 3)) throw Error('接合偏移过大，重新比较分段方案');
        r.rms = globalRms;
        if (shallowArcPenalty(r, opts) === 0) return r;
      } catch (error) {
        if (error.railwayBudget) throw error;
        value.onPartitionError?.(error);
        // Independent local optima do not necessarily join into the best
        // whole route. Revisit a few neighbouring model orders before giving
        // a high-dimensional whole-route solver the same trapped seed.
        if (!value._partitionRetry) {
    const alternatives = [0, 0.35, 0.7, 1, 1.5].filter((v) => Math.abs(v - opts.overview) > 0.15),
            valid = [];
          for (const overview of alternatives) {
            try {
              const r = fitRailwayCandidate(raw, { ...value, overview, _partitionRetry: true });
              valid.push(r);
              if (r.rms < 0.5) break;
            } catch (error) {
              if (error.railwayBudget) throw error;
            }
          }
          if (valid.length) {
            valid.sort((a, b) => a.rms - b.rms || a.pieces.length - b.pieces.length);
            const best = valid[0];
            return { ...best, options: { ...best.options, overview: opts.overview }, revisitedModels: true };
          }
        }
      }
    }
  }
  try {
    return fitFixedRailway(raw, value);
  } catch (error) {
    if (error.railwayBudget) throw error;
    const pinned = fitPinnedCircle(raw, value);
    if (pinned) return pinned;
    const movable = ['start', 'end'].filter((n) => value.constraints?.[n]?.host && !value.constraints[n].radius);
    if (!movable.length) throw error;
    movable.sort((a, b) => Number(value.constraints[a].host.isEndpoint) - Number(value.constraints[b].host.isEndpoint));
    for (const ends of [...movable.map((n) => [n]), ...(movable.length > 1 ? [movable] : [])]) {
      try {
        return fitFixedRailway(raw, { ...value, slidingEndpoints: ends });
      } catch (error) {
        if (error.railwayBudget) throw error;
      }
    }
    throw error;
  }
}

// Independent local fits seed one final, bounded joint adjustment. This lets
// adjacent groups share a better tangent rather than freezing a noisy cut.
function refineJoined(result, sketch, bends = []) {
  const cacheKey = JSON.stringify({
    pieces: result.pieces,
    transition: result.options,
    radius: result.options.minimumRadius,
    tangent: result.options.minimumTangent,
    source: sketch.observations,
    weights: sketch.weights,
    bends,
    noise: sketch.noiseScale,
  });
  if (refinementCache.has(cacheKey)) {
    const saved = refinementCache.get(cacheKey);
    return saved ? { ...result, ...structuredClone(saved) } : null;
  }
  const options = result.options,
    states = alignmentStates([result]),
    length = sketch.length,
    seed = [];
  const floors = states.map((s, i) =>
    !s.k && i && i < states.length - 1 && s.length > 1e-8 ? options.minimumTangent : 0,
  );
  const minimumKs = states.map((s) => Math.max(1e-7, Math.min(1 / 40, Math.abs(s.k) * options.minimumRadius * 0.5)));
  for (const [i, s] of states.entries()) {
    if (s.k) seed.push(Math.abs(s.k) * options.minimumRadius);
    seed.push(s.length > 1e-8 ? Math.max(0, s.length - floors[i]) / length : 0);
  }
  const support = addBendObservations(
      sketch.reversed ? sketch.observations.slice().reverse() : sketch.observations,
      sketch.reversed ? sketch.weights.slice().reverse() : sketch.weights,
      bends,
    ),
    observations = support.points,
    weights = support.weights;
  const evaluate = (values) => {
    let index = 0;
    const trial = states.map((s, i) => ({
      sign: Math.sign(s.k),
      k: s.k ? (Math.sign(s.k) * clamp(values[index++], minimumKs[i], 1)) / options.minimumRadius : 0,
      floor: floors[i],
      free: s.k || s.length > 1e-8 ? Math.max(0, values[index++]) * length : (index++, 0),
    }));
    const alignment = profileAlignment(trial, result.pieces[0], result.end, options, length);
    if (!alignment) return null;
    const errors = nearestErrors(observations, weights, alignment, 0.15, true);
    return { alignment, errors, cost: squareSum(errors) };
  };
  const initial = evaluate(seed);
  if (!initial) return null;
  if (initial.cost < Math.max(0.02, sketch.noiseScale * 0.5) ** 2) return null;
  const native = nativeRailwayOptimize({
    states: states.map((s, i) => ({ sign: Math.sign(s.k), floor: floors[i], minimumK: minimumKs[i] })),
    seed,
    options,
    start: result.pieces[0],
    end: result.end,
    sourceLength: length,
    fitScale: Math.max(0.35, sketch.noiseScale, options.minimumRadius * 0.005),
    fittingError: 0.15,
    ps: observations,
    weights,
    bends,
    ordered: true,
    iterations: 40,
    noiseFloor: Math.max(0.08, sketch.noiseScale * 3),
    freezeZero: true,
  });
  const best = native ? evaluate(native.values) : optimize(seed, evaluate, 32);
  if (
    !best ||
    (best.cost >= initial.cost - 1e-5 &&
      !(
        preservesRailwayBends(best.alignment, bends, sketch.noiseScale) &&
        !preservesRailwayBends(initial.alignment, bends, sketch.noiseScale)
      ))
  )
    return null;
  try {
    validateAlignment(best.alignment, options);
    const points = sampleAlignment(best.alignment);
    if (selfIntersects(points)) return null;
    const saved = {
      ...best.alignment,
      points,
      rms: Math.sqrt(best.cost),
      refined: true,
      curves: best.alignment.pieces.filter((p) => p.type === 'arc').length,
      straightLength: best.alignment.pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
    };
    refinementCache.set(cacheKey, saved);
    while (refinementCache.size > 16) refinementCache.delete(refinementCache.keys().next().value);
    return { ...result, ...structuredClone(saved) };
  } catch {
    return null;
  }
}

function fitPinnedCircle(raw, value) {
  const names = ['start', 'end'].filter((n) => value.constraints?.[n]?.inherited && value.constraints[n].curvature);
  if (names.length !== 1 || value.constraints[names[0] === 'start' ? 'end' : 'start']) return null;
  const name = names[0],
    reverse = name === 'end',
    ps = reverse ? raw.slice().reverse() : raw,
    c = value.constraints[name],
    k = c.curvature * (reverse ? -1 : 1),
    heading = c.heading + (reverse ? Math.PI : 0),
    radius = 1 / Math.abs(k);
  const anchor = ps[0],
    center = {
      x: anchor.x - Math.sin(heading) / k,
      y: anchor.y + Math.cos(heading) / k,
    };
  const last = ps.at(-1),
    dr = distance(last, center),
    allowance = Math.max(1, radius * 0.015);
  if (!dr || Math.abs(dr - radius) > allowance || ps.some((p) => Math.abs(distance(p, center) - radius) > allowance))
    return null;
  let phi = wrapAngle(
    Math.atan2(last.y - center.y, last.x - center.x) - Math.atan2(anchor.y - center.y, anchor.x - center.x),
  );
  if (phi * k < 0) phi += Math.sign(k) * Math.PI * 2;
  if (Math.abs(phi) > Math.PI * 1.5 || Math.abs(phi) < 1e-5) return null;
  const options = {
    ...railwayOptions(value),
    [reverse ? 'pinnedEndCurvature' : 'pinnedStartCurvature']: c.curvature,
  };
  let alignment = buildAlignment(anchor, heading, [{ k, length: phi / k }], options);
  if (reverse) {
    const end = alignmentPoint(alignment.pieces[0], alignment.length);
    alignment = buildAlignment(end, end.angle + Math.PI, [{ k: -k, length: alignment.length }], options);
  }
  validateAlignment(alignment, options);
  const points = sampleAlignment(alignment),
    free = reverse ? points[0] : points.at(-1);
  return {
    ...alignment,
    points,
    options,
    curves: 1,
    candidates: 1,
    straightLength: 0,
    score: 0,
    rms: Math.abs(dr - radius),
    freeEndpointChanges: [{ name: reverse ? 'start' : 'end', x: free.x, y: free.y }],
  };
}

function fitFixedRailway(raw, value = {}) {
  const options = railwayOptions(value);
  for (const n of ['start', 'end'])
    if (value.constraints?.[n]?.inherited)
      options[n === 'start' ? 'pinnedStartCurvature' : 'pinnedEndCurvature'] = value.constraints[n].curvature;
  if (raw.length >= 4 && distance(raw[0], raw.at(-1)) < 0.01) return fitClosedRailway(raw, options);
  const sketch = prepareRailwaySketch(raw, { ...options, groupObservations: !!value._partitioned });
  sketch.noiseScale = Math.max(sketch.noiseScale, value._observationNoise || 0);
  const bends = railwayBendEvidence(sketch.reversed ? raw.slice().reverse() : raw, options, sketch.noiseScale);
  const supported = addBendObservations(sketch.observations, sketch.weights, bends),
    ps = supported.points,
    weights = supported.weights,
    sourceLength = sketch.length;
  const start = ps[0],
    end = ps.at(-1),
    chord = distance(start, end);
  const inputConstraints = value.constraints || {};
  const preferences = railwayEndHeadings(sketch.reversed ? raw.slice().reverse() : raw);
  const constraints = sketch.reversed
    ? {
        start: inputConstraints.end && {
          ...inputConstraints.end,
          heading: inputConstraints.end.heading + Math.PI,
          curvature: -inputConstraints.end.curvature,
        },
        end: inputConstraints.start && {
          ...inputConstraints.start,
          heading: inputConstraints.start.heading + Math.PI,
          curvature: -inputConstraints.start.curvature,
        },
      }
    : inputConstraints;
  for (const name of ['start', 'end']) if (constraints[name]) delete preferences[name];
  // Bounded cost in the same units as the positional objective. An awkward
  // endpoint stroke cannot make an otherwise valid route ineligible.
  const headingCost = (alignment) => Math.min(1, railwayHeadingError(alignment, preferences) * 2);
  const sliding = (value.slidingEndpoints || []).map((n) => (sketch.reversed ? (n === 'start' ? 'end' : 'start') : n));
  const hosts = Object.fromEntries(sliding.map((n) => [n, measuredPath(constraints[n].host.points)]));
  const contactState = (values = []) => {
    const points = { start, end },
      changed = [],
      fitted = { ...constraints };
    for (const [i, name] of sliding.entries()) {
      const c = constraints[name],
        host = c.host,
        path = hosts[name];
      const extent = Math.max(sourceLength, options.minimumRadius * 0.8);
      const station = clamp(host.station + (values[i] - 2) * extent, 0, path.length),
        pose = pathPose(path, station);
      let heading = pose.angle + (host.direction < 0 ? Math.PI : 0) + (sketch.reversed ? Math.PI : 0);
      if (host.pieces?.length) {
        const total = host.pieces.reduce((s, p) => s + p.length, 0),
          at = (station / path.length) * total;
        const piece = host.pieces.find((p) => p.station + p.length >= at) || host.pieces.at(-1);
        heading =
          alignmentPoint(piece, at - piece.station).angle +
          (host.direction < 0 ? Math.PI : 0) +
          (sketch.reversed ? Math.PI : 0);
      }
      points[name] = pose;
      fitted[name] = { ...c, heading };
      if (Math.abs(station - host.station) > 1e-5)
        changed.push({
          name: sketch.reversed ? (name === 'start' ? 'end' : 'start') : name,
          id: host.id,
          station,
          x: pose.x,
          y: pose.y,
        });
    }
    return { ...points, constraints: fitted, changes: changed };
  };
  const slidingSeed = sliding.map(() => 2);
  const constrained = !!(constraints.start || constraints.end);
  const hardBoundary = Object.values(constraints).some((c) => c && !c.approximate);
  let tangentWeight = 1000000;
  const optimizeProfile = (seed, evaluate, iterations, nativeInfo = null) => {
    if (nativeInfo && !sliding.length && nativeRailwayAvailable()) {
      tangentWeight = 1000000;
      const fitted = nativeRailwayOptimize({ ...nativeInfo, seed, iterations: Math.min(45, iterations) });
      if (fitted) {
        const result = evaluate(fitted.values);
        if (result) return { ...result, values: fitted.values };
      }
    }
    let fitted = null,
      values = seed;
    for (const weight of constrained ? [10, 300, 1000000] : [1000000]) {
      tangentWeight = weight;
      fitted = optimize(values, evaluate, weight === 1000000 ? iterations : Math.min(30, iterations));
      if (!fitted) break;
      values = fitted.values;
    }
    tangentWeight = 1000000;
    return fitted;
  };
  const boundaryErrors = (alignment) => {
    const target = alignment.fitConstraints || constraints;
    const first = alignment.pieces[0],
      last = alignment.pieces.at(-1),
      errors = [];
    if (target.start) errors.push(wrapAngle(first.heading - target.start.heading));
    if (target.end) errors.push(wrapAngle(alignment.endHeading - target.end.heading));
    if (target.start?.endpointCurvature === 0) errors.push(first.k0 * options.minimumRadius);
    if (target.end?.endpointCurvature === 0) errors.push(last.k1 * options.minimumRadius);
    if (target.start?.radius) errors.push(first.type === 'arc' ? Math.abs(first.k0) * target.start.radius - 1 : 1);
    if (target.end?.radius) errors.push(last.type === 'arc' ? Math.abs(last.k1) * target.end.radius - 1 : 1);
    return errors;
  };
  const acceptsBoundary = (alignment) => {
    const target = alignment.fitConstraints || constraints,
      first = alignment.pieces[0],
      last = alignment.pieces.at(-1);
    for (const [name, piece, heading] of [
      ['start', first, first.heading],
      ['end', last, alignment.endHeading],
    ]) {
      const c = target[name];
      if (!c) continue;
      if (Math.abs(wrapAngle(heading - c.heading)) > (c.approximate ? 0.012 : 1e-4)) return false;
      if (
        c.endpointCurvature === 0 &&
        Math.abs((name === 'start' ? piece.k0 : piece.k1) * options.minimumRadius) > 1e-4
      )
        return false;
      if (c.radius && (piece.type !== 'arc' || Math.abs(Math.abs(piece.k0) * c.radius - 1) > 1e-4)) return false;
    }
    return true;
  };
  // Generalisation changes the fitting loss itself: detail increases the
  // influence of measured deviations, while broad generalisation tolerates
  // more variation. This remains effective even when only one model order is
  // available to the optimizer.
  const fitScale = railwayFitScale(options.overview, options.minimumRadius, sketch.noiseScale);
  if (!sliding.length) {
    const tolerance = Math.max(0.08, sketch.noiseScale * 3),
      makeResult = (alignment) => {
        if (
          (constrained && boundaryErrors(alignment).some((e) => Math.abs(e) > 1e-5)) ||
          !preservesRailwayBends(alignment, bends, sketch.noiseScale)
        )
          return null;
        const errors = nearestErrors(
          ps,
          ps.map(() => 1),
          alignment,
          0.015,
          true,
        );
        if (errors.some((_, i) => i % 2 === 0 && Math.hypot(errors[i], errors[i + 1]) > tolerance)) return null;
        try {
          validateAlignment(alignment, options);
        } catch {
          return null;
        }
        if (sketch.reversed) {
          const pieces = alignment.pieces
            .slice()
            .reverse()
            .map((p) => {
              const end = alignmentPoint(p, p.length);
              return { ...p, x: end.x, y: end.y, heading: end.angle + Math.PI, k0: -p.k1, k1: -p.k0 };
            });
          let station = 0;
          for (const p of pieces) {
            p.station = station;
            station += p.length;
          }
          const end = alignmentPoint(pieces.at(-1), pieces.at(-1).length);
          alignment = { ...alignment, pieces, end: { x: end.x, y: end.y }, endHeading: end.angle };
        }
        return {
          ...alignment,
          points: sampleAlignment(alignment),
          options,
          curves: alignment.pieces[0].type === 'arc' ? 1 : 0,
          straightLength: alignment.pieces[0].type === 'line' ? alignment.length : 0,
          rms: Math.sqrt(squareSum(errors) / Math.max(1, ps.length)),
          score: complexityPrice(options, sketch.noiseScale),
          candidates: 1,
          coherent: true,
        };
      };
    const straight = makeResult(
      buildAlignment(
        start,
        Math.atan2(end.y - start.y, end.x - start.x),
        [{ k: 0, length: chord }],
        options,
      ),
    );
    if (straight) return straight;
    const fit = intervalFit(ps, weights, 0, ps.length - 1, true);
    const rounded =
      ps.length > 5 ||
      ps
        .slice(1, -1)
        .every(
          (p, i) =>
            Math.abs(
              wrapAngle(Math.atan2(ps[i + 2].y - p.y, ps[i + 2].x - p.x) - Math.atan2(p.y - ps[i].y, p.x - ps[i].x)),
            ) < 0.5,
        );
    if (
      rounded &&
      fit &&
      fit.radius >= options.minimumRadius - Math.max(0.1, sketch.noiseScale * 3) &&
      (fit.radius <= options.minimumRadius * 40 || bends.length)
    ) {
      let phi = fit.k * fit.length,
        k = (2 * Math.sin(phi / 2)) / chord;
      if (Math.abs(k) > 1 / options.minimumRadius && chord <= 2 * options.minimumRadius) {
        const angle = 2 * Math.asin(chord / (2 * options.minimumRadius));
        phi = Math.sign(phi) * (Math.abs(phi) > Math.PI ? Math.PI * 2 - angle : angle);
        k = Math.sign(k) / options.minimumRadius;
      }
      if (Math.abs(k) <= (1 + 1e-10) / options.minimumRadius) {
        const circle = makeResult(
          buildAlignment(
            start,
            Math.atan2(end.y - start.y, end.x - start.x) - phi / 2,
            [{ k, length: phi / k }],
            options,
          ),
        );
        if (circle) return circle;
      }
    }
  }
  const fittingError = Math.max(
    0.12,
    Math.min(1, fitScale / 15),
    sourceLength ** 2 / (8 * options.minimumRadius * 400 ** 2),
  );
  const modelKey = JSON.stringify({
    ps,
    weights,
    fitScale,
    bends,
    noiseFloor: Math.max(0.08, sketch.noiseScale * 3),
    orderedMatching: !!value._partitioned,
    preferences,
    reversed: sketch.reversed,
    minimumRadius: options.minimumRadius,
    curvatureRate: options.curvatureRate,
    transitionControl: options.transitionControl,
    maximumTransitionLength: options.maximumTransitionLength,
    minimumTangent: options.minimumTangent,
    overview: options.overview,
    constraints: inputConstraints,
    sliding: value.slidingEndpoints,
  });
  const cached = modelCache.get(modelKey),
    candidates = cached
      ? cached.map((c) => ({
          ...c,
          alignment: structuredClone(c.alignment),
          score: c.baseScore + headingCost(c.alignment) + c.alignment.pieces.length * complexityPrice(options, sketch.noiseScale) + shallowArcPenalty(c.alignment, options),
        }))
      : [];
  if (!cached) {
    activeFitGuard?.();
    value.onStage?.('seeds', ps.length);
    const { seeds: descriptions, arcEdges } = groupedRailwaySeeds(ps, weights, options, sourceLength, fitScale);
    const skeletonLimit = Math.max(8, (descriptions[0]?.curves || 4) * 2 + 2);
    const curvatureSeed =
      raw.length > 28 ? curvatureRailwaySeed(sketch.reversed ? raw.slice().reverse() : raw, options) : null;
    if (curvatureSeed) descriptions.push(curvatureSeed);
    const midpoints = [],
      midWeights = [];
    for (let i = 0; i < ps.length - 1; i++)
      if (!arcEdges[i]) {
        midpoints.push({ x: (ps[i].x + ps[i + 1].x) / 2, y: (ps[i].y + ps[i + 1].y) / 2 });
        midWeights.push(Math.sqrt(distance(ps[i], ps[i + 1]) / sourceLength));
      }
    const evaluate = (alignment, curves, extraErrors = []) => {
      if (!alignment?.pieces.length) return null;
      const primaryErrors = nearestErrors(ps, weights, alignment, fittingError, value._partitioned),
        positionCost = squareSum(primaryErrors);
      const loss = (raw, ws) => {
        const out = [];
        for (let i = 0; i < ws.length; i++) {
          const x = raw[i * 2],
            y = raw[i * 2 + 1],
            d = Math.hypot(x, y) / Math.max(1e-15, ws[i]),
            effective = Math.max(0, d - Math.max(0.08, sketch.noiseScale * 3)),
            factor = ((d > 0 ? effective / d : 0) * Math.sqrt(1 + (effective / fitScale) ** 2)) / fitScale;
          out.push(x * factor, y * factor);
        }
        return out;
      };
      const errors = loss(primaryErrors, weights);
      errors.push(
        ...loss(nearestErrors(midpoints, midWeights, alignment, fittingError, value._partitioned), midWeights),
      );
      errors.push(...extraErrors);
      if (constrained) errors.push(...boundaryErrors(alignment).map((e) => e * tangentWeight));
      if (sliding.length)
        for (const name of sliding) {
          const index = name === 'start' ? 0 : 1;
          const p = index === 0 ? alignment.pieces[0] : alignment.end;
          errors.push((distance(p, index === 0 ? start : end) / Math.max(1, sourceLength)) * 0.5);
        }
      const cost = squareSum(errors);
      const baseScore = cost,
        score = baseScore + headingCost(alignment) + alignment.pieces.length * complexityPrice(options, sketch.noiseScale) + shallowArcPenalty(alignment, options);
      return { alignment, errors, cost, positionCost, score, curves, baseScore };
    };
    if (!sliding.length) {
      for (const alignment of tangentCurveCandidates(ps, options, constraints)) candidates.push(evaluate(alignment, 1));
      if (bends.length <= 1 && Object.keys(preferences).length) {
        const targets = { ...constraints };
        for (const name of ['start', 'end'])
          if (!targets[name] && preferences[name] != null) targets[name] = { heading: preferences[name] };
        for (const alignment of tangentCurveCandidates(ps, options, targets)) candidates.push(evaluate(alignment, 1));
      }
    }
    candidates.push(
      evaluate(
        buildAlignment(
          start,
          Math.atan2(end.y - start.y, end.x - start.x),
          [{ k: 0, length: chord }],
          options,
        ),
        0,
      ),
    );
    // One long circle is always a candidate, including sparse, broad arcs.
    const maxAngle =
      chord < 2 * options.minimumRadius ? 2 * Math.asin(chord / (2 * options.minimumRadius)) : Math.PI * 1.8;
    const circleAt = (phi) => {
      if (Math.abs(phi) < 1e-7) return null;
      const k = (2 * Math.sin(phi / 2)) / chord;
      if (!bends.length && Math.abs(k) < 1 / (40 * options.minimumRadius))
        return evaluate(
          buildAlignment(
            start,
            Math.atan2(end.y - start.y, end.x - start.x),
            [{ k: 0, length: chord }],
            options,
          ),
          0,
        );
      const a = buildAlignment(
        start,
        Math.atan2(end.y - start.y, end.x - start.x) - phi / 2,
        [{ k, length: phi / k }],
        options,
      );
      return evaluate(a, 1);
    };
    for (const sign of [-1, 1]) {
      // A coarse bracket prevents a nearly straight local minimum from hiding a
      // broad arc. Refine only the best neighbouring interval.
      const samples = Array.from({ length: 21 }, (_, i) =>
        circleAt(sign * (0.00001 + ((maxAngle - 0.00001) * i) / 20)),
      );
      let index = 0;
      for (let i = 1; i < samples.length; i++) if (samples[i].score < samples[index].score) index = i;
      let low = Math.max(0.00001, (maxAngle * (index - 1)) / 20),
        high = Math.min(maxAngle, (maxAngle * (index + 1)) / 20);
      for (let i = 0; i < 22; i++) {
        const a = low + (high - low) / 3,
          b = high - (high - low) / 3;
        if (circleAt(sign * a).cost < circleAt(sign * b).cost) high = b;
        else low = a;
      }
      candidates.push(circleAt((sign * (low + high)) / 2));
    }
    if (sliding.length) {
      const makeCircle = (values) => {
        const c = contactState(values.slice(1)),
          chord = distance(c.start, c.end),
          phi = (values[0] - 2) * Math.PI;
        if (Math.abs(phi) < 1e-8 || chord < 0.01) return null;
        const k = (2 * Math.sin(phi / 2)) / chord;
        if (Math.abs(k) > (1 / options.minimumRadius) * (1 + 1e-10)) return null;
        const a = buildAlignment(
          c.start,
          Math.atan2(c.end.y - c.start.y, c.end.x - c.start.x) - phi / 2,
          [{ k, length: phi / k }],
          options,
        );
        a.fitConstraints = c.constraints;
        a.contactChanges = c.changes;
        return evaluate(a, 1);
      };
      for (const sign of [-1, 1])
        for (const move of [0, -0.1, 0.1, -0.35, 0.35]) {
          const c = contactState(slidingSeed.map((v) => v + move)),
            limit = 2 * Math.asin(Math.min(0.98, distance(c.start, c.end) / (2 * options.minimumRadius)));
          const phi =
            constraints.start && constraints.end
              ? wrapAngle(c.constraints.end.heading - c.constraints.start.heading)
              : sign * limit * 0.7;
          const seed = [2 + clamp(phi, -limit * 0.95, limit * 0.95) / Math.PI, ...slidingSeed.map((v) => v + move)];
          const candidate = optimize(seed, makeCircle, 45);
          if (candidate) candidates.push(candidate);
        }
    }
    const signatures = new Set();
    if (constrained)
      for (const sign of [-1, 1])
        descriptions.push({
          curves: 2,
          states: [
            { sign: 0, floor: 0 },
            { sign, floor: 0 },
            { sign: 0, floor: options.minimumTangent },
            { sign: -sign, floor: 0 },
            { sign: 0, floor: 0 },
          ],
          seed: [0.2, 0.3, 0.2, 0.1, 0.3, 0.2, 0.2],
        });
    const base = Math.max(0.25, Math.min(3, options.minimumRadius * 0.004));
    for (const factor of [0.5, 1, 2, 4]) {
      const skeleton = simplify(ps, base * factor),
        description = seedsFromSkeleton(skeleton, options, sourceLength);
      if (!description) continue;
      if (description.curves > skeletonLimit) continue;
      const signature = skeleton.map((p) => `${p.x}:${p.y}`).join('|');
      if (signatures.has(signature)) continue;
      signatures.add(signature);
      if (description.curves <= 64) descriptions.push(description);
      if (description.curves <= 2 || sourceLength > options.minimumRadius * 60)
        descriptions.push(seedsFromSkeleton(skeleton, options, sourceLength, true));
      const collapsed = seedsFromSkeleton(skeleton, options, sourceLength, false, true);
      if (collapsed && collapsed.curves <= 64) descriptions.push(collapsed);
    }
    const nativeProposals = [];
    for (const description of descriptions) {
      activeFitGuard?.();
      value.onStage?.('candidate', description.curves);
      // Replace a shallow circumcircle seed by a tangent state.  Simply
      // rejecting the model forces the optimizer to another, often worse,
      // minimum-radius model.  A tangent state keeps the same partition and
      // lets the normal optimizer decide how much of that run should remain
      // straight while preserving the rest of the supported bends.
      const normalizedStates = [],
        normalizedSeed = [];
      let seedAt = 0;
      for (const state of description.states) {
        const curvature = state.sign ? Math.abs(description.seed[seedAt]) / options.minimumRadius : 0,
          fraction = description.seed[seedAt + (state.sign ? 1 : 0)];
        const weak = curvature && fraction > 0 && 1 / curvature > options.minimumRadius * 24 && curvature * fraction * sourceLength < 0.12;
        if (weak) {
          normalizedStates.push({ ...state, sign: 0 });
          normalizedSeed.push(fraction);
          seedAt += 2;
        } else {
          normalizedStates.push({ ...state });
          normalizedSeed.push(...description.seed.slice(seedAt, seedAt + (state.sign ? 2 : 1)));
          seedAt += state.sign ? 2 : 1;
        }
      }
      description.states = normalizedStates;
      description.seed = normalizedSeed;
      description.curves = normalizedStates.filter((state) => state.sign).length;
      if (!representsBendSigns(description.states, bends)) continue;
      if (constraints.start?.endpointCurvature === 0 && description.states[0].sign) {
        description.states.unshift({ sign: 0, floor: 0 });
        description.seed.unshift(0.01);
      }
      if (constraints.end?.endpointCurvature === 0 && description.states.at(-1).sign) {
        description.states.push({ sign: 0, floor: 0 });
        description.seed.push(0.01);
      }
      if (constraints.start?.radius) {
        if (description.states[0].sign === 0) {
          description.states.shift();
          description.seed.shift();
        }
        description.states[0].sign = Math.sign(constraints.start.curvature || description.states[0].sign);
      }
      if (constraints.end?.radius) {
        if (description.states.at(-1).sign === 0) {
          description.states.pop();
          description.seed.pop();
        }
        description.states.at(-1).sign = Math.sign(constraints.end.curvature || description.states.at(-1).sign);
      }
      // A candidate cannot score below its model-complexity term. Prune only
      // when that proven lower bound already loses to an evaluated model.
      let curvatureIndex = 0;
      for (const state of description.states) {
        // Do not impose a seed-dependent maximum-radius floor. It made an arc
        // with weak evidence impossible to flatten to a tangent and produced
        // arbitrary 30–80 km radii. Keep the numerical lower bound only; bend
        // evidence and pinned-radius constraints protect supported curves.
        state.minimumK = state.sign ? 1e-7 : 1 / 40;
        curvatureIndex += state.sign ? 2 : 1;
      }
      const evaluateSeed = (values) => {
        let i = 0;
        const states = description.states.map((s, index) => ({
          ...s,
          k: s.sign ? (s.sign * clamp(values[i++], s.minimumK, 1)) / options.minimumRadius : 0,
          free: Math.max(0, values[i++]) * sourceLength,
        }));
        if (constraints.start?.radius)
          states[0].k = constraints.start.curvature || states[0].sign / constraints.start.radius;
        if (constraints.end?.radius)
          states.at(-1).k = constraints.end.curvature || states.at(-1).sign / constraints.end.radius;
        const c = contactState(values.slice(i));
        const a = profileAlignment(
          states,
          c.start,
          c.end,
          options,
          sourceLength + distance(c.start, start) + distance(c.end, end),
        );
        if (a) {
          a.fitConstraints = c.constraints;
          a.contactChanges = c.changes;
        }
        return evaluate(a, description.curves);
      };
      const directSeed = (values) => {
        let i = 0;
        const states = description.states.map((s) => ({
          ...s,
          k: s.sign ? (s.sign * clamp(values[i++], s.minimumK, 1)) / options.minimumRadius : 0,
          length: s.floor + Math.max(0, values[i++]) * sourceLength,
        }));
        if (constraints.start?.radius)
          states[0].k = constraints.start.curvature || states[0].sign / constraints.start.radius;
        if (constraints.end?.radius)
          states.at(-1).k = constraints.end.curvature || states.at(-1).sign / constraints.end.radius;
        const c = contactState(values.slice(i, i + sliding.length));
        i += sliding.length;
        const heading =
          c.constraints.start?.heading ?? Math.atan2(ps[1].y - start.y, ps[1].x - start.x) + (values[i] - 2) * Math.PI;
        const a = buildAlignment(c.start, heading, states, options);
        a.fitConstraints = c.constraints;
        a.contactChanges = c.changes;
        return evaluate(a, description.curves, [
          ((a.end.x - c.end.x) * 100000) / sourceLength,
          ((a.end.y - c.end.y) * 100000) / sourceLength,
        ]);
      };
      const direct = [...description.seed, ...slidingSeed, ...(constraints.start ? [] : [2])];
      if (constrained && value._partitioned) tangentWeight = 10;
      const useNative = !sliding.length && nativeRailwayAvailable();
      const nativeInfo = {
        states: description.states,
        options,
        start,
        end,
        sourceLength,
        fitScale,
        fittingError,
        ps,
        weights,
        midpoints,
        midWeights,
        constraints,
        bends,
        ordered: !!value._partitioned || description.curves >= 3,
        noiseFloor: Math.max(0.08, sketch.noiseScale * 3),
      };
      if (useNative) {
        const coarse = nativeRailwayOptimize({ ...nativeInfo, seed: description.seed, coarse: true, iterations: 8 });
        if (coarse) {
          tangentWeight = 10;
          const evidence = evaluateSeed(coarse.values);
          tangentWeight = 1000000;
          if (evidence)
            nativeProposals.push({
              rank: coarse.cost * 0.2 + evidence.cost,
              curves: description.curves,
              curvatureDomain: description.curvatureDomain,
              values: coarse.values,
              evaluate: evaluateSeed,
              info: nativeInfo,
            });
        }
        continue;
      }
      const fitted = useNative ? null : optimize(direct, directSeed, constrained ? 80 : 55);
      tangentWeight = 1000000;
      if (
        !value._partitioned &&
        fitted &&
        distance(
          fitted.alignment.end,
          contactState(
            sliding.length
              ? fitted.values.slice(description.seed.length, description.seed.length + sliding.length)
              : [],
          ).end,
        ) < 1e-5
      )
        candidates.push(fitted);
      if (fitted) {
        const warm = fitted.values.slice(0, description.seed.length + sliding.length),
          refined = optimizeProfile(warm, evaluateSeed, constrained ? 80 : 45, nativeInfo);
        if (refined) candidates.push(refined);
      }
      let seed = [...description.seed, ...slidingSeed],
        initial = evaluateSeed(seed);
      for (let attempt = 0; !initial && attempt < 8; attempt++) {
        let i = 0;
        for (const s of description.states) {
          if (s.sign) seed[i++] *= 0.6;
          i++;
        }
        initial = evaluateSeed(seed);
      }
      if (initial) {
        const starts = [seed];
        if (sliding.length)
          for (const move of [-0.6, -0.25, 0.25, 0.6, 1.1])
            starts.push([...seed.slice(0, -sliding.length), ...slidingSeed.map((v) => v + move)]);
        for (const seed of starts) {
          const best = optimizeProfile(
            seed,
            evaluateSeed,
            constrained ? 40 : description.curves > 4 ? 30 : 35,
            nativeInfo,
          );
          if (best) candidates.push(best);
        }
      }
    }
    if (nativeProposals.length) {
      nativeProposals.sort((a, b) => a.rank - b.rank);
      const chosen = nativeProposals.slice(0, 3);
      const domain = nativeProposals.find((p) => p.curvatureDomain);
      if (domain && !chosen.includes(domain)) chosen.push(domain);
      for (const count of [1, 2]) {
        const p = nativeProposals.find((p) => p.curves === count);
        if (p && !chosen.includes(p) && p.rank < nativeProposals[0].rank * 4 + 10) chosen.push(p);
      }
      if (hardBoundary) for (const p of nativeProposals) if (p.curves <= 2 && !chosen.includes(p)) chosen.push(p);
      for (const proposal of chosen) {
        const solved = nativeRailwayOptimize({
          ...proposal.info,
          seed: proposal.values,
          iterations: hardBoundary ? 60 : 35,
          attempts: 1,
        });
        if (solved) {
          const candidate = proposal.evaluate(solved.values);
          if (candidate) candidates.push(candidate);
        }
      }
      if (
        hardBoundary &&
        !candidates.some(
          (c) => c && acceptsBoundary(c.alignment) && preservesRailwayBends(c.alignment, bends, sketch.noiseScale),
        )
      )
        for (const proposal of chosen.slice(0, 4)) {
          const candidate = optimizeProfile(proposal.values, proposal.evaluate, 80);
          if (candidate) candidates.push(candidate);
        }
    }
    modelCache.set(
      modelKey,
      candidates.filter(Boolean).map(({ alignment, cost, positionCost, baseScore, curves }) => ({
        alignment: structuredClone(alignment),
        cost,
        positionCost,
        baseScore,
        curves,
      })),
    );
    while (modelCache.size > 64) modelCache.delete(modelCache.keys().next().value);
  }
  candidates.sort((a, b) => a.score - b.score || a.curves - b.curves);
  value.onCandidates?.(
    candidates.map((c) => ({
      curves: c.curves,
      pieces: c.alignment.pieces.length,
      cost: c.cost,
      valid: preservesRailwayBends(c.alignment, bends, sketch.noiseScale),
    })),
  );
  const isUsable = (c) =>
      (!constrained || acceptsBoundary(c.alignment)) &&
      preservesRailwayBends(c.alignment, bends, sketch.noiseScale) &&
      !selfIntersects(sampleAlignment(c.alignment, Math.max(0.2, fittingError))),
    usable = candidates.filter(isUsable),
    detail = clamp(options.overview, 0, 1),
    errors = usable.map((c) => Math.sqrt(c.positionCost ?? c.cost)),
    minimumError = Math.min(...errors),
    acceptable = minimumError * (1 + detail * 0.55) + 1e-6,
    orderedCandidates = usable.slice().sort((a, b) => {
      const ae = Math.sqrt(a.positionCost ?? a.cost), be = Math.sqrt(b.positionCost ?? b.cost),
        aNear = ae <= acceptable, bNear = be <= acceptable;
      if (detail < 0.35) return ae - be || a.alignment.pieces.length - b.alignment.pieces.length;
      if (aNear !== bNear) return Number(bNear) - Number(aNear);
      return a.alignment.pieces.length - b.alignment.pieces.length || ae - be;
    });
  const qualityObservations = value._automatic
    ? prepareRailwaySketch(raw, { ...options, groupObservations: true }).observations : ps;
  const validCandidates = value._automatic
    ? usable.map((candidate) => ({ candidate, quality: railwayCandidateQuality(qualityObservations, candidate.alignment, options, sketch.noiseScale) }))
      .sort((a, b) => a.quality.score - b.quality.score || a.quality.pieces - b.quality.pieces)
      .map((item) => item.candidate)
    : orderedCandidates;
  const best = validCandidates[0];
  value.onBest?.({ pieces: best?.alignment?.pieces.length, curves: best?.curves, rms: best ? Math.sqrt(best.positionCost ?? best.cost) : Infinity, valid: validCandidates.map(c => ({ pieces: c.alignment.pieces.length, curves: c.curves, error: Math.sqrt(c.positionCost ?? c.cost) })) });
  if (!best) {
    activeFitGuard?.();
    value.onStage?.(
      'rejected',
      candidates.slice(0, 6).map((c) => ({
        curves: c.curves,
        boundary: boundaryErrors(c.alignment),
        bends: preservesRailwayBends(c.alignment, bends, sketch.noiseScale),
        crosses: selfIntersects(sampleAlignment(c.alignment, Math.max(0.2, fittingError))),
      })),
    );
    const error = Error(
      constrained
        ? '当前草图与参数无法同时满足接入切线，请增加线路长度或调整走向'
        : '当前参数无法生成连续的铁路，请调整草图走向',
    );
    if (value.debug)
      error.fitDiagnostics = candidates.slice(0, 5).map((c) => ({
        score: c.score,
        curves: c.curves,
        pieces: c.alignment.pieces,
        boundary: boundaryErrors(c.alignment),
      }));
    throw error;
  }
  const canonicalOptions = sketch.reversed
    ? {
        ...options,
        pinnedStartCurvature: options.pinnedEndCurvature && -options.pinnedEndCurvature,
        pinnedEndCurvature: options.pinnedStartCurvature && -options.pinnedStartCurvature,
      }
    : options;
  validateAlignment(best.alignment, canonicalOptions);
  let alignment = best.alignment;
  if (sketch.reversed) {
    const pieces = alignment.pieces
      .slice()
      .reverse()
      .map((p) => {
        const end = advance({ x: p.x, y: p.y, angle: p.heading }, p.length, p.k0, p.k1);
        return {
          ...p,
          x: end.x,
          y: end.y,
          heading: end.angle + Math.PI,
          k0: -p.k1,
          k1: -p.k0,
        };
      });
    let station = 0;
    for (const p of pieces) {
      p.station = station;
      station += p.length;
    }
    alignment = {
      ...alignment,
      pieces,
      end: point(
        advance(
          {
            x: pieces.at(-1).x,
            y: pieces.at(-1).y,
            angle: pieces.at(-1).heading,
          },
          pieces.at(-1).length,
          pieces.at(-1).k0,
          pieces.at(-1).k1,
        ),
      ),
      endHeading: pieces.at(-1).heading + (pieces.at(-1).length * (pieces.at(-1).k0 + pieces.at(-1).k1)) / 2,
    };
  }
  const points = sampleAlignment(alignment);
  delete alignment.fitConstraints;
  return {
    ...alignment,
    points,
    options,
    score: best.score,
    rms: Math.sqrt(best.positionCost ?? best.cost * fitScale ** 2),
    curves: best.curves,
    candidates: candidates.length,
    straightLength: alignment.pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
    ...(value.debug
      ? {
          alternatives: candidates.map((c) => ({
            score: c.score,
            curves: c.curves,
            rms: Math.sqrt(c.positionCost ?? c.cost * fitScale ** 2),
            pieces: c.alignment.pieces,
          })),
        }
      : {}),
  };
}
