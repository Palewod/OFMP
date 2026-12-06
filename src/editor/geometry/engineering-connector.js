import { engineeringDesign, isCircularGuide, angleOnArc } from './engineering-alignment.js';

const TAU = Math.PI * 2;
const GL = [
  [-0.9602898564975363, 0.1012285362903763],
  [-0.7966664774136267, 0.2223810344533745],
  [-0.525532409916329, 0.3137066458778873],
  [-0.1834346424956498, 0.362683783378362],
  [0.1834346424956498, 0.362683783378362],
  [0.525532409916329, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745],
  [0.9602898564975363, 0.1012285362903763],
];
const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

const candidateKindOrder = { single: 0, composite: 1, double: 2 };

// Prefer one Euler piece. Without one, show a composite by default while
// keeping two-piece Euler solutions available; compare extent within a kind.
export function compareEngineeringCandidates(a, b) {
  const clickedDifference = (b.clickedSupportCount ?? 0) - (a.clickedSupportCount ?? 0);
  if (clickedDifference) return clickedDifference;
  const kindDifference = (candidateKindOrder[a.kind] ?? 4) -
    (candidateKindOrder[b.kind] ?? 4);
  if (kindDifference) return kindDifference;
  if (Boolean(a.hasBothContacts) !== Boolean(b.hasBothContacts))
    return a.hasBothContacts ? -1 : 1;
  const extensionDifference = (a.extension ?? Infinity) -
    (b.extension ?? Infinity);
  if (Number.isFinite(extensionDifference) &&
    Math.abs(extensionDifference) > 1e-4) return extensionDifference;
  return (a.score ?? Infinity) - (b.score ?? Infinity);
}

// A guide has an unbounded analytic support and a separate visible interval.
// Parameters are metres along the support, including for a circular guide.
export function bindEngineeringSpiral(guide, from, to, start, end) {
  if (!from || !to || from.id === to.id) return guide;
  const supports = [from, to], poses = [start, end];
  guide.from = from.id;
  guide.to = to.id;
  guide.contacts = poses.map(({ x, y }, i) => ({
    point: { x, y }, parameter: guideParameter(supports[i], poses[i]),
  }));
  guide.directions = guide.contacts.map(({ parameter }, i) =>
    Math.cos(guidePose(supports[i], parameter).angle - poses[i].angle) < 0 ? -1 : 1);
  guide.controls = guide.contacts.map(({ point }, i) => ({ ...point, guideId: supports[i].id }));
  return guide;
}

export function guidePose(guide, parameter, direction = 1) {
  if (guide.type === 'spiral') {
    const pieces = guide.pieces || [];
    const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
    if (!pieces.length || !guide.points?.length) return null;
    const first = guide.points[0], next = guide.points[1] || first;
    const firstStep = length(first, next), initial = pieces[0];
    let pose = guide.startPose || { x: first.x, y: first.y,
      angle: Math.atan2(next.y - first.y, next.x - first.x) -
        initial.k0 * firstStep / 2 -
        (initial.k1 - initial.k0) * firstStep ** 2 /
          (6 * initial.length) };
    if (parameter < 0 || parameter > total) {
      const edge = parameter < 0 ? guidePose(guide, 0) : guidePose(guide, total);
      const delta = parameter < 0 ? parameter : parameter - total;
      pose = { x: edge.x + Math.cos(edge.angle) * delta,
        y: edge.y + Math.sin(edge.angle) * delta,
        angle: edge.angle, curvature: edge.curvature };
    } else {
      let remaining = parameter;
      for (const piece of pieces) {
        const step = Math.min(remaining, piece.length);
        if (step > 0) pose = eulerEnd(pose, step, piece.k0,
          piece.k0 + (piece.k1 - piece.k0) * step / piece.length);
        if (remaining <= piece.length) {
          pose = { ...pose, curvature: piece.k0 +
            (piece.k1 - piece.k0) * step / piece.length };
          break;
        }
        remaining -= piece.length;
      }
    }
    return { ...pose, angle: pose.angle + (direction < 0 ? Math.PI : 0),
      curvature: pose.curvature * direction };
  }
  if (isCircularGuide(guide)) {
    const angle = parameter / guide.radius;
    return { x: guide.center.x + guide.radius * Math.cos(angle),
      y: guide.center.y + guide.radius * Math.sin(angle),
      angle: angle + direction * Math.PI / 2, curvature: direction / guide.radius };
  }
  const d = length(guide.a, guide.b);
  if (d < 1e-9) return null;
  const ux = (guide.b.x - guide.a.x) / d;
  const uy = (guide.b.y - guide.a.y) / d;
  return { x: guide.a.x + ux * parameter, y: guide.a.y + uy * parameter,
    angle: Math.atan2(uy, ux) + (direction < 0 ? Math.PI : 0), curvature: 0 };
}

export function guideParameter(guide, point) {
  if (guide.type === 'spiral') {
    const points = guide.points || [];
    const total = (guide.pieces || []).reduce((sum, piece) => sum + piece.length, 0);
    let traveled = 0, best = { distance: Infinity, parameter: 0 };
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const size = Math.hypot(dx, dy);
      if (size < 1e-9) continue;
      const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) /
        (size * size), 0, 1);
      const distance = Math.hypot(point.x - a.x - t * dx,
        point.y - a.y - t * dy);
      if (distance < best.distance) best = { distance,
        parameter: traveled + t * size };
      traveled += size;
    }
    return traveled > 0 ? best.parameter * total / traveled : 0;
  }
  if (isCircularGuide(guide)) return Math.atan2(point.y - guide.center.y,
    point.x - guide.center.x) * guide.radius;
  const dx = guide.b.x - guide.a.x, dy = guide.b.y - guide.a.y;
  const d = Math.hypot(dx, dy);
  return d < 1e-9 ? 0 : ((point.x - guide.a.x) * dx +
    (point.y - guide.a.y) * dy) / d;
}

