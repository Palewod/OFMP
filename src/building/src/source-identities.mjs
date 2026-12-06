import { polygonArea, polygonCentroid } from './geometry.mjs';

const cache = new WeakMap();
const metres = (ring) => (ring || []).map(([x, y]) => ({ x: x / 10, y: y / 10 }));
const quantize = (value) => Math.sign(value) * Math.floor(Math.abs(value) * 10 + 0.5 + 1e-7);
function canonicalRing(points) {
  const raw = points.slice(0, -1).map((p) => p.join(',')),
    candidates = [];
  for (const order of [raw, [...raw].reverse()]) {
    const first = [...order].sort()[0];
    for (let i = 0; i < order.length; i++)
      if (order[i] === first) candidates.push([...order.slice(i), ...order.slice(0, i)].join(';'));
  }
  return candidates.sort()[0] || '';
}

// Physical footprint layouts, independent of source position, vertex start,
// building order and rotation. The parcel outline is deliberately excluded:
// two differently clipped source windows can contain the same buildings.
export function sourceLayoutIdentity(template) {
  const shapes = (template.buildings || []).map((b) => metres(b.ring_dm)),
    weighted = shapes.map((r) => ({ area: polygonArea(r), center: polygonCentroid(r) })),
    total = weighted.reduce((sum, b) => sum + b.area, 0);
  if (!(total > 0)) return '';
  const cx = weighted.reduce((sum, b) => sum + b.area * b.center.x, 0) / total,
    cy = weighted.reduce((sum, b) => sum + b.area * b.center.y, 0) / total,
    edges = shapes.flatMap((r) =>
      r
        .slice(1)
        .map((b, i) => ({
          length: Math.hypot(b.x - r[i].x, b.y - r[i].y),
          angle: Math.atan2(b.y - r[i].y, b.x - r[i].x),
        })),
    ),
    longest = Math.max(...edges.map((e) => e.length)),
    axes = [];
  for (const edge of edges) {
    if (edge.length < longest - 1e-7) continue;
    const axis = ((edge.angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (!axes.some((a) => Math.abs(Math.sin(a - axis)) < 1e-8)) axes.push(axis);
  }
  const layouts = [];
  for (const axis of axes)
    for (let turn = 0; turn < 4; turn++) {
      const angle = -axis + (turn * Math.PI) / 2,
        c = Math.cos(angle),
        s = Math.sin(angle);
      layouts.push(
        shapes
          .map((r) =>
            canonicalRing(
              r.map((p) => [quantize((p.x - cx) * c - (p.y - cy) * s), quantize((p.x - cx) * s + (p.y - cy) * c)]),
            ),
          )
          .sort()
          .join('|'),
      );
    }
  return layouts.sort()[0];
}

export function sourceIdentityGroups(pack) {
  let result = cache.get(pack);
  if (result) return result;
  const keys = [],
    groups = new Map();
  for (const [index, template] of pack.templates.entries()) {
    const key = sourceLayoutIdentity(template);
    keys.push(key);
    if (!key) continue;
    const group = groups.get(key) || [];
    group.push(index);
    groups.set(key, group);
  }
  result = { keys, groups };
  cache.set(pack, result);
  return result;
}

export function expandedSourceExclusions(pack, indexes = []) {
  if (!indexes.length) return [];
  const { keys, groups } = sourceIdentityGroups(pack),
    result = new Set();
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= keys.length) continue;
    for (const alias of groups.get(keys[index]) || [index]) result.add(alias);
  }
  return [...result].sort((a, b) => a - b);
}

export function compiledSourceIdentities(pack) {
  return [...sourceIdentityGroups(pack).groups.values()];
}
export function restoreSourceIdentities(pack, groups) {
  if(!Array.isArray(groups))return false;
  const keys=Array(pack.templates.length).fill(''),seen=new Set(),index=new Map();
  for(const [key,ids]of groups.entries()) {
    if(!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.some(id=>!Number.isInteger(id)||!pack.templates[id]||seen.has(id)))return false;
    for(const id of ids){seen.add(id);keys[id]=key;}
    index.set(key,ids);
  }
  cache.set(pack,{keys,groups:index});return true;
}
