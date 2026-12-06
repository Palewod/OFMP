import { clip, polygon, points, contains, pointDistance, area, offset, close, stroke } from './geometry.js';
import { boundarySections, localRegionAt } from './local-regions.js';
import { trimClearanceTails, partitionAtCuts } from './clearance-boundaries.js';
import { frontageRoom } from './frontage-room.js';
import { prepareSegments, nearbySegments, segmentsOnLine } from '../../building/src/prepared-ring.mjs';

const edgesOf = (rings, extra = {}) =>
  rings.flatMap((r) =>
    close(r)
      .slice(1)
      .map((b, i) => ({ a: r[i], b, ...extra })),
  );
function firstHit(prepared, q, dx, dy) {
  let distance = Infinity,
    hit = null;
  for (const edge of segmentsOnLine(prepared, q, dx, dy)) {
    const ex = edge.b.x - edge.a.x,
      ey = edge.b.y - edge.a.y,
      den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-10) continue;
    const t = ((edge.a.x - q.x) * ey - (edge.a.y - q.y) * ex) / den,
      u = ((edge.a.x - q.x) * dy - (edge.a.y - q.y) * dx) / den;
    if (t > 0.005 && t < distance && u >= -1e-7 && u <= 1 + 1e-7) {
      distance = t;
      hit = edge;
    }
  }
  return { distance, hit };
}
const distanceTo = (rings, q) =>
  contains(rings, q) ? 0 : Math.min(...rings.flatMap((r) => r.slice(1).map((b, i) => pointDistance(q, r[i], b))));
const touchesFrame = (rings, coverage, extent, margin) =>
  coverage &&
  rings[0].some(
    (p) =>
      (coverage.minX > 0 && p.x <= coverage.minX + margin) ||
      (coverage.minY > 0 && p.y <= coverage.minY + margin) ||
      (coverage.maxX < extent.width && p.x >= coverage.maxX - margin) ||
      (coverage.maxY < extent.height && p.y >= coverage.maxY - margin),
  );