export function guideContains(guide, parameter, tolerance = 1e-5) {
  if (guide.type === 'spiral') return parameter >= -tolerance &&
    parameter <= guide.pieces.reduce((sum, piece) => sum + piece.length, 0) + tolerance;
  if (guide.type === 'circle') return true;
  if (guide.type === 'arc') return angleOnArc(guide, parameter / guide.radius);
  return parameter >= -tolerance && parameter <= length(guide.a, guide.b) + tolerance;
}

// Rank finite references by the amount of visible geometry that would need
// extending. Circular supports have no finite boundary.
export function guideExtension(guide, parameter) {
  if (guide.type === 'spiral') {
    const total = guide.pieces.reduce((sum, piece) => sum + piece.length, 0);
    return Math.max(0, -parameter, parameter - total);
  }
  if (guide.type === 'circle') return 0;
  if (guide.type === 'line')
    return Math.max(0, -parameter, parameter - length(guide.a, guide.b));
  if (guideContains(guide, parameter)) return 0;
  const angle = parameter / guide.radius;
  const positive = (value) => (value % TAU + TAU) % TAU;
  return guide.radius * (guide.clockwise
    ? Math.min(positive(guide.startAngle - angle),
      positive(angle - guide.endAngle))
    : Math.min(positive(angle - guide.startAngle),
      positive(guide.endAngle - angle)));
}

export function eulerEnd(start, distance, k0, k1) {
  // Eight-point quadrature per at most half turn retains accuracy for large
  // circles and long loops without sampling hundreds of visible points.
  const count = Math.max(1, Math.ceil(distance * Math.max(Math.abs(k0), Math.abs(k1)) / Math.PI));
  let x = start.x, y = start.y;
  for (let segment = 0; segment < count; segment++) {
    const from = distance * segment / count, to = distance * (segment + 1) / count;
    for (const [node, weight] of GL) {
      const s = from + (node + 1) * (to - from) / 2;
      const angle = start.angle + k0 * s + (k1 - k0) * s * s / (2 * distance);
      x += weight * (to - from) * Math.cos(angle) / 2;
      y += weight * (to - from) * Math.sin(angle) / 2;
    }
  }
  return { x, y, angle: start.angle + distance * (k0 + k1) / 2 };
}

function solveLinear(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++)
      if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row;
    if (Math.abs(a[pivot][column]) < 1e-12) return null;
    [a[column], a[pivot]] = [a[pivot], a[column]];
    const divisor = a[column][column];
    for (let c = column; c <= n; c++) a[column][c] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = a[row][column];
      for (let c = column; c <= n; c++) a[row][c] -= factor * a[column][c];
    }
  }
  return a.map((row) => row[n]);
}

function optimize(seed, residual, scales, valid, iterations = 45) {
  let values = seed.slice();
  let damping = 1e-3;
  let errors = residual(values);
  if (!errors?.every(Number.isFinite)) return null;
  let cost = errors.reduce((sum, error) => sum + error * error, 0);
  for (let iteration = 0; iteration < iterations; iteration++) {
    const columns = values.map((value, index) => {
      const step = Math.max(1e-5, Math.abs(value) * 1e-5, scales[index] * 1e-5);
      const trial = values.slice(); trial[index] += step;
      const e = residual(trial);
      return e?.every(Number.isFinite) ? e.map((item, row) => (item - errors[row]) / step) : null;
    });
    if (columns.some((column) => !column)) break;
    const normal = columns.map((left, i) => columns.map((right, j) =>
      left.reduce((sum, item, row) => sum + item * right[row], 0) +
      (i === j ? damping / (scales[i] * scales[i]) : 0)));
    const gradient = columns.map((column) => -column.reduce((sum, item, row) =>
      sum + item * errors[row], 0));
    const delta = solveLinear(normal, gradient);
    if (!delta) break;
    let accepted = false;
    for (const factor of [1, 0.5, 0.25, 0.125, 0.0625]) {
      const trial = values.map((value, i) => value + factor * delta[i]);
      if (!valid(trial)) continue;
      const next = residual(trial);
      if (!next?.every(Number.isFinite)) continue;
      const nextCost = next.reduce((sum, error) => sum + error * error, 0);
      if (nextCost < cost) {
        values = trial; errors = next; cost = nextCost;
        damping = Math.max(1e-8, damping * 0.5);
        accepted = true;
        break;
      }
    }
    if (!accepted) damping = Math.min(1e8, damping * 8);
    if (cost < 1e-12 || damping >= 1e8) break;
  }
  return { values, errors, cost };
}

function sampled(start, pieces, spacing) {
  const points = [{ x: start.x, y: start.y }];
  let pose = start;
  for (const { length: distance, k0, k1 } of pieces) {
    const count = Math.max(2, Math.min(2048,
      Math.ceil(distance / Math.max(0.25, spacing))));
    for (let index = 1; index <= count; index++) {
      const s = distance * index / count;
      const at = eulerEnd(pose, s, k0, k0 + (k1 - k0) * s / distance);
      points.push({ x: at.x, y: at.y });
    }
    pose = eulerEnd(pose, distance, k0, k1);
  }
  return points;
}

