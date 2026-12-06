import { prepareSegments, nearbySegments, containsPreparedPolygon } from '../../building/src/prepared-ring.mjs';
import { selfIntersects, segmentsIntersect } from '../../building/src/geometry.mjs';
import { preferLandAngles } from './land-angles.js';
import { shapeLandSite, trimSiteSpurs } from './land-site-shape.js';
import { trimClearanceTails } from './clearance-boundaries.js';
import { cleanLandCollinear } from './land-linear-cleanup.js';
import {
  close,
  contains,
  polygonArea,
  polygon,
  clip,
  area,
  pointDistance,
  simplifyRing as approximateRing,
} from './geometry.js';

let validationEpoch = 0;
const validationIndexes = new WeakMap();
function validationIndex(ring) {
  let saved = validationIndexes.get(ring);
  if (!saved || saved.epoch !== validationEpoch) {
    const edges = prepareSegments(ring.slice(1).map((b, i) => ({ a: ring[i], b })));
    saved = {
      epoch: validationEpoch,
      edges,
      valid: ring.length >= 4 && polygonArea(ring) >= 1e-8 && !selfIntersects(ring),
    };
    validationIndexes.set(ring, saved);
  }
  return saved;
}
function valid(rings) {
  if (rings.some((r) => !validationIndex(r).valid)) return false;
  const boxes = prepareSegments(
    rings.slice(1).map((ring, i) => {
      const b = validationIndex(ring).edges.box;
      return { a: { x: b.minX, y: b.minY }, b: { x: b.maxX, y: b.maxY }, ri: i + 1 };
    }),
  );
  for (let i = 1; i < rings.length; i++) {
    if (!containsPreparedPolygon(validationIndex(rings[0]).edges, rings[i][0])) return false;
    const box = validationIndex(rings[i]).edges.box;
    for (const j of [
      0,
      ...nearbySegments(boxes, box)
        .map((e) => e.ri)
        .filter((j) => j < i),
    ]) {
      if (
        j &&
        (containsPreparedPolygon(validationIndex(rings[j]).edges, rings[i][0]) ||
          containsPreparedPolygon(validationIndex(rings[i]).edges, rings[j][0]))
      )
        return false;
      for (let a = 1; a < rings[i].length; a++)
        for (const edge of nearbySegments(validationIndex(rings[j]).edges, {
          minX: Math.min(rings[i][a - 1].x, rings[i][a].x),
          maxX: Math.max(rings[i][a - 1].x, rings[i][a].x),
          minY: Math.min(rings[i][a - 1].y, rings[i][a].y),
          maxY: Math.max(rings[i][a - 1].y, rings[i][a].y),
        }))
          if (segmentsIntersect(rings[i][a - 1], rings[i][a], edge.a, edge.b)) return false;
    }
  }
  return true;
}
const signed = (ring) => ring.slice(1).reduce((sum, b, i) => sum + ring[i].x * b.y - b.x * ring[i].y, 0) / 2;
function cleanCorners(ring) {
  return cleanLandCollinear(ring);
}
function prepareConstraints(context, tolerance) {
  if (context.nearBuilding && context.fittingTolerance === tolerance) return context;
  const buildingEdges = prepareSegments(
      (context.buildings || []).flatMap((poly) =>
        poly.flatMap((chain) =>
          chain.slice(1).map((b, i) => ({
            a: { x: chain[i][0], y: chain[i][1] },
            b: { x: b[0], y: b[1] },
          })),
        ),
      ),
    ),
    roadEdges = prepareSegments(
      (context.roads || []).flatMap((r) =>
        r.points.slice(1).map((b, i) => ({
          a: r.points[i],
          b,
          radius: r.widthM / 2 + (context.setback || 0),
        })),
      ),
    ),
    proximity = Math.max(tolerance, (context.minWidth || 8) / 2 + 1),
    roadError = Math.max(1, tolerance * 2),
    roadRadius =
      (context.roads || []).reduce((v, r) => Math.max(v, r.widthM / 2 + (context.setback || 0)), 0) + roadError,
    around = (q, r) => ({
      minX: q.x - r,
      minY: q.y - r,
      maxX: q.x + r,
      maxY: q.y + r,
    });
  const memoize = (calculate) => {
    const values = new Map();
    return (q) => {
      const key = q.x + ',' + q.y;
      if (!values.has(key)) values.set(key, calculate(q));
      return values.get(key);
    };
  };
  return {
    ...context,
    fittingTolerance: tolerance,
    nearBuilding: memoize((q) =>
      nearbySegments(buildingEdges, around(q, proximity)).some((e) => pointDistance(q, e.a, e.b) <= proximity),
    ),
    nearRoad: memoize((q) =>
      nearbySegments(roadEdges, around(q, roadRadius)).some(
        (e) => Math.abs(pointDistance(q, e.a, e.b) - e.radius) <= roadError,
      ),
    ),
  };
}
function sketchCorners(ring, tolerance, context) {
  if (!context.nearBuilding) return approximateRing(ring, tolerance);
  const raw = close(ring).slice(0, -1),
    buildingError = Math.max(
      tolerance,
      (tolerance +
        2 *
          Math.max(0, Math.min(18, Math.sqrt(polygonArea(ring)) * 0.3) - tolerance) *
          (1 - (context.buildingFit ?? 0.5)) ** (context.followBuildingFrontages ? 2 : 1)) *
        (tolerance / context.fittingTolerance),
    );
  let first = 0;
  for (let i = 1; i < raw.length; i++) if (raw[i].x < raw[first].x) first = i;
  const ordered = [...raw.slice(first), ...raw.slice(0, first), raw[first]],
    errors = ordered.map((q) => (context.nearBuilding(q) && !context.nearRoad(q) ? buildingError : tolerance)),
    keep = new Set([0, ordered.length - 1]),
    stack = [[0, ordered.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1,
      best = 1;
    for (let i = a + 1; i < b; i++) {
      const score = pointDistance(ordered[i], ordered[a], ordered[b]) / errors[i];
      if (score > best) {
        best = score;
        far = i;
      }
    }
    if (far >= 0) {
      keep.add(far);
      stack.push([a, far], [far, b]);
    }
  }
  const result = ordered.filter((_, i) => keep.has(i));
  return result.length >= 4 ? result : approximateRing(ring, tolerance);
}
function sharpPolygon(ring, tolerance, hole, context) {
  const raw = close(ring).slice(0, -1),
    corners = cleanCorners(sketchCorners(ring, tolerance, context)).slice(0, -1),
    orientation = Math.sign(signed(close(raw))) * (hole ? -1 : 1);
  const positions = new Map();
  raw.forEach((p, i) => {
    const key = p.x + ',' + p.y;
    if (!positions.has(key)) positions.set(key, i);
  });
  // The approximate polygon only identifies straight chains. Each chain is
  // constrained again by every original point, then neighbouring lines are
  // intersected to produce corners rather than retained sampling vertices.
  const lines = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length],
      dx = b.x - a.x,
      dy = b.y - a.y,
      length = Math.hypot(dx, dy),
      nx = (-dy / length) * orientation,
      ny = (dx / length) * orientation;
    const start = positions.get(a.x + ',' + a.y) ?? -1,
      end = positions.get(b.x + ',' + b.y) ?? -1;
    let inset = 0;
    for (let j = start, steps = 0; steps <= raw.length; j = (j + 1) % raw.length, steps++) {
      const p = raw[j];
      inset = Math.max(inset, (p.x - a.x) * nx + (p.y - a.y) * ny);
      if (j === end) break;
    }
    // Keep one millimetre inside the integer clipping grid, including when
    // removing the first vertex changes that grid's local origin.
    return {
      a: { x: a.x + nx * (inset + 0.001), y: a.y + ny * (inset + 0.001) },
      dx,
      dy,
      length,
    };
  });
  let excessiveMiter = false;
  const output = lines.map((line, i) => {
    const before = lines[(i + lines.length - 1) % lines.length],
      den = before.dx * line.dy - before.dy * line.dx;
    if (Math.abs(den) < 1e-10) return { ...line.a };
    const t = ((line.a.x - before.a.x) * line.dy - (line.a.y - before.a.y) * line.dx) / den;
    const point = { x: before.a.x + t * before.dx, y: before.a.y + t * before.dy },
      corner = corners[i];
    // Nearly parallel supporting lines at a curved dead-end can intersect
    // far into the room. Reject this approximation and try a finer fit; a
    // numerical miter must never invent a long inward spike or a bevel.
    if (
      Math.hypot(point.x - corner.x, point.y - corner.y) >
      Math.max(tolerance * 4, Math.min(before.length, line.length) * 2)
    )
      excessiveMiter = true;
    return point;
  });
  return excessiveMiter ? null : cleanCorners(output);
}
// Remove an isolated short backwards edge by intersecting its two long
// neighbours. This trims a hook, rather than adding a chamfer at a corner.
function trimCornerHooks(rings, tolerance, available, point) {
  let current = rings;
  for (let changed = true; changed;) {
    changed = false;
    for (let ri = 0; ri < current.length && !changed; ri++) {
      const raw = close(current[ri]).slice(0, -1);
      if (raw.length < 5) continue;
      for (let i = 0; i < raw.length; i++) {
        const p = raw[(i + raw.length - 1) % raw.length],
          a = raw[i],
          b = raw[(i + 1) % raw.length],
          q = raw[(i + 2) % raw.length],
          dx = a.x - p.x,
          dy = a.y - p.y,
          ex = q.x - b.x,
          ey = q.y - b.y,
          sx = b.x - a.x,
          sy = b.y - a.y,
          small = Math.hypot(sx, sy),
          before = Math.hypot(dx, dy),
          after = Math.hypot(ex, ey),
          den = dx * ey - dy * ex;
        if (
          small > tolerance * 3 ||
          small > Math.min(before, after) * 0.35 ||
          Math.abs(den) < 1e-9 ||
          Math.min(dx * sx + dy * sy, sx * ex + sy * ey) >= 0
        )
          continue;
        const t = ((b.x - p.x) * ey - (b.y - p.y) * ex) / den,
          hit = { x: p.x + t * dx, y: p.y + t * dy };
        // Removing a short hook is local. Nearly parallel neighbouring lines
        // can intersect tens of metres away while passing the area-loss test;
        // that replaces a small corner by a new long inward spike.
        if (Math.min(Math.hypot(hit.x - a.x, hit.y - a.y), Math.hypot(hit.x - b.x, hit.y - b.y)) > tolerance * 4)
          continue;
        const ordered = Array.from({ length: raw.length - 2 }, (_, j) => raw[(i + 2 + j) % raw.length]),
          candidate = current.map((r, j) => (j === ri ? close([hit, ...ordered]) : r)),
          oldArea = area([polygon(current)]),
          newArea = area([polygon(candidate)]);
        if (
          newArea < oldArea * 0.98 ||
          newArea > oldArea + 0.005 ||
          !valid(candidate) ||
          (point && !contains(candidate, point)) ||
          area(clip.difference([polygon(candidate)], available)) > 0.005
        )
          continue;
        current = candidate;
        changed = true;
        break;
      }
    }
  }
  return current;
}
// Land is reconstructed as intersecting straight support lines. Every input
// boundary point constrains its support line; there is no sampling-rate knob.
// This stage is exclusive to land and never rewrites building footprints.
function fitLandRings(rings, tolerance, available = [polygon(rings)], context = {}) {
  if (!(tolerance > 0)) return rings;
  // Recovery may select a neighbouring free pocket when the pointer was in
  // an excluded building/margin. An outside pointer cannot be a mandatory
  // interior constraint, or every valid simplification would be rejected.
  if (context.point && !contains(rings, context.point)) context = { ...context, point: undefined };
  context = prepareConstraints(context, tolerance);
  const fit = context.buildingFit ?? 0.5,
    fits = context.buildings?.length ? [fit, ...[0.25, 0.5, 0.75, 1].filter((value) => value > fit)] : [fit];
  for (const buildingFit of fits)
    for (const error of [tolerance, tolerance / 2, tolerance / 4]) {
      context.onStage?.('land-fit-proposal');
      const candidateContext = { ...context, buildingFit },
        result = rings.map((ring, i) => sharpPolygon(ring, error, i > 0, candidateContext));
      context.onStage?.('land-fit-validate');
      if (
        result.some((r) => !r) ||
        !valid(result) ||
        (context.point && !contains(result, context.point)) ||
        area(clip.difference([polygon(result)], available)) >= 0.005
      )
        continue;
      const fitted = trimCornerHooks(result, tolerance, available, context.point);
      // Relaxed fitting can always reuse a stricter valid approximation. Never
      // revert to a detailed silhouette just because a simpler fit was invalid.
      return fitted;
    }
  if (context.buildings?.length) {
    const conservative = fitLandRings(rings, tolerance, available, {
      point: context.point,
    });
    if (!context.point || contains(conservative, context.point)) return conservative;
  }
  const cleaned = rings.map(cleanCorners);
  return valid(cleaned) && area(clip.difference([polygon(cleaned)], available)) < 0.005 ? cleaned : rings;
}

