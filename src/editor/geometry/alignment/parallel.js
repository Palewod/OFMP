import { offsetPath } from '../../../smart-roads/geometry/offset-path.js';
import { selfIntersects } from '../engineering-connector.js';

const samePoint = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= 1e-7;

function offsetSource(project, feature, order) {
  const point = index => project.nodes[feature.nodes[index]];
  const kept = [], aliases = new Map();
  for (let i = 0; i < order.length; i++) {
    const index = order[i], last = kept.at(-1), previous = kept.at(-2), next = order[i + 1];
    if (last !== undefined && samePoint(point(index), point(last))) {
      aliases.set(index, last);
      continue;
    }
    // If the exact same edge is traversed forward, back and forward again,
    // use its single traversal for offsetting. Keep both endpoint aliases so
    // a bridge or tunnel portal on any visit stays at the same position.
    if (previous !== undefined && next !== undefined &&
        samePoint(point(index), point(previous)) && samePoint(point(next), point(last))) {
      aliases.set(index, previous);
      aliases.set(next, last);
      i++;
      continue;
    }
    kept.push(index);
  }
  const positions = new Map();
  let position = 0;
  for (let i = 0; i < feature.nodes.length; i++)
    if (!aliases.has(i)) positions.set(i, position++);
  return { kept, aliases, positions: feature.nodes.map((_, i) => positions.get(aliases.get(i) ?? i)) };
}

export function parallelPath(points, offset, closed = false, withSourceIndex = false) {
  if (points.length < 2) throw Error('请选择至少两个相邻节点');
  let ps = points.map((p) => ({ x: p.x, y: p.y }));
  if (closed && Math.hypot(ps[0].x - ps.at(-1).x, ps[0].y - ps.at(-1).y) < 1e-7) ps.pop();
  if (closed) {
    if (ps.length < 3) throw Error('闭合路径至少需要三个节点');
    const wrapped = [ps.at(-1), ...ps, ps[0], ps[1]];
    ps = offsetPath(wrapped, offset, { withSourceIndex: true })
      .filter(p => p.sourceIndex >= 1 && p.sourceIndex <= ps.length)
      .map(({ sourceIndex, ...point }) => withSourceIndex ? { ...point, sourceIndex: sourceIndex - 1 } : point);
  } else ps = offsetPath(ps, offset, { withSourceIndex });
  if (selfIntersects(closed ? [...ps, ps[0]] : ps)) throw Error('线间距过大，偏移后发生交叉，请减小线间距');
  return ps;
}

export function parallelPlan(project, feature, { spacing = 5, count = 1, side = 'right', nodes = [] } = {}) {
  if (!['line', 'polygon'].includes(feature?.geometry) || feature.extensions?.svgSource)
    throw Error('选择一条路径或面以开始');
  if (!(Number.isFinite(spacing) && spacing > 0 && spacing <= 10000)) throw Error('线间距应大于 0 且不超过 10000 米');
  if (!Number.isInteger(count) || count < 1 || count > 50) throw Error('复线数量应为 1–50');
  const selected = new Set(nodes),
    indices = feature.nodes.map((id, i) => (selected.has(id) ? i : -1)).filter((i) => i >= 0);
  let order = feature.nodes.map((_, i) => i),
    closed =
      (feature.geometry === 'polygon' && !feature.openPath) ||
      feature.nodes[0] === feature.nodes.at(-1) ||
      Math.hypot(
        project.nodes[feature.nodes[0]].x - project.nodes[feature.nodes.at(-1)].x,
        project.nodes[feature.nodes[0]].y - project.nodes[feature.nodes.at(-1)].y,
      ) < 1e-7;
  if (indices.length) {
    if (indices.length < 2) throw Error('请选择至少两个相邻节点');
    if (!closed && indices.at(-1) - indices[0] + 1 !== indices.length) throw Error('请选择连续的一段节点');
    const starts = indices.filter(
      (i) => !selected.has(feature.nodes[(i - 1 + feature.nodes.length) % feature.nodes.length]),
    );
    if (starts.length > 1) throw Error('请选择连续的一段节点');
    const start = starts[0] ?? indices[0];
    order = [];
    for (let n = 0; n < feature.nodes.length; n++) {
      const i = (start + n) % feature.nodes.length;
      if (!selected.has(feature.nodes[i])) break;
      order.push(i);
    }
    closed = closed && order.length === feature.nodes.length;
  }
  const { kept, aliases, positions } = offsetSource(project, feature, order);
  const points = kept.map(i => project.nodes[feature.nodes[i]]);
  const offsets =
    side === 'center'
      ? Array.from({ length: count + 1 }, (_, i) => (i - count / 2) * spacing)
      : Array.from({ length: count }, (_, i) => (side === 'left' ? 1 : -1) * (i + 1) * spacing);
  const partial = order.length < feature.nodes.length;
  const offsetsWithIndices = offsets.map(d => parallelPath(points, d, closed, true)
    .map(p => ({ ...p, sourceIndex: kept[p.sourceIndex] })));
  if (closed && feature.geometry === 'line') for (const path of offsetsWithIndices)
    path.push({ ...path[0], sourceIndex: kept.at(-1) });
  return {
    order, partial, closed, side, aliases, positions,
    paths: offsetsWithIndices.map(path => path.map(({ x, y }) => ({ x, y }))),
    sourceIndices: offsetsWithIndices.map(path => path.map(p => p.sourceIndex)),
    holes: !partial && feature.holes?.length
      ? offsets.map(d => feature.holes.map(ring => parallelPath(ring.map(id => project.nodes[id]), d, true)))
      : [],
  };
}

export function parallelSpans(source, sourceIndices, targetNodes, makeId, positions) {
  const spans = [];
  const targetPositions = sourceIndices.map(index => positions[index]);
  for (const span of source.spans || []) {
    const a = positions[source.nodes.indexOf(span.from)], b = positions[source.nodes.lastIndexOf(span.to)];
    if (a === undefined || b === undefined || a === b) continue;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    let start = -1, hasSourceEdge = false;
    const append = end => {
      if (hasSourceEdge && targetNodes[start] !== targetNodes[end])
        spans.push({ ...structuredClone(span), id: makeId(), from: targetNodes[start], to: targetNodes[end] });
      start = -1;
      hasSourceEdge = false;
    };
    for (let i = 1; i < targetPositions.length; i++) {
      const j = targetPositions[i - 1], k = targetPositions[i];
      if (j >= lo && j <= hi && k >= lo && k <= hi && Math.abs(k - j) <= 1) {
        if (start < 0) start = i - 1;
        hasSourceEdge ||= j !== k;
      } else append(i - 1);
    }
    append(targetNodes.length - 1);
  }
  return spans;
}