function segmentCross(a, b, c, d) {
  const cross = (u, v) => u.x * v.y - u.y * v.x;
  const ab = { x: b.x - a.x, y: b.y - a.y };
  const cd = { x: d.x - c.x, y: d.y - c.y };
  const divisor = cross(ab, cd);
  if (Math.abs(divisor) < 1e-10) return false;
  const ac = { x: c.x - a.x, y: c.y - a.y };
  const t = cross(ac, cd) / divisor, u = cross(ac, ab) / divisor;
  return t > 1e-5 && t < 1 - 1e-5 && u > 1e-5 && u < 1 - 1e-5;
}

export function selfIntersects(points) {
  if (points.length < 4) return false;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const cellSize = Math.max(0.25, Math.max(maxX - minX, maxY - minY) /
    Math.sqrt(points.length));
  const cells = new Map();
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const left = Math.floor((Math.min(a.x, b.x) - minX) / cellSize);
    const right = Math.floor((Math.max(a.x, b.x) - minX) / cellSize);
    const top = Math.floor((Math.min(a.y, b.y) - minY) / cellSize);
    const bottom = Math.floor((Math.max(a.y, b.y) - minY) / cellSize);
    const checked = new Set();
    for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
      const key = `${x},${y}`;
      const nearby = cells.get(key) || [];
      for (const j of nearby) {
        if (i - j <= 1 || checked.has(j)) continue;
        checked.add(j);
        if (segmentCross(a, b, points[j - 1], points[j])) return true;
      }
      nearby.push(i);
      cells.set(key, nearby);
    }
  }
  return false;
}

function candidate(guideA, guideB, values, directions, pieceCount, spacing, design) {
  const [u, v] = values;
  const start = guidePose(guideA, u, directions[0]);
  const end = guidePose(guideB, v, directions[1]);
  if (!start || !end) return null;
  const pieces = pieceCount === 1
    ? [{ length: values[2], k0: start.curvature, k1: end.curvature }]
    : [{ length: values[2], k0: start.curvature, k1: values[4] },
      { length: values[3], k0: values[4], k1: end.curvature }];
  if (pieces.some((piece) => piece.length < 0.05 || piece.length > design.maximumTransitionLength + 1e-6)) return null;
  const points = sampled(start, pieces, spacing);
  if (selfIntersects(points)) return null;
  const required = Math.max(...pieces.map((piece) => design.minimumSpiral(piece.k0, piece.k1)));
  const shortfall = design.transitionControl === 'rate' && pieces.some((piece) =>
    piece.length < design.minimumSpiral(piece.k0, piece.k1));
  const hasBothContacts = guideContains(guideA, u,
    guideA.type === 'spiral' ? 0.05 : 1e-5) && guideContains(guideB, v,
    guideB.type === 'spiral' ? 0.05 : 1e-5);
  return { kind: pieceCount === 1 ? 'single' : 'double',
    guideIds: [guideA.id, guideB.id],
    startPose: { x: start.x, y: start.y, angle: start.angle },
    directions, contacts: [{ parameter: u, point: { x: start.x, y: start.y } },
      { parameter: v, point: { x: end.x, y: end.y } }],
    pieces, points, controlCount: pieceCount === 1 ? 0 : 2,
    controls: pieceCount === 1 ? [] : [
      { x: start.x, y: start.y, guideId: guideA.id, parameter: u },
      { x: end.x, y: end.y, guideId: guideB.id, parameter: v },
    ],
    warnings: shortfall ? [`缓和段短于设计参考值 ${required.toFixed(1)} m`] : [],
    hasBothContacts };
}

function lineCrossing(first, second) {
  const ax = first.b.x - first.a.x, ay = first.b.y - first.a.y;
  const bx = second.b.x - second.a.x, by = second.b.y - second.a.y;
  const denominator = ax * by - ay * bx;
  if (Math.abs(denominator) < 1e-9 * Math.hypot(ax, ay) * Math.hypot(bx, by))
    return null;
  const dx = second.a.x - first.a.x, dy = second.a.y - first.a.y;
  const t = (dx * by - dy * bx) / denominator;
  return { x: first.a.x + t * ax, y: first.a.y + t * ay };
}

function crossingPoints(first, second) {
  const results = [];
  const add = (point) => {
    if (Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
      !results.some((prior) => length(prior, point) < 0.05))
      results.push(point);
  };
  if (first.type === 'spiral' || second.type === 'spiral') {
    const parts = (guide) => guide.type === 'spiral'
      ? guide.points.slice(1).map((b, i) => ({ type: 'line',
        a: guide.points[i], b })) : [guide];
    for (const a of parts(first)) for (const b of parts(second))
      for (const point of crossingPoints(a, b))
        if ((first.type !== 'spiral' || guideContains(a,
          guideParameter(a, point), 0.02)) &&
          (second.type !== 'spiral' || guideContains(b,
            guideParameter(b, point), 0.02))) add(point);
    return results;
  }
  if (first.type === 'line' && second.type === 'line') {
    add(lineCrossing(first, second));
  } else if (first.type === 'line' || second.type === 'line') {
    const line = first.type === 'line' ? first : second;
    const circle = first.type === 'line' ? second : first;
    const dx = line.b.x - line.a.x, dy = line.b.y - line.a.y;
    const divisor = dx * dx + dy * dy;
    if (divisor < 1e-12) return [];
    const t = ((circle.center.x - line.a.x) * dx +
      (circle.center.y - line.a.y) * dy) / divisor;
    const foot = { x: line.a.x + t * dx, y: line.a.y + t * dy };
    const h2 = circle.radius ** 2 - length(foot, circle.center) ** 2;
    if (h2 >= 0) {
      const h = Math.sqrt(h2 / divisor);
      add({ x: foot.x + h * dx, y: foot.y + h * dy });
      add({ x: foot.x - h * dx, y: foot.y - h * dy });
    }
  } else {
    const d = length(first.center, second.center);
    if (d > 1e-9 && d <= first.radius + second.radius &&
      d >= Math.abs(first.radius - second.radius)) {
      const along = (first.radius ** 2 - second.radius ** 2 + d * d) / (2 * d);
      const across = Math.sqrt(Math.max(0, first.radius ** 2 - along ** 2));
      const ux = (second.center.x - first.center.x) / d;
      const uy = (second.center.y - first.center.y) / d;
      const middle = { x: first.center.x + along * ux,
        y: first.center.y + along * uy };
      add({ x: middle.x - across * uy, y: middle.y + across * ux });
      add({ x: middle.x + across * uy, y: middle.y - across * ux });
    }
  }
  // Crossings seed the support geometry. Visibility is ranked later by
  // extension distance, so trimming the seed here loses valid transitions.
  return results;
}

