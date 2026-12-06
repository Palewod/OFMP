import { distance, wrapAngle, closestAlignmentPoint } from './alignment.js';
import { simplifyRailwayPoints } from './partition.js';
import { intervalFit } from './segmentation.js';

// Evidence uses physical scale and accumulated turn, never mouse-event count.
export function railwayBendEvidence(raw, options, noise = 0) {
  const points = simplifyRailwayPoints(raw, Math.max(0.25, noise * 2, Math.min(3, options.minimumRadius * 0.001))),
    runs = [];
  let current = null;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1],
      b = points[i],
      c = points[i + 1],
      ab = distance(a, b),
      bc = distance(b, c),
      ac = distance(a, c),
      cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const angle = wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
    if (Math.abs(angle) < 0.025) continue;
    const radius = (ab * bc * ac) / (2 * Math.abs(cross) || 1e-30),
      sign = Math.sign(angle),
      curvature = Math.abs(angle) / Math.max(1e-9, (ab + bc) / 2),
      previousCurvatures = current?.curvatures || [],
      previousCurvature = previousCurvatures.length
        ? previousCurvatures.slice().sort((a, b) => a - b)[Math.floor(previousCurvatures.length / 2)]
        : Infinity,
      weakTangentContinuation =
        current?.sign === sign &&
        Math.abs(angle) < 0.06 &&
        curvature < 1 / (options.minimumRadius * 12) &&
        curvature < previousCurvature * 0.125;
    if (!current || current.sign !== sign || weakTangentContinuation) {
      if (current) runs.push(current);
      current = { first: i, last: i, angle: 0, sign, radii: [], curvatures: [], nodes: 0 };
    }
    current.last = i;
    current.angle += angle;
    current.radii.push(radius);
    current.curvatures.push(curvature);
    current.nodes++;
  }
  if (current) runs.push(current);
  const station = [0];
  for (let i = 1; i < points.length; i++) station.push(station.at(-1) + distance(points[i - 1], points[i]));
  return runs.flatMap((run) => {
    // The net heading change includes the small opposite turns that were
    // ignored when finding runs. Summing only above-threshold turns gives
    // dense mouse jitter a fictitious accumulated bend.
    run.angle = 0;
    for (let i = run.first; i <= run.last; i++)
      run.angle += wrapAngle(
        Math.atan2(points[i + 1].y - points[i].y, points[i + 1].x - points[i].x) -
          Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x),
      );
    if (run.angle * run.sign <= 0) return [];
    const radii = run.radii.sort((a, b) => a - b),
      radius = radii[Math.floor(radii.length / 2)];
    if (
      Math.abs(run.angle) < 0.18 ||
      (run.nodes < 3 && Math.abs(run.angle) < 0.55) ||
      radius < options.minimumRadius * 0.98 ||
      radii[Math.floor(radii.length * 0.2)] < options.minimumRadius * 0.9
    )
      return [];
    const start = {
        x: (points[run.first - 1].x + points[run.first].x) / 2,
        y: (points[run.first - 1].y + points[run.first].y) / 2,
      },
      end = {
        x: (points[run.last].x + points[run.last + 1].x) / 2,
        y: (points[run.last].y + points[run.last + 1].y) / 2,
      },
      dx = end.x - start.x,
      dy = end.y - start.y,
      chord = distance(start, end);
    let apex = null,
      height = 0,
      at = 0;
    for (let i = run.first; i <= run.last; i++) {
      const h = Math.abs((points[i].x - start.x) * dy - (points[i].y - start.y) * dx) / Math.max(1e-9, chord);
      if (h > height) {
        height = h;
        apex = points[i];
        at = station[i];
      }
    }
    if (!apex || height < Math.max(1, Math.min(2, options.minimumRadius * 0.02), noise * 3)) return [];
    const segment = points.slice(run.first - 1, run.last + 2),
      circle = intervalFit(
        segment,
        segment.map(() => 1 / Math.sqrt(segment.length)),
        0,
        segment.length - 1,
        true,
      );
    const bound = height < radius * 0.2 ? 3 * Math.asin(Math.min(1, chord / (2 * radius))) : Infinity;
    const angle =
      run.sign *
      Math.min(
        Math.abs(run.angle),
        bound,
        circle && Math.sign(circle.k) === run.sign ? Math.abs(circle.k * circle.length) * 1.2 : Infinity,
      );
    if (Math.abs(angle) < 0.18) return [];
    const support =
      run.nodes >= 3 ? [points[run.first], points[Math.floor((run.first + run.last) / 2)], points[run.last]] : [];
    return [
      {
        start,
        end,
        apex,
        support,
        station: at,
        angle,
        sign: run.sign,
        height,
        radius,
        coherence: circle ? Math.sqrt(circle.cost) / height : Infinity,
        anchors: run.nodes >= 3,
      },
    ];
  });
}

