import { transitionLength } from './alignment/transition-length.js';
import { steppedRadius } from './alignment/radius-step.js';
import { eulerEnd, guideContains, guidePose } from './engineering-connector.js';

const TAU = 2 * Math.PI;
const EPS = 1e-6;
const point = ({ x, y }) => ({ x, y });
const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const direction = (angle) => ({ x: Math.cos(angle), y: Math.sin(angle) });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const positive = (angle) => (angle % TAU + TAU) % TAU;
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const FREE_SWEEP = Math.PI + 1e-6;

function advance(pose, length, curvature) {
  if (length <= EPS) return pose;
  const k = pose.curvature;
  if (k !== curvature)
    return { ...eulerEnd(pose, length, k, curvature), curvature };
  const angle = pose.angle + k * length;
  const chord = k ? 2 * Math.sin(k * length / 2) / k : length;
  const u = direction((pose.angle + angle) / 2);
  return { x: pose.x + chord * u.x, y: pose.y + chord * u.y, angle, curvature };
}

function add(route, length, curvature) {
  if (length <= EPS) return;
  const start = route.end;
  const end = advance(start, length, curvature);
  route.pieces.push({ start, end, length });
  route.end = end;
}

const quickTransition = (delta, options) => transitionLength(delta,
  options.transitionControl === 'length'
    ? { ...options, minimumRadius: options.radius }
    : options.rate);

function approach(start, k, options, relaxTurn = false) {
  const route = { end: start, pieces: [] };
  const from = start.curvature;
  const change = (target) => {
    const initial = route.end.curvature;
    const length = quickTransition(target - initial, options);
    const limit = Math.PI / Math.abs(initial + target);
    if (length > limit + 1e-10 && !relaxTurn) return false;
    add(route, Math.min(length, limit), target);
    return true;
  };
  if (from * k < 0) {
    if (!change(0)) return null;
    add(route, options.tangent, 0);
  }
  return change(k) ? route : null;
}

const transitionHeading = (a, b, options) => a * b < 0
  ? (a * quickTransition(a, options) + b * quickTransition(b, options)) / 2
  : (a + b) * quickTransition(b - a, options) / 2;

function centerOf(pose) {
  const u = direction(pose.angle);
  return { x: pose.x - u.y / pose.curvature, y: pose.y + u.x / pose.curvature };
}

function arcTo(route, target, maximum = FREE_SWEEP) {
  const start = route.end, delta = minus(target, start);
  if (Math.hypot(delta.x, delta.y) < 1e-6) return { ...route, sweep: 0 };
  const tangent = direction(start.angle);
  const k = start.curvature;
  const sweep = positive(Math.sign(k) *
    Math.atan2(k * dot(tangent, delta), 1 - k * cross(tangent, delta)));
  if (sweep > maximum) return null;
  add(route, sweep / Math.abs(start.curvature), start.curvature);
  return { ...route, sweep };
}

function bisect(lower, upper, measure) {
  let left = lower, right = upper;
  const sign = Math.sign(measure(left));
  if (!sign) return left;
  if (!measure(right)) return right;
  for (let i = 0; i < 52; i++) {
    const middle = (left + right) / 2;
    const value = measure(middle);
    if (!value || middle === left || middle === right) return middle;
    if (Math.sign(value) === sign) left = middle;
    else right = middle;
  }
  return (left + right) / 2;
}

function roots(limit, evaluate, knots = []) {
  const result = [];
  let left = 0, previous = evaluate(0);
  const divisions = [...new Set([...knots.filter((k) => k > 0 && k < limit),
    ...Array.from({ length: 48 }, (_, i) => limit * ((i + 1) / 48) ** 2)])]
    .sort((a, b) => a - b);
  for (const right of divisions) {
    const value = evaluate(right);
    if (Number.isFinite(value)) {
      if (Math.abs(value) < 1e-9) result.push(right);
      if (Number.isFinite(previous) && value * previous < 0) {
        let lo = left, hi = right;
        for (let j = 0; j < 42; j++) {
          const mid = (lo + hi) / 2;
          if (evaluate(mid) * previous > 0) lo = mid;
          else hi = mid;
        }
        result.push((lo + hi) / 2);
      }
    }
    left = right;
    previous = value;
  }
  return result;
}

const total = (route) => route.pieces.reduce((sum, piece) => sum + piece.length, 0);

export function engineeringTrafficScore(pose, inside, drivingSide) {
  if (pose.flow) return 4 * pose.flow;
  if (!pose.road) return 0;
  const u = direction(pose.angle);
  for (const p of inside) {
    const side = cross(u, minus(p, pose));
    if (Math.abs(side) > 1e-4) return Math.sign(side) * (drivingSide === 'left' ? -1 : 1);
  }
  return 0;
}

