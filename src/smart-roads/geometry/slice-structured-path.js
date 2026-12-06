import { measure, atDistance } from '../../editor/geometry/line-math.js';

// Slice by metric distance and retain exact bridge/tunnel boundary vertices.
// Never remap a structure boundary by a proportion of the node count: node
// spacing is intentionally non-uniform on manually edited roads.
export function sliceStructuredPath(project, feature, start, end, id, outputNodes) {
  const line = measure(feature.nodes.map((key) => project.nodes[key]));
  const indices = new Map(feature.nodes.map((key, i) => [key, i]));
  start = Math.max(0, Math.min(line.length, start));
  end = Math.max(start, Math.min(line.length, end));
  const ranges = (feature.spans || []).flatMap((span) => {
    const a = line.stations[indices.get(span.from)],
      b = line.stations[indices.get(span.to)];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return [];
    const from = Math.max(start, Math.min(a, b)),
      to = Math.min(end, Math.max(a, b));
    return to - from > 1e-7 ? [{ span, from, to }] : [];
  });
  const distances = [
    ...new Set([
      start,
      end,
      ...line.stations.filter((s) => s > start && s < end),
      ...ranges.flatMap((r) => [r.from, r.to]),
    ]),
  ].sort((a, b) => a - b);
  const keys = new Map();
  const nodes = distances.map((d, i) => {
    const key = id + ':' + i,
      point = atDistance(line, d);
    outputNodes[key] = { x: point.x, y: point.y };
    keys.set(d, key);
    return key;
  });
  return { nodes, spans: ranges.map(({ span, from, to }) => ({ ...span, from: keys.get(from), to: keys.get(to) })) };
}