// A line-to-line turn has four directed branches. For each branch the chosen
// circular radius determines both symmetric Euler transitions and the arc;
// the arc centre is the single movable control on the angle bisector.
function lineTurnCandidates(first, second, clickA, clickB, design, spacing,
  preferredCenterPoint = null, preferredRadius = null) {
  const crossing = lineCrossing(first, second);
  if (!crossing) return [];
  const directions = [-1, 1];
  const output = [];
  for (const da of directions) for (const db of directions) {
    const a = guidePose(first, 0, da), b = guidePose(second, 0, db);
    const turn = wrap(b.angle - a.angle);
    if (Math.abs(turn) < 1e-4 || Math.abs(turn) > Math.PI - 1e-4) continue;
    const sign = Math.sign(turn);
    const axisA = { x: Math.cos(a.angle), y: Math.sin(a.angle) };
    const axisB = { x: Math.cos(b.angle), y: Math.sin(b.angle) };
    const bisector = { x: -axisA.x + axisB.x, y: -axisA.y + axisB.y };
    const bisectorLength = Math.hypot(bisector.x, bisector.y);
    bisector.x /= bisectorLength; bisector.y /= bisectorLength;
    const build = (radius, includePoints = true) => {
      const curvature = sign / radius;
      const reference = design.minimumSpiral(0, curvature);
      const transition = Math.min(radius * Math.abs(turn) * 0.8,
        design.transitionControl === 'length' ? reference : Math.max(radius * 0.15, reference));
      const arcTurn = turn - curvature * transition;
      if (Math.abs(arcTurn) < 1e-5) return null;
      const localStart = { x: 0, y: 0, angle: a.angle };
      const firstEnd = eulerEnd(localStart, transition, 0, curvature);
      const normal = { x: -Math.sin(firstEnd.angle),
        y: Math.cos(firstEnd.angle) };
      const center = { x: firstEnd.x + normal.x / curvature,
        y: firstEnd.y + normal.y / curvature };
      const radial = { x: firstEnd.x - center.x,
        y: firstEnd.y - center.y };
      const rotated = (fraction) => {
        const angle = arcTurn * fraction;
        return { x: center.x + radial.x * Math.cos(angle) -
          radial.y * Math.sin(angle),
        y: center.y + radial.x * Math.sin(angle) +
          radial.y * Math.cos(angle) };
      };
      const arcEndPoint = rotated(1);
      const arcEnd = { ...arcEndPoint,
        angle: firstEnd.angle + arcTurn };
      const end = eulerEnd(arcEnd, transition, curvature, 0);
      const sum = { x: axisA.x + axisB.x,
        y: axisA.y + axisB.y };
      const tangentDistance = (end.x * sum.x + end.y * sum.y) /
        Math.max(1e-12, sum.x * sum.x + sum.y * sum.y);
      if (!(tangentDistance > 0)) return null;
      const origin = { x: crossing.x - axisA.x * tangentDistance,
        y: crossing.y - axisA.y * tangentDistance };
      const place = (point) => ({ x: origin.x + point.x,
        y: origin.y + point.y });
      const arcCenter = place(center);
      if (!includePoints) return { center: arcCenter };
      const startPose = { ...origin, angle: a.angle };
      const firstPoints = sampled(startPose,
        [{ length: transition, k0: 0, k1: curvature }], spacing);
      const arcCount = Math.max(2, Math.min(2048,
        Math.ceil(Math.abs(arcTurn) * radius / Math.max(0.25, spacing))));
      const arcPoints = Array.from({ length: arcCount }, (_, index) =>
        place(rotated((index + 1) / arcCount)));
      const secondPoints = sampled({ ...place(arcEnd),
        angle: arcEnd.angle },
      [{ length: transition, k0: curvature, k1: 0 }], spacing).slice(1);
      const points = [...firstPoints, ...arcPoints, ...secondPoints];
      const contactA = points[0], contactB = points.at(-1);
      return { center: arcCenter, points, startPose, radius, transition,
        arcTurn, tangentDistance, contactA, contactB };
    };
    let radius = Number.isFinite(preferredRadius) && preferredRadius > 0
      ? preferredRadius
      : Math.max(design.minimumRadius,
        Math.min(length(clickA, crossing), length(clickB, crossing)) * 0.7);
    if (preferredCenterPoint) {
      const requested = Math.max(0.2,
        (preferredCenterPoint.x - crossing.x) * bisector.x +
        (preferredCenterPoint.y - crossing.y) * bisector.y);
      let low = 0.2, high = Math.max(radius, 1);
      while (high < 1e7) {
        const at = build(high, false);
        if (at && (at.center.x - crossing.x) * bisector.x +
          (at.center.y - crossing.y) * bisector.y >= requested) break;
        high *= 2;
      }
      for (let iteration = 0; iteration < 32; iteration++) {
        const middle = (low + high) / 2;
        const at = build(middle, false);
        const along = at ? (at.center.x - crossing.x) * bisector.x +
          (at.center.y - crossing.y) * bisector.y : -Infinity;
        if (along < requested) low = middle;
        else high = middle;
      }
      radius = (low + high) / 2;
    }
    const shape = build(radius);
    if (!shape || selfIntersects(shape.points)) continue;
    const parameterA = guideParameter(first, shape.contactA);
    const parameterB = guideParameter(second, shape.contactB);
    const visible = guideContains(first, parameterA) &&
      guideContains(second, parameterB);
    output.push({ kind: 'composite', guideIds: [first.id, second.id],
      startPose: shape.startPose,
      directions: [da, db],
      contacts: [{ parameter: parameterA, point: shape.contactA },
        { parameter: parameterB, point: shape.contactB }],
      pieces: [{ length: shape.transition, k0: 0, k1: sign / radius },
        { length: Math.abs(shape.arcTurn) * radius,
          k0: sign / radius, k1: sign / radius },
        { length: shape.transition, k0: sign / radius, k1: 0 }],
      points: shape.points, controls: [shape.center],
      controlCount: 1, radius, center: shape.center,
      warnings: design.transitionControl === 'rate' && shape.transition < design.minimumSpiral(0, sign / radius)
        ? ['缓和段短于设计参考长度'] : [],
      hasBothContacts: visible,
      score: (visible ? 0 : 1e5) +
        (guideExtension(first, parameterA) +
          guideExtension(second, parameterB)) * 1000 +
        length(shape.contactA, clickA) + length(shape.contactB, clickB) });
  }
  return output.sort((a, b) => a.score - b.score);
}

