import { canvasFrameSnap, findSnap, compatibleSnap } from './geometry.js';
import { edgeSnap } from './edge-snap.js';
export { compatibleSnap };
const candidateProjects = new WeakMap();
export function dragSnap(p, objects, pivot, config) {
  if (config.enabled === false) return null;
  const chosen = config.movingIds || new Set(objects.map((f) => f.id));
  let best = null;
  for (const f of objects) {
    if (f.geometry !== 'line' && !(config.smart === false && f.geometry === 'point')) continue;
    const closest = [];
    for (const id of f.nodes) {
      const dx = p.nodes[id].x - pivot.x, dy = p.nodes[id].y - pivot.y;
      const d = dx * dx + dy * dy;
      if (closest.length < 2 || d < closest[1].d) {
        closest.push({ id, d });
        closest.sort((a, b) => a.d - b.d);
        closest.length = Math.min(2, closest.length);
      }
    }
    const near = closest.map((item) => item.id);
    const rules = {
      ...config,
      source: f,
      filter: (g) => !chosen.has(g.id) && compatibleSnap(f, g, { smart: config.smart !== false }) && (!config.filter || config.filter(g)),
    };
    for (const id of new Set([f.nodes[0], f.nodes.at(-1), ...near])) {
      const q = p.nodes[id];
      const candidates = config.candidatesAt?.(q, f);
      let hit;
      if (candidates && !candidates.length) {
        hit = config.endpointsOnly ? null : canvasFrameSnap(p, q, config.tolerance, config.nodesOnly);
      } else {
        let nearby = p;
        if (candidates) {
          nearby = candidateProjects.get(candidates);
          if (nearby?.nodes !== p.nodes) {
            nearby = { ...p, features: candidates };
            candidateProjects.set(candidates, nearby);
          }
        }
        hit = edgeSnap(nearby, q, f, rules, config.edgeMode || 'off', config.scale || 1) || findSnap(nearby, q, rules);
      }
      if (hit?.kind) {
        const d = Math.hypot(hit.x - q.x, hit.y - q.y);
        // An anchor already on the frame supplies no correction. Let a
        // different anchor reach a real target instead of winning with zero.
        if(hit.kind==='canvas'&&d<1e-8)continue;
        if (!best || d < best.d) best = { ...hit, d, dx: hit.x - q.x, dy: hit.y - q.y };
      }
    }
  }
  return best;
}
