import { alignmentPoint, sampleAlignment, wrapAngle } from './alignment.js';
import { approachLength, eulerShift } from './platform.js';
import { pathPose } from './turnout.js';

// Build the two throats and the platform-facing track directly when their
// approach axes agree. Extending a throat past a free terminal permits that
// terminal to stay wider instead of compressing the transition.
export function straightStationLead(rail, from, to, body, middle, design) {
  const a = pathPose(rail.path, from), b = pathPose(rail.path, to);
  const heading = a.angle;
  const cos = Math.cos(heading), sin = Math.sin(heading);
  const x = (p) => (p.x - a.x) * cos + (p.y - a.y) * sin;
  const y = (p) => -(p.x - a.x) * sin + (p.y - a.y) * cos;
  const extent = x(b), offset = y(middle);
  if (extent <= 2 || Math.abs(y(b)) > 0.01 || Math.abs(wrapAngle(b.angle - heading)) > 0.001) return null;
  if (Math.abs(offset) < 0.001) return null;
  const first = x(body[0]), last = x(body[1]);
  const start = Math.min(first, last), end = Math.max(first, last);
  if (end < 0 || start > extent) return null;
  const need = approachLength(offset, design);
  if ((from > 1e-5 && start < need - 1e-6) || (to < rail.path.length - 1e-5 && extent - end < need - 1e-6)) return null;
  const before = Math.max(need, start), after = Math.max(need, extent - end);
  const local = [];
  const line = (left, right, y) => {
    if (right - left > 1e-8) local.push({ type: 'line', x: left, y, heading: 0, length: right - left, k0: 0, k1: 0 });
  };
  const wing = (left, length, y, displacement) => {
    for (const piece of eulerShift(length, displacement).pieces)
      local.push({ ...piece, x: left + piece.x, y: y + piece.y });
  };
  wing(start - before, before, 0, offset);
  line(start, end, offset);
  wing(end, after, offset, -offset);
  const pieces = [];
  let length = 0;
  for (const piece of local) {
    const tip = alignmentPoint(piece, piece.length);
    if (tip.x <= 1e-7 || piece.x >= extent - 1e-7) continue;
    const atX = (value) => {
      let lo = 0, hi = piece.length;
      for (let i = 0; i < 36; i++) {
        const m = (lo + hi) / 2;
        if (alignmentPoint(piece, m).x < value) lo = m;
        else hi = m;
      }
      return (lo + hi) / 2;
    };
    const left = piece.x < -1e-7 ? atX(0) : 0;
    const right = tip.x > extent + 1e-7 ? atX(extent) : piece.length;
    if (right - left <= 1e-6) continue;
    const pose = alignmentPoint(piece, left);
    const k = (s) => piece.k0 + (piece.k1 - piece.k0) * s / piece.length;
    pieces.push({ ...piece, x: a.x + pose.x * cos - pose.y * sin, y: a.y + pose.x * sin + pose.y * cos,
      heading: heading + pose.angle, k0: k(left), k1: k(right), length: right - left, station: length });
    length += right - left;
  }
  if (!pieces.length) return null;
  const alignment = { version: 1, pieces, length, options: { minimumRadius: design.radius,
    curvatureRate: design.rate * 1e-6, minimumTangent: 0, overview: 0, variableRate: true } };
  // Keep editable control vertices along the broad section as well as the
  // denser rendering samples on the curved pieces.
  const samplingPieces = pieces.flatMap((piece) => {
    if (piece.type !== 'line' || piece.length <= 18) return [piece];
    const count = Math.ceil(piece.length / 18), step = piece.length / count;
    return Array.from({ length: count }, (_, index) => ({ ...piece, ...alignmentPoint(piece, index * step), length: step }));
  });
  alignment.points = sampleAlignment({ ...alignment, pieces: samplingPieces }, 0.008);
  return alignment;
}

// A short, curved yard may have free terminals at both ends. Use a common
// circular family in that case, so each movable track has the same lateral
// profile and cannot converge on the next movable track near the terminals.
export function openStationArcBank(rows, targets, axis, baseCurvature, preferred, minimum, platformGaps, design) {
  const side = Math.sign(baseCurvature);
  if (Math.abs(baseCurvature) < 1e-8) return null;
  const movable = rows.map(({ rail }, i) => {
    if (rail.fixed || rail.feature.extensions?.platformLocked || targets[i].length < 3) return false;
    return targets[i].some((point) => {
      const base = pathPose(rail.path, point.sourceStation);
      return Math.hypot(point.x - base.x, point.y - base.y) > 0.03;
    });
  });
  if (rows.some(({ rail }, i) => movable[i] &&
    (targets[i][0].sourceStation > 1e-5 || targets[i].at(-1).sourceStation < rail.path.length - 1e-5))) return null;
  const endpoints = new Map();
  for (const { rail } of rows) {
    for (const id of new Set(rail.feature.nodes)) endpoints.set(id, (endpoints.get(id) || 0) + 1);
  }
  if (rows.some(({ rail }, i) => movable[i] &&
    [rail.feature.nodes[0], rail.feature.nodes.at(-1)].some((id) => endpoints.get(id) > 1))) return null;
  if (!movable.some(Boolean)) return null;
  const baseRadius = Math.max(1 / Math.abs(baseCurvature), design.radius + 0.01);
  for (const radius of [baseRadius, baseRadius + 16, baseRadius + 48]) {
    const alignments = concentricBank(rows, axis, side, radius, preferred, minimum, platformGaps, design, movable);
    if (alignments) return alignments;
  }
  return null;
}

