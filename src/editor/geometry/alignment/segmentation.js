import { transitionLength } from './transition-length.js';
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// These fits propose whole runs of nodes, rather than fillets at vertices.
// Their geometry is only an initial guess: the final fit adds exact Euler
// transitions and enforces the radius and intervening-tangent constraints.
export function intervalFit(ps, weights, first, last, circle) {
  const origin = ps[first],
    end = ps[last],
    size = distance(origin, end);
  if (size < 1e-5 || (circle && last - first < 2)) return null;
  const points = ps.slice(first, last + 1).map((p) => ({ x: (p.x - origin.x) / size, y: (p.y - origin.y) / size }));
  let cx = 0,
    cy = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
  }
  cx /= points.length;
  cy /= points.length;
  let xx = 0,
    xy = 0,
    yy = 0,
    xr = 0,
    yr = 0,
    rr = 0;
  for (const p of points) {
    const x = p.x - cx,
      y = p.y - cy,
      r = x * x + y * y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xr += x * r;
    yr += y * r;
    rr += r;
  }
  if (!circle) {
    let angle = 0.5 * Math.atan2(2 * xy, xx - yy);
    if (Math.cos(angle) * (end.x - origin.x) + Math.sin(angle) * (end.y - origin.y) < 0) angle += Math.PI;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    let cost = 0,
      previous = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i],
        along = p.x * c + p.y * s;
      if (along < previous - 0.02) return null;
      previous = along;
      cost += ((p.y - cy) * c - (p.x - cx) * s) ** 2 * weights[first + i] ** 2 * size ** 2;
    }
    return { k: 0, length: size, cost };
  }
  const determinant = xx * yy - xy * xy;
  if (Math.abs(determinant) < 1e-12) return null;
  const ox = (xr * yy - yr * xy) / (2 * determinant),
    oy = (yr * xx - xr * xy) / (2 * determinant);
  const radius = Math.sqrt(ox * ox + oy * oy + rr / points.length),
    x = cx + ox,
    y = cy + oy;
  let cost = 0,
    angle = 0,
    previous = Math.atan2(points[0].y - y, points[0].x - x),
    sign = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      a = Math.atan2(p.y - y, p.x - x),
      delta = wrap(a - previous);
    if (i && Math.abs(delta) > 1e-5) {
      if (sign && sign * delta < -0.025) return null;
      if (!sign) sign = Math.sign(delta);
      angle += delta;
    }
    previous = a;
    cost += (Math.hypot(p.x - x, p.y - y) - radius) ** 2 * weights[first + i] ** 2 * size ** 2;
  }
  if (Math.abs(angle) < 0.015 || Math.abs(angle) > Math.PI * 1.8 || !Number.isFinite(radius)) return null;
  return {
    k: Math.sign(angle) / (radius * size),
    length: Math.abs(angle) * radius * size,
    cost,
    center: { x: origin.x + x * size, y: origin.y + y * size },
    radius: radius * size,
  };
}