// When intersecting supports have no direct clothoid, solve a genuine
// Euler–circular arc–Euler chain. The middle curvature is fixed by the
// radius control; contact positions and transition lengths are then solved
// together so all three pieces meet with position, tangent and curvature
// continuity. The circle is never inserted as a decorative approximation.
function crossingTurnCandidates(first, second, clickA, clickB, design,
  spacing, preferredCenterPoint = null, preferredRadius = null) {
  const crossings = crossingPoints(first, second);
  if (!crossings.length) return [];
  crossings.sort((a, b) => length(a, clickA) + length(a, clickB) -
    length(b, clickA) - length(b, clickB));
  const circularRadii = [first, second].filter(isCircularGuide)
    .map((guide) => guide.radius);
  // The connected circles determine the default, not a hard radius limit:
  // a tighter middle arc remains G2 through its two Euler transitions.
  const radiusFloor = 0.25;
  const defaultRadius = Math.max(design.minimumRadius,
    circularRadii.length ? Math.min(...circularRadii) : 0);
  const scale = Math.max(10, defaultRadius, length(clickA, clickB));
  const maxSpan = Math.max(200, scale * 30);
  const output = [];
  for (const crossing of crossings) {
    const baseRadius = Number.isFinite(preferredRadius) && preferredRadius > 0
      ? preferredRadius
      : preferredCenterPoint
      ? Math.max(radiusFloor, length(preferredCenterPoint, crossing))
      : defaultRadius;
    const radii = preferredCenterPoint
      ? [baseRadius * 0.7, baseRadius, baseRadius * 1.4]
      : Number.isFinite(preferredRadius) && preferredRadius > 0
        ? [baseRadius]
      : [baseRadius * 0.4, baseRadius * 0.7, baseRadius,
        baseRadius * 1.5, baseRadius * 2, baseRadius * 3,
        baseRadius * 5];
  for (const da of [-1, 1]) for (const db of [-1, 1])
    for (const turn of [-1, 1]) for (const rawRadius of radii) {
      const radius = Math.max(radiusFloor, rawRadius);
      const middleK = turn / radius;
      const crossU = guideParameter(first, crossing);
      const crossV = guideParameter(second, crossing);
      const seedSets = [
        [[crossU, crossV],
          [guideParameter(first, clickA), guideParameter(second, clickB)]],
        [[crossU - da * radius * 0.5, crossV + db * radius * 0.5],
          [crossU - da * radius * 1.5, crossV + db * radius * 1.5]],
      ];
      const state = ([u, v, l1, l2], winding) => {
        const start = guidePose(first, u, da), end = guidePose(second, v, db);
        if (!start || !end) return null;
        const heading = wrap(end.angle - start.angle) + winding * TAU;
        const arcLength = (heading - (start.curvature + middleK) * l1 / 2 -
          (middleK + end.curvature) * l2 / 2) / middleK;
        if (arcLength < 0.05 || arcLength > maxSpan ||
          arcLength / radius > Math.PI * 1.6 ||
          l1 + l2 + arcLength > maxSpan) return null;
        const firstEnd = eulerEnd(start, l1, start.curvature, middleK);
        const arcEnd = eulerEnd(firstEnd, arcLength, middleK, middleK);
        const actual = eulerEnd(arcEnd, l2, middleK, end.curvature);
        return { start, end, firstEnd, arcEnd, arcLength, actual };
      };
      for (const winding of [-1, 0, 1]) {
      let best = null;
      for (const seeds of seedSets) {
      for (const [seedU, seedV] of seeds) {
        const poseA = guidePose(first, seedU, da);
        const poseB = guidePose(second, seedV, db);
        if (!poseA || !poseB) continue;
        const limit = design.maximumTransitionLength, floor = Math.min(.2, limit);
        const target1 = Math.max(floor,
          Math.min(limit, scale, design.minimumSpiral(poseA.curvature, middleK)));
        const target2 = Math.max(floor,
          Math.min(limit, scale, design.minimumSpiral(middleK, poseB.curvature)));
        const initial = [seedU, seedV, target1, target2];
        const residual = (values, soft) => {
          const shape = state(values, winding);
          if (!shape) return null;
          const base = [(shape.actual.x - shape.end.x) / scale,
            (shape.actual.y - shape.end.y) / scale];
          return soft ? [...base,
            (values[2] - target1) / (scale * 10),
            (values[3] - target2) / (scale * 10)] : base;
        };
        const valid = (values) => values[2] >= floor && values[3] >= floor &&
          Math.max(values[2], values[3]) <= design.maximumTransitionLength &&
          values[2] + values[3] < maxSpan &&
          Math.abs(values[0] - crossU) < maxSpan &&
          Math.abs(values[1] - crossV) < maxSpan;
        const guided = optimize(initial, (values) => residual(values, true),
          [scale, scale, scale, scale], valid, 55);
        if (!guided) continue;
        const exact = optimize(guided.values,
          (values) => residual(values, false),
          [scale, scale, scale, scale], valid, 55);
        if (!exact || exact.cost > 1e-8) continue;
        const shape = state(exact.values, winding);
        if (!shape) continue;
        const [u, v, l1, l2] = exact.values;
        const pieces = [{ length: l1, k0: shape.start.curvature,
          k1: middleK },
        { length: shape.arcLength, k0: middleK, k1: middleK },
        { length: l2, k0: middleK, k1: shape.end.curvature }];
        const points = sampled(shape.start, pieces, spacing);
        if (selfIntersects(sampled(shape.start, [pieces[0]], spacing)) ||
          selfIntersects(sampled(shape.arcEnd, [pieces[2]], spacing))) continue;
        const center = { x: shape.firstEnd.x -
          Math.sin(shape.firstEnd.angle) / middleK,
        y: shape.firstEnd.y + Math.cos(shape.firstEnd.angle) / middleK };
        const visible = guideContains(first, u) && guideContains(second, v);
        const extension = guideExtension(first, u) +
          guideExtension(second, v);
        const score = (visible ? 0 : 1e5) + extension * 1000 +
          length(shape.start, clickA) + length(shape.end, clickB) +
          (preferredCenterPoint ? length(center, preferredCenterPoint) * 10 : 0) +
          (l1 + l2 + shape.arcLength) * 0.03 +
          (radius < design.minimumRadius && !preferredCenterPoint ? 1e4 : 0);
        const item = { kind: 'composite', guideIds: [first.id, second.id],
          startPose: { x: shape.start.x, y: shape.start.y,
            angle: shape.start.angle },
          directions: [da, db],
          contacts: [{ parameter: u,
            point: { x: shape.start.x, y: shape.start.y } },
          { parameter: v, point: { x: shape.end.x, y: shape.end.y } }],
          pieces, points, controls: [center], controlCount: 1,
          radius, center,
          warnings: radius < design.minimumRadius
            ? [`过渡圆弧半径低于设计参考值 ${design.minimumRadius.toFixed(1)} m`]
            : [], hasBothContacts: visible,
          score };
        if (!best || item.score < best.score) best = item;
      }
      if (best) break;
      }
      if (best) output.push(best);
      }
    }
  }
  const unique = [];
  // Preserve the connected circles' radius as the ordinary default. Search
  // tighter radii as an additional fallback only when the ordinary sweep has
  // no solution; a dragged radius control may always request them explicitly.
  const visible = !preferredCenterPoint &&
    output.some(item => item.radius >= defaultRadius)
    ? output.filter(item => item.radius >= defaultRadius) : output;
  for (const item of visible.sort((a, b) => a.score - b.score)) {
    if (unique.some((prior) => prior.directions.join() ===
      item.directions.join() &&
      length(prior.contacts[0].point, item.contacts[0].point) < 0.3 &&
      length(prior.contacts[1].point, item.contacts[1].point) < 0.3 &&
      length(prior.center, item.center) < 1 &&
      Math.abs(prior.pieces[1].length - item.pieces[1].length) < 1 &&
      length(prior.points[Math.floor(prior.points.length / 2)],
        item.points[Math.floor(item.points.length / 2)]) < 2)) continue;
    unique.push(item);
  }
  // More than one winding/radius can be geometrically distinct for one pair.
  return unique.slice(0, 32);
}

