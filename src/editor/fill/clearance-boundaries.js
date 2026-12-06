import { area, clip, close, contains, offset, pointDistance, points, polygon, stroke } from './geometry.js';
import { nearbySegments, prepareSegments, segmentsOnLine } from '../../building/src/prepared-ring.mjs';

const EPS = 0.002;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const edgesOf = (rings) =>
  rings.flatMap((r) =>
    close(r)
      .slice(1)
      .map((b, i) => ({ a: r[i], b })),
  );
export function partitionAtCuts(source, cuts, { fullSections = false } = {}) {
  const band = ({ a, b, width }) => {
    const dx = ((b.x - a.x) / width) * EPS * 4,
      dy = ((b.y - a.y) / width) * EPS * 4;
    return stroke({ x: a.x - dx, y: a.y - dy }, { x: b.x + dx, y: b.y + dy }, EPS);
  };
  if (!cuts.length) return { geometry: source, cuts };
  const split = clip.difference(source, cuts.flatMap(band));
  // Locally proven cross-sections must remain complete. Reconstructing them
  // by probing either side of a cluster of almost coincident cuts can assign
  // both probes to tiny intermediate fragments and leave the neck connected.
  if (fullSections) return { geometry: split, cuts };
  const rooms = points(split),
    roomEdges = prepareSegments(rooms.flatMap(edgesOf));
  const owner = (p) => rooms.findIndex((r) => contains(r, p));
  const separating = cuts.flatMap((cut) => {
    const nx = -(cut.b.y - cut.a.y) / cut.width,
      ny = (cut.b.x - cut.a.x) / cut.width;
    const times = [0, 1],
      dx = cut.b.x - cut.a.x,
      dy = cut.b.y - cut.a.y;
    for (const side of [-1, 1]) {
      const a = { x: cut.a.x + nx * 0.02 * side, y: cut.a.y + ny * 0.02 * side },
        b = { x: cut.b.x + nx * 0.02 * side, y: cut.b.y + ny * 0.02 * side };
      for (const edge of segmentsOnLine(roomEdges, a, dx, dy, b)) {
        const ex = edge.b.x - edge.a.x,
          ey = edge.b.y - edge.a.y,
          den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-10) continue;
        const t = ((edge.a.x - a.x) * ey - (edge.a.y - a.y) * ex) / den,
          u = ((edge.a.x - a.x) * dy - (edge.a.y - a.y) * dx) / den;
        if (t > 0 && t < 1 && u >= -1e-8 && u <= 1 + 1e-8) times.push(t);
      }
    }
    const sorted = [...new Set(times)].sort((a, b) => a - b),
      intervals = [];
    for (let k = 1; k < sorted.length; k++) {
      const low = sorted[k - 1],
        high = sorted[k],
        t = (low + high) / 2;
      if ((high - low) * cut.width < 0.002) continue;
      const p = {
          x: cut.a.x + (cut.b.x - cut.a.x) * t,
          y: cut.a.y + (cut.b.y - cut.a.y) * t,
        },
        a = owner({ x: p.x + nx * 0.02, y: p.y + ny * 0.02 }),
        b = owner({ x: p.x - nx * 0.02, y: p.y - ny * 0.02 });
      if (a >= 0 && b >= 0 && a !== b) {
        const last = intervals.at(-1);
        if (last && low - last[1] < 1e-7) last[1] = high;
        else intervals.push([low, high]);
      }
    }
    // Owner probes decide whether a boundary-to-boundary section separates
    // rooms, not where to end it. Near another section, both probes can enter
    // the same tiny cell and truncate an otherwise valid cut inside the room.
    // Re-emitting such partial bands creates blind notches or hairline holes.
    return intervals.length ? [cut] : [];
  });
  return {
    geometry: separating.length ? clip.difference(source, separating.flatMap(band)) : source,
    cuts: separating,
  };
}

