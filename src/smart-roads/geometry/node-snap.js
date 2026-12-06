import { crossSection } from './cross-section.js';
import { offsetPath } from './offset-path.js';
import { manualIntervals } from '../model/manual-sections.js';
import { smartMemberPart } from '../model/smart-member.js';

// Solve in centreline space, but test the physical nodes with the same snap
// policy as ordinary paths. Only the two neighbouring source segments affect
// an offset vertex, so this never clones or derives the entire project.
export function smartRoadNodeSnap(
  project,
  source,
  points,
  index,
  point,
  probe,
  { tolerance = 12, members = project.features } = {},
) {
  if (!source?.extensions?.smartRoad?.enabled || points.length < 2 || index < 0) return null;
  const from = Math.max(0, index - 1),
    to = Math.min(points.length - 1, index + 1);
  const local = points.slice(from, to + 1),
    at = index - from;
  let best = null;
  for (const band of crossSection(project, source, source.style?.widthM)) {
    if (!['main', 'side', 'path'].includes(band.role)) continue;
    const children = members.filter((child) => {
      const part = smartMemberPart(child);
      return part?.parent === source.id && part.band === band.id;
    });
    const sourceId = source.nodes?.[index];
    if (
      sourceId &&
      children.length &&
      !children.some((child) => {
        const part = smartMemberPart(child);
        const entry = part.baseline?.find((value) => value.sourceNodeId === sourceId);
        if (!entry) return false;
        const fraction =
          (part.sourceFrom ?? 0) +
          (part.sourceReversed ? 1 - entry.fraction : entry.fraction) * ((part.sourceTo ?? 1) - (part.sourceFrom ?? 0));
        return !manualIntervals(project, child).some(
          (range) => fraction >= range.from - 1e-7 && fraction <= range.to + 1e-7,
        );
      })
    )
      continue; // An independently edited member does not follow this node.
    const physical = (q, occurrence) => {
      const path = local.map((value, i) => (i === at ? q : value));
      return offsetPath(path, band.offset, { withSourceIndex: true }).filter((value) => value.sourceIndex === at)[
        occurrence
      ];
    };
    const count = offsetPath(
      local.map((q, i) => (i === at ? point : q)),
      band.offset,
      { withSourceIndex: true },
    ).filter((q) => q.sourceIndex === at).length;
    const member = { ...source, category: band.category, style: { ...source.style, widthM: band.width } };
    for (let occurrence = 0; occurrence < count; occurrence++) {
      const before = physical(point, occurrence),
        hit = probe(before, member);
      const target = !hit?.endpoint && hit?.targetId && project.features.find(f => f.id === hit.targetId);
      const endpoint = hit?.endpoint || target?.geometry === 'line' &&
        target.nodes[0] !== target.nodes.at(-1) && [target.nodes[0], target.nodes.at(-1)].includes(hit?.nodeId);
      if (hit?.kind !== 'node' || !endpoint) continue;
      let q = { x: point.x, y: point.y },
        actual = before;
      for (let step = 0; step < 8; step++) {
        actual = physical(q, occurrence);
        if (!actual) break;
        const ex = hit.x - actual.x,
          ey = hit.y - actual.y;
        if (Math.hypot(ex, ey) < 1e-7) break;
        const h = 0.001,
          x = physical({ x: q.x + h, y: q.y }, occurrence),
          y = physical({ x: q.x, y: q.y + h }, occurrence);
        if (!x || !y) break;
        const a = (x.x - actual.x) / h,
          b = (y.x - actual.x) / h,
          c = (x.y - actual.y) / h,
          d = (y.y - actual.y) / h;
        const det = a * d - b * c;
        if (Math.abs(det) < 1e-8) break;
        q = { x: q.x + (d * ex - b * ey) / det, y: q.y + (a * ey - c * ex) / det };
      }
      actual = physical(q, occurrence);
      const distance = Math.hypot(q.x - point.x, q.y - point.y);
      if (
        !actual ||
        Math.hypot(actual.x - hit.x, actual.y - hit.y) > 1e-5 ||
        distance > tolerance ||
        (best && distance >= best.distance)
      )
        continue;
      // Do not pass target node IDs/targetPath to commit: those describe B,
      // not A. Sharing them would collapse the design centre into its member.
      best = {
        ...q,
        kind: 'smart-offset',
        targetId: hit.targetId,
        distance,
        smartSnap: { band: band.id, point: { x: hit.x, y: hit.y } },
      };
    }
  }
  return best;
}