// Enumerate physically distinct tangent/G2 branches. The guide's visible
// interval ranks branches; it does not artificially constrain the solver.
export function solveEngineeringConnectors(guideA, guideB, clickA, clickB,
  { spacing = 2, speedKmh = 30, superelevation = 0.06,
    sideFriction = 0.15, maxLateralJerk = 0.5,
    minimumRadius = null, minimumSpiralLength = null, maximumCurvatureRate = null,
    transitionControl, maximumTransitionLength,
    preferredContacts = null,
    preferredCenterPoint = null, preferredRadius = null,
    requiredKind = null, preferredDirections = null, preferredTransitionLength = null } = {}) {
  if (requiredKind && !['single', 'double', 'composite'].includes(requiredKind))
    return [];
  const design = engineeringDesign({ speedKmh, superelevation,
    sideFriction, maxLateralJerk, minimumRadius,
    minimumSpiralLength, maximumCurvatureRate, transitionControl, maximumTransitionLength });
  if (guideA.type === 'line' && guideB.type === 'line' &&
    requiredKind === 'composite') {
    const turns = lineTurnCandidates(guideA, guideB, clickA, clickB,
      design, spacing, preferredCenterPoint, preferredRadius);
    if (turns.length) return turns;
    return [];
  }
  if (requiredKind === 'composite') return crossingTurnCandidates(
    guideA, guideB, clickA, clickB, design, spacing, preferredCenterPoint,
    preferredRadius);
  const baseU = preferredContacts?.[0] ?? guideParameter(guideA, clickA);
  const baseV = preferredContacts?.[1] ?? guideParameter(guideB, clickB);
  const anchor = (guide) => guide.type === 'spiral'
    ? guide.points[Math.floor(guide.points.length / 2)]
    : isCircularGuide(guide) ? guide.center :
    { x: (guide.a.x + guide.b.x) / 2,
      y: (guide.a.y + guide.b.y) / 2 };
  const canonicalU = guideParameter(guideA, anchor(guideB));
  const canonicalV = guideParameter(guideB, anchor(guideA));
  const singleSeeds = requiredKind ||
    guideA.type === 'line' && guideB.type === 'line'
    ? [[baseU, baseV]] : [
    [baseU, baseV], [canonicalU, canonicalV],
    [canonicalU + (isCircularGuide(guideA) ? Math.PI * guideA.radius : 0),
      canonicalV + (isCircularGuide(guideB) ? Math.PI * guideB.radius : 0)],
    [canonicalU + (isCircularGuide(guideA) ? Math.PI * guideA.radius / 2 : 0),
      canonicalV - (isCircularGuide(guideB) ? Math.PI * guideB.radius / 2 : 0)],
    [canonicalU - (isCircularGuide(guideA) ? Math.PI * guideA.radius / 2 : 0),
      canonicalV + (isCircularGuide(guideB) ? Math.PI * guideB.radius / 2 : 0)],
    ...(guideA.type === 'spiral' && guideB.type === 'spiral' ? (() => {
      const endA = guideA.pieces.reduce((sum, piece) => sum + piece.length, 0);
      const endB = guideB.pieces.reduce((sum, piece) => sum + piece.length, 0);
      return [[0, 0], [endA, 0], [0, endB], [endA, endB]];
    })() : []),
  ];
  const initialGap = Math.max(1, length(clickA, clickB));
  const scale = Math.max(initialGap, isCircularGuide(guideA) ? guideA.radius : 0,
    isCircularGuide(guideB) ? guideB.radius : 0, 10);
  const referenceCurvature = (guide) => isCircularGuide(guide)
    ? 1 / guide.radius : guide.type === 'spiral'
      ? Math.max(...guide.pieces.flatMap((piece) =>
        [Math.abs(piece.k0), Math.abs(piece.k1)])) : 0;
  const candidates = [];
  const addCandidate = (item) => {
    if (!item) return;
    if (guideA.type === 'spiral' &&
      !guideContains(guideA, item.contacts[0].parameter, 0.05) ||
      guideB.type === 'spiral' &&
      !guideContains(guideB, item.contacts[1].parameter, 0.05)) return;
    if (guideA.type === 'arc' &&
      guideExtension(guideA, item.contacts[0].parameter) > Math.PI * guideA.radius + 1e-6 ||
      guideB.type === 'arc' &&
      guideExtension(guideB, item.contacts[1].parameter) > Math.PI * guideB.radius + 1e-6)
      return;
    if (candidates.some((prior) => prior.kind === item.kind &&
      prior.directions[0] === item.directions[0] &&
      prior.directions[1] === item.directions[1] &&
      length(prior.contacts[0].point, item.contacts[0].point) < 0.3 &&
      length(prior.contacts[1].point, item.contacts[1].point) < 0.3 &&
      length(prior.points[Math.floor(prior.points.length / 2)],
        item.points[Math.floor(item.points.length / 2)]) < 2)) return;
    const span = item.pieces.reduce((sum, piece) => sum + piece.length, 0);
    item.extension = guideExtension(guideA, item.contacts[0].parameter) +
      guideExtension(guideB, item.contacts[1].parameter);
    item.score = (item.hasBothContacts ? 0 : 1e5) +
      item.extension * 1000 +
      length(item.contacts[0].point, clickA) + length(item.contacts[1].point, clickB) +
      span * 0.03 + item.warnings.length * 50;
    candidates.push(item);
  };
  for (const d0 of [-1, 1]) for (const d1 of [-1, 1]) {
    if (preferredDirections && (d0 !== preferredDirections[0] || d1 !== preferredDirections[1])) continue;
    const poses = (u, v) => [guidePose(guideA, u, d0), guidePose(guideB, v, d1)];
    const maxLength = Math.max(scale * 30, 100);
    const limit = design.maximumTransitionLength;
    const singleResidual = ([u, v, spiralLength]) => {
      if (spiralLength <= 0) return null;
      const [start, end] = poses(u, v);
      if (!start || !end) return null;
      const actual = eulerEnd(start, spiralLength, start.curvature, end.curvature);
      return [(actual.x - end.x) / scale, (actual.y - end.y) / scale,
        wrap(actual.angle - end.angle)];
    };
    // Different line headings with zero curvature at both ends cannot be a
    // single clothoid: k(s) would be identically zero.
    const lineTurn = guideA.type === 'line' && guideB.type === 'line' &&
      Math.abs(wrap(poses(baseU, baseV)[0].angle - poses(baseU, baseV)[1].angle)) > 1e-5;
    if (!lineTurn && (!requiredKind || requiredKind === 'single'))
      for (const [seedU, seedV] of singleSeeds)
      for (const length of [preferredTransitionLength, ...[1.05, 1.5, 2.5].map(factor => initialGap * factor)]) {
        if (!(length > 0)) continue;
        const seed = [seedU, seedV, Math.min(limit, length)];
        const fit = optimize(seed, singleResidual, [scale, scale, scale],
          (values) => values[2] > 0.05 && values[2] < maxLength && values[2] <= limit);
        if (fit?.cost < 1e-8) addCandidate(candidate(guideA, guideB,
          fit.values, [d0, d1], 1, spacing, design));
        if (preferredDirections && requiredKind === 'single' && candidates[0]?.hasBothContacts)
          return candidates;
      }
  }
  if (requiredKind === 'single')
    return candidates.sort(compareEngineeringCandidates).slice(0, 12);

  // A pair of Euler pieces has two contact-position controls and a shared
  // curvature at the join. Do not add further Euler-only pieces.
  for (const d0 of [-1, 1]) for (const d1 of [-1, 1]) {
    if (preferredDirections && (d0 !== preferredDirections[0] || d1 !== preferredDirections[1])) continue;
    const maxLength = Math.max(scale * 30, 100);
    const limit = design.maximumTransitionLength;
    const maxCurvature = isCircularGuide(guideA) || isCircularGuide(guideB)
      ? Math.max(referenceCurvature(guideA), referenceCurvature(guideB))
      : Math.max(referenceCurvature(guideA), referenceCurvature(guideB),
        1 / design.minimumRadius);
    const curvatureLimit = (u, v) => isCircularGuide(guideA) ||
      isCircularGuide(guideB)
      ? Math.max(Math.abs(guidePose(guideA, u, d0).curvature),
        Math.abs(guidePose(guideB, v, d1).curvature))
      : maxCurvature;
    const middleCurvature = (u, v, l1, l2, winding = 0) => {
      const start = guidePose(guideA, u, d0), end = guidePose(guideB, v, d1);
      const heading = end.angle - start.angle + winding * TAU;
      return (2 * heading - start.curvature * l1 -
        end.curvature * l2) / (l1 + l2);
    };
    const residual = ([u, v, l1, l2], winding) => {
      if (l1 <= 0 || l2 <= 0) return null;
      const start = guidePose(guideA, u, d0), end = guidePose(guideB, v, d1);
      const middle = middleCurvature(u, v, l1, l2, winding);
      const halfway = eulerEnd(start, l1, start.curvature, middle);
      const actual = eulerEnd(halfway, l2, middle, end.curvature);
      return [(actual.x - end.x) / scale, (actual.y - end.y) / scale,
        (u - baseU) / (scale * 20), (v - baseV) / (scale * 20)];
    };
    for (const winding of [-1, 0, 1])
      for (const factor of [0.7, 1, 1.5, 2.5, 4]) {
        const length = Math.min(limit, initialGap * factor / 2);
        const seed = [baseU, baseV, length, length];
        const fit = optimize(seed, (values) => residual(values, winding),
          [scale, scale, scale, scale], (values) =>
          values[2] > 0.05 && values[3] > 0.05 &&
          Math.max(values[2], values[3]) <= limit && values[2] + values[3] < maxLength &&
          Math.abs(middleCurvature(...values, winding)) <=
            curvatureLimit(values[0], values[1]) + 1e-9,
        65);
        if (fit && fit.errors.slice(0, 2).reduce((sum, value) =>
          sum + value * value, 0) < 1e-8)
          addCandidate(candidate(guideA, guideB,
            [...fit.values, middleCurvature(...fit.values, winding)],
            [d0, d1], 2, spacing, design));
      }
  }
  const solved = candidates.sort(compareEngineeringCandidates).slice(0, 12);
  if (requiredKind)
    return solved;
  let composite = [];
  if (guideA.type === 'line' && guideB.type === 'line') {
    composite = lineTurnCandidates(guideA, guideB, clickA, clickB,
      design, spacing, preferredCenterPoint);
  }
  if (!composite.length) composite = crossingTurnCandidates(guideA, guideB,
    clickA, clickB, design, spacing, preferredCenterPoint);
  return [...solved, ...composite].sort(compareEngineeringCandidates);
}

export function extendGuideToContact(guide, contact, atStart) {
  const next = structuredClone(guide);
  if (next.type === 'line') {
    const p = guidePose(guide, contact.parameter);
    next[atStart ? 'a' : 'b'] = { x: p.x, y: p.y };
  } else if (next.type === 'arc') {
    const angle = contact.parameter / next.radius;
    const startExtension = next.clockwise
      ? (next.startAngle - angle + TAU) % TAU
      : (angle - next.startAngle + TAU) % TAU;
    const endExtension = next.clockwise
      ? (angle - next.endAngle + TAU) % TAU
      : (next.endAngle - angle + TAU) % TAU;
    next[startExtension <= endExtension ? 'startAngle' : 'endAngle'] = angle;
  }
  return next;
}