function best(routes, options = {}) {
  const score = (route) => {
    const { pieces } = route;
    const first = { ...route.source, ...pieces[0].start };
    const atEnd = route.target && { ...route.target, angle: route.end.angle };
    const forward = engineeringTrafficScore(first, pieces.map(({ end }) => end), options.drivingSide);
    return forward + (atEnd ? engineeringTrafficScore(atEnd,
      pieces.slice().reverse().map(({ start }) => start), options.drivingSide) : 0);
  };
  // Keep exact tangent directions in automatic mode. A manual branch
  // choice deliberately ranks by sweep even on directional supports.
  const major = (route) => Number(Math.max(route.sweep, route.arcSweep || 0) > FREE_SWEEP);
  const order = options.branch === 'large' ? 1 : -1;
  return routes.map((route) => ({ route, length: total(route), traffic: score(route) }))
    .sort((a, b) => (options.branch === 'auto' ? b.traffic - a.traffic : 0) ||
      order * (major(b.route) - major(a.route)) ||
      (a.route.contactShift || 0) - (b.route.contactShift || 0) ||
      order * ((b.route.arcSweep ?? b.route.sweep) - (a.route.arcSweep ?? a.route.sweep)) ||
      a.length - b.length)[0]?.route;
}

function freeRoutes(starts, target, options, limit, lock = null) {
  const routes = [];
  for (const start of starts) {
    const straight = !lock && approach(start, 0, options);
    if (straight) {
      const delta = minus(target, straight.end), u = direction(straight.end.angle);
      if (dot(u, delta) > EPS && Math.abs(cross(u, delta)) < EPS) {
        add(straight, dot(u, delta), 0);
        routes.push({ ...straight, sweep: 0 });
      }
    }
    for (const sign of [-1, 1]) {
      const prefixAt = (abs) => approach(start, sign * (abs || 1e-14), options);
      const fit = (abs) => {
        const prefix = prefixAt(abs);
        if (!prefix) return NaN;
        const delta = minus(target, prefix.end);
        return sign * abs * dot(delta, delta) - 2 * cross(direction(prefix.end.angle), delta);
      };
      const from = Math.abs(start.curvature);
      const squared = sign * start.curvature < 0 ? 0 : from ** 2;
      const lower = Math.sqrt(Math.max(0, squared - Math.PI * options.rate));
      const upper = Math.min(limit, Math.sqrt(squared + Math.PI * options.rate));
      const take = (abs) => {
        if (abs < 1e-10) return false;
        const prefix = prefixAt(abs);
        if (!prefix) return false;
        const route = arcTo(prefix, target, options.branch === 'large' ? TAU - 1e-5 : FREE_SWEEP);
        if (!route?.pieces.length || distance(route.end, target) >= 1e-4) return false;
        routes.push(route);
        return true;
      };
      if (lock) { take(1 / lock); continue; }
      if (upper < lower) continue;
      // On each branch S'(k) is tangent and heading'(k) = k * ds/dk,
      // so the circle residual has derivative |target - S(k)|².
      const left = fit(lower), right = fit(upper);
      if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
      if ((Math.abs(left) < 1e-7 && take(lower)) ||
          (Math.abs(right) < 1e-7 && take(upper)) ||
          (left * right < 0 && take(bisect(lower, upper, fit)))) continue;
      // At the spiral-to-arc boundary the residual is cubically flat. A
      // spatial solve for the spiral end avoids losing an exact zero arc.
      const intervals = squared && from > lower && from < upper ? [lower, from, upper] : [lower, upper];
      for (let i = 1; i < intervals.length; i++) {
        const a = intervals[i - 1], b = intervals[i];
        const first = prefixAt(a).end, last = prefixAt(b).end;
        const axis = minus(last, first);
        if (dot(axis, axis) < 1e-14) continue;
        const station = (k) => dot(minus(prefixAt(k).end, target), axis);
        if (station(a) > 0 || station(b) < 0) continue;
        const prefix = prefixAt(bisect(a, b, station));
        if (prefix.pieces.length && distance(prefix.end, target) < 1e-6) {
          routes.push({ ...prefix, sweep: 0 });
          break;
        }
      }
    }
  }
  return routes;
}

function connectionShape(start, target, k, winding, options) {
  const lead = approach(start, k, options);
  const tail = approach(reversePose(target), -k, options);
  if (!lead || !tail) return null;
  const turn = wrap(target.angle - start.angle) + winding * TAU;
  const used = lead.end.angle - start.angle - (tail.end.angle - target.angle - Math.PI);
  const sweep = (turn - used) * Math.sign(k);
  if (sweep < -EPS || sweep >= TAU - EPS) return null;
  add(lead, sweep / Math.abs(k), k);
  for (const piece of [...tail.pieces].reverse())
    add(lead, piece.length, -piece.start.curvature);
  return { ...lead, sweep: Math.abs(turn), arcSweep: Math.max(0, sweep), target };
}

function reversePose({ angle, curvature, ...p }) {
  return { ...p, angle: angle + Math.PI, curvature: -curvature, flow: -(p.flow || 0),
    ...(p.contact && { contact: { ...p.contact, direction: -p.contact.direction } }) };
}

function shiftedPose(pose, shift) {
  const { guide, previous, parameter, direction } = pose.contact;
  const at = parameter + shift;
  if (previous) {
    if (at < previous.min || at > previous.max) return null;
    const next = advance(previous.piece.start, at, previous.piece.start.curvature);
    return { ...pose, ...next,
      angle: next.angle + (direction < 0 ? Math.PI : 0),
      curvature: next.curvature * direction,
      contact: { ...pose.contact, parameter: at } };
  }
  if (!guideContains(guide, at)) return null;
  const next = guidePose(guide, at, direction);
  return next && { ...pose, ...next, contact: { guide, parameter: at, direction } };
}

