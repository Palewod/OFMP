import { nearestOnPoints } from './line-math.js';

export function gradeAt(p, f, q) {
  if (!f.spans?.length) return { structure: f.structure || 'ground', level: f.level || 0 };
  const hit = nearestOnPoints(
      f.nodes.map((id) => p.nodes[id]),
      q,
    ),
    at = hit ? hit.index + hit.t : 0,
    span = (f.spans || []).find((s) => {
      const a = f.nodes.indexOf(s.from),
        b = f.nodes.indexOf(s.to);
      return at >= Math.min(a, b) - 1e-7 && at <= Math.max(a, b) + 1e-7;
    }),
    structure = span?.kind || f.structure;
  return { structure, level: span?.level ?? f.level ?? 0 };
}

// Rendering already knows which segment contains an arrow or its neighbour.
// Resolve the structure from that segment rather than searching the entire road.
export function gradeLookup(feature) {
  const ordinary = { structure: feature.structure || 'ground', level: feature.level || 0 };
  if (!feature.spans?.length) return () => ordinary;
  const positions = new Map(feature.nodes.map((id, index) => [id, index]));
  const ranges = feature.spans
    .map((span) => ({
      from: Math.min(positions.get(span.from), positions.get(span.to)),
      to: Math.max(positions.get(span.from), positions.get(span.to)),
      grade: { structure: span.kind, level: span.level ?? feature.level ?? 0 },
    }))
    .sort((a, b) => a.from - b.from);
  return (at) => {
    let low = 0,
      high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges[middle].from <= at + 1e-7) low = middle + 1;
      else high = middle;
    }
    const range = ranges[low - 1];
    return range && at <= range.to + 1e-7 ? range.grade : ordinary;
  };
}
