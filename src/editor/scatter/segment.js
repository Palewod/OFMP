export function projection(segment, p) {
  const a = segment.a,
    b = segment.b,
    dx = b.x - a.x,
    dy = b.y - a.y,
    l2 = dx * dx + dy * dy,
    t = l2
      ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
      : 0,
    x = a.x + dx * t,
    y = a.y + dy * t;
  return { x, y, t, d2: (p.x - x) ** 2 + (p.y - y) ** 2 };
}
export function segmentDistanceSquared(segment, p) {
  const a = segment.a,
    b = segment.b,
    dx = b.x - a.x,
    dy = b.y - a.y,
    l2 = dx * dx + dy * dy,
    t = l2
      ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
      : 0;
  return (p.x - a.x - dx * t) ** 2 + (p.y - a.y - dy * t) ** 2;
}