function overlapLength(pose, travel, length) {
  const contact = pose.contact;
  if (contact?.guide?.type !== 'line') return 0;
  const { a, b } = contact.guide;
  const available = travel * contact.direction > 0
    ? distance(a, b) - contact.parameter : contact.parameter;
  return Math.max(0, Math.min(length, available));
}

function shoot(shape, first, second, stepFirst, stepSecond) {
  let route = shape(first, second);
  for (let i = 0; route && i < 20; i++) {
    const error = minus(route.end, route.target);
    const gap = Math.hypot(error.x, error.y);
    if (gap < 1e-5) return { route, second };
    const x = shape(first + stepFirst, second);
    const y = shape(first, second + stepSecond);
    const otherX = x || shape(first - stepFirst, second);
    const otherY = y || shape(first, second - stepSecond);
    if (!otherX || !otherY) break;
    const u = minus(minus(otherX.end, otherX.target), error);
    const v = minus(minus(otherY.end, otherY.target), error);
    const divisor = cross(u, v);
    if (Math.abs(divisor) < 1e-13) break;
    const dx = -(x ? stepFirst : -stepFirst) * cross(error, v) / divisor;
    const dy = -(y ? stepSecond : -stepSecond) * cross(u, error) / divisor;
    let improved = false;
    for (const scale of [1, .5, .25, .125, .0625]) {
      const nextX = Math.min(1, first + dx * scale), nextY = second + dy * scale;
      const next = shape(nextX, nextY);
      if (!next || distance(next.end, next.target) >= gap) continue;
      first = nextX; second = nextY; route = next; improved = true; break;
    }
    if (!improved) break;
  }
  return null;
}

// A fixed-curvature-rate connection has two position equations. The trial
// radius and station on the receiving guide are the two adjustable values.
function slidingRoutes(starts, ends, options, limit, span) {
  const result = [];
  const spanLimit = Math.max(2 * span, options.tangent * 2);
  for (const start of starts) for (const end of ends) {
    if (!end.contact) continue;
    const determinant = cross(direction(start.angle), direction(end.angle));
    if (Math.abs(determinant) < EPS && !start.curvature && !end.curvature) {
      for (const offset of [span / 4, span / 2, span, -span / 4, -span / 2]) {
        const target = shiftedPose(end, offset * end.contact.direction);
        if (!target) continue;
        for (const route of terminalRoutes([start], [target], options, limit, null))
          result.push({ ...route, contactShift: Math.abs(offset) });
      }
    }
    for (const sign of [-1, 1]) {
      const small = wrap(end.angle - start.angle);
      const winding = options.branch === 'large' && small * sign < -EPS ? sign : 0;
      const shape = (fraction, offset) => {
        if (!(fraction > 1e-8 && fraction <= 1) || Math.abs(offset) > spanLimit) return null;
        const target = shiftedPose(end, offset);
        return target && connectionShape(start, target, sign * fraction * limit, winding, options);
      };
      for (const seed of [1, .7, .35, .12, .03]) {
        const fit = shoot(shape, seed, 0, 1e-5, Math.max(.002, span * 1e-5));
        if (fit) result.push({ ...fit.route, source: start, contactShift: Math.abs(fit.second) });
      }
    }
  }
  return result;
}

function compoundRoutes(starts, ends, options, limit) {
  const routes = [];
  for (const start of starts) for (const target of ends) {
    const chord = bearing(start, target);
    for (const bias of [-.7, -.35, 0, .35, .7]) {
      const heading = chord + bias;
      const firstTurn = wrap(heading - start.angle), secondTurn = wrap(target.angle - heading);
      if (firstTurn * secondTurn >= 0 ||
          Math.abs(firstTurn) + Math.abs(secondTurn) > Math.PI) continue;
      const shape = (a, b) => {
        if (!(a > 1e-6 && a <= 1 && b > 1e-6 && b <= 1)) return null;
        const middle = { ...start, angle: heading, curvature: 0 };
        const lead = connectionShape(start, middle, Math.sign(firstTurn) * a * limit, 0, options);
        if (!lead) return null;
        add(lead, options.tangent, 0);
        const tail = connectionShape(lead.end, target, Math.sign(secondTurn) * b * limit, 0, options);
        if (!tail) return null;
        return { pieces: [...lead.pieces, ...tail.pieces], end: tail.end, source: start, target,
          sweep: Math.abs(firstTurn) + Math.abs(secondTurn) };
      };
      for (const seed of [1, .65, .3]) {
        const fit = shoot(shape, seed, seed, 1e-5, 1e-5);
        if (fit) { routes.push(fit.route); break; }
      }
    }
  }
  return routes;
}

const RATE_RANGE = Math.log(2);
const curvatureLimit = (rate, poses) => Math.sqrt(Math.PI * rate +
  Math.max(0, ...poses.map((pose) => pose.curvature ** 2)));