export function simplifyLandRings(rings, tolerance, available = [polygon(rings)], context = {}) {
  validationEpoch++;
  const prepared = prepareConstraints(context, tolerance),
    result = fitLandRings(rings, tolerance, available, prepared);
  context.onStage?.('land-outline-fit', result);
  if (!(tolerance > 0)) return result;
  const simplified = simplifyFrontages(result, available, prepared);
  context.onStage?.('land-outline-frontages', simplified);
  const site = shapeLandSite(simplified, available, prepared);
  context.onStage?.('land-outline-yards', site);
  const fitted = site === result ? result : fitLandRings(site, tolerance, [polygon(site)], prepared);
  context.onStage?.('land-outline-refit', fitted);
  const spurs = trimSiteSpurs(fitted, available, prepared, area([polygon(result)]) * 0.88);
  context.onStage?.('land-outline-spurs', spurs);
  const outline = preferLandAngles(spurs, available, context);
  context.onStage?.('land-outline-angles', outline);
  // Outline fitting can expose a thin branch which was wider before wall
  // abstraction. Recheck whole boundary chains after fitting as well, using
  // building proximity so road/road corridors remain untouched.
  if (prepared.point && (context.minWidth ?? 8) > 0) {
    const parts = trimClearanceTails(outline, {
      minWidth: (context.minWidth ?? 8) * 1.5,
    });
    const selected = parts.find((r) => contains(r, prepared.point));
    return selected && area([polygon(selected)]) >= area([polygon(outline)]) * 0.85 ? selected : outline;
  }
  return outline;
}

