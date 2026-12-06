import { nodeWindow } from './node-window.js';
const cache = new WeakMap();
const overlaps = (a, b) => !(a.x2 < b.x || a.x > b.x2 || a.y2 < b.y || a.y > b.y2);
const sourceOrder = (a, b) => a.x + a.x2 - b.x - b.x2 || a.y + a.y2 - b.y - b.y2;
function sourceRecord(project, feature) {
  const window = nodeWindow(project, feature), roots = window.roots.filter(Boolean);
  return roots.length ? {
    f: feature,
    x: Math.min(...roots.map(root => root.x)),
    y: Math.min(...roots.map(root => root.y)),
    x2: Math.max(...roots.map(root => root.x2)),
    y2: Math.max(...roots.map(root => root.y2)),
  } : null;
}
export function localSnapWindows(project, features, eligible) {
  return features.filter(eligible).map(feature => sourceRecord(project, feature)).filter(Boolean).sort(sourceOrder)
    .map(record => ({ ...record, window: nodeWindow(project, record.f) }));
}

// Index objects first, then query their shared node hierarchy. Long coastlines
// no longer allocate global hash-grid records for every node and segment.
export class FeatureSpatialIndex {
  constructor(project, features) {
    this.p = project;
    this.nodes = Symbol('nodes');
    this.segments = Symbol('segments');
    this.items = features.map(feature => sourceRecord(project, feature)).filter(Boolean).sort(sourceOrder);
    const build = (start, end) => {
      if (start === end) return null;
      const node = { start, end, x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity };
      const include = (q) => {
        node.x = Math.min(node.x, q.x);
        node.y = Math.min(node.y, q.y);
        node.x2 = Math.max(node.x2, q.x2);
        node.y2 = Math.max(node.y2, q.y2);
      };
      if (end - start <= 8) for (let i = start; i < end; i++) include(this.items[i]);
      else {
        const mid = (start + end) >>> 1;
        node.left = build(start, mid);
        node.right = build(mid, end);
        include(node.left);
        include(node.right);
      }
      return node;
    };
    this.root = build(0, this.items.length);
  }
  nearest(point, eligible = () => true) {
    let best = null;
    const distance = (box) =>
      Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x2), Math.max(box.y - point.y, 0, point.y - box.y2));
    const visit = (node) => {
      if (!node || distance(node) > (best?.d ?? Infinity)) return;
      if (node.left) {
        const first = distance(node.left) <= distance(node.right);
        visit(first ? node.left : node.right);
        visit(first ? node.right : node.left);
      } else
        for (let i = node.start; i < node.end; i++) {
          const { f } = this.items[i];
          if (f.geometry === 'point' || !eligible(f)) continue;
          const hit = nodeWindow(this.p, f).nearestSegment(point);
          if (hit && (!best || hit.d < best.d)) best = { ...hit, feature: f };
        }
    };
    visit(this.root);
    return best;
  }
  query(kind, box, eligible = () => true) {
    const out = [];
    const visit = (node) => {
      if (!node || !overlaps(node, box)) return;
      if (node.left) {
        visit(node.left);
        visit(node.right);
        return;
      }
      for (let i = node.start; i < node.end; i++) {
        const item = this.items[i];
        if (!overlaps(item, box) || !eligible(item.f)) continue;
        const index = nodeWindow(this.p, item.f);
        if (kind === this.nodes) for (const point of index.visible(box)) out.push({ ...point, f: item.f });
        else for (const segment of index.segments(box)) out.push(segment);
      }
    };
    visit(this.root);
    return out;
  }
  nearestNode(point, radius, eligible = () => true, exclude = null, endpointsOnly = false) {
    let best=null,limit=radius;
    const distance=box=>Math.hypot(Math.max(box.x-point.x,0,point.x-box.x2),Math.max(box.y-point.y,0,point.y-box.y2));
    const visit=node=>{
      if (!node || distance(node)>limit || limit===0) return;
      if (node.left) {visit(node.left);visit(node.right);return;}
      for (let i=node.start;i<node.end;i++) {
        const {f}=this.items[i];
        if (!eligible(f) || (endpointsOnly && (f.geometry!=='line' || f.nodes[0]===f.nodes.at(-1)))) continue;
        const hit=nodeWindow(this.p,f).nearestMatchingNode(point,limit,exclude,endpointsOnly);
        if (hit) {limit=hit.d;best={...hit,f};}
      }
    };
    visit(this.root);
    return best;
  }
}
export function spatialIndex(p, features, revision = 0) {
  let entry = cache.get(p);
  if (!entry || entry.revision !== revision) {
    entry = { revision, index: new FeatureSpatialIndex(p, features) };
    cache.set(p, entry);
  }
  return entry.index;
}
export function clearSpatialIndex(p) {
  cache.delete(p);
}