function reverseRoute(route) {
  const pieces = [...route.pieces].reverse().map((piece) =>
    ({ start: reversePose(piece.end), end: reversePose(piece.start), length: piece.length }));
  if (route.target?.contact)
    pieces[0].start = { ...pieces[0].start, ...reversePose(route.target) };
  return { ...route, pieces, end: pieces.at(-1).end,
    source: pieces[0].start, target: pieces.at(-1).end };
}

function rateRoutes(starts, ends, options) {
  if (options.transitionControl === 'length') return [];
  const routes = [];
  for (const start of starts) for (const target of ends) {
    const turn = wrap(target.angle - start.angle);
    for (const sign of [-1, 1]) for (const winding of turn * sign < -EPS ? [0, sign] : [0]) {
      if (winding && options.branch === 'small') continue;
      const shape = (fraction, logRate) => {
        if (!(fraction > 1e-8 && fraction <= 1) || Math.abs(logRate) > RATE_RANGE) return null;
        const rate = options.rate * Math.exp(logRate);
        const k = sign * fraction * curvatureLimit(rate, [start, target]);
        const route = connectionShape(start, target, k, winding, { ...options, rate });
        return route && { ...route, rate, source: start };
      };
      for (const seed of [.82, .5, .18, .05]) {
        const fit = shoot(shape, seed, 0, 1e-5, 1e-5);
        if (fit) routes.push(fit.route);
      }
    }
  }
  return routes;
}

// For problems with a continuous range of feasible rates, first bracket the
// nearest feasible change on either side, then refine that bracket.
function nearestRate(options, solve, bestChange = Infinity) {
  if (options.transitionControl === 'length') return null;
  let chosen;
  for (const direction of [1, -1]) {
    let lower = 0;
    for (const magnitude of [.08, .2, .4, RATE_RANGE]) {
      let upper = magnitude;
      let rate = options.rate * Math.exp(direction * upper);
      let route = solve({ ...options, rate });
      if (!route) { lower = upper; continue; }
      for (let i = 0; i < 9; i++) {
        const middle = (lower + upper) / 2;
        const nextRate = options.rate * Math.exp(direction * middle);
        const next = solve({ ...options, rate: nextRate });
        if (next) { upper = middle; route = next; rate = nextRate; }
        else lower = middle;
      }
      const change = Math.abs(rate - options.rate);
      if (change < bestChange) { chosen = { ...route, rate }; bestChange = change; }
      break;
    }
  }
  return chosen;
}