// Clearance classifies gaps between actual obstacles. Only straight cuts at
// those gaps partition the original geometry; offset curves and query frames
// never become output boundaries.
export function openLandSite(
  geometry,
  q,
  { buildings, roads = [], coverage, extent, minWidth = 8, setback = 1, onStage = () => {} } = {},
) {
  if (!buildings?.length) return null;
  const free = points(geometry)
    .map((r) => ({ r, d: distanceTo(r, q) }))
    .sort((a, b) => a.d - b.d)[0]?.r;
  if (!free) return null;
  const buildingEdges = prepareSegments(points(buildings).flatMap((r) => edgesOf(r)));
  const touchesBuilding = (p) =>
    nearbySegments(buildingEdges, {
      minX: p.x - 0.03,
      minY: p.y - 0.03,
      maxX: p.x + 0.03,
      maxY: p.y + 0.03,
    }).some((e) => pointDistance(p, e.a, e.b) < 0.03);
  const searchRadius = Math.max(256, minWidth * 16),
    boundary = prepareSegments(edgesOf(free));
  const artificial = (p) =>
    coverage &&
    ((coverage.minX > 0 && p.x <= coverage.minX + setback + 0.01) ||
      (coverage.minY > 0 && p.y <= coverage.minY + setback + 0.01) ||
      (coverage.maxX < extent.width && p.x >= coverage.maxX - setback - 0.01) ||
      (coverage.maxY < extent.height && p.y >= coverage.maxY - setback - 0.01));
  const candidates = boundarySections(free, { query: q, searchRadius }).filter(
    (c) => !artificial(c.a) && !artificial(c.b),
  );
  const source = [polygon(free)],
    margin = setback + 0.005;
  for (let radius = Math.max(2, minWidth / 2); radius <= searchRadius / 2; radius *= 1.5) {
    const cores = points(offset(source, -radius));
    if (!cores.length) break;
    const ranked = cores.map((r, i) => ({ r, i, d: distanceTo(r, q) })).sort((a, b) => a.d - b.d);
    if (touchesFrame(ranked[0].r, coverage, extent, margin + radius)) continue;
    const coreEdges = prepareSegments(cores.flatMap((r, i) => edgesOf(r, { core: i })));
    const cuts = [];
    for (const cut of candidates) {
      if (cut.width > radius * 2 + 0.02) continue;
      const nx = -(cut.b.y - cut.a.y) / cut.width,
        ny = (cut.b.x - cut.a.x) / cut.width;
      let pair = null;
      for (const t of [0.5, 0.25, 0.75]) {
        const center = {
          x: cut.a.x + (cut.b.x - cut.a.x) * t,
          y: cut.a.y + (cut.b.y - cut.a.y) * t,
        };
        const sides = [-1, 1].map((sign) => {
          const dx = nx * sign,
            dy = ny * sign,
            core = firstHit(coreEdges, center, dx, dy),
            wall = firstHit(boundary, center, dx, dy);
          return core.distance < wall.distance - 0.001 ? core.hit?.core : null;
        });
        if (sides[0] != null && sides[1] != null && sides[0] !== sides[1]) {
          pair = [sides[0], sides[1]].sort().join(':');
          break;
        }
      }
      if (!pair) {
        const center = {
            x: (cut.a.x + cut.b.x) / 2,
            y: (cut.a.y + cut.b.y) / 2,
          },
          sides = [new Set(), new Set()];
        for (const edge of nearbySegments(coreEdges, {
          minX: center.x - radius * 3,
          minY: center.y - radius * 3,
          maxX: center.x + radius * 3,
          maxY: center.y + radius * 3,
        })) {
          const ex = edge.b.x - edge.a.x,
            ey = edge.b.y - edge.a.y,
            t = Math.max(
              0,
              Math.min(1, ((center.x - edge.a.x) * ex + (center.y - edge.a.y) * ey) / (ex * ex + ey * ey || 1)),
            ),
            p = { x: edge.a.x + ex * t, y: edge.a.y + ey * t },
            dx = p.x - center.x,
            dy = p.y - center.y,
            d = Math.hypot(dx, dy),
            side = dx * nx + dy * ny;
          if (d > radius * 3 || Math.abs(side) < radius * 0.15 || d < 0.01) continue;
          if (firstHit(boundary, center, dx / d, dy / d).distance >= d - 0.01) sides[side > 0 ? 1 : 0].add(edge.core);
        }
        for (const a of sides[0]) for (const b of sides[1]) if (a !== b) pair = [a, b].sort().join(':');
      }
      if (pair) cuts.push({ ...cut, pair });
    }
    if (!cuts.length) continue;
    const unique = [];
    for (const cut of cuts.sort((a, b) => a.width - b.width))
      if (
        !unique.some(
          (c) =>
            c.pair === cut.pair &&
            Math.hypot((c.a.x + c.b.x - cut.a.x - cut.b.x) / 2, (c.a.y + c.b.y - cut.a.y - cut.b.y) / 2) <
              (c.width + cut.width) * 0.4,
        )
      )
        unique.push(cut);
    const partition = partitionAtCuts(source, unique),
      rooms = points(partition.geometry);
    const result = rooms
      .filter((r) => !touchesFrame(r, coverage, extent, margin))
      .sort((a, b) => distanceTo(a, q) - distanceTo(b, q) || area([polygon(b)]) - area([polygon(a)]))[0];
    if (result && distanceTo(result, q) <= Math.max(0.01, distanceTo(free, q)) + 0.01) {
      const acceptCut = ({ a, b }) => touchesBuilding(a) || touchesBuilding(b);
      const regions = localRegionAt([polygon(result)], q, {
        landPassages: true,
        minWidth,
        acceptCut,
      });
      const shaped = regions
        .flatMap((r) => trimClearanceTails(r, { minWidth, acceptCut }))
        .sort((a, b) => distanceTo(a, q) - distanceTo(b, q))[0];
      onStage('open-region-obstacle-gaps', { radius, cuts: unique });
      return shaped || result;
    }
  }
  const site = frontageRoom(free, q, {
    buildings,
    roads,
    coverage,
    extent,
    minWidth,
    setback,
  });
  if (!site) return null;
  const acceptCut = ({ a, b }) => touchesBuilding(a) || touchesBuilding(b);
  const regions = localRegionAt([polygon(site)], q, {
    landPassages: true,
    minWidth,
    acceptCut,
  });
  const result = regions
    .flatMap((r) => trimClearanceTails(r, { minWidth, acceptCut }))
    .sort((a, b) => distanceTo(a, q) - distanceTo(b, q))[0];
  if (result) onStage('open-region-visible-frontages');
  return result || site;
}
