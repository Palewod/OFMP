import { transitionLength } from './alignment/transition-length.js';
const TAU = Math.PI * 2;
const EPS = 1e-6;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dot = (a, b) => a.x * b.x + a.y * b.y;
const positive = (angle) => (angle % TAU + TAU) % TAU;

export const isCircularGuide = (guide) =>
  guide?.type === 'circle' || guide?.type === 'arc';

export function arcSweep(guide) {
  return guide.clockwise
    ? positive(guide.endAngle - guide.startAngle)
    : positive(guide.startAngle - guide.endAngle);
}

export function angleOnArc(guide, angle) {
  if (guide.type !== 'arc') return true;
  const along = guide.clockwise
    ? positive(angle - guide.startAngle)
    : positive(guide.startAngle - angle);
  return along <= arcSweep(guide) + 1e-7;
}

export function guidePoint(guide, angle) {
  return { x: guide.center.x + guide.radius * Math.cos(angle),
    y: guide.center.y + guide.radius * Math.sin(angle) };
}

export function circleThroughThreePoints(a, b, c) {
  const ux = b.x - a.x, uy = b.y - a.y;
  const vx = c.x - a.x, vy = c.y - a.y;
  const divisor = 2 * (ux * vy - uy * vx);
  if (Math.abs(divisor) < 1e-12 *
    Math.max(1, Math.hypot(ux, uy) * Math.hypot(vx, vy))) return null;
  const u2 = ux * ux + uy * uy, v2 = vx * vx + vy * vy;
  const center = { x: a.x + (u2 * vy - v2 * uy) / divisor,
    y: a.y + (v2 * ux - u2 * vx) / divisor };
  const radius = distance(center, a);
  return Number.isFinite(center.x) && Number.isFinite(center.y) &&
    Number.isFinite(radius) ? { center, radius } : null;
}

// FHWA's point-mass relationship gives R = V² / [127(e + f)] in metric units.
// These are drafting warnings, not a replacement for project-specific design.
export function engineeringDesign({ speedKmh = 30, superelevation = 0.06,
  sideFriction = 0.15, maxLateralJerk = 0.5, minimumTransition = 15,
  minimumRadius: minimumRadiusOverride = null,
  minimumSpiralLength: minimumSpiralLengthOverride = null,
  maximumCurvatureRate = null, transitionControl, maximumTransitionLength,
  rotatedWidthM = 3.5, maximumRelativeGradient = 0.006 } = {}) {
  const speed = clamp(Number(speedKmh) || 30, 15, 120);
  const e = clamp(Number(superelevation) || 0.06, 0.01, 0.12);
  const f = clamp(Number(sideFriction) || 0.15, 0.08, 0.3);
  const jerk = clamp(Number(maxLateralJerk) || 0.5, 0.2, 1.5);
  const geometricRate=Number.isFinite(Number(maximumCurvatureRate))&&Number(maximumCurvatureRate)>0?Number(maximumCurvatureRate):null;
  const minimum = geometricRate?Math.max(0,Number(minimumSpiralLengthOverride)||0):clamp(Number(minimumSpiralLengthOverride ?? minimumTransition) || 15, 5, 200);
  const width = clamp(Number(rotatedWidthM) || 3.5, 1, 20);
  const gradient = clamp(Number(maximumRelativeGradient) || 0.006,
    0.002, 0.02);
  const requiredSuperelevation = (curvature) => Math.sign(curvature) *
    clamp(((speed * speed * Math.abs(curvature)) / 127) *
      (e / (e + f)), 0, e);
  const minimumRadius = minimumRadiusOverride != null && Number.isFinite(Number(minimumRadiusOverride))
    ? clamp(Number(minimumRadiusOverride), 1, 1e6) : speed * speed / (127 * (e + f));
  const lengthLimit = transitionControl === 'length' && maximumTransitionLength > 0
    ? Number(maximumTransitionLength) : Infinity;
  return {
    speedKmh: speed, superelevation: e, sideFriction: f,
    maxLateralJerk: jerk, minimumTransition: minimum,
    maximumCurvatureRate:geometricRate,
    rotatedWidthM: width, maximumRelativeGradient: gradient,
    minimumRadius, maximumTransitionLength: lengthLimit,
    transitionControl: Number.isFinite(lengthLimit) ? 'length' : 'rate',
    minimumSpiral(k0, k1) {
      if (Number.isFinite(lengthLimit)) return transitionLength(k1 - k0,
        { minimumRadius, maximumTransitionLength: lengthLimit, transitionControl: 'length' });
      if(geometricRate)return Math.max(minimum,Math.abs(k1-k0)/geometricRate);
      const comfort = (speed / 3.6) ** 3 * Math.abs(k1 - k0) / jerk;
      const runoff = width * Math.abs(requiredSuperelevation(k1) -
        requiredSuperelevation(k0)) / gradient;
      return Math.max(minimum, comfort, runoff);
    },
  };
}