export function preservesRailwayBends(alignment, bends, noise = 0) {
  for (const bend of bends) {
    const a = closestAlignmentPoint(alignment, bend.start),
      b = closestAlignmentPoint(alignment, bend.end),
      apex = closestAlignmentPoint(alignment, bend.apex);
    if (!a || !b || !apex) return false;
    if (b.station < a.station - 1e-3) return false;
    let turn = 0;
    for (const p of alignment.pieces) {
      const lo = Math.max(0, a.station - p.station),
        hi = Math.min(p.length, b.station - p.station);
      if (hi <= lo) continue;
      const slope = (p.k1 - p.k0) / p.length;
      turn += p.k0 * (hi - lo) + (slope * (hi * hi - lo * lo)) / 2;
    }
    // Preserve the actual bow and its shoulders. A net-angle comparison alone
    // rejects a correctly placed bend when its transition extends across the
    // approximate region endpoints, particularly with sparse/jittered input.
    if (turn * bend.sign < Math.abs(bend.angle) * 0.25) return false;
    if (apex.d > Math.max(noise * 3 + 0.3, bend.height * 0.55)) return false;
    for (const p of bend.support || [])
      if (closestAlignmentPoint(alignment, p).d > Math.max(noise * 3 + 0.3, bend.height * 0.95)) return false;
  }
  return true;
}

export function addBendObservations(points, weights, bends) {
  const station = [0];
  for (let i = 1; i < points.length; i++) station.push(station.at(-1) + distance(points[i - 1], points[i]));
  const records = points.map((point, i) => ({ point, weight: weights[i], station: station[i] }));
  for (const bend of bends)
    if (bend.anchors)
      for (const point of [bend.apex, ...(bend.support || [])]) {
        const weight = point === bend.apex ? 1.2 : 0.6,
          same = records.find((r) => distance(r.point, point) < 1e-6);
        if (same) {
          same.weight = Math.max(same.weight, weight);
          continue;
        }
        let best = Infinity,
          at = 0;
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1],
            b = points[i],
            dx = b.x - a.x,
            dy = b.y - a.y,
            t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1))),
            d = Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
          if (d < best) {
            best = d;
            at = station[i - 1] + t * (station[i] - station[i - 1]);
          }
        }
        records.push({ point, weight, station: at });
      }
  records.sort((a, b) => a.station - b.station);
  return { points: records.map((r) => r.point), weights: records.map((r) => r.weight) };
}
export function representsBendSigns(states, bends) {
  const signs = states
    .map((s) => s.sign)
    .filter(Boolean)
    .filter((s, i, a) => i === 0 || s !== a[i - 1]);
  let i = 0,
    last = 0;
  for (const bend of bends) {
    if (bend.sign === last) continue;
    while (i < signs.length && signs[i] !== bend.sign) i++;
    if (i === signs.length) return false;
    last = bend.sign;
    i++;
  }
  return true;
}
