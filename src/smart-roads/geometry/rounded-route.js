const EPSILON = 1e-7;
// Eight-point Gauss-Legendre integration of the Euler spiral heading law.
const GAUSS = [
  [-0.9602898564975363, 0.1012285362903763],
  [-0.7966664774136267, 0.2223810344533745],
  [-0.525532409916329, 0.3137066458778873],
  [-0.1834346424956498, 0.362683783378362],
  [0.1834346424956498, 0.362683783378362],
  [0.525532409916329, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745],
  [0.9602898564975363, 0.1012285362903763],
];
function advance(pose, length, k0, k1) {
  if (length < EPSILON) return { ...pose };
  let x = 0,
    y = 0;
  for (const [node, weight] of GAUSS) {
    const s = ((node + 1) * length) / 2;
    const angle = pose.angle + k0 * s + ((k1 - k0) * s * s) / (2 * length);
    x += weight * Math.cos(angle);
    y += weight * Math.sin(angle);
  }
  return { x: pose.x + (x * length) / 2, y: pose.y + (y * length) / 2, angle: pose.angle + ((k0 + k1) * length) / 2 };
}

// A true Euler (clothoid) transition. Its curvature changes linearly from
// `k0` to `k1`, which is the road-engineering form used to pass between a
// tangent (zero curvature) and a circular arc (±1 / radius). The returned
// pose is useful when solving a tangent/spiral/circle connection.
export function clothoidSegment(pose, length, k0, k1, spacing = 1) {
  if (length < EPSILON) return { points: [{ x: pose.x, y: pose.y }], pose: { ...pose } };
  const count = Math.max(2, Math.min(256, Math.ceil(length / Math.max(0.1, spacing))));
  const points = [{ x: pose.x, y: pose.y }];
  for (let index = 1; index <= count; index++) {
    const fraction = index / count;
    const current = advance(pose, length * fraction, k0, k0 + (k1 - k0) * fraction);
    points.push({ x: current.x, y: current.y });
  }
  return { points, pose: advance(pose, length, k0, k1) };
}

// A normalized straight/spiral/circle/spiral/straight turn. Curvature starts
// and ends at zero and is continuous across both circular-arc boundaries.
export function transitionTurn(angle, fraction = 0.4, spacing = 0.1) {
  const sign = Math.sign(angle),
    total = Math.abs(angle);
  fraction = Math.max(0.05, Math.min(0.95, fraction));
  const spiral = total * fraction,
    circle = total - spiral;
  const phases = [
    [spiral, 0, sign],
    [circle, sign, sign],
    [spiral, sign, 0],
  ];
  let pose = { x: 0, y: 0, angle: 0 };
  const points = [{ ...pose, curvature: 0 }];
  for (const [length, k0, k1] of phases) {
    const start = pose;
    const count = Math.max(
      k0 === k1 ? 1 : 2,
      Math.min(256, Math.ceil(length / Math.max(0.005, spacing)), Math.ceil(length / 0.005)),
    );
    for (let i = 1; i <= count; i++) {
      const part = (length * i) / count,
        curvature = k0 + ((k1 - k0) * i) / count;
      const point = advance(start, part, k0, curvature);
      points.push({ ...point, curvature });
    }
    pose = advance(start, length, k0, k1);
  }
  const tangentOut = pose.y / Math.sin(angle);
  const tangentIn = pose.x - tangentOut * Math.cos(angle);
  return { points, tangentIn, tangentOut, spiral, circle };
}

export function roundedRoute(input, { radius = 40, spacing = 25, transition = 0.4 } = {}) {
  const guides = input.filter((p, i) => !i || Math.hypot(p.x - input[i - 1].x, p.y - input[i - 1].y) > EPSILON);
  if (guides.length < 3) return guides.map(({ x, y }) => ({ x, y }));
  const result = [{ x: guides[0].x, y: guides[0].y }];
  const add = (point) => {
    if (Math.hypot(point.x - result.at(-1).x, point.y - result.at(-1).y) > EPSILON) result.push(point);
  };
  for (let i = 1; i < guides.length - 1; i++) {
    const a = guides[i - 1],
      b = guides[i],
      c = guides[i + 1];
    const before = Math.hypot(b.x - a.x, b.y - a.y),
      after = Math.hypot(c.x - b.x, c.y - b.y);
    const ux = (b.x - a.x) / before,
      uy = (b.y - a.y) / before;
    const vx = (c.x - b.x) / after,
      vy = (c.y - b.y) / after;
    const angle = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if (Math.abs(angle) < 1e-5 || Math.abs(angle) > Math.PI - 1e-4) {
      add({ x: b.x, y: b.y });
      continue;
    }
    const unit = transitionTurn(angle, transition, 1);
    const r = Math.min(radius, (before * 0.45) / unit.tangentIn, (after * 0.45) / unit.tangentOut);
    if (!Number.isFinite(r) || r <= 0) {
      add({ x: b.x, y: b.y });
      continue;
    }
    const entry = { x: b.x - ux * unit.tangentIn * r, y: b.y - uy * unit.tangentIn * r };
    const curve = transitionTurn(angle, transition, Math.min(0.16, spacing / r));
    for (const q of curve.points)
      add({ x: entry.x + (ux * q.x - uy * q.y) * r, y: entry.y + (uy * q.x + ux * q.y) * r });
  }
  add({ x: guides.at(-1).x, y: guides.at(-1).y });
  return result;
}