export function projectOnGuide(guide, point) {
  if (isCircularGuide(guide)) {
    const angle = Math.atan2(point.y - guide.center.y,
      point.x - guide.center.x);
    let parameter = angle;
    if (!angleOnArc(guide, angle)) {
      const start = guidePoint(guide, guide.startAngle);
      const end = guidePoint(guide, guide.endAngle);
      parameter = distance(point, start) <= distance(point, end)
        ? guide.startAngle : guide.endAngle;
    }
    const projected = guidePoint(guide, parameter);
    return { point: projected, parameter,
      distance: distance(point, projected) };
  }
  const dx = guide.b.x - guide.a.x,
    dy = guide.b.y - guide.a.y;
  const length = Math.hypot(dx, dy);
  if (length < EPS) return null;
  const direction = { x: dx / length, y: dy / length };
  const parameter = dot({ x: point.x - guide.a.x,
    y: point.y - guide.a.y }, direction);
  const projected = { x: guide.a.x + direction.x * parameter,
    y: guide.a.y + direction.y * parameter };
  return { point: projected, parameter,
    distance: distance(point, projected) };
}

export function engineeringBisectorSnap(guides, point, tolerance,
  view = null) {
  const lines = guides.filter((guide) => guide.type === 'line');
  let best = null;
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i], b = lines[j];
      const av = { x: a.b.x - a.a.x, y: a.b.y - a.a.y };
      const bv = { x: b.b.x - b.a.x, y: b.b.y - b.a.y };
      const al = Math.hypot(av.x, av.y), bl = Math.hypot(bv.x, bv.y);
      if (al < EPS || bl < EPS) continue;
      const divisor = cross(av, bv);
      if (Math.abs(divisor) < al * bl * 1e-5) continue;
      const between = { x: b.a.x - a.a.x, y: b.a.y - a.a.y };
      const factor = cross(between, bv) / divisor;
      const origin = { x: a.a.x + av.x * factor,
        y: a.a.y + av.y * factor };
      if (view && (origin.x < view.x || origin.x > view.x + view.w ||
        origin.y < view.y || origin.y > view.y + view.h)) continue;
      const u = { x: av.x / al, y: av.y / al };
      const v = { x: bv.x / bl, y: bv.y / bl };
      for (const direction of [{ x: u.x + v.x, y: u.y + v.y },
        { x: u.x - v.x, y: u.y - v.y }]) {
        const length = Math.hypot(direction.x, direction.y);
        if (length < EPS) continue;
        const unit = { x: direction.x / length,
          y: direction.y / length };
        const t = dot({ x: point.x - origin.x,
          y: point.y - origin.y }, unit);
        const projected = { x: origin.x + unit.x * t,
          y: origin.y + unit.y * t };
        const d = distance(projected, point);
        if (d <= tolerance && (!best || d < best.d))
          best = { ...projected, d, origin, direction: unit,
            kind: 'engineering-bisector' };
      }
    }
  return best;
}
