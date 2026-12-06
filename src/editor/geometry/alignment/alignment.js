import { transitionLength } from './transition-length.js';
import { eulerEnd } from '../engineering-connector.js';

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// The persisted representation is analytic. Sampling is exclusively for SVG,
// hit testing and fitting observations; it never defines a different curve.
export function advance(pose, length, k0, k1 = k0) {
  if (!(length > 1e-10)) return { ...pose };
  if (Math.abs(k1 - k0) > 1e-15) return eulerEnd(pose, length, k0, k1);
  if (Math.abs(k0) < 1e-14)
    return {
      x: pose.x + length * Math.cos(pose.angle),
      y: pose.y + length * Math.sin(pose.angle),
      angle: pose.angle,
    };
  const a = pose.angle + length * k0;
  return {
    x: pose.x + (Math.sin(a) - Math.sin(pose.angle)) / k0,
    y: pose.y + (Math.cos(pose.angle) - Math.cos(a)) / k0,
    angle: a,
  };
}

export function buildAlignment(start, heading, states, rate) {
  let pose = { ...start, angle: heading },
    station = 0;
  const pieces = [];
  const append = (length, k0, k1) => {
    if (length < 1e-8) return;
    const type = Math.abs(k1 - k0) > 1e-14 ? 'spiral' : Math.abs(k0) < 1e-13 ? 'line' : 'arc';
    const piece = {
      type,
      x: pose.x,
      y: pose.y,
      heading: pose.angle,
      length,
      k0,
      k1,
      station,
    };
    pieces.push(piece);
    pose = advance(pose, length, k0, k1);
    station += length;
  };
  for (let i = 0; i < states.length; i++) {
    const state = states[i];
    if (i) append(transitionLength(state.k - states[i - 1].k, rate), states[i - 1].k, state.k);
    append(state.length, state.k, state.k);
  }
  return {
    version: 1,
    pieces,
    length: station,
    end: { x: pose.x, y: pose.y },
    endHeading: pose.angle,
  };
}

export function alignmentPoint(piece, s) {
  const t = Math.max(0, Math.min(piece.length, s));
  return advance(
    { x: piece.x, y: piece.y, angle: piece.heading },
    t,
    piece.k0,
    piece.k0 + ((piece.k1 - piece.k0) * t) / piece.length,
  );
}

export function closestAlignmentPoint(alignment, q) {
  let best = null;
  for (const p of alignment.pieces) {
    let s = 0;
    if (p.type === 'line') s = (q.x - p.x) * Math.cos(p.heading) + (q.y - p.y) * Math.sin(p.heading);
    else if (p.type === 'arc') {
      const cx = p.x - Math.sin(p.heading) / p.k0,
        cy = p.y + Math.cos(p.heading) / p.k0;
      let angle = wrapAngle(Math.atan2(q.y - cy, q.x - cx) - Math.atan2(p.y - cy, p.x - cx));
      if (angle * p.k0 < 0) angle += Math.sign(p.k0) * Math.PI * 2;
      s = angle / p.k0;
    } else {
      let d = Infinity;
      for (let i = 0; i <= 20; i++) {
        const at = (p.length * i) / 20,
          v = alignmentPoint(p, at),
          error = distance(v, q);
        if (error < d) {
          d = error;
          s = at;
        }
      }
      for (let i = 0; i < 8; i++) {
        const v = alignmentPoint(p, s),
          dx = v.x - q.x,
          dy = v.y - q.y,
          k = p.k0 + ((p.k1 - p.k0) * s) / p.length;
        s = Math.max(
          0,
          Math.min(
            p.length,
            s -
              (dx * Math.cos(v.angle) + dy * Math.sin(v.angle)) /
                (1 + k * (-dx * Math.sin(v.angle) + dy * Math.cos(v.angle)) || 1),
          ),
        );
      }
    }
    for (const at of [0, p.length, Math.max(0, Math.min(p.length, s))]) {
      const point = alignmentPoint(p, at),
        d = distance(point, q);
      if (!best || d < best.d) best = { ...point, d, station: p.station + at };
    }
  }
  return best;
}

export function alignmentStates(parts) {
  const states = [];
  for (const part of parts)
    for (const p of part.pieces) {
      if (!states.length || Math.abs(states.at(-1).k - p.k0) > 1e-12) states.push({ k: p.k0, length: 0 });
      if (p.type === 'spiral') {
        // Zero-length plateaus still carry a curvature extremum; dropping one
        // erases a bend made of two Euler transitions with no circular plateau.
        if (Math.abs(states.at(-1).k - p.k1) > 1e-12) states.push({ k: p.k1, length: 0 });
      } else states.at(-1).length += p.length;
    }
  return states;
}