function simplifyFrontages(rings, available, context) {
  const fit = context.buildingFit ?? 0.5;
  if (fit >= 0.95 || !context.nearBuilding) return rings;
  const tolerance = Math.max(
      context.fittingTolerance || 0.7,
      Math.min(16, Math.sqrt(area([polygon(rings)])) * 0.2) * (1 - fit),
    ),
    minimum = area([polygon(rings)]) * 0.88;
  let current = rings;
  const locallyValid = valid(rings);
  const edgeKey = (a, b, ri) => ri + ':' + a.x + ',' + a.y + '>' + b.x + ',' + b.y;
  const initialEdges = locallyValid
    ? prepareSegments(
        rings.flatMap((r, ri) => r.slice(1).map((b, i) => ({ a: r[i], b, ri, key: edgeKey(r[i], b, ri) }))),
      )
    : null;
  const removedEdges = new Set(),
    addedEdges = [];
  const edgesNear = (box) => [
    ...nearbySegments(initialEdges, box).filter((edge) => !removedEdges.has(edge.key)),
    ...addedEdges.filter(
      (edge) =>
        !removedEdges.has(edge.key) &&
        Math.min(edge.a.x, edge.b.x) <= box.maxX &&
        Math.max(edge.a.x, edge.b.x) >= box.minX &&
        Math.min(edge.a.y, edge.b.y) <= box.maxY &&
        Math.max(edge.a.y, edge.b.y) >= box.minY,
    ),
  ];
  // These boxes remain conservative when a hole is simplified. Keeping their
  // original bounds avoids rebuilding a tree for every removed corner.
  const holeBoxes = locallyValid
    ? prepareSegments(
        rings.slice(1).map((r, i) => {
          const b = validationIndex(r).edges.box;
          return { a: { x: b.minX, y: b.minY }, b: { x: b.maxX, y: b.maxY }, ri: i + 1 };
        }),
      )
    : null;
  for (let pass = 0; pass < 80; pass++) {
    const currentArea = area([polygon(current)]);
    // The former scan repeatedly validated a new running minimum against
    // the whole polygon. Examine candidates in that same preference order,
    // then stop at the first legal one. Stable sorting preserves tie order.
    const candidates = [];
    for (let ri = 0; ri < current.length; ri++) {
      const raw = close(current[ri]).slice(0, -1);
      if (raw.length < 5) continue;
      const oldRingArea = polygonArea(current[ri]);
      for (let i = 0; i < raw.length; i++) {
        const a = raw[(i + raw.length - 1) % raw.length],
          b = raw[i],
          c = raw[(i + 1) % raw.length],
          error = pointDistance(b, a, c);
        if (error <= tolerance && context.nearBuilding(b) && !context.nearRoad?.(b))
          candidates.push({ ri, raw, oldRingArea, i, a, b, c, error });
      }
    }
    candidates.sort((a, b) => a.error - b.error);
    let best = null;
    for (const { ri, raw, oldRingArea, i, a, b, c, error } of candidates) {
      const changed = close([...raw.slice(0, i), ...raw.slice(i + 1)]),
        loss = (oldRingArea - polygonArea(changed)) * (ri === 0 ? 1 : -1),
        size = currentArea - loss,
        candidate = current.map((r, j) => (j === ri ? changed : r));
      if (
        loss < -0.001 ||
        size < minimum ||
        (!locallyValid && !valid(candidate)) ||
        (context.point &&
          (locallyValid
            ? ri === 0
              ? !contains([changed], context.point)
              : contains([changed], context.point)
            : !contains(candidate, context.point)))
      )
        continue;
      if (locallyValid) {
        const box = {
          minX: Math.min(a.x, b.x, c.x),
          maxX: Math.max(a.x, b.x, c.x),
          minY: Math.min(a.y, b.y, c.y),
          maxY: Math.max(a.y, b.y, c.y),
        };
        if (edgesNear(box).some((e) => segmentsIntersect(a, c, e.a, e.b))) continue;
        if (
          nearbySegments(holeBoxes, box).some(
            (e) =>
              e.ri !== ri &&
              (ri === 0 ? !contains([changed], current[e.ri][0]) : contains([changed], current[e.ri][0])),
          )
        )
          continue;
      }
      if ((!locallyValid || loss < 0) && area(clip.difference([polygon(candidate)], available)) > 0.005) continue;
      best = { rings: candidate, error, a, b, c, ri };
      break;
    }
    if (!best) break;
    removedEdges.add(edgeKey(best.a, best.b, best.ri));
    removedEdges.add(edgeKey(best.b, best.c, best.ri));
    const key = edgeKey(best.a, best.c, best.ri);
    removedEdges.delete(key);
    addedEdges.push({ a: best.a, b: best.c, ri: best.ri, key });
    current = best.rings;
  }
  return current;
}