function terminalRoutes(starts, ends, options, limit, lock) {
  const routes = [];
  for (const start of starts) for (const target of ends) {
    const a = direction(start.angle), b = direction(target.angle);
    const determinant = cross(a, b);
    if (Math.abs(start.curvature - target.curvature) < 1e-10 && start.curvature &&
        (!lock || Math.abs(start.curvature * lock) - 1 < 1e-8)) {
      const route = arcTo({ end: start, pieces: [] }, target);
      if (route && distance(route.end, target) < 1e-5 &&
          Math.abs(wrap(route.end.angle - target.angle)) < 1e-6)
        routes.push({ ...route, target });
    }
    if (Math.abs(determinant) < EPS) {
      if (!lock && dot(a, b) > 0 && !start.curvature && !target.curvature) {
        const delta = minus(target, start), along = dot(a, delta), side = cross(a, delta);
        if (along > EPS && Math.abs(side) < EPS) {
          const route = { end: start, pieces: [], sweep: 0 };
          add(route, along, 0);
          routes.push({ ...route, target });
        } else if (along > EPS) {
          const sign = Math.sign(side);
          // An offset between parallel tangents needs two opposed turns.
          // For a chosen curvature, vary their common angle and keep the
          // intervening straight at exactly the requested length.
          const upper = Math.min(limit, Math.sqrt(options.rate * Math.PI / 2));
          for (const fraction of [1, .8, .6, .4, .25, .125, .0625]) {
            const abs = upper * fraction;
            const k = sign * abs, transition = quickTransition(abs, options);
            const minimumAngle = abs * transition;
            const offset = (turn) => {
              const route = { end: start, pieces: [], sweep: turn * 2 };
              for (const curvature of [k, -k]) {
                add(route, transition, curvature);
                add(route, (turn - minimumAngle) / abs, curvature);
                add(route, transition, 0);
                if (curvature === k) add(route, options.tangent, 0);
              }
              return route;
            };
            let lo = minimumAngle, hi = Math.PI / 2;
            const lateral = (turn) => sign * cross(a, minus(offset(turn).end, start));
            if (lo >= hi || lateral(lo) > Math.abs(side) || lateral(hi) < Math.abs(side)) continue;
            for (let i = 0; i < 36; i++) {
              const mid = (lo + hi) / 2;
              if (lateral(mid) < Math.abs(side)) lo = mid;
              else hi = mid;
            }
            const route = offset((lo + hi) / 2);
            const extra = dot(a, minus(target, route.end));
            if (extra >= -EPS) {
              add(route, extra, 0);
              routes.push({ ...route, target });
            }
          }
        }
      }
    }
    const angleChange = wrap(target.angle - start.angle);
    for (const sign of [-1, 1]) for (const winding of angleChange * sign < -EPS ? [0, sign] : [0]) {
      const turn = angleChange + winding * TAU;
      const shape = (abs, origin = start) => abs >= 1e-10
        ? connectionShape(origin, target, abs * sign, winding, options) : null;
      const probes = new Map();
      const at = (abs) => {
        if (!probes.has(abs)) probes.set(abs, shape(abs));
        return probes.get(abs);
      };
      const residual = (abs, axis) => {
        const k = abs || 1e-9;
        const route = at(k);
        return route ? k * cross(axis, minus(target, route.end)) : NaN;
      };
      // Near zero arc length, the root can be just inside the feasible
      // domain. Find that boundary from the signed Euler heading budget.
      const turnBudget = (abs) => {
        const k = abs * sign;
        return sign * (turn - transitionHeading(start.curvature, k, options) -
          transitionHeading(k, target.curvature, options));
      };
      const knots = [Math.abs(start.curvature), Math.abs(target.curvature),
        ...(!lock ? roots(limit, turnBudget, [Math.abs(start.curvature), Math.abs(target.curvature)])
          .flatMap((k) => [k * (1 - 1e-8), k * (1 + 1e-8)]) : [])];
      const trials = lock ? [1 / lock] : [limit,
        ...roots(limit, (k) => residual(k, a), knots), ...roots(limit, (k) => residual(k, b), knots)];
      for (const abs of trials) {
        const base = at(abs);
        if (!base) continue;
        const rest = minus(target, base.end);
        const parallel = Math.abs(determinant) < EPS;
        if (parallel && Math.abs(cross(a, rest)) > 1e-5) continue;
        const along = dot(a, rest);
        const sameDirection = dot(a, b) > 0;
        const useEndTangent = parallel && sameDirection && start.curvature && !target.curvature;
        const before = parallel ? (useEndTangent ? 0 : Math.max(0, along)) : cross(rest, b) / determinant;
        const after = parallel ? (useEndTangent ? along :
          sameDirection ? Math.min(0, along) : Math.max(0, -along)) : cross(a, rest) / determinant;
        if (before < -EPS || after < -EPS ||
            start.curvature && before > EPS || target.curvature && after > EPS) continue;
        const lead = { end: start, pieces: [] };
        add(lead, before, 0);
        const route = shape(abs, lead.end);
        route.pieces.unshift(...lead.pieces);
        add(route, after, 0);
        // A tangent extension inside the starting support already exists.
        // Keep only the newly drawn part when it leaves that support.
        const hiddenStart = overlapLength(start, 1, before);
        if (hiddenStart > EPS) {
          const piece = route.pieces[0];
          if (piece.length - hiddenStart <= EPS) route.pieces.shift();
          else route.pieces[0] = { ...piece, start: advance(start, hiddenStart, 0),
            length: piece.length - hiddenStart };
        }
        const hiddenEnd = overlapLength(target, -1, after);
        if (hiddenEnd > EPS) {
          const piece = route.pieces.at(-1);
          if (piece.length - hiddenEnd <= EPS) route.pieces.pop();
          else route.pieces[route.pieces.length - 1] = { ...piece,
            end: advance(piece.start, piece.length - hiddenEnd, 0), length: piece.length - hiddenEnd };
          route.end = route.pieces.at(-1)?.end || start;
        }
        routes.push({ ...route, source: start, target, contactShift: hiddenStart + hiddenEnd });
      }
    }
  }
  return routes;
}

export function quickSnap(starts, target, options, tolerance, lock) {
  if (options.transitionControl === 'length')
    options = { ...options, rate: 1 / (options.radius * options.maximumTransitionLength) };
  let best = null;
  const test = (p, kind, start) => {
    const d = distance(p, target);
    const priority = options.branch === 'auto' ? start.flow || 0 : 0;
    if (d <= tolerance && (!best || priority > best.priority ||
        priority === best.priority && d < best.d)) best = { ...p, kind, d, priority };
  };
  for (const start of starts) {
    const straight = !lock && approach(start, 0, options);
    if (straight) {
      const u = direction(straight.end.angle);
      const along = dot(u, minus(target, straight.end));
      if (along > EPS) test({ x: straight.end.x + u.x * along,
        y: straight.end.y + u.y * along }, 'quick-line', start);
    }
    for (const sign of [-1, 1]) {
      const radius = lock || options.radius;
      const route = approach(start, sign / radius, options, !!lock);
      if (!route || distance(route.end, target) < EPS) continue;
      const center = centerOf(route.end);
      const radial = bearing(center, target);
      const sweep = positive(sign * (radial - bearing(center, route.end)));
      const maximum = options.branch === 'large' ? Math.PI * 1.95 : FREE_SWEEP;
      if (sweep > EPS && sweep < maximum)
        test({ x: center.x + radius * Math.cos(radial), y: center.y + radius * Math.sin(radial) }, 'quick-radius', start);
      else if (lock) for (const bound of [1e-4, maximum]) {
        const angle = bearing(center, route.end) + sign * bound;
        test({ x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) }, 'quick-radius', start);
      }
    }
  }
  return best;
}

function pointOnPiece(piece, length) {
  const { start, end } = piece;
  return advance(start, length, start.curvature +
    (end.curvature - start.curvature) * length / piece.length);
}

