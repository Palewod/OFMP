import { moveNodes } from './node-edit.js';
import { allNodes } from './rings.js';

export function moveSelectedNodes(project, featureIds, nodeIds, delta, shared = false, candidates = project.features) {
  const chosen = new Set(nodeIds);
  const targets = new Set(featureIds);
  const moved = new Set();
  const result = [];
  for (const feature of candidates) {
    if (!targets.has(feature.id)) continue;
    const ids = allNodes(feature).filter((id) => chosen.has(id) && (!shared || !moved.has(id)));
    for (const id of ids) moved.add(id);
    if (ids.length) result.push(...moveNodes(project, feature, ids, delta, { shared }));
  }
  return result;
}

// Resolve ownership and shared-node detachment once for a pointer gesture.
export function prepareNodeDrag(project, featureIds, nodeIds, shared = false, candidates = project.features) {
  // Derived smart-road members can be rebuilt between pointerdown and the
  // first move. Keep only persistent nodes that still exist; a stale member
  // must not turn into an undefined.x exception during a drag.
  const valid = nodeIds.filter((id) => project.nodes[id] &&
    Number.isFinite(project.nodes[id].x) && Number.isFinite(project.nodes[id].y));
  const ids = moveSelectedNodes(project, featureIds, valid, { x: 0, y: 0 }, shared, candidates);
  const chosen = new Set(ids);
  const targets = new Set(featureIds);
  const objects = candidates
    .filter((f) => targets.has(f.id))
    .map((f) => ({
      ...f,
      nodes: allNodes(f).filter((id) => chosen.has(id)),
    }))
    .filter((f) => f.nodes.length);
  return { ids, objects };
}

export function translateNodeDrag(project, state, delta) {
  if (!state || !delta || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return;
  for (const id of new Set(state.ids)) {
    const node = project.nodes[id];
    if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
    node.x += delta.x;
    node.y += delta.y;
    if (delta.x || delta.y) delete project.nodes[id].generatedBy;
  }
}