export function joinAlignmentParts(parts, start, end, rate, minimumTangent = 0) {
  const states = alignmentStates(parts);
  const floors = states.map((s, i) =>
    Math.abs(s.k) < 1e-12 && s.length > 1e-8 && i > 0 && i < states.length - 1 ? minimumTangent : 0,
  );
  const scaled = (t) =>
    states.map((s, i) => ({
      ...s,
      length: floors[i] + Math.max(0, s.length - floors[i]) * t,
    }));
  const chord = distance(start, end),
    at = (t) => buildAlignment({ x: 0, y: 0 }, 0, scaled(t), rate);
  let t = 1;
  for (let i = 0; i < 9; i++) {
    const a = at(t),
      f = Math.hypot(a.end.x, a.end.y) - chord;
    if (Math.abs(f) < 1e-7) break;
    const b = at(t + 1e-5),
      df = (Math.hypot(b.end.x, b.end.y) - Math.hypot(a.end.x, a.end.y)) / 1e-5;
    if (Math.abs(df) < 1e-7) return null;
    t -= Math.max(-0.01, Math.min(0.01, f / df));
  }
  if (!(t > 0.9 && t < 1.1)) return null;
  const local = at(t);
  if (Math.abs(Math.hypot(local.end.x, local.end.y) - chord) > 1e-4) return null;
  const heading = Math.atan2(end.y - start.y, end.x - start.x) - Math.atan2(local.end.y, local.end.x);
  return buildAlignment(start, heading, scaled(t), rate);
}

export function sampleAlignment(alignment, error = 0.06, maxPoints = 12000) {
  const result = [];
  for (const piece of alignment.pieces) {
    const curvature = Math.max(Math.abs(piece.k0), Math.abs(piece.k1));
    const step = curvature > 1e-14 ? Math.sqrt((8 * Math.max(0.002, error)) / curvature) : piece.length;
    const count = Math.max(1, Math.ceil(piece.length / Math.max(0.01, step)));
    if (result.length + count > maxPoints) throw Error('线路过长，请分段调整线形');
    if (!result.length) result.push({ x: piece.x, y: piece.y });
    for (let i = 1; i <= count; i++) {
      const p = alignmentPoint(piece, (piece.length * i) / count);
      result.push({ x: p.x, y: p.y });
    }
  }
  return result;
}

export function validateAlignment(alignment, options) {
  let previous = null;
  for (let i = 0; i < alignment.pieces.length; i++) {
    const p = alignment.pieces[i];
    if (![p.x, p.y, p.heading, p.length, p.k0, p.k1].every(Number.isFinite) || p.length <= 0)
      throw Error('铁路拟合结果包含无效几何');
    const pinnedStart = options.pinnedStartCurvature,
      pinnedEnd = options.pinnedEndCurvature;
    const inherited =
      (i === 0 && p.type === 'arc' && Math.abs(p.k0 - pinnedStart) < 1e-10) ||
      (i === alignment.pieces.length - 1 && p.type === 'arc' && Math.abs(p.k1 - pinnedEnd) < 1e-10) ||
      (i === 1 &&
        p.type === 'spiral' &&
        Math.abs(p.k0 - pinnedStart) < 1e-10 &&
        Math.abs(p.k1) <= 1 / options.minimumRadius) ||
      (i === alignment.pieces.length - 2 &&
        p.type === 'spiral' &&
        Math.abs(p.k1 - pinnedEnd) < 1e-10 &&
        Math.abs(p.k0) <= 1 / options.minimumRadius);
    if (!inherited && Math.max(Math.abs(p.k0), Math.abs(p.k1)) > (1 + 1e-9) / options.minimumRadius)
      throw Error('拟合结果不满足最小曲线半径');
    if (p.type === 'spiral') {
      if (options.transitionControl === 'length') {
        if (p.length > options.maximumTransitionLength + 1e-6)
          throw Error('拟合结果超过最大缓和曲线长度');
      } else {
        const rate = Math.abs(p.k1 - p.k0) / p.length;
        const difference = rate - options.curvatureRate;
        if ((options.variableRate ? difference : Math.abs(difference)) > options.curvatureRate * 1e-8)
          throw Error('拟合结果不满足缓和曲线变化率');
      }
    }
    if (p.type === 'line' && i && i < alignment.pieces.length - 1 && p.length < options.minimumTangent - 1e-6)
      throw Error('拟合结果不满足最小夹直线长度');
    if (previous) {
      const end = alignmentPoint(previous, previous.length);
      if (
        distance(end, p) > 1e-4 ||
        Math.abs(wrapAngle(end.angle - p.heading)) > 1e-7 ||
        Math.abs(previous.k1 - p.k0) > 1e-10
      )
        throw Error('拟合结果的连接不连续');
    }
    previous = p;
  }
  return true;
}