function nearestLength(piece, target) {
  const { start, end, length } = piece;
  if (!start.curvature && !end.curvature)
    return Math.max(0, Math.min(length, dot(direction(start.angle), minus(target, start))));
  if (start.curvature === end.curvature) {
    const center = centerOf(start);
    const s = positive(Math.sign(start.curvature) *
      (bearing(center, target) - bearing(center, start))) / Math.abs(start.curvature);
    return s <= length ? s : distance(start, target) < distance(end, target) ? 0 : length;
  }
  const error = (s) => distance(pointOnPiece(piece, s), target);
  let best = 0;
  for (let i = 1; i <= 12; i++) if (error(length * i / 12) < error(best)) best = length * i / 12;
  return minimize(Math.max(0, best - length / 12), Math.min(length, best + length / 12), error);
}

function minimize(lo, hi, score) {
  for (let i = 0; i < 20; i++) {
    const a = (2 * lo + hi) / 3, b = (lo + 2 * hi) / 3;
    if (score(a) <= score(b)) hi = b;
    else lo = a;
  }
  return (lo + hi) / 2;
}

function prefixOf(route, length) {
  const result = { end: route.pieces[0].start, pieces: [], previous: route.previous,
    rate: route.rate, fallback: 'projected' };
  for (const piece of route.pieces) {
    if (length >= piece.length) {
      result.pieces.push(piece);
      result.end = piece.end;
      length -= piece.length;
    } else {
      const end = pointOnPiece(piece, length);
      if (length > EPS) result.pieces.push({ ...piece, end, length });
      result.end = end;
      break;
    }
  }
  return result;
}

function trackPreview(route, target, budget) {
  const last = route.pieces.at(-1);
  const base = total(route) - last.length;
  const sweepLimit = last.start.curvature === last.end.curvature && last.end.curvature
    ? Math.max(last.length, Math.PI / Math.abs(last.end.curvature)) : Infinity;
  const maxLength = last.start.curvature === last.end.curvature
    ? Math.min(last.length + budget, sweepLimit) : last.length;
  const extended = { ...last, length: maxLength };
  if (maxLength !== last.length) extended.end = pointOnPiece(extended, maxLength);
  const at = Math.min(maxLength, Math.max(EPS * 2, last.length - budget, nearestLength(extended, target)));
  return prefixOf({ ...route, pieces: [...route.pieces.slice(0, -1), extended] }, base + at);
}

function sameGeometry(a, b) {
  const al = total(a), bl = total(b);
  return Math.max(Math.abs(al - bl) / 2, ...[0, .25, .5, .75, 1].map((t) =>
    distance(prefixOf(a, t * al).end, prefixOf(b, t * bl).end)));
}

// Outside the exact reachable set, project onto the same family of curves.
// The boundary of this family already contains the limiting exact solution.
function projectContinuation(starts, target, options, lock) {
  let nearest = null, nearestScore = Infinity;
  const span = Math.min(...starts.map((pose) => distance(pose, target)));
  const minLength = Math.max(EPS * 10, Math.min(.15, span / 15));
  const consider = (route) => {
    if (!route.pieces.length) return Infinity;
    const score = distance(route.end, target);
    if (score < nearestScore) { nearest = route; nearestScore = score; }
    return score;
  };
  for (const start of starts) {
    const along = (k, maxAngle) => {
      const route = approach(start, k, options, !!lock);
      if (!route) return Infinity;
      const length = k ? Math.min(maxAngle / Math.abs(k), 4 * span + options.tangent) :
        Math.max(minLength, 2 * span + options.tangent);
      const piece = { start: route.end, length, end: advance(route.end, length, k) };
      const s = nearestLength(piece, target);
      add(route, Math.max(route.pieces.length && !lock ? 0 : minLength, s), k);
      return consider(route);
    };
    const maxAngle = options.branch === 'large' ? 1.95 * Math.PI : Math.PI;
    if (!lock) along(0, maxAngle);
    for (const sign of [-1, 1]) {
      const squared = start.curvature * sign < 0 ? 0 : start.curvature ** 2;
      const lo = Math.sqrt(Math.max(0, squared - Math.PI * options.rate));
      const hi = Math.sqrt(squared + Math.PI * options.rate);
      const score = (k) => along(sign * k, maxAngle);
      if (lock) { score(1 / lock); continue; }
      const samples = Array.from({ length: 13 }, (_, i) => lo + (hi - lo) * i / 12)
        .concat(Math.abs(start.curvature)).filter((k) => k >= lo && k <= hi)
        .sort((a, b) => a - b);
      const errors = samples.map(score);
      for (let i = 0; i < samples.length; i++) {
        if (errors[i] > (errors[i - 1] ?? Infinity) || errors[i] > (errors[i + 1] ?? Infinity)) continue;
        score(minimize(samples[i - 1] ?? lo, samples[i + 1] ?? hi, score));
      }
    }
    // For a very close or backward cursor position, the limiting projection
    // can be the beginning of a transition rather than an entire segment.
    const transitionLength = quickTransition(start.curvature, options);
    if (!lock && transitionLength > EPS) {
      const length = Math.min(transitionLength, Math.PI / Math.abs(start.curvature));
      const k = start.curvature * (1 - length / transitionLength);
      const piece = { start, end: advance(start, length, k), length };
      const s = Math.min(length, Math.max(minLength, nearestLength(piece, target)));
      consider(prefixOf({ pieces: [piece] }, s));
    }
  }
  if (!nearest) {
    const start = starts[0];
    const length = start.curvature ? Math.min(minLength, Math.PI / Math.abs(start.curvature)) : minLength;
    const route = { end: start, pieces: [] };
    add(route, length, start.curvature);
    nearest = route;
  }
  return { ...nearest, fallback: 'projected' };
}

