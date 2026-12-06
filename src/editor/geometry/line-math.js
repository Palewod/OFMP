export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function polygonArea(points) {
  return (
    Math.abs(
      points.reduce((sum, p, i) => {
        const q = points[(i + 1) % points.length];
        return sum + p.x * q.y - q.x * p.y;
      }, 0),
    ) / 2
  );
}
export function measure(points) {
  const stations = [0];
  for (let i = 1; i < points.length; i++) stations.push(stations.at(-1) + distance(points[i - 1], points[i]));
  return { points, stations, length: stations.at(-1) || 0 };
}
export function atDistance(line, d) {
  d = Math.max(0, Math.min(line.length, d));
  let low = 1,
    high = line.stations.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (line.stations[middle] < d) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < line.points.length; i++) {
    const length = line.stations[i] - line.stations[i - 1];
    if (length > 1e-9 && (d <= line.stations[i] || i === line.points.length - 1)) {
      const a = line.points[i - 1],
        b = line.points[i],
        t = (d - line.stations[i - 1]) / length;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        ux: (b.x - a.x) / length,
        uy: (b.y - a.y) / length,
        index: i - 1,
        t,
        distance: d,
      };
    }
  }
  return { ...line.points[0], ux: 1, uy: 0, index: 0, t: 0, distance: 0 };
}
export function nearestOnPoints(points, q) {
  const line = measure(points);
  let best = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = b.x - a.x,
      dy = b.y - a.y,
      length = distance(a, b);
    if (length < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (length * length))),
      v = { x: a.x + dx * t, y: a.y + dy * t },
      d = distance(v, q);
    if (!best || d < best.d)
      best = {
        ...v,
        d,
        t,
        index: i - 1,
        distance: line.stations[i - 1] + t * length,
        fraction: (line.stations[i - 1] + t * length) / line.length,
        ux: dx / length,
        uy: dy / length,
      };
  }
  return best;
}
export function sliceLine(line, start, end) {
  const a = atDistance(line, start),
    b = atDistance(line, end);
  return [a, ...line.points.filter((q, i) => line.stations[i] > start + 1e-8 && line.stations[i] < end - 1e-8), b];
}
export function pointInPolygon(q, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i],
      b = points[j];
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export function bounds(points, pad = 0) {
  let x = Infinity,
    y = Infinity,
    x2 = -Infinity,
    y2 = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    x2 = Math.max(x2, p.x);
    y2 = Math.max(y2, p.y);
  }
  return { x: x - pad, y: y - pad, x2: x2 + pad, y2: y2 + pad };
}
export const overlaps = (a, b) => a.x <= b.x2 && a.x2 >= b.x && a.y <= b.y2 && a.y2 >= b.y;
export function intersectsBox(points, box, closed = false) {
  if (!overlaps(bounds(points), box)) return false;
  if (points.some((p) => p.x >= box.x && p.x <= box.x2 && p.y >= box.y && p.y <= box.y2)) return true;
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x2, y: box.y },
    { x: box.x2, y: box.y2 },
    { x: box.x, y: box.y2 },
  ];
  if (closed && pointInPolygon(corners[0], points)) return true;
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    let lo = 0,
      hi = 1;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    let ok = true;
    for (const [p, q] of [
      [-dx, a.x - box.x],
      [dx, box.x2 - a.x],
      [-dy, a.y - box.y],
      [dy, box.y2 - a.y],
    ]) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) ok = false;
      } else {
        const t = q / p;
        if (p < 0) lo = Math.max(lo, t);
        else hi = Math.min(hi, t);
      }
    }
    if (ok && lo <= hi) return true;
  }
  return false;
}
