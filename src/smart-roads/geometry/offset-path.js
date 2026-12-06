const EPSILON = 1e-7;

// Linear-time offset generation for interactive previews. This deliberately
// avoids the old side-road generator's all-pairs self-intersection search.
// Tight corners use a bevel instead of an unbounded miter.
export function offsetPath(input, offset, { miterLimit = 4, withSourceIndex = false } = {}) {
  if (!Number.isFinite(offset) || !Number.isFinite(miterLimit) || miterLimit < 1) throw new Error('道路偏移参数无效');
  const points = [];
  for (const [sourceIndex, point] of input.entries()) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error('道路坐标无效');
    const previous = points.at(-1);
    if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) > EPSILON)
      points.push({ x: point.x, y: point.y, ...(withSourceIndex ? { sourceIndex } : {}) });
  }
  if (points.length < 2 || Math.abs(offset) < EPSILON) return points;
  const directions = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const length = Math.hypot(dx, dy);
    directions.push({ x: dx / length, y: dy / length });
  }
  const shifted = (point, direction) => ({
    ...(withSourceIndex ? { sourceIndex: point.sourceIndex } : {}),
    x: point.x - direction.y * offset,
    y: point.y + direction.x * offset,
  });
  const result = [shifted(points[0], directions[0])];
  for (let i = 1; i < points.length - 1; i++) {
    const a = directions[i - 1],
      b = directions[i];
    const start = shifted(points[i], a),
      end = shifted(points[i], b);
    const cross = a.x * b.y - a.y * b.x;
    const dot = a.x * b.x + a.y * b.y;
    if (Math.abs(cross) < EPSILON) {
      result.push(start);
      if (dot < 0) result.push(end);
      continue;
    }
    const distance = ((end.x - start.x) * b.y - (end.y - start.y) * b.x) / cross;
    const corner = { ...start, x: start.x + distance * a.x, y: start.y + distance * a.y };
    if (Math.hypot(corner.x - points[i].x, corner.y - points[i].y) <= Math.abs(offset) * miterLimit)
      result.push(corner);
    else result.push(start, end);
  }
  result.push(shifted(points.at(-1), directions.at(-1)));
  return result;
}

export function curveConnector(start, end, { startLength, endLength, steps = 24 } = {}) {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const normalize = (q) => {
    const size = Math.hypot(q.dx, q.dy);
    if (!Number.isFinite(size) || size < EPSILON) throw new Error('道路方向无效');
    return { x: q.dx / size, y: q.dy / size };
  };
  const a = normalize(start),
    b = normalize(end);
  const firstLength = startLength ?? length / 3;
  const lastLength = endLength ?? length / 3;
  if (
    ![start.x, start.y, end.x, end.y, firstLength, lastLength, steps].every(Number.isFinite) ||
    firstLength < 0 ||
    lastLength < 0
  )
    throw new Error('道路参数无效');
  const count = Math.max(2, Math.min(256, Math.round(steps)));
  const first = { x: start.x + a.x * firstLength, y: start.y + a.y * firstLength };
  const last = { x: end.x - b.x * lastLength, y: end.y - b.y * lastLength };
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count,
      u = 1 - t;
    return {
      x: u ** 3 * start.x + 3 * u ** 2 * t * first.x + 3 * u * t ** 2 * last.x + t ** 3 * end.x,
      y: u ** 3 * start.y + 3 * u ** 2 * t * first.y + 3 * u * t ** 2 * last.y + t ** 3 * end.y,
    };
  });
}