function solveQuickSegment(startPoint, starts, target, ends, options, lock, previous) {
  const span = distance(startPoint, target);
  // Radius is advisory. The search bound comes from the largest admissible
  // transition turn at the configured rate, independent of that advisory.
  const limitFor = (settings) => curvatureLimit(settings.rate, [...starts, ...ends]);
  const limit = limitFor(options);
  const maxLength = Math.max(span * (ends.length ? 10 : 6), options.tangent * 2);
  const usable = (routes) => routes.filter((route) =>
    route.pieces.length && (lock || total(route) <= maxLength) &&
    (options.branch === 'large' || Math.max(route.sweep, route.arcSweep || 0) <= FREE_SWEEP ||
      options.branch === 'auto' && starts.some((pose) => pose.contact || pose.road)));
  const choose = (routes) => {
    const candidates = usable(routes);
    const withFlow = options.branch === 'auto' ? candidates.filter((route) =>
      (route.pieces[0].start.flow || 0) >= 0 && (route.target?.flow || 0) >= 0) : candidates;
    return best(withFlow.length ? withFlow : candidates, options);
  };
  const withTransition = (routes) => routes.filter((route) => route.pieces.some(
    (piece) => Math.abs(piece.start.curvature - piece.end.curvature) > 1e-10));
  if (!starts.length) {
    const route = { end: { ...startPoint, angle: bearing(startPoint, target), curvature: 0 },
      pieces: [], sweep: 0 };
    add(route, span, 0);
    return route;
  }
  if (ends.length) {
    const fixed = (settings) => choose(terminalRoutes(starts, ends, settings, limitFor(settings), lock));
    const exact = fixed(options);
    if (exact) return exact;
    if (!lock) {
      const compound = choose(compoundRoutes(starts, ends, options, limit));
      if (compound) return compound;
    }
    const rates = lock ? [] : withTransition(rateRoutes(starts, ends, options))
      .filter((route) => usable([route]).length)
      .sort((a, b) => Math.abs(a.rate - options.rate) - Math.abs(b.rate - options.rate));
    const sample = nearestRate(options, (settings) =>
      choose(withTransition(terminalRoutes(starts, ends, settings, limitFor(settings), lock))),
    rates.length ? Math.abs(rates[0].rate - options.rate) : Infinity);
    const adjusted = sample || rates[0];
    if (adjusted) return { ...adjusted, fallback: 'rate' };
    if (lock) return null; // Resizing may not silently discard the typed radius.

    const k = previous?.start.curvature;
    const adjustable = previous && k === previous.end.curvature
      ? starts.map((pose) => ({ ...pose, contact: {
        parameter: previous.length, direction: 1,
        previous: { piece: previous, min: Math.max(.05, previous.length - span),
          max: Math.max(previous.length, Math.min(previous.length + span,
            k ? Math.PI / Math.abs(k) : Infinity)) },
      } }))
      : starts.filter((pose) => pose.contact?.guide &&
        ['line', 'arc', 'circle'].includes(pose.contact.guide.type));
    const resized = (settings) => {
      if (!adjustable.length) return null;
      const candidates = slidingRoutes(ends.map(reversePose), adjustable.map(reversePose),
        settings, limitFor(settings), span).filter((route) => route.contactShift > 1e-5);
      const route = choose(withTransition(candidates.map(reverseRoute)));
      if (!route) return null;
      const length = route.pieces[0].start.contact?.parameter;
      return adjustable[0].contact.previous && Number.isFinite(length)
        ? { ...route, previous: { ...previous, length,
          end: advance(previous.start, length, previous.start.curvature) } } : route;
    };
    const moved = resized(options);
    if (moved) return { ...moved, fallback: 'length' };
    const combined = nearestRate(options, resized);
    if (combined) return { ...combined, fallback: 'both' };

    const sliding = choose(withTransition(slidingRoutes(starts, ends, options, limit, span)));
    if (sliding) return { ...sliding, fallback: 'other' };
    const reverse = slidingRoutes(ends.map(reversePose), starts.filter((pose) =>
      pose.contact?.guide.type === 'spiral').map(reversePose), options, limit, span).map(reverseRoute);
    const other = choose(withTransition(reverse));
    return other && { ...other, fallback: 'other' };
  }
  const free = (settings) => choose(freeRoutes(starts, target, settings, limitFor(settings), lock));
  const exact = free(options);
  if (exact) return exact;
  const adjusted = nearestRate(options, free);
  return adjusted && { ...adjusted, fallback: 'rate' };
}

