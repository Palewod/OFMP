import { BoundsIndex } from '../render/bounds-index.js';
const snapshots = new WeakMap();
export function ringsBounds(rings) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings)
    for (const p of r) {
      b.minX = Math.min(b.minX, p.x);
      b.minY = Math.min(b.minY, p.y);
      b.maxX = Math.max(b.maxX, p.x);
      b.maxY = Math.max(b.maxY, p.y);
    }
  return b;
}
// Worker snapshots are immutable within one document revision. Index each
// complete source feature once, and preserve its original ordering in queries.
export function snapshotFeaturesNear(snapshot, box, padding = 0) {
  let prepared = snapshots.get(snapshot.features);
  if (!prepared) {
    const index = new BoundsIndex(),
      order = new Map();
    snapshot.features.forEach((f, i) => {
      const b = ringsBounds(f.rings),
        r = f.geometry === 'line' ? Math.max(0, Number(f.widthM) || 0) / 2 : 0;
      order.set(f, i);
      index.insert(f, { x: b.minX - r, y: b.minY - r, x2: b.maxX + r, y2: b.maxY + r });
    });
    prepared = { index, order };
    snapshots.set(snapshot.features, prepared);
  }
  return prepared.index
    .query({ x: box.minX - padding, y: box.minY - padding, x2: box.maxX + padding, y2: box.maxY + padding })
    .sort((a, b) => prepared.order.get(a) - prepared.order.get(b));
}
