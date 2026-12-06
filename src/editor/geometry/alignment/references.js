import { alignmentPoint, distance, sampleAlignment } from './alignment.js';
import { uid } from '../../model/model.js';
import { bindEngineeringSpiral, guidePose } from '../engineering-connector.js';

export function alignmentGuides(alignment, owner, ids = []) {
  return alignment.pieces.map((piece, i) => {
    const end = alignmentPoint(piece, piece.length),
      base = {
        id: ids[i] || uid(),
        generatedBy: 'railwayAlignment',
        owner,
        station: piece.station,
        length: piece.length,
      };
    if (piece.type === 'line')
      return {
        ...base,
        type: 'line',
        a: { x: piece.x, y: piece.y },
        b: { x: end.x, y: end.y },
      };
    if (piece.type === 'arc') {
      const k = piece.k0,
        center = {
          x: piece.x - Math.sin(piece.heading) / k,
          y: piece.y + Math.cos(piece.heading) / k,
        };
      return {
        ...base,
        type: Math.abs(piece.k0 * piece.length) >= Math.PI * 2 - 1e-8 ? 'circle' : 'arc',
        center,
        radius: 1 / Math.abs(k),
        startAngle: Math.atan2(piece.y - center.y, piece.x - center.x),
        endAngle: Math.atan2(end.y - center.y, end.x - center.x),
        clockwise: k > 0,
      };
    }
    return {
      ...base,
      type: 'spiral',
      kind: 'single',
      points: sampleAlignment({ pieces: [piece] }),
      startPose: { x: piece.x, y: piece.y, angle: piece.heading },
      pieces: [{ length: piece.length, k0: piece.k0, k1: piece.k1 }],
      directions: [1, 1],
    };
  });
}

export function storeAlignmentGuides(project, feature, alignment) {
  project.extensions ??= {};
  feature.extensions ??= {};
  const storage = (project.extensions.engineeringGuides ??= {
    road: [],
    rail: [],
  });
  const old = (storage.rail || []).filter((g) => g.generatedBy === 'railwayAlignment' && g.owner === feature.id);
  // Older saves only kept lines and arcs. Reuse IDs within each kind so
  // inserting the missing transitions cannot change an existing reference.
  const previous = new Map();
  for (const guide of old) {
    if (!previous.has(guide.type)) previous.set(guide.type, []);
    previous.get(guide.type).push(guide);
  }
  const guides = [];
  for (const guide of alignmentGuides(alignment, feature.id)) {
    const last = guides.at(-1);
    if (guide.type === 'spiral' && last?.type === 'spiral') {
      last.length += guide.length;
      last.pieces.push(...guide.pieces);
      last.points.push(...guide.points.slice(1));
      last.kind = 'quick';
    } else {
      guide.id = previous.get(guide.type)?.shift()?.id || guide.id;
      guides.push(guide);
    }
  }
  const finalPiece = alignment.pieces.at(-1);
  const closed = finalPiece && guides.length > 1 &&
    distance(alignment.pieces[0], alignmentPoint(finalPiece, finalPiece.length)) < 1e-6;
  for (const [i, guide] of guides.entries())
    if (guide.type === 'spiral')
      bindEngineeringSpiral(guide, guides[i - 1] || (closed ? guides.at(-1) : null),
        guides[i + 1] || (closed ? guides[0] : null), guide.startPose, guidePose(guide, guide.length));
  storage.rail = [
    ...(storage.rail || []).filter((g) => g.generatedBy !== 'railwayAlignment' || g.owner !== feature.id),
    ...guides,
  ];
  const oldIds = new Set(old.map((g) => g.id));
  feature.extensions.engineeringGuideIds = [
    ...(feature.extensions.engineeringGuideIds || []).filter((id) => !oldIds.has(id)),
    ...guides.map((g) => g.id),
  ];
  return guides;
}