export function quickSegment(startPoint, starts, target, ends, options, lock = null,
  previous = null, tracking = null) {
  if (distance(startPoint, target) < EPS) return null;
  const advisorySnap = !lock && !ends.length && target.kind === 'quick-radius';
  if (advisorySnap) lock = options.radius;
  if (lock === 'straight' && starts.length) {
    let nearest = null;
    for (const start of starts) {
      const straight = approach(start, 0, options, true);
      const along = dot(direction(straight.end.angle), minus(target, straight.end));
      add(straight, Math.max(0.05, along), 0);
      const error = distance(straight.end, target);
      if (!nearest || error < nearest.error) nearest = { ...straight, error, sweep: 0 };
    }
    return nearest;
  }
  if (options.transitionControl === 'length')
    options = { ...options, rate: 1 / (options.radius * options.maximumTransitionLength) };
  const solved = solveQuickSegment(startPoint, starts, target, ends, options, lock, previous);
  if (!starts.length) return solved;
  const candidate = solved || projectContinuation(starts, target, options, lock);
  if (!lock && options.radiusStep > 0) {
    const arc = candidate?.pieces.findLast(piece => piece.start.curvature && piece.start.curvature === piece.end.curvature);
    if (arc) {
      const radius = steppedRadius(1 / Math.abs(arc.start.curvature), options.radiusStep);
      // Rebuild the complete transition and arc at the discrete radius.
      // This is independent of snapping and never alters the previous arc.
      const snapped = quickSnap(starts, target, options, Infinity, radius);
      return quickSegment(startPoint, starts, snapped || target, snapped ? [] : ends,
        options, radius, previous, null);
    }
  }
  const prior = tracking?.route;
  if (advisorySnap || !prior?.pieces.length) return candidate;
  const budget = Math.max(tracking.tolerance, tracking.movement * 3);
  const changed = prior.fallback !== candidate.fallback ||
    (prior.target?.contact?.guide?.id || null) !== (candidate.target?.contact?.guide?.id || null);
  if ((changed || prior.fallback || candidate.fallback) && sameGeometry(prior, candidate) > budget) {
    const tracked = trackPreview(prior, target, budget);
    if (tracking.endpointTolerance == null || distance(tracked.end, target) <=
        distance(candidate.end, target) + tracking.endpointTolerance) return tracked;
  }
  return candidate;
}

export function quickGuide(piece, spacing) {
  const { start, end, length } = piece;
  const k = start.curvature;
  if (k !== end.curvature) {
    const count = Math.max(8, Math.min(256, Math.ceil(length / spacing)));
    const points = Array.from({ length: count + 1 }, (_, i) =>
      point(advance(start, length * i / count, k + (end.curvature - k) * i / count)));
    return { type: 'spiral', kind: 'quick', points, startPose: { ...point(start), angle: start.angle },
      pieces: [{ length, k0: k, k1: end.curvature }] };
  }
  if (!k) return { type: 'line', a: point(start), b: point(end) };
  const center = centerOf(start);
  return { type: 'arc', center, radius: 1 / Math.abs(k),
    startAngle: bearing(center, start), endAngle: bearing(center, end), clockwise: k > 0 };
}

export function quickStraightContinuation(segment, options, spacing) {
  if (!segment?.pieces.some(piece => piece.start.curvature &&
    piece.start.curvature === piece.end.curvature)) return null;
  const tail = approach(segment.end, 0, options, true);
  return { end: tail.end, transitions: tail.pieces.map(piece => quickGuide(piece, spacing)) };
}

export function quickArcContinuations(segment, options, radius, spacing, directions = [-1, 1]) {
  if (!segment?.pieces.length) return [];
  return directions.map(sign => {
    const curvature = sign / radius;
    const route = approach(segment.end, curvature, options, true);
    add(route, radius * Math.PI * 0.75, curvature);
    return { direction: sign, guides: route.pieces.map(piece => quickGuide(piece, spacing)) };
  });
}

export function quickContinuationPreviews(segment, options, spacing, preferences, explicitRadius = null) {
  if (!segment?.pieces.length) return { continuation: null, arcs: [] };
  const arc = segment.pieces.findLast(piece => piece.start.curvature && piece.start.curvature === piece.end.curvature);
  const currentDirection = Math.sign(arc?.start.curvature || segment.end.curvature || 0);
  const automatic = preferences.quickPreviewContinuations;
  const directions = [-1, 1].filter(sign => explicitRadius !== null || (automatic && (
    currentDirection === 0 ? preferences.quickPreviewLineToArc :
      sign === currentDirection ? preferences.quickPreviewSameArc : preferences.quickPreviewReverseArc
  )));
  return {
    continuation: automatic && preferences.quickPreviewArcToLine ? quickStraightContinuation(segment, options, spacing) : null,
    arcs: quickArcContinuations(segment, options, explicitRadius ?? options.radius, spacing, directions),
  };
}

export function quickRayEnd(start, view, margin = 0) {
  const u = direction(start.angle);
  const corners = [
    { x: view.x, y: view.y }, { x: view.x + view.w, y: view.y },
    { x: view.x, y: view.y + view.h }, { x: view.x + view.w, y: view.y + view.h },
  ];
  const reach = Math.max(...corners.map(corner => dot(minus(corner, start), u))) + margin;
  return reach > EPS ? { x: start.x + u.x * reach, y: start.y + u.y * reach } : null;
}