export function groupedRailwaySeeds(ps, weights, options, sourceLength, fitScale) {
  const n = ps.length,
    intervals = Array.from({ length: n }, () => []),
    arcEdges = Array(n - 1).fill(false);
  for (let i = 0; i < n - 1; i++)
    for (let j = i + 1; j < n; j++) {
      if (j - i > 70 && j !== n - 1 && (j - i) % 25 !== 0) continue;
      intervals[i][j] = [intervalFit(ps, weights, i, j, false), intervalFit(ps, weights, i, j, true)];
      const arc = intervals[i][j][1];
      if (!arc) continue;
      let coherent = true,
        maxTurn = 0,
        weight = 0;
      for (let at = i; at <= j; at++) weight += weights[at] ** 2;
      for (let at = i + 1; at < j; at++) {
        const a = ps[at - 1],
          b = ps[at],
          c = ps[at + 1];
        const turn = wrap(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
        if (turn * Math.sign(arc.k) < -0.05) coherent = false;
        maxTurn = Math.max(maxTurn, Math.abs(turn));
      }
      if (
        coherent &&
        maxTurn < (j - i === 2 ? 0.4 : 1.2) &&
        Math.abs(arc.k) * arc.length > 0.1 &&
        arc.cost / weight < Math.max(fitScale * 0.75, 0.004 / Math.abs(arc.k)) ** 2
      )
        for (let at = i; at < j; at++) arcEdges[at] = true;
    }
  // A marked circular window can straddle the point where a mature bend has
  // already unwound into a long tangent. Do not let that window claim the
  // outgoing, nearly-straight chord as curved support merely because a circle
  // also fits the preceding observations.
  for (let vertex = 2; vertex < ps.length - 1; vertex++) {
    const a = ps[vertex - 1], b = ps[vertex], c = ps[vertex + 1],
      angle = wrap(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)),
      previousA = ps[vertex - 2],
      previousAngle = wrap(Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(a.y - previousA.y, a.x - previousA.x)),
      curvature = Math.abs(angle) / Math.max(1e-9, (distance(a, b) + distance(b, c)) / 2),
      previousCurvature = Math.abs(previousAngle) / Math.max(1e-9, (distance(previousA, a) + distance(a, b)) / 2);
    if (
      angle * previousAngle > 0 &&
      Math.abs(angle) < 0.06 &&
      curvature < 1 / (options.minimumRadius * 12) &&
      curvature < previousCurvature * 0.125
    )
      arcEdges[vertex] = false;
  }
  // Bounded dynamic programming explores different group counts. It cannot
  // create more bends merely because the mouse delivered more events.
  const levels = [Array.from({ length: n }, () => [null, null])];
  levels[0][0][0] = { cost: 0 };
  const descriptions = [],
    seen = new Set(),
    modelComplexity = 0.005 * (options.overview ?? 0.5);
  for (
    let count = 1;
    count <= Math.min(n - 1, Math.max(12, Math.ceil(sourceLength / Math.max(8, options.minimumRadius * 0.35))));
    count++
  ) {
    const level = Array.from({ length: n }, () => [null, null]),
      previous = levels.at(-1);
    for (let j = 1; j < n; j++)
      for (let i = 0; i < j; i++)
        for (let last = 0; last < 2; last++)
          if (previous[i][last])
            for (let kind = 0; kind < 2; kind++) {
              const fit = intervals[i][j]?.[kind];
              if (!fit || (i && !kind && !last)) continue;
              const short = fit.k
                ? Math.max(0, Math.min(sourceLength * 0.06, options.minimumRadius * 0.25) - fit.length) /
                  Math.max(1, sourceLength * 0.06)
                : 0;
              // Generalisation participates in the route partition itself:
              // detail settings lower the per-piece charge, while overview
              // settings raise it. This changes which segmentations are
              // generated, even when the optimizer later has only one viable
              // fit for a particular model order.
              const cost = previous[i][last].cost + fit.cost / fitScale ** 2 + short * 2 + (kind ? 0.5 : 0) + 0.1 + modelComplexity;
              if (!level[j][kind] || cost < level[j][kind].cost) level[j][kind] = { cost, first: i, last, fit };
            }
    levels.push(level);
    for (let ending = 0; ending < 2; ending++) {
      if (!level[n - 1][ending]) continue;
      const runs = [];
      let at = n - 1,
        kind = ending;
      for (let c = count; c > 0; c--) {
        const entry = levels[c][at][kind];
        runs.unshift({ ...entry.fit });
        at = entry.first;
        kind = entry.last;
      }
      const curves = runs.filter((s) => s.k).length;
      if (!curves) continue;
      const signature = runs.map((s) => Math.sign(s.k)).join('|');
      if (seen.has(signature)) continue;
      seen.add(signature);
      // Remove the transition's share from both adjacent plateaus; optimization
      // is free to move the join and vary each group's radius afterwards.
      const ks = runs.map((s) => Math.sign(s.k) * Math.min(Math.abs(s.k), 1 / options.minimumRadius));
      const states = [],
        seed = [];
      runs.forEach((s, i) => {
        const floor = !ks[i] && i && i < runs.length - 1 ? options.minimumTangent : 0;
        states.push({ sign: Math.sign(ks[i]), floor });
        if (ks[i]) seed.push(Math.abs(ks[i]) * options.minimumRadius);
        const before = i ? transitionLength(ks[i] - ks[i - 1], options) / 2 : 0;
        const after = i < runs.length - 1 ? transitionLength(ks[i + 1] - ks[i], options) / 2 : 0;
        seed.push(Math.max(0.001, (s.length - before - after - floor) / sourceLength));
      });
      descriptions.push({
        states,
        seed,
        curves,
        groupCost: level[n - 1][ending].cost,
      });
    }
  }
  const sorted = descriptions.sort((a, b) => a.groupCost - b.groupCost),
    selected = sorted.slice(0, 2);
  for (const n of [1, 2, 3, 4]) {
    const d = sorted.find((d) => d.curves === n);
    if (d && !selected.includes(d)) selected.push(d);
  }
  const bestCount = sorted[0]?.curves || 0;
  for (const n of [bestCount + 1, bestCount + 2, Math.ceil(bestCount * 1.5)]) {
    const d = sorted.find((d) => d.curves >= n);
    if (d && !selected.includes(d)) selected.push(d);
  }
  return { seeds: selected, arcEdges };
}

