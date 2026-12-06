import { structureRank } from '../geometry/paint-order.js';

// Order complete casing/surface batches instead of cutting a hole in a batch
// painted afterwards. A stable heap preserves the normal order of free batches.
export function planPaint(project, features, batchKey, isRoad) {
  const units = [],
    byKey = new Map(),
    byFeature = new Map();
  for (const f of features) {
    const key = isRoad(f) ? batchKey(f) : f;
    let unit = byKey.get(key);
    if (!unit) {
      unit = { index: units.length, features: [], edges: new Set(), incoming: 0 };
      byKey.set(key, unit);
      units.push(unit);
    }
    unit.features.push(f);
    if (!byFeature.has(f.id)) byFeature.set(f.id, new Set());
    byFeature.get(f.id).add(unit);
  }
  for (const r of project.extensions.lineOverlaps || []) {
    if (r.flat) continue;
    for (const lower of byFeature.get(r.below) || [])
      for (const upper of byFeature.get(r.above) || []) {
        const lowerFeature = lower.features.find((feature) => feature.id === r.below);
        const upperFeature = upper.features.find((feature) => feature.id === r.above);
        // Road stacking is an automatic physical rule (bridge > ground >
        // tunnel, then structure level). Legacy manual overlap records are
        // retained for file compatibility but cannot reorder road paint.
        // Road crossings are rendered from exact connected surface-overlap
        // regions. Letting the generic whole-object painter graph see even a
        // local road relation would restore the retired heuristic renderer.
        if (isRoad(lowerFeature) && isRoad(upperFeature)) continue;
        if (structureRank(lowerFeature?.structure) !== structureRank(upperFeature?.structure)) continue;
        if (lower === upper || lower.edges.has(upper)) continue;
        lower.edges.add(upper);
        upper.incoming++;
      }
  }
  const heap = [];
  const push = (unit) => {
    let at = heap.length;
    heap.push(unit);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (heap[parent].index <= unit.index) break;
      heap[at] = heap[parent];
      at = parent;
    }
    heap[at] = unit;
  };
  const pop = () => {
    const first = heap[0],
      last = heap.pop();
    if (!heap.length) return first;
    let at = 0;
    while (at * 2 + 1 < heap.length) {
      let child = at * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1].index < heap[child].index) child++;
      if (heap[child].index >= last.index) break;
      heap[at] = heap[child];
      at = child;
    }
    heap[at] = last;
    return first;
  };
  for (const unit of units) if (!unit.incoming) push(unit);
  const ordered = [],
    emitted = new Set();
  while (heap.length) {
    const unit = pop();
    emitted.add(unit);
    for (const f of unit.features) ordered.push(f);
    for (const next of unit.edges) if (--next.incoming === 0) push(next);
  }
  const masked = new Set();
  // Cyclic local crossings cannot be represented by a single painter order.
  // Preserve the existing mask fallback only for those unresolved batches.
  for (const unit of units)
    if (!emitted.has(unit)) {
      for (const f of unit.features) ordered.push(f);
      for (const f of unit.features) masked.add(f.id);
    }
  return { features: ordered, masked };
}
