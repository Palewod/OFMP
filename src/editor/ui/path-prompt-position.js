// Work in screen pixels: zoom must not change the prompt's distance from the cursor.
function segmentDistance(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}
function segmentCrossesBox(a, b, box) {
  let from = 0, to = 1;
  for (const axis of ['x', 'y']) {
    const delta = b[axis] - a[axis];
    const min = box[axis], max = min + (axis === 'x' ? box.width : box.height);
    if (Math.abs(delta) < 1e-9) { if (a[axis] < min || a[axis] > max) return false; }
    else {
      const t1 = (min - a[axis]) / delta, t2 = (max - a[axis]) / delta;
      from = Math.max(from, Math.min(t1, t2)); to = Math.min(to, Math.max(t1, t2));
      if (from > to) return false;
    }
  }
  return true;
}
function pathClearance(box, paths) {
  let distance = Infinity;
  const corners = [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y + box.height }, { x: box.x + box.width, y: box.y + box.height }];
  for (const path of paths) for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1], b = path.points[i];
    const d = segmentCrossesBox(a, b, box) ? 0 : Math.min(
      ...corners.map((corner) => segmentDistance(corner, a, b)),
      ...[a, b].map((point) => Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width),
        Math.max(box.y - point.y, 0, point.y - box.y - box.height))));
    distance = Math.min(distance, d - (path.width || 0) / 2);
  }
  return distance;
}
export function pathPromptPosition({ cursor, normal = { x: 0, y: -1 }, viewport, width = 44, height = 31, paths = [] }) {
  const candidates = [];
  const angle = Math.atan2(normal.y, normal.x);
  for (const radius of [42, 58, 76, 96]) for (let i = 0; i < 12; i++) {
    const a = angle + i * Math.PI / 6;
    const box = {
      x: Math.max(2, Math.min(viewport.width - width - 2, cursor.x + Math.cos(a) * radius - width / 2)),
      y: Math.max(2, Math.min(viewport.height - height - 2, cursor.y + Math.sin(a) * radius - height / 2)),
      width, height,
    };
    const distance = Math.hypot(box.x + width / 2 - cursor.x, box.y + height / 2 - cursor.y);
    if (distance < Math.max(width, height) / 2 + 12) continue;
    const clearance = pathClearance(box, paths);
    candidates.push({ ...box, clearance, distance });
    // First clear position is the closest ring, beside the target's tangent.
    if (clearance >= 8) return box;
  }
  return candidates.sort((a, b) => b.clearance - a.clearance || a.distance - b.distance)[0]
    || { x: 2, y: 2, width, height };
}
