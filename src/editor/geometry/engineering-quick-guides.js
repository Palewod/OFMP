import { bindEngineeringSpiral, guideParameter, guidePose } from './engineering-connector.js';
import { quickGuide } from './engineering-quick.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const coordinates = ({ x, y }) => ({ x, y });
const transition = piece => piece.start.curvature !== piece.end.curvature;

function coversSegment(guide, host) {
  if (guide.type !== 'line' || host.type !== 'line') return false;
  const length = distance(guide.a, guide.b);
  if (length < 1e-6) return false;
  return [host.a, host.b].every(point => {
    const t = guideParameter(guide, point);
    return t >= -1e-6 && t <= length + 1e-6 && distance(point, guidePose(guide, t)) < 1e-6;
  });
}

export function quickDraftGuides(pieces, startContact, endContact, guides, spacing, makeId) {
  const created = [], route = [];
  const support = (contact) => {
    if (!contact?.guide) return null;
    const host = contact.guide;
    const sameGuide = guide => !guide.invalid && !guide.invisible &&
      (guide.id === host.id || coversSegment(guide, host));
    const existing = guides.find(sameGuide) || created.find(sameGuide);
    if (existing) return existing;
    if (host.type !== 'line' || !host.invisible) return null;
    const line = {
      id: makeId(), type: 'line', a: coordinates(host.a), b: coordinates(host.b),
      sourcePath: host.id,
      ...(host.sourcePoints?.length && { sourcePoints: host.sourcePoints.map(coordinates) }),
      sourceDirection: contact.sourceDirection || null,
    };
    created.push(line);
    return line;
  };
  const start = support(startContact);
  const end = support(endContact);
  const entries = [];
  for (const piece of pieces) {
    const guide = quickGuide(piece, spacing);
    const last = entries.at(-1);
    if (transition(piece) && last?.guide.type === 'spiral') {
      last.guide.points.push(...guide.points.slice(1));
      last.guide.pieces.push(...guide.pieces);
      last.end = piece.end;
    } else entries.push({ guide: { ...guide, id: makeId(), quick: true }, start: piece.start, end: piece.end });
  }
  for (const [i, { guide, start: first, end: last }] of entries.entries()) {
    const from = entries[i - 1]?.guide || start, to = entries[i + 1]?.guide || end;
    if (guide.type === 'spiral') bindEngineeringSpiral(guide, from, to, first, last);
    created.push(guide);
    route.push(guide.id);
  }
  return { created, route };
}
