import { polygonArea, polygonCentroid } from './geometry.mjs';

export const STREET_STRUCTURE_LIMITS = Object.freeze({
  boundarySamples: 16,
  streetSegments: 48,
  registrationPoses: 4,
  shortlistSources: 256,
  directSources: 40,
  pieceSources: 12,
  directInspections: 96,
  pieceInspections: 64,
  splitBeam: 3,
  splitLevels: 11,
  splitCutsPerPiece: 12,
  maximumPieces: 12,
  splitMatchingPieces: 14,
  laneConnectors: 6,
});
const PI = Math.PI,
  TAU = PI * 2;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const angleDifference = (a, b) => {
  let d = Math.abs(a - b) % TAU;
  return d > PI ? TAU - d : d;
};
function segmentsOf(points) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = b.x - a.x,
      dy = b.y - a.y,
      length = Math.hypot(dx, dy);
    if (length > 1e-7)
      out.push({
        a,
        b,
        dx,
        dy,
        length,
        length2: length * length,
        ux: dx / length,
        uy: dy / length,
        angle: Math.atan2(dy, dx),
      });
  }
  return out;
}
function distanceToSegment(point, edge) {
  const t = clamp(((point.x - edge.a.x) * edge.dx + (point.y - edge.a.y) * edge.dy) / edge.length2, 0, 1);
  return Math.hypot(point.x - edge.a.x - t * edge.dx, point.y - edge.a.y - t * edge.dy);
}

// A road boundary carries the orientation frame of its real buildings. The
// descriptor contains no wall orientations or target-building information.
export function describeStreetStructure(ring, roads = []) {
  let boundary = [...ring];
  if (boundary[0].x !== boundary.at(-1).x || boundary[0].y !== boundary.at(-1).y) boundary.push(boundary[0]);
  let signed = 0;
  for (let i = 1; i < boundary.length; i++)
    signed += boundary[i - 1].x * boundary[i].y - boundary[i].x * boundary[i - 1].y;
  if (signed < 0) boundary.reverse();
  const center = polygonCentroid(boundary),
    area = polygonArea(boundary),
    span = Math.sqrt(Math.max(1, area));
  const edges = segmentsOf(boundary),
    perimeter = edges.reduce((sum, edge) => sum + edge.length, 0),
    samples = [];
  let index = 0,
    passed = 0;
  for (let i = 0; i < STREET_STRUCTURE_LIMITS.boundarySamples; i++) {
    const position = ((i + 0.5) / STREET_STRUCTURE_LIMITS.boundarySamples) * perimeter;
    while (index < edges.length - 1 && passed + edges[index].length <= position + perimeter * 1e-10)
      passed += edges[index++].length;
    const edge = edges[index],
      t = clamp((position - passed) / edge.length, 0, 1);
    samples.push({
      x: edge.a.x + edge.dx * t - center.x,
      y: edge.a.y + edge.dy * t - center.y,
      ux: edge.ux,
      uy: edge.uy,
      angle: edge.angle,
    });
  }
  const longEdges = edges.filter((edge) => edge.length >= Math.max(3, span * 0.055));
  let boundarySegments =
    longEdges.length >= 3
      ? longEdges
      : edges.length <= 32
        ? edges
        : samples.flatMap((sample) =>
            segmentsOf([
              {
                x: center.x + sample.x - (sample.ux * perimeter) / 32,
                y: center.y + sample.y - (sample.uy * perimeter) / 32,
              },
              {
                x: center.x + sample.x + (sample.ux * perimeter) / 32,
                y: center.y + sample.y + (sample.uy * perimeter) / 32,
              },
            ]),
          );
  if (boundarySegments.length > 32) {
    const selected = new Set([...boundarySegments].sort((a, b) => b.length - a.length).slice(0, 32));
    boundarySegments = boundarySegments.filter((edge) => selected.has(edge));
  }
  const corners = [];
  for (let i = 0; i < boundarySegments.length; i++) {
    const a = boundarySegments[(i + boundarySegments.length - 1) % boundarySegments.length],
      b = boundarySegments[i];
    const turn = Math.atan2(a.ux * b.uy - a.uy * b.ux, a.ux * b.ux + a.uy * b.uy);
    if (Math.abs(turn) < PI / 15) continue;
    corners.push({
      x: (a.b.x + b.a.x) / 2 - center.x,
      y: (a.b.y + b.a.y) / 2 - center.y,
      inX: a.ux,
      inY: a.uy,
      outX: b.ux,
      outY: b.uy,
      inLength: a.length,
      outLength: b.length,
      turn,
      salience: Math.sqrt(a.length * b.length) * Math.abs(Math.sin(turn / 2)),
    });
  }
  corners.sort((a, b) => b.salience - a.salience);
  corners.length = Math.min(corners.length, 8);
  const lanes = roads
    .flatMap((road) => {
      const points = road.points ?? [];
      if (points.length < 2) return [];
      const a = points[0],
        b = points.at(-1),
        mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (
        Math.min(...boundarySegments.map((edge) => distanceToSegment(mid, edge))) <=
        Math.max(0.5, Number(road.widthM ?? 0) * 0.4)
      )
        return [];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 0.01) return [];
      return [
        {
          x: mid.x - center.x,
          y: mid.y - center.y,
          ux: (b.x - a.x) / length,
          uy: (b.y - a.y) / length,
          length,
          deadEnd: Boolean(road.deadEnd),
        },
      ];
    })
    .sort((a, b) => b.length - a.length)
    .slice(0, 12);
  const streetSegments = [
    ...boundarySegments,
    ...roads
      .flatMap((road) => segmentsOf(road.points ?? []))
      .sort((a, b) => b.length - a.length)
      .slice(0, 16),
  ].slice(0, 48);
  const localBoundarySegments = boundarySegments.map((edge) => ({
    ...edge,
    a: { x: edge.a.x - center.x, y: edge.a.y - center.y },
    b: { x: edge.b.x - center.x, y: edge.b.y - center.y },
  }));
  return {
    center,
    area,
    span,
    perimeter,
    samples,
    corners,
    lanes,
    boundarySegments,
    localBoundarySegments,
    streetSegments,
  };
}

