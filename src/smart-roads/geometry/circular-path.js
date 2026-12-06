const unit = (x, y) => {
  const length = Math.hypot(x, y) || 1;
  return { x: x / length, y: y / length };
};

// Circular arcs with an exact endpoint pose, joined in tangent-continuous pairs.
function arc(start, end, spacing) {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const t = unit(start.dx, start.dy);
  const normal = { x: -t.y, y: t.x };
  const side = dx * normal.x + dy * normal.y;
  if (Math.abs(side) < 1e-7)
    return [
      { x: start.x, y: start.y },
      { x: end.x, y: end.y },
    ];
  const radius = (dx * dx + dy * dy) / (2 * side);
  const center = { x: start.x + normal.x * radius, y: start.y + normal.y * radius };
  const begin = Math.atan2(start.y - center.y, start.x - center.x);
  let turn = Math.atan2(end.y - center.y, end.x - center.x) - begin;
  if (radius > 0 && turn < 0) turn += Math.PI * 2;
  if (radius < 0 && turn > 0) turn -= Math.PI * 2;
  const steps = Math.max(
    1,
    Math.min(512, Math.max(Math.ceil(Math.abs(radius * turn) / spacing), Math.ceil(Math.abs(turn) / (Math.PI / 9)))),
  );
  return Array.from({ length: steps + 1 }, (_, i) =>
    i === 0
      ? { x: start.x, y: start.y }
      : i === steps
        ? { x: end.x, y: end.y }
        : {
            x: center.x + Math.abs(radius) * Math.cos(begin + (turn * i) / steps),
            y: center.y + Math.abs(radius) * Math.sin(begin + (turn * i) / steps),
          },
  );
}

export function circularConnection(a, b, spacing = 25, ratio = 1) {
  const v = { x: b.x - a.x, y: b.y - a.y };
  if (Math.hypot(v.x, v.y) < 1e-7) return [{ x: a.x, y: a.y }];
  const ta = unit(a.dx, a.dy),
    tb = unit(b.dx, b.dy);
  ratio = Math.max(0.05, Math.min(20, Number.isFinite(ratio) ? ratio : 1));
  const aa = 2 * ratio * (1 - ta.x * tb.x - ta.y * tb.y),
    bb = 2 * (v.x * (ta.x + ratio * tb.x) + v.y * (ta.y + ratio * tb.y));
  const vv = v.x * v.x + v.y * v.y;
  const d = aa < 1e-9 ? (bb > 1e-9 ? vv / bb : Math.sqrt(vv) / 2) : (Math.sqrt(bb * bb + 4 * aa * vv) - bb) / (2 * aa);
  const middle = {
    x: (ratio * a.x + b.x + ratio * d * (ta.x - tb.x)) / (1 + ratio),
    y: (ratio * a.y + b.y + ratio * d * (ta.y - tb.y)) / (1 + ratio),
  };
  return [
    ...arc(a, middle, spacing),
    ...arc({ ...b, dx: -tb.x, dy: -tb.y }, middle, spacing)
      .reverse()
      .slice(1),
  ];
}

export function circularRoute(poses, spacing = 25) {
  const points = [];
  for (let i = 1; i < poses.length; i++) {
    const section = circularConnection(poses[i - 1], poses[i], spacing);
    points.push(...section.slice(points.length ? 1 : 0));
  }
  return points;
}
