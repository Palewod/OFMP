// Bounding trees are the broad phase only. A diagonal name's empty bounding
// corners must not hide neighbouring roads. Compare oriented glyph runs in
// the narrow phase, using the same path and measured extent as the renderer.
import { measure, atDistance } from '../geometry/line-math.js';
// Mapnik's limit is the angle between consecutive glyphs, not the total
// bend of the label. A smooth long arc can therefore carry readable text.
export function lineGlyphAnglesFit(points, advances, maxDelta = 22.5) {
  const path = measure(points),
    width = advances.reduce((sum, value) => sum + value, 0);
  let distance = (path.length - width) / 2,
    previous = null;
  for (const advance of advances) {
    const q = atDistance(path, distance + advance / 2),
      angle = Math.atan2(q.uy, q.ux);
    if (
      previous !== null &&
      Math.abs(Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous))) > (maxDelta * Math.PI) / 180
    )
      return false;
    previous = angle;
    distance += advance;
  }
  return true;
}
export function textFootprints(mark, width, height, pad = 0) {
  if (mark.kind !== 'line') {
    const a = ((mark.angle || 0) * Math.PI) / 180;
    return [{ x: mark.x, y: mark.y, ux: Math.cos(a), uy: Math.sin(a), hx: width / 2 + pad, hy: height / 2 + pad, pad }];
  }
  const path = measure(mark.points),
    n = Math.max(1, Math.ceil(width / Math.max(height * 0.75, 1e-7))),
    step = width / n;
  return Array.from({ length: n }, (_, i) => {
    const q = atDistance(path, Math.max(0, (path.length - width) / 2 + (i + 0.5) * step));
    return { x: q.x, y: q.y, ux: q.ux, uy: q.uy, hx: step / 2 + pad, hy: height / 2 + pad, pad };
  });
}
function intersects(a, b, ownMargins = false) {
  const ap=ownMargins?(a.pad||0):0,bp=ownMargins?(b.pad||0):0;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  for (const [x, y] of [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ]) {
    const ra = (a.hx-ap) * Math.abs(a.ux * x + a.uy * y) + (a.hy-ap) * Math.abs(-a.uy * x + a.ux * y);
    const rb = (b.hx-bp) * Math.abs(b.ux * x + b.uy * y) + (b.hy-bp) * Math.abs(-b.uy * x + b.ux * y);
    if (Math.abs(dx * x + dy * y) > ra + rb) return false;
  }
  return true;
}
export function textCollides(a, b) {
  // A composite annotation reserves a margin around the whole annotation,
  // not between its own parts. Its actual glyphs must still never overlap.
  const ownMargins=!!a.compoundOwner && a.compoundOwner===b.compoundOwner;
  return !a.footprints || !b.footprints || a.footprints.some((p) => b.footprints.some((q) => intersects(p, q,ownMargins)));
}
export function footprintBounds(footprints) {
  const box = { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity };
  for (const r of footprints) {
    const w = Math.abs(r.ux) * r.hx + Math.abs(r.uy) * r.hy,
      h = Math.abs(r.uy) * r.hx + Math.abs(r.ux) * r.hy;
    box.x = Math.min(box.x, r.x - w);
    box.x2 = Math.max(box.x2, r.x + w);
    box.y = Math.min(box.y, r.y - h);
    box.y2 = Math.max(box.y2, r.y + h);
  }
  return box;
}
