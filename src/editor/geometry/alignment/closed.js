import { transitionLength, transitionReferenceRate } from './transition-length.js';
import { steppedRadius } from './radius-step.js';
import {
  buildAlignment,
  alignmentPoint,
  sampleAlignment,
  validateAlignment,
  distance,
  wrapAngle,
} from './alignment.js';
import { selfIntersects } from '../engineering-connector.js';

export function fitClosedRailway(raw, options) {
  const original = raw.slice(0, -1),
    ps =
      original.length > 128
        ? Array.from({ length: 128 }, (_, i) => original[Math.floor((i * original.length) / 128)])
        : original,
    n = ps.length;
  if (n < 3) throw Error('闭合路径至少需要三个节点');
  const center = ps.reduce((c, p) => ({ x: c.x + p.x / n, y: c.y + p.y / n }), { x: 0, y: 0 });
  let xx = 0,
    xy = 0,
    yy = 0,
    xr = 0,
    yr = 0;
  for (const p of ps) {
    const x = p.x - center.x,
      y = p.y - center.y,
      r = x * x + y * y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xr += x * r;
    yr += y * r;
  }
  const det = xx * yy - xy * xy;
  if (Math.abs(det) > 1e-10) {
    center.x += (xr * yy - yr * xy) / (2 * det);
    center.y += (yr * xx - xr * xy) / (2 * det);
  }
  const sign = Math.sign(ps.reduce((s, p, i) => s + p.x * ps[(i + 1) % n].y - ps[(i + 1) % n].x * p.y, 0)) || 1;
  const r = steppedRadius(Math.max(
      options.minimumRadius,
      ps.reduce((s, p) => s + distance(p, center) / n, 0),
    ), options.radiusStep, options.minimumRadius),
    angle = Math.atan2(ps[0].y - center.y, ps[0].x - center.x);
  const circle = buildAlignment(
      { x: center.x + r * Math.cos(angle), y: center.y + r * Math.sin(angle) },
      angle + (sign * Math.PI) / 2,
      [{ k: sign / r, length: 2 * Math.PI * r }],
      options,
    ),
    candidates = [circle];
  // True Euler/circle fillets are another model, so rectangular and polygonal
  // loops are not forced into a circle when their straight sides are clear.
  for (const factor of [1, 1.5, 2, 3]) {
    const corners = [];
    let valid = true;
    for (let i = 0; i < n; i++) {
      const prev = ps[(i + n - 1) % n],
        v = ps[i],
        next = ps[(i + 1) % n],
        heading = Math.atan2(v.y - prev.y, v.x - prev.x),
        turn = wrapAngle(Math.atan2(next.y - v.y, next.x - v.x) - heading);
      if (Math.abs(turn) < 1e-5) {
        corners.push({ pieces: [], start: v, end: v });
        continue;
      }
      const radius = steppedRadius(
        Math.max(options.minimumRadius * factor, 1 / Math.sqrt(transitionReferenceRate(options) * Math.abs(turn))) * 1.000001,
        options.radiusStep, options.radiusStep
          ? Math.max(options.minimumRadius, 1 / Math.sqrt(transitionReferenceRate(options) * Math.abs(turn)))
          : options.minimumRadius);
      const k = Math.sign(turn) / radius,
        spiral = transitionLength(k, options),
        arc = Math.abs(turn / k) - spiral;
      const local = buildAlignment(
        { x: 0, y: 0 },
        0,
        [
          { k: 0, length: 0 },
          { k, length: Math.max(0, arc) },
          { k: 0, length: 0 },
        ],
        options,
      );
      const tangent = local.end.x / (1 + Math.cos(turn));
      if (!Number.isFinite(tangent) || tangent > Math.min(distance(prev, v), distance(v, next))) {
        valid = false;
        break;
      }
      const start = { x: v.x - Math.cos(heading) * tangent, y: v.y - Math.sin(heading) * tangent };
      const a = buildAlignment(
        start,
        heading,
        [
          { k: 0, length: 0 },
          { k, length: Math.max(0, arc) },
          { k: 0, length: 0 },
        ],
        options,
      );
      corners.push({ ...a, start, end: a.end });
    }
    if (!valid) continue;
    let station = 0,
      pieces = [];
    for (let i = 0; i < n; i++) {
      const c = corners[i],
        next = corners[(i + 1) % n];
      for (const p of c.pieces) {
        pieces.push({ ...p, station });
        station += p.length;
      }
      const length = distance(c.end, next.start),
        heading = Math.atan2(next.start.y - c.end.y, next.start.x - c.end.x);
      if (length < options.minimumTangent) {
        valid = false;
        break;
      }
      pieces.push({ type: 'line', x: c.end.x, y: c.end.y, heading, length, k0: 0, k1: 0, station });
      station += length;
    }
    if (valid)
      candidates.push({
        version: 1,
        pieces,
        length: station,
        end: corners[0].start,
        endHeading: pieces.at(-1).heading,
      });
  }
  const observations = ps.flatMap((p, i) => [
    p,
    { x: (p.x + ps[(i + 1) % n].x) / 2, y: (p.y + ps[(i + 1) % n].y) / 2 },
  ]);
  const cost = (a) => {
    const path = sampleAlignment(a, 0.2);
    if (selfIntersects(path)) return Infinity;
    let sum = 0;
    for (const p of observations) {
      let best = Infinity;
      for (let i = 1; i < path.length; i++) {
        const u = path[i - 1],
          v = path[i],
          dx = v.x - u.x,
          dy = v.y - u.y,
          t = Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, (p.x - u.x - t * dx) ** 2 + (p.y - u.y - t * dy) ** 2);
      }
      sum += best;
    }
    return sum / observations.length;
  };
  candidates.sort((a, b) => cost(a) - cost(b));
  const best = candidates[0];
  validateAlignment(best, options);
  return {
    ...best,
    points: sampleAlignment(best),
    options,
    closed: true,
    curves: best.pieces.filter((p) => p.type === 'arc').length,
    rms: Math.sqrt(cost(best)),
    candidates: candidates.length,
    straightLength: best.pieces.filter((p) => p.type === 'line').reduce((s, p) => s + p.length, 0),
  };
}