// Sixteen cyclic correspondences are solved analytically. A circular median
// minimizes directional L1 error and snaps to a real road direction, rather
// than averaging all streets into an orientation parallel to none of them.
const registrationBuffers = new Map();
function registrationBuffer(count) {
  let buffer = registrationBuffers.get(count);
  if (buffer) return buffer;
  const columns = Array.from({ length: 8 }, () => new Float64Array(count));
  buffer = {
    angles: new Float64Array(count),
    errors: new Float64Array(count),
    normals: new Float64Array(count),
    along: new Float64Array(count),
    columns,
    order: Array.from({ length: count }, (_, i) => i),
  };
  if (registrationBuffers.size < 4) registrationBuffers.set(count, buffer);
  return buffer;
}
export function registerStreetStructure(source, target, { coarseOnly = false } = {}) {
  const count = source.samples.length,
    scale = clamp(Math.sqrt(target.area / source.area) * 1.025, 0.75, 1.25),
    { angles, errors, normals, along, columns, order } = registrationBuffer(count),
    [poseAngles, txs, tys, directions, degrees, normalScores, alongScores, coarseScores] = columns;
  for (let shift = 0; shift < count; shift++) {
    order[shift] = shift;
    let dot = 0,
      cross = 0;
    for (let i = 0; i < count; i++) {
      const a = source.samples[i],
        b = target.samples[(i + shift) % count],
        d = a.ux * b.ux + a.uy * b.uy,
        k = a.ux * b.uy - a.uy * b.ux;
      angles[i] = Math.atan2(k, d);
      dot += d;
      cross += k;
    }
    const mean = Math.atan2(cross, dot);
    for (let i = 0; i < count; i++) {
      let d = angles[i] - mean;
      if (d > PI) d -= TAU;
      else if (d < -PI) d += TAU;
      angles[i] = mean + d;
    }
    angles.sort();
    const angle = angles[(count - 1) >> 1],
      c = Math.cos(angle),
      s = Math.sin(angle);
    let errorSum = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      bx = 0,
      by = 0;
    for (let i = 0; i < count; i++) {
      let error = Math.abs(angles[i] - angle);
      if (error > PI) error = TAU - error;
      errors[i] = error;
      errorSum += error;
      const a = source.samples[i],
        b = target.samples[(i + shift) % count],
        x = scale * (a.x * c - a.y * s),
        y = scale * (a.x * s + a.y * c),
        nx = -b.uy,
        ny = b.ux,
        normal = (b.x - x) * nx + (b.y - y) * ny;
      normals[i] = normal;
      along[i] = (b.x - x) * b.ux + (b.y - y) * b.uy;
      xx += nx * nx;
      xy += nx * ny;
      yy += ny * ny;
      bx += nx * normal;
      by += ny * normal;
    }
    const determinant = xx * yy - xy * xy,
      tx = determinant > 1e-7 ? clamp((bx * yy - by * xy) / determinant, -target.span * 0.12, target.span * 0.12) : 0,
      ty = determinant > 1e-7 ? clamp((by * xx - bx * xy) / determinant, -target.span * 0.12, target.span * 0.12) : 0;
    let normalLoss = 0,
      alongLoss = 0;
    for (let i = 0; i < count; i++) {
      const b = target.samples[(i + shift) % count],
        n = Math.abs(normals[i] + b.uy * tx - b.ux * ty) / target.span,
        a = Math.abs(along[i] - b.ux * tx - b.uy * ty) / target.span;
      normalLoss += (n * n) / (n + 0.18) / count;
      alongLoss += (a * a) / (a + 0.25) / count;
    }
    errors.sort();
    let trimmed = 0;
    for (let i = 0; i < count - 2; i++) trimmed += errors[i];
    trimmed /= count - 2;
    const directionScore = (trimmed * 1.3 + errors[Math.floor(count * 0.85)] * 0.1) / (PI / 2);
    poseAngles[shift] = angle;
    txs[shift] = tx;
    tys[shift] = ty;
    directions[shift] = directionScore;
    degrees[shift] = ((errorSum / count) * 180) / PI;
    normalScores[shift] = normalLoss;
    alongScores[shift] = alongLoss;
    coarseScores[shift] = directionScore + normalLoss * 0.1 + alongLoss * 0.22;
  }
  order.sort((a, b) => coarseScores[a] - coarseScores[b]);
  const selected = [];
  for (const shift of order) {
    if (selected.some((item) => angleDifference(item.angle, poseAngles[shift]) < (2 * PI) / 180)) continue;
    const pose = {
      angle: poseAngles[shift],
      scale,
      translation: { x: txs[shift], y: tys[shift] },
      shift,
      directionScore: directions[shift],
      roadDirectionErrorDegrees: degrees[shift],
      normalOffsetPenalty: normalScores[shift],
      alongOffsetPenalty: alongScores[shift],
      coarseScore: coarseScores[shift],
    };
    selected.push(
      coarseOnly
        ? { ...pose, structureScore: pose.coarseScore }
        : { ...pose, ...scoreRoadRelations(source, target, pose) },
    );
    if (selected.length >= STREET_STRUCTURE_LIMITS.registrationPoses) break;
  }
  return selected.sort((a, b) => a.structureScore - b.structureScore);
}