function concentricBank(rows, axis, side, radius, preferred, minimum, platformGaps, design, movable) {
  const cos = Math.cos(axis.angle), sin = Math.sin(axis.angle);
  const center = { x: axis.x - side * radius * sin, y: axis.y + side * radius * cos };
  const level = (p) => side * (radius - Math.hypot(p.x - center.x, p.y - center.y));
  const angle = (p) => wrapAngle(Math.atan2(p.y - center.y, p.x - center.x) - axis.angle + side * Math.PI / 2);
  const preferredOffsets = preferred.map(level);
  const offsets = preferredOffsets.slice();
  const result = new Map();
  for (let i = 0; i < rows.length;) {
    if (!movable[i]) { i++; continue; }
    const first = i;
    while (i < rows.length && movable[i]) i++;
    const last = i - 1, prefixes = [0];
    for (let j = first; j < last; j++) {
      const gap = platformGaps.has(j) ? Math.max(minimum[j], preferredOffsets[j + 1] - preferredOffsets[j]) : minimum[j];
      prefixes.push(prefixes.at(-1) + gap);
    }
    let low = -Infinity, high = Infinity;
    if (side > 0) high = radius - design.radius - 0.01 - prefixes.at(-1);
    else low = design.radius + 0.01 - radius;
    for (const [index, sign] of [[first - 1, 1], [last + 1, -1]]) {
      const rail = rows[index]?.rail;
      if (!rail) continue;
      const path = rail.currentPath || rail.path;
      // Only constrain the neighbouring length occupied by the new bank.
      const track = rows[sign > 0 ? first : last].rail;
      const ends = [angle(pathPose(track.path, 0)), angle(pathPose(track.path, track.path.length))];
      const lo = Math.min(...ends) - 0.003, hi = Math.max(...ends) + 0.003;
      const gap = minimum[sign > 0 ? index : last] + 0.18;
      let minimumOffset = Infinity, maximumOffset = -Infinity;
      for (const segment of path.segments) {
        for (const point of [segment.a, segment.b]) {
          const at = angle(point);
          if (at < lo || at > hi) continue;
          const offset = level(point);
          minimumOffset = Math.min(minimumOffset, offset);
          maximumOffset = Math.max(maximumOffset, offset);
          if (sign > 0) low = Math.max(low, offset + gap);
          else high = Math.min(high, offset - gap - prefixes.at(-1));
        }
      }
      // A concentric bank can follow a circular fixed neighbour, but cannot
      // follow an S curve by moving the entire bank beyond its worst bulge.
      // Such a corridor needs the conforming lead construction instead.
      if (maximumOffset - minimumOffset > 0.25) return null;
    }
    if (low > high + 1e-6) return null;
    // The same lateral shift applies across this run of tracks. This keeps
    // the requested gap wherever the original tracks covered the platform.
    const target = prefixes.reduce((sum, prefix, j) => sum + preferredOffsets[first + j] - prefix, 0) / prefixes.length;
    const center = Math.min(high, Math.max(low, target));
    for (let j = first; j <= last; j++) offsets[j] = center + prefixes[j - first];
  }
  for (const [i, { rail }] of rows.entries()) {
    if (!movable[i]) continue;
    const a = angle(pathPose(rail.path, 0)), b = angle(pathPose(rail.path, rail.path.length));
    if (Math.max(Math.abs(a), Math.abs(b)) >= 1.22) return null;
    const direction = Math.sign(b - a);
    if (!direction) return null;
    const arcRadius = radius - side * offsets[i], length = Math.abs(b - a) * arcRadius, k = direction / arcRadius;
    const bearing = axis.angle - side * Math.PI / 2 + a;
    const pieces = [{ type: 'arc', x: center.x + arcRadius * Math.cos(bearing), y: center.y + arcRadius * Math.sin(bearing),
      heading: bearing + direction * Math.PI / 2, length, k0: k, k1: k, station: 0 }];
    const alignment = { version: 1, pieces, length, options: { minimumRadius: design.radius,
      curvatureRate: design.rate * 1e-6, minimumTangent: 0, overview: 0, variableRate: true } };
    alignment.points = sampleAlignment(alignment, 0.002);
    result.set(rail.id, alignment);
  }
  return result.size ? result : null;
}
