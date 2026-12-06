import { projectSegment } from './geometry.js';
import { lineWidth } from '../render/render.js';
import { isRoad } from '../model/catalog.js';
import { compatibleSnap } from './geometry.js';
import { spatialIndex } from './spatial-index.js';
export function edgeSnap(p, q, source, config, mode, scale) {
  if (!config.enabled || mode === 'off' || config.nodesOnly || source.geometry !== 'line' || !isRoad(source.category))
    return null;
  let best = null;
  const widths = new Map(), sourceWidth = mode === 'edge' ? lineWidth(p,source,scale) : 0;
  const eligible = (target) =>
      target !== source &&
      (config.smart === false ? target.geometry === 'line' : isRoad(target.category)) &&
      target.id !== source.id &&
      !target.nodes.includes(config.excludeNode) &&
      (!config.filter || config.filter(target)) &&
      (!config.sameLayer || target.category === source.category) &&
      (!config.sameLevel || target.level === source.level) &&
      compatibleSnap(source, target, { smart: config.smart !== false }),
    index = spatialIndex(p, p.features, config.indexRevision || 0),
    radius = config.tolerance + 100 / scale;
  for (const item of index.query(index.segments, {
    x: q.x - radius,
    y: q.y - radius,
    x2: q.x + radius,
    y2: q.y + radius,
  }, eligible)) {
    const target = item.f;
    const a = item.a,
      b = item.b,
      dx = b.x - a.x,
      dy = b.y - a.y,
      length = Math.hypot(dx, dy);
    if (!length) continue;
    if (!widths.has(target)) widths.set(target,lineWidth(p,target,scale));
    const offset = (widths.get(target) + sourceWidth) / 2;
    for (const sign of [1, -1]) {
      const x = (-dy / length) * offset * sign,
        y = (dx / length) * offset * sign,
        hit = projectSegment(q, { x: a.x + x, y: a.y + y }, { x: b.x + x, y: b.y + y });
      if (hit.d < config.tolerance && (!best || hit.d < best.d)) best = { ...hit, kind: 'edge', targetId: target.id };
    }
  }
  return best;
}