// Clearance is used to recognise unsupported boundary chains, never as the
// emitted outline. Restore original road/wall geometry and replace only a
// whole narrow appendage by a straight cross-section at its mouth.
export function clearanceBoundaries(
  rings,
  supportGeometry,
  { minWidth = 8, acceptCut = null, contextual = false } = {},
) {
  const support = prepareSegments(points(supportGeometry).flatMap(edgesOf));
  if (!support.segments?.length && !supportGeometry.length) return { geometry: [polygon(rings)], cuts: [] };
  const supported = (q) =>
    nearbySegments(support, {
      minX: q.x - 0.012,
      minY: q.y - 0.012,
      maxX: q.x + 0.012,
      maxY: q.y + 0.012,
    }).some((e) => pointDistance(q, e.a, e.b) < 0.012);
  const cuts = [];
  for (const raw of rings) {
    const ring = close(raw),
      segments = [];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1],
        b = ring[i],
        dx = b.x - a.x,
        dy = b.y - a.y,
        l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) continue;
      const times = [0, 1];
      for (const e of nearbySegments(support, {
        minX: Math.min(a.x, b.x) - 0.015,
        minY: Math.min(a.y, b.y) - 0.015,
        maxX: Math.max(a.x, b.x) + 0.015,
        maxY: Math.max(a.y, b.y) + 0.015,
      })) {
        const ex = e.b.x - e.a.x,
          ey = e.b.y - e.a.y,
          den = dx * ey - dy * ex;
        if (Math.abs(den) > 1e-10) {
          const t = ((e.a.x - a.x) * ey - (e.a.y - a.y) * ex) / den,
            u = ((e.a.x - a.x) * dy - (e.a.y - a.y) * dx) / den;
          if (t > 0 && t < 1 && u >= -1e-6 && u <= 1 + 1e-6) times.push(t);
        }
        for (const p of [e.a, e.b])
          if (pointDistance(p, a, b) < 0.012) {
            const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
            if (t > 0 && t < 1) times.push(t);
          }
      }
      const sorted = [...new Set(times)].sort((a, b) => a - b);
      for (let j = 1; j < sorted.length; j++) {
        const t = sorted[j - 1],
          u = sorted[j];
        if ((u - t) * Math.sqrt(l2) < 0.005) continue;
        segments.push({
          a: { x: a.x + dx * t, y: a.y + dy * t },
          b: { x: a.x + dx * u, y: a.y + dy * u },
          supported: supported({
            x: a.x + (dx * (t + u)) / 2,
            y: a.y + (dy * (t + u)) / 2,
          }),
        });
      }
    }
    const start = segments.findIndex((e) => e.supported);
    if (start < 0) continue;
    let chain = [];
    const finish = () => {
      if (chain.length < 2) {
        chain = [];
        return;
      }
      const a = chain[0],
        b = chain.at(-1),
        width = distance(a, b),
        length = chain.slice(1).reduce((s, p, i) => s + distance(chain[i], p), 0),
        depth = Math.max(...chain.map((p) => pointDistance(p, a, b)));
      if (
        width > 0.02 &&
        depth > Math.max((contextual ? 0.5 : 0.75) * minWidth, width * 0.55) &&
        length > width * 1.8 &&
        (!acceptCut || acceptCut({ a, b, width }))
      ) {
        // A chord must lie inside the original free space, including holes.
        if (
          [0.1, 0.3, 0.5, 0.7, 0.9].every((t) =>
            contains(rings, {
              x: a.x + (b.x - a.x) * t,
              y: a.y + (b.y - a.y) * t,
            }),
          )
        )
          cuts.push({ a, b, width, depth, length });
      }
      chain = [];
    };
    for (let k = 1; k <= segments.length; k++) {
      const e = segments[(start + k) % segments.length];
      if (e.supported) finish();
      else {
        if (!chain.length) chain.push(e.a);
        chain.push(e.b);
      }
    }
    finish();
  }
  return partitionAtCuts([polygon(rings)], cuts);
}

export function trimClearanceTails(rings, { minWidth = 8, acceptCut = null } = {}) {
  if (!(minWidth > 0)) return [rings];
  const geometry = [polygon(rings)],
    core = offset(geometry, -minWidth / 2, { angular: true });
  if (!core.length) return [rings];
  const support = clip.intersection(geometry, offset(core, minWidth / 2, { angular: true }));
  return points(clearanceBoundaries(rings, support, { minWidth, acceptCut, contextual: true }).geometry).filter(
    (r) => area([polygon(r)]) > 0.0001,
  );
}