// An independent curvature-domain seed avoids inheriting a bad partition of
// the positions. Its support is measured in metres, never vertex counts.
export function curvatureRailwaySeed(raw, options) {
  const stations = [0];
  for (let i = 1; i < raw.length; i++) stations.push(stations.at(-1) + distance(raw[i - 1], raw[i]));
  const length = stations.at(-1),
    n = Math.min(700, Math.max(12, Math.ceil(length / Math.max(3, options.minimumRadius * 0.06)))),
    step = length / (n - 1);
  const at = (s) => {
    s = Math.max(0, Math.min(length, s));
    let lo = 0,
      hi = raw.length - 2;
    while (lo < hi) {
      let mid = (lo + hi) >> 1;
      if (stations[mid + 1] < s) lo = mid + 1;
      else hi = mid;
    }
    const f = (s - stations[lo]) / (stations[lo + 1] - stations[lo] || 1);
    return { x: raw[lo].x + (raw[lo + 1].x - raw[lo].x) * f, y: raw[lo].y + (raw[lo + 1].y - raw[lo].y) * f };
  };
  const window = Math.max(step, options.minimumRadius * 0.15),
    headings = [];
  for (let i = 0; i < n; i++) {
    const a = at(i * step - window),
      b = at(i * step + window);
    headings.push(Math.atan2(b.y - a.y, b.x - a.x));
  }
  const curvatures = headings.map((a, i) => {
    const lo = Math.max(0, i - 1),
      hi = Math.min(n - 1, i + 1);
    return Math.max(
      -1 / options.minimumRadius,
      Math.min(1 / options.minimumRadius, wrap(headings[hi] - headings[lo]) / ((hi - lo) * step)),
    );
  });
  const bins = [],
    grid = 1 / (12 * options.minimumRadius);
  for (let i = 1; i < n - 1; i++) {
    const k = [curvatures[i - 1], curvatures[i], curvatures[i + 1]].sort((a, b) => a - b)[1],
      bucket = Math.abs(k) < 1 / (80 * options.minimumRadius) ? 0 : Math.round(k / grid) || Math.sign(k),
      l = i === 1 || i === n - 2 ? step * 1.5 : step,
      last = bins.at(-1);
    if (last && last.bucket === bucket) {
      last.sum += k * l;
      last.length += l;
      last.k = last.bucket ? last.sum / last.length : 0;
    } else bins.push({ bucket, k: bucket ? k : 0, sum: k * l, length: l });
  }
  let changed = true;
  while (changed && bins.length > 1) {
    changed = false;
    for (let i = 0; i < bins.length; i++) {
      const b = bins[i];
      if (b.length >= Math.max(8, options.minimumRadius * 0.2) && bins.length <= 60) continue;
      let near = -1,
        d = Infinity;
      for (const j of [i - 1, i + 1])
        if (bins[j] && (!b.k || !bins[j].k || b.k * bins[j].k > 0)) {
          const e = Math.abs(b.k - bins[j].k);
          if (e < d) {
            d = e;
            near = j;
          }
        }
      if (near < 0) continue;
      const a = Math.min(i, near),
        z = Math.max(i, near),
        x = bins[a],
        y = bins[z],
        l = x.length + y.length,
        k = (x.k * x.length + y.k * y.length) / l;
      bins.splice(a, 2, { bucket: k ? Math.sign(k) : 0, k, sum: k * l, length: l });
      changed = true;
      break;
    }
  }
  for (let i = 1; i < bins.length - 1; i++)
    if (
      !bins[i].k &&
      bins[i].length <
        options.minimumTangent + (transitionLength(bins[i - 1].k, options) + transitionLength(bins[i + 1].k, options)) / 2
    ) {
      bins.splice(i, 1);
      i--;
    }
  if (!bins.some((b) => b.k) || bins.length > 100) return null;
  const states = [],
    seed = [];
  bins.forEach((b, i) => {
    const before = i ? transitionLength(b.k - bins[i - 1].k, options) / 2 : 0,
      after = i + 1 < bins.length ? transitionLength(b.k - bins[i + 1].k, options) / 2 : 0,
      floor = !b.k && i && i < bins.length - 1 ? options.minimumTangent : 0;
    states.push({ sign: Math.sign(b.k), floor });
    if (b.k) seed.push(Math.abs(b.k) * options.minimumRadius);
    seed.push(Math.max(0, (b.length - before - after - floor) / length));
  });
  return { states, seed, curves: bins.filter((b) => b.k).length, curvatureDomain: true };
}