export function scoreRoadRelations(source, target, pose) {
  const c = Math.cos(pose.angle),
    s = Math.sin(pose.angle),
    scale = pose.scale;
  // Arc samples propose registration only. Their tangent identity jumps at
  // corners when a side changes length by a few centimetres. Final direction
  // scoring uses the actual corresponding road chains in both directions.
  const transformed = source.localBoundarySegments.map((edge) => {
    const ax = edge.a.x,
      ay = edge.a.y,
      bx = edge.b.x,
      by = edge.b.y;
    return {
      a: { x: scale * (ax * c - ay * s) + pose.translation.x, y: scale * (ax * s + ay * c) + pose.translation.y },
      b: { x: scale * (bx * c - by * s) + pose.translation.x, y: scale * (bx * s + by * c) + pose.translation.y },
      ux: edge.ux * c - edge.uy * s,
      uy: edge.ux * s + edge.uy * c,
      length: edge.length * scale,
    };
  });
  const targetEdges = target.localBoundarySegments;
  const directional = (from, to) => {
    let loss = 0,
      degrees = 0,
      total = 0;
    for (const edge of from) {
      const midpoint = { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2 };
      let best = null;
      for (const candidate of to) {
        const angular = Math.acos(clamp(edge.ux * candidate.ux + edge.uy * candidate.uy, -1, 1));
        // Every remaining term is non-negative. Skip distance and logarithm
        // work only when this exact lower bound already loses to the winner.
        if(best && angular / (PI / 2) >= best.score)continue;
        const dx = candidate.b.x - candidate.a.x,
          dy = candidate.b.y - candidate.a.y,
          l2 = dx * dx + dy * dy;
        const t = clamp(
          ((midpoint.x - candidate.a.x) * dx + (midpoint.y - candidate.a.y) * dy) / Math.max(1e-10, l2),
          0,
          1,
        );
        const displacement =
          Math.hypot(midpoint.x - candidate.a.x - t * dx, midpoint.y - candidate.a.y - t * dy) / target.span;
        if(best && angular / (PI / 2) + displacement * 0.18 >= best.score)continue;
        const relativeLength = Math.abs(Math.log((edge.length + 1) / (candidate.length + 1)));
        const score = angular / (PI / 2) + displacement * 0.18 + Math.min(2, relativeLength) * 0.045;
        if (!best || score < best.score) best = { score, angular };
      }
      if (best) {
        loss += best.score * edge.length;
        degrees += best.angular * edge.length;
        total += edge.length;
      }
    }
    return { loss: loss / Math.max(1, total), degrees: ((degrees / Math.max(1, total)) * 180) / PI };
  };
  const forward = directional(transformed, targetEdges),
    reverse = directional(targetEdges, transformed);
  const chainScore = (forward.loss + reverse.loss) / 2;
  let corners = 0;
  for (const to of target.corners) {
    let best = 1.5;
    for (const from of source.corners) {
      const x = scale * (from.x * c - from.y * s) + pose.translation.x,
        y = scale * (from.x * s + from.y * c) + pose.translation.y;
      const ix = from.inX * c - from.inY * s,
        iy = from.inX * s + from.inY * c,
        ox = from.outX * c - from.outY * s,
        oy = from.outX * s + from.outY * c;
      const directions =
        (2 - clamp(ix * to.inX + iy * to.inY, -1, 1) - clamp(ox * to.outX + oy * to.outY, -1, 1)) * 0.22;
      const position = (Math.hypot(x - to.x, y - to.y) / target.span) * 0.2;
      const lengths =
        Math.min(
          2,
          Math.abs(Math.log((from.inLength * scale + 1) / (to.inLength + 1))) +
            Math.abs(Math.log((from.outLength * scale + 1) / (to.outLength + 1))),
        ) * 0.06;
      best = Math.min(best, directions + position + lengths + (Math.sign(from.turn) !== Math.sign(to.turn) ? 0.65 : 0));
    }
    corners += best / Math.max(1, target.corners.length);
  }
  let lanePenalty = 0;
  for (const to of target.lanes) {
    let best = 1;
    for (const from of source.lanes) {
      const x = scale * (from.x * c - from.y * s) + pose.translation.x,
        y = scale * (from.x * s + from.y * c) + pose.translation.y;
      const ux = from.ux * c - from.uy * s,
        uy = from.ux * s + from.uy * c;
      const direction = Math.acos(clamp(Math.abs(ux * to.ux + uy * to.uy), 0, 1)) / (PI / 2);
      best = Math.min(
        best,
        (Math.hypot(x - to.x, y - to.y) / target.span) * 1.6 +
          direction * 0.7 +
          Number(from.deadEnd !== to.deadEnd) * 0.15,
      );
    }
    lanePenalty += best / target.lanes.length;
  }
  return {
    structureScore:
      chainScore +
      corners * 0.45 +
      pose.normalOffsetPenalty * 0.1 +
      pose.alongOffsetPenalty * 0.22 +
      lanePenalty * 0.55,
    roadDirectionErrorDegrees: (forward.degrees + reverse.degrees) / 2,
    roadChainScore: chainScore,
    roadCornerPenalty: corners,
    lanePenalty,
  };
}
