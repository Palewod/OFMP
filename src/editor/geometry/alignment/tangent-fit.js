import { transitionLength, transitionReferenceRate } from './transition-length.js';
import { buildAlignment, distance, sampleAlignment, wrapAngle } from './alignment.js';

// Solve tangent lengths algebraically. Radius is the only searched variable,
// so a feasible single bend cannot get trapped in a multi-variable minimum.
export function tangentCurveCandidates(points, options, constraints = {}) {
  if (!constraints.start || !constraints.end || constraints.start.radius || constraints.end.radius) return [];
  const start = points[0],
    end = points.at(-1),
    heading = constraints.start.heading;
  const turn = wrapAngle(constraints.end.heading - heading),
    angle = Math.abs(turn);
  if (angle < 0.01 || angle > Math.PI * 0.95) return [];
  const dx = end.x - start.x,
    dy = end.y - start.y,
    x = dx * Math.cos(heading) + dy * Math.sin(heading),
    y = -dx * Math.sin(heading) + dy * Math.cos(heading);
  const minimum = Math.max(options.minimumRadius, Math.sqrt(1 / (transitionReferenceRate(options) * angle))) * (1 + 1e-12);
  const make = (radius) => {
    const k = Math.sign(turn) / radius,
      spiral = transitionLength(1 / radius, options),
      arc = Math.max(0, radius * angle - spiral);
    const states = [
        { k: 0, length: 0 },
        { k, length: arc },
        { k: 0, length: 0 },
      ],
      curve = buildAlignment({ x: 0, y: 0 }, 0, states, options);
    const last = (y - curve.end.y) / Math.sin(turn),
      first = x - curve.end.x - last * Math.cos(turn);
    if (first < -1e-6 || last < -1e-6) return null;
    states[0].length = Math.max(0, first);
    states[2].length = Math.max(0, last);
    return buildAlignment(start, heading, states, options);
  };
  if (!make(minimum)) return [];
  let lo = minimum,
    hi = minimum * 2;
  while (make(hi) && hi < Math.max(minimum * 2, distance(start, end) * 100)) hi *= 2;
  for (let i = 0; i < 32; i++) {
    const m = (lo + hi) / 2;
    if (make(m)) lo = m;
    else hi = m;
  }
  const maximum = lo,
    cost = (radius) => {
      const a = make(radius);
      if (!a) return { cost: Infinity };
      const ps = sampleAlignment(a, 0.15);
      let sum = 0;
      for (const p of points) {
        let nearest = Infinity;
        for (let i = 1; i < ps.length; i++) {
          const u = ps[i - 1],
            v = ps[i],
            dx = v.x - u.x,
            dy = v.y - u.y,
            t = Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / (dx * dx + dy * dy || 1)));
          nearest = Math.min(nearest, (p.x - u.x - t * dx) ** 2 + (p.y - u.y - t * dy) ** 2);
        }
        sum += nearest;
      }
      return { cost: sum / points.length, alignment: a };
    };
  const probes = Array.from({ length: 17 }, (_, i) => minimum + ((maximum - minimum) * i) / 16),
    values = probes.map(cost);
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i].cost < values[best].cost) best = i;
  lo = probes[Math.max(0, best - 1)];
  hi = probes[Math.min(16, best + 1)];
  for (let i = 0; i < 20; i++) {
    const a = lo + (hi - lo) / 3,
      b = hi - (hi - lo) / 3;
    if (cost(a).cost < cost(b).cost) hi = b;
    else lo = a;
  }
  return [cost((lo + hi) / 2).alignment, values[best].alignment].filter(Boolean);
}
