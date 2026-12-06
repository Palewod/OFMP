import { arcSweep, isCircularGuide } from './engineering-alignment.js';
import { guideParameter, guidePose } from './engineering-connector.js';

const TAU = Math.PI * 2;
const positive = (value) => (value % TAU + TAU) % TAU;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// The clicked interval is removed from the visible reference element. Its
// analytic line or circle remains unchanged for the retained pieces.
export function trimEngineeringGuide(guide, intersections, click,
  newId = () => crypto.randomUUID()) {
  if (guide.type === 'spiral' || guide.type === 'polyline') {
    const points = guide.points;
    const accumulated = [0];
    for (let index = 1; index < points.length; index++)
      accumulated.push(accumulated.at(-1) +
        distance(points[index - 1], points[index]));
    const total = accumulated.at(-1);
    const along = (point) => {
      let nearest = { distance: Infinity, position: 0 };
      for (let index = 1; index < points.length; index++) {
        const a = points[index - 1], b = points[index];
        const dx = b.x - a.x, dy = b.y - a.y;
        const fraction = Math.max(0, Math.min(1,
          ((point.x - a.x) * dx + (point.y - a.y) * dy) /
          Math.max(1e-12, dx * dx + dy * dy)));
        const projected = { x: a.x + dx * fraction,
          y: a.y + dy * fraction };
        const error = distance(projected, point);
        if (error < nearest.distance) nearest = { distance: error,
          position: accumulated[index - 1] +
            fraction * (accumulated[index] - accumulated[index - 1]) };
      }
      return nearest.position;
    };
    const cuts = [...new Set(intersections.map((point) =>
      Number(along(point).toFixed(7))))]
      .filter((position) => position > 1e-6 && position < total - 1e-6)
      .sort((a, b) => a - b);
    if (!cuts.length) return { pieces: [], reason: null };
    const position = along(click);
    const before = cuts.filter((cut) => cut < position).at(-1) ?? 0;
    const after = cuts.find((cut) => cut > position) ?? total;
    const at = (position) => {
      const index = Math.max(1, accumulated.findIndex((value) =>
        value >= position - 1e-8));
      const a = points[index - 1], b = points[index];
      const fraction = (position - accumulated[index - 1]) /
        Math.max(1e-12, accumulated[index] - accumulated[index - 1]);
      return { x: a.x + (b.x - a.x) * fraction,
        y: a.y + (b.y - a.y) * fraction };
    };
    const piece = (from, to, id) => {
      if (to - from < 1e-5) return null;
      const retained = [at(from)];
      for (let index = 1; index < points.length - 1; index++)
        if (accumulated[index] > from + 1e-7 &&
          accumulated[index] < to - 1e-7)
          retained.push({ ...points[index] });
      retained.push(at(to));
      return { id, type: 'polyline', points: retained };
    };
    return { pieces: [piece(0, before, guide.id),
      piece(after, total, newId())].filter(Boolean), reason: null };
  }
  const circular = isCircularGuide(guide);
  const startAngle = guide.type === 'circle'
    ? Math.atan2(click.y - guide.center.y,
      click.x - guide.center.x) + Math.PI + 0.001
    : guide.startAngle;
  const direction = guide.type === 'arc' && !guide.clockwise ? -1 : 1;
  const span = circular
    ? guide.radius * (guide.type === 'circle' ? TAU : arcSweep(guide))
    : distance(guide.a, guide.b);
  const along = (point) => {
    if (!circular) return guideParameter(guide, point);
    const angle = Math.atan2(point.y - guide.center.y,
      point.x - guide.center.x);
    return guide.radius * (direction > 0
      ? positive(angle - startAngle) : positive(startAngle - angle));
  };
  const cuts = [...new Set(intersections.map((point) =>
    Number(along(point).toFixed(7))))]
    .filter((position) => position > 1e-6 && position < span - 1e-6)
    .sort((a, b) => a - b);
  // With no bounding intersection, the only visible interval is the whole
  // guide. Trimming it therefore deletes it, just like an isolated CAD line.
  if (!cuts.length || guide.type === 'circle' && cuts.length < 2)
    return { pieces: [], reason: null };
  const position = along(click);
  if (cuts.some((cut) => Math.abs(cut - position) < 1e-5))
    return { pieces: null, reason: '请点击交点两侧要移除的部分' };
  const before = cuts.filter((cut) => cut < position).at(-1) ?? 0;
  const after = cuts.find((cut) => cut > position) ?? span;
  const interval = (from, to, id) => {
    if (to - from < 1e-5) return null;
    if (!circular) {
      const a = guidePose(guide, from), b = guidePose(guide, to);
      return { ...guide, id, a: { x: a.x, y: a.y },
        b: { x: b.x, y: b.y } };
    }
    return { ...guide, id, type: 'arc',
      startAngle: startAngle + direction * from / guide.radius,
      endAngle: startAngle + direction * to / guide.radius,
      clockwise: direction > 0 };
  };
  if (guide.type === 'circle') {
    // The pieces either side of angle zero are one continuous circular arc.
    const remaining = { ...guide, type: 'arc',
      startAngle: startAngle + after / guide.radius,
      endAngle: startAngle + before / guide.radius,
      clockwise: true };
    return { pieces: [remaining], reason: null };
  }
  const pieces = [interval(0, before, guide.id),
    interval(after, span, newId())].filter(Boolean);
  return { pieces, reason: null };
}
