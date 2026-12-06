import { intersection } from '../model/model.js';
import { projectSegment } from './geometry.js';

// A bounded hierarchy avoids storing a segment once for every grid cell it crosses.
export function junctionPoints(project, features) {
  const segments = [];
  for (const f of features) {
    for (let i = 1; i < f.nodes.length; i++) {
      const a = project.nodes[f.nodes[i - 1]],
        b = project.nodes[f.nodes[i]];
      if (!a || !b || (a.x === b.x && a.y === b.y)) continue;
      segments.push({
        f,
        index: i - 1,
        a,
        b,
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        x2: Math.max(a.x, b.x),
        y2: Math.max(a.y, b.y),
      });
    }
  }
  segments.sort((a, b) => a.x + a.x2 - b.x - b.x2 || a.y + a.y2 - b.y - b.y2);
  function build(start, end) {
    if (start === end) return null;
    if (end - start <= 8) {
      const items = segments.slice(start, end);
      return {
        start,
        end,
        x: Math.min(...items.map((s) => s.x)),
        y: Math.min(...items.map((s) => s.y)),
        x2: Math.max(...items.map((s) => s.x2)),
        y2: Math.max(...items.map((s) => s.y2)),
      };
    }
    const mid = (start + end) >>> 1,
      left = build(start, mid),
      right = build(mid, end);
    return {
      start,
      end,
      left,
      right,
      x: Math.min(left.x, right.x),
      y: Math.min(left.y, right.y),
      x2: Math.max(left.x2, right.x2),
      y2: Math.max(left.y2, right.y2),
    };
  }
  const root = build(0, segments.length),
    points = new Map();
  const overlaps = (a, b) => a.x <= b.x2 && a.x2 >= b.x && a.y <= b.y2 && a.y2 >= b.y;
  function record(q, a, b) {
    const key = Math.round(q.x * 1e5) + ',' + Math.round(q.y * 1e5);
    let point = points.get(key);
    if (!point) points.set(key, (point = { x: q.x, y: q.y, segments: new Set() }));
    point.segments.add(a);
    point.segments.add(b);
  }
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    function visit(node) {
      if (!node || node.end <= i + 1 || !overlaps(a, node)) return;
      if (node.left) {
        visit(node.left);
        visit(node.right);
        return;
      }
      for (let j = Math.max(i + 1, node.start); j < node.end; j++) {
        const b = segments[j];
        if (a.f === b.f || !overlaps(a, b)) continue;
        const q = intersection(a.a, a.b, b.a, b.b);
        if (q) record(q, a, b);
        else {
          for (const n of [a.a, a.b]) if (projectSegment(n, b.a, b.b).d < 1e-7) record(n, a, b);
          for (const n of [b.a, b.b]) if (projectSegment(n, a.a, a.b).d < 1e-7) record(n, a, b);
        }
      }
    }
    visit(root);
  }
  return [...points.values()];
}
