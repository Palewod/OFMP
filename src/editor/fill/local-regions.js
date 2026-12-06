import { clip, polygon, points, area, contains, stroke, close, pointDistance, cleanPrecision } from './geometry.js';
import {
  prepareSegments,
  nearbySegments,
  segmentsOnLine,
  containsPreparedPolygon,
} from '../../building/src/prepared-ring.mjs';
import { partitionAtCuts } from './clearance-boundaries.js';
const EPS = 0.002;
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const signed = (ring) =>
  ring.reduce((s, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return s + a.x * b.y - a.y * b.x;
  }, 0) / 2;
const boxOf = (rings) => {
  const b = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  for (const ring of rings)
    for (const p of ring) {
      b.minX = Math.min(b.minX, p.x);
      b.minY = Math.min(b.minY, p.y);
      b.maxX = Math.max(b.maxX, p.x);
      b.maxY = Math.max(b.maxY, p.y);
    }
  return b;
};
const distanceTo = (rings, q) =>
  contains(rings, q) ? 0 : Math.min(...rings.flatMap((r) => r.slice(1).map((b, i) => pointDistance(q, r[i], b))));
// Search windows bound computation, never the emitted parcel. A pocket may
// be accepted only after every artificial window edge has disappeared from
// its boundary; otherwise expand and solve again against the real geometry.
export function localRegionAt(geometry, query, options = {}) {
  if (options.landPassages) {
    // Bound the SEARCH for building passages, not the emitted polygon. Cuts
    // are always between real original edges; no cropped frame is drawn or
    // moved inward by retreat. This also avoids analysing thousands of remote
    // courtyard corners when an ignored-road block is open to the map edge.
    const searchRadius = Math.max(
      128,
      (options.minWidth || 8) * 16,
      Math.min(2048, Math.sqrt(options.maxBlockArea || 90000) * 1.5),
    );
    const regions = localRegions(geometry, { ...options, query, searchRadius })
      .map((rings) => ({ rings, distance: distanceTo(rings, query) }))
      .sort((a, b) => a.distance - b.distance || area([polygon(a.rings)]) - area([polygon(b.rings)]));
    return regions[0] ? [regions[0].rings] : [];
  }
  const extent = boxOf(points(geometry).flat()),
    span = Math.max(extent.maxX - extent.minX, extent.maxY - extent.minY);
  for (let radius = Math.max(64, (options.minWidth || 8) * 8); ; radius *= 2) {
    const box = {
      minX: Math.max(extent.minX, query.x - radius),
      minY: Math.max(extent.minY, query.y - radius),
      maxX: Math.min(extent.maxX, query.x + radius),
      maxY: Math.min(extent.maxY, query.y + radius),
    };
    const full =
      box.minX === extent.minX && box.minY === extent.minY && box.maxX === extent.maxX && box.maxY === extent.maxY;
    const frame = polygon([
      [
        { x: box.minX, y: box.minY },
        { x: box.maxX, y: box.minY },
        { x: box.maxX, y: box.maxY },
        { x: box.minX, y: box.maxY },
      ],
    ]);
    const cropped = full ? geometry : clip.intersection(geometry, [frame]);
    const regions = localRegions(cropped, options)
      .map((rings) => ({ rings, distance: distanceTo(rings, query) }))
      .sort((a, b) => a.distance - b.distance || area([polygon(a.rings)]) - area([polygon(b.rings)]));
    const selected = regions[0]?.rings;
    if (full) return selected ? [selected] : [];
    if (selected) {
      const b = boxOf(selected);
      if (
        (box.minX === extent.minX || b.minX > box.minX + 0.003) &&
        (box.minY === extent.minY || b.minY > box.minY + 0.003) &&
        (box.maxX === extent.maxX || b.maxX < box.maxX - 0.003) &&
        (box.maxY === extent.maxY || b.maxY < box.maxY - 0.003)
      )
        return [selected];
    }
    if (radius > span * 4 && !full) return [];
  }
}
function project(q, a, b) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return { x: a.x + dx * t, y: a.y + dy * t, t };
}
function visible(poly, a, b, prepared) {
  if (
    !containsPreparedPolygon(prepared, {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    })
  )
    return false;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  for (const { a: c, b: d } of segmentsOnLine(prepared, a, dx, dy, b)) {
    const ex = d.x - c.x,
      ey = d.y - c.y,
      den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-10) continue;
    const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den,
      u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / den;
    if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-8 && u <= 1 + 1e-8) return false;
  }
  return true;
}
export function boundarySections(
  poly,
  { query = null, searchRadius = Infinity, maxSectionWidth = Infinity, multipleDirections = false } = {},
) {
  const rings = poly.map((r) => close(r).slice(0, -1)),
    edges = [],
    out = [],
    keys = new Set();
  const lengths = rings.map((ring, ri) => {
    let total = 0;
    const starts = ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length],
        start = total;
      total += distance(a, b);
      edges.push({ a, b, ri, i, start });
      return start;
    });
    return { total, starts };
  });
  const prepared = prepareSegments(edges),
    span = Math.hypot(prepared.box.maxX - prepared.box.minX, prepared.box.maxY - prepared.box.minY) + 1;
  if (!Number.isFinite(span)) throw Error('Invalid parcel boundary extent');
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri],
      orientation = Math.sign(signed(ring)) * (ri === 0 ? 1 : -1);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      if (cross(ring[(i + ring.length - 1) % ring.length], a, ring[(i + 1) % ring.length]) * orientation >= -1e-8)
        continue;
      if (query && distance(a, query) > searchRadius) continue;
      if (query || multipleDirections) {
        const reach = Math.min(searchRadius, maxSectionWidth);
        const bins = new Map();
        for (const edge of nearbySegments(prepared, {
          minX: a.x - reach,
          maxX: a.x + reach,
          minY: a.y - reach,
          maxY: a.y + reach,
        })) {
          if (edge.ri === ri && (edge.i === i || edge.i === (i + ring.length - 1) % ring.length)) continue;
          const b = project(a, edge.a, edge.b),
            width = distance(a, b);
          if (width < EPS * 4) continue;
          if (width > maxSectionWidth) continue;
          if (edge.ri === ri) {
            const along = Math.abs(lengths[ri].starts[i] - (edge.start + distance(edge.a, b))),
              arc = Math.min(along, lengths[ri].total - along);
            if (width > arc * 0.55) continue;
          }
          const bin = Math.floor(((Math.atan2(b.y - a.y, b.x - a.x) + Math.PI) * 4) / Math.PI) % 8;
          if (!bins.has(bin)) bins.set(bin, []);
          bins.get(bin).push({ a, b, width });
        }
        for (const values of bins.values()) {
          const best = values.sort((a, b) => a.width - b.width).find((cut) => visible(poly, cut.a, cut.b, prepared));
          if (!best) continue;
          const key = [best.a, best.b]
            .map((p) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`)
            .sort()
            .join('|');
          if (!keys.has(key)) {
            keys.add(key);
            out.push(best);
          }
        }
        continue;
      }
      let best = null;
      const seen = new Set();
      for (let radius = 2; ; radius = Math.min(span, radius * 2)) {
        const nearby = nearbySegments(prepared, {
          minX: a.x - radius,
          minY: a.y - radius,
          maxX: a.x + radius,
          maxY: a.y + radius,
        })
          .filter((edge) => !seen.has(edge.index))
          .map((edge) => {
            const b = project(a, edge.a, edge.b);
            return { edge, b, width: distance(a, b) };
          })
          .sort((a, b) => a.width - b.width || a.edge.index - b.edge.index);
        for (const { edge, b, width } of nearby) {
          if (seen.has(edge.index)) continue;
          seen.add(edge.index);
          if (edge.ri === ri && (edge.i === i || edge.i === (i + ring.length - 1) % ring.length)) continue;
          if (width < EPS * 4 || (best && width >= best.width)) continue;
          if (edge.ri === ri) {
            const along = Math.abs(lengths[ri].starts[i] - (edge.start + distance(edge.a, b))),
              arc = Math.min(along, lengths[ri].total - along);
            // A local corner is not a passage; the cross-section must be much
            // shorter than going around either side along the mapped boundary.
            if (width > arc * 0.55) continue;
          }
          if (!visible(poly, a, b, prepared)) continue;
          best = { a, b, width };
        }
        if (radius >= span || (best && best.width <= radius)) break;
      }
      if (best) {
        const key = [best.a, best.b]
          .map((p) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`)
          .sort()
          .join('|');
        if (!keys.has(key)) {
          keys.add(key);
          out.push(best);
        }
      }
    }
  }
  return out;
}
function isNeck(
  poly,
  cut,
  prepared,
  span,
  reflex,
  { landPassages = false, minWidth = 8, localWidthOnly = false } = {},
) {
  const dx = (cut.b.x - cut.a.x) / cut.width,
    dy = (cut.b.y - cut.a.y) / cut.width,
    center = { x: (cut.a.x + cut.b.x) / 2, y: (cut.a.y + cut.b.y) / 2 };
  function widthAt(q) {
    if (!containsPreparedPolygon(prepared, q)) return 0;
    let low = Infinity,
      high = Infinity;
    for (const { a, b } of segmentsOnLine(prepared, q, dx, dy)) {
      const ex = b.x - a.x,
        ey = b.y - a.y,
        den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((a.x - q.x) * ey - (a.y - q.y) * ex) / den,
        u = ((a.x - q.x) * dy - (a.y - q.y) * dx) / den;
      if (u < 0 || u > 1) continue;
      if (t > 0) high = Math.min(high, t);
      else low = Math.min(low, -t);
    }
    return Number.isFinite(low + high) ? low + high : 0;
  }
  const sample = (sign, f) =>
    widthAt({
      x: center.x - dy * cut.width * f * sign,
      y: center.y + dx * cut.width * f * sign,
    });
  const flares = (sign) => [0.5, 1, 1.5].some((f) => sample(sign, f) > cut.width * 1.18);
  const left = flares(-1),
    right = flares(1);
  if (left && right) return 'neck';
  // A long one-sided appendage has no second room in which to flare. Treat
  // it separately from a normal L corner, which turns out of this ray.
  const narrow = (sign) =>
    [1, 2, 3].every((f) => {
      const w = sample(sign, f);
      return w > 0 && w <= cut.width * 1.15;
    });
  const secondReentrant = nearbySegments(reflex, {
    minX: cut.b.x - EPS * 4,
    maxX: cut.b.x + EPS * 4,
    minY: cut.b.y - EPS * 4,
    maxY: cut.b.y + EPS * 4,
  }).some(({ a }) => distance(a, cut.b) < EPS * 4);
  if (left !== right && narrow(left ? 1 : -1)) {
    if (localWidthOnly) return cut.width <= minWidth * 1.5 ? 'tail' : null;
    const sign = left ? 1 : -1,
      extent = span;
    // A long connector can open into another room well beyond three widths.
    // Follow it to its end before calling it a terminal appendage.
    const step = Math.max(cut.width, extent / 256);
    for (let d = cut.width * 3; d <= extent * 1.5; d += step) {
      const w = sample(sign, d / cut.width);
      if (!w) break;
      if (w > cut.width * 1.18) return 'neck';
    }
    // A building against a straight road has only ONE reflex corner at the
    // mouth of its side strip. Requiring two corners leaves precisely that
    // sliver attached. Only land exclusion uses the configured clearance
    // threshold here; broad garden/parking frontages and building generation
    // retain their existing room-shape rules.
    if (secondReentrant || (landPassages && cut.width <= minWidth * 1.5)) return 'tail';
  }
  return null;
}
// Decompose free space at reflex corners, then dissolve broad connections.
// Passage width squared is compared with the areas on either side, following
// the scale of each pocket instead of one global minimum width. Convex blocks
// receive no artificial internal cuts; holes participate in the same graph.
export function localRegions(
  geometry,
  {
    minArea = 40,
    minWidth = 8,
    landPassages = false,
    query = null,
    searchRadius = Infinity,
    tailsOnly = false,
    acceptCut = null,
    localWidthOnly = false,
    onStage = () => {},
  } = {},
) {
  const result = [];
  for (const poly of points(geometry)) {
    const prepared = prepareSegments(poly.flatMap((ring) => ring.slice(1).map((b, i) => ({ a: ring[i], b })))),
      span = Math.max(prepared.box.maxX - prepared.box.minX, prepared.box.maxY - prepared.box.minY);
    const reflex = prepareSegments(
      poly.flatMap((ring, ri) => {
        const open = close(ring).slice(0, -1),
          orientation = Math.sign(signed(open)) * (ri === 0 ? 1 : -1);
        return open
          .filter(
            (p, i) =>
              cross(open[(i + open.length - 1) % open.length], p, open[(i + 1) % open.length]) * orientation < -1e-8,
          )
          .map((a) => ({ a, b: a }));
      }),
    );
    const candidates = boundarySections(poly, {
      query: landPassages ? query : null,
      searchRadius,
      ...(localWidthOnly ? { maxSectionWidth: minWidth * 1.5, multipleDirections: true } : {}),
    }).filter((cut) => !acceptCut || acceptCut(cut));
    onStage('passage-candidates');
    const cuts = candidates
      .map((cut) => ({
        ...cut,
        kind: isNeck(poly, cut, prepared, span, reflex, {
          landPassages,
          minWidth,
          localWidthOnly,
        }),
      }))
      .filter((cut) => cut.kind && (!tailsOnly || cut.kind === 'tail'));
    if (localWidthOnly) {
      const accepted = cuts.filter((c) => c.width <= (c.kind === 'tail' ? minWidth * 1.5 : minWidth));
      onStage('passage-cuts', { candidates, cuts: accepted });
      result.push(
        ...(accepted.length
          ? points(partitionAtCuts([polygon(poly)], accepted, { fullSections: true }).geometry)
          : [poly]),
      );
      continue;
    }
    onStage('passage-cuts', { candidates, cuts });
    if (!cuts.length) {
      result.push(poly);
      continue;
    }
    const bands = cuts.flatMap(({ a, b, width }) => {
        const dx = ((b.x - a.x) / width) * EPS * 2,
          dy = ((b.y - a.y) / width) * EPS * 2;
        return stroke({ x: a.x - dx, y: a.y - dy }, { x: b.x + dx, y: b.y + dy }, EPS);
      }),
      pieces = points(clip.difference(polygon(poly), ...bands));
    onStage('passage-pieces');
    if (pieces.length < 2) {
      result.push(poly);
      continue;
    }
    const parent = pieces.map((_, i) => i),
      areas = pieces.map((p) => area([polygon(p)])),
      edges = [];
    const pieceIndex = prepareSegments(
      pieces.map((p, index) => {
        const ps = p.flat();
        return {
          a: {
            x: Math.min(...ps.map((q) => q.x)),
            y: Math.min(...ps.map((q) => q.y)),
          },
          b: {
            x: Math.max(...ps.map((q) => q.x)),
            y: Math.max(...ps.map((q) => q.y)),
          },
          piece: index,
        };
      }),
    );
    const pieceAt = (q) =>
      nearbySegments(pieceIndex, { minX: q.x, maxX: q.x, minY: q.y, maxY: q.y })
        .sort((a, b) => a.piece - b.piece)
        .find((item) => contains(pieces[item.piece], q))?.piece ?? -1;
    const find = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    for (const cut of cuts) {
      const nx = -(cut.b.y - cut.a.y) / cut.width,
        ny = (cut.b.x - cut.a.x) / cut.width,
        seen = new Set();
      for (let k = 1; k < 20; k++) {
        const t = k / 20,
          q = {
            x: cut.a.x + (cut.b.x - cut.a.x) * t,
            y: cut.a.y + (cut.b.y - cut.a.y) * t,
          },
          i = pieceAt({ x: q.x + nx * 0.02, y: q.y + ny * 0.02 }),
          j = pieceAt({ x: q.x - nx * 0.02, y: q.y - ny * 0.02 });
        if (i < 0 || j < 0 || i === j) continue;
        const key = [i, j].sort((a, b) => a - b).join(':');
        if (!seen.has(key)) {
          seen.add(key);
          edges.push({ i, j, width: cut.width, cut });
        }
      }
    }
    // A slightly diagonal cross-section ray may leave a long corridor before
    // reaching its far room. Verify terminal tails using the piece graph too.
    const incident = pieces.map(() => []);
    for (const edge of edges) {
      incident[edge.i].push(edge);
      incident[edge.j].push(edge);
    }
    const rooms = pieces.map((p, i) => {
      const perimeter = p.reduce(
          (sum, r) => sum + r.slice(1).reduce((length, b, j) => length + distance(r[j], b), 0),
          0,
        ),
        width = Math.max(0, ...incident[i].map((e) => e.width));
      return width > 0 && (2 * areas[i]) / Math.max(0.001, perimeter) > width * 1.6;
    });
    const reachesRoom = (start, cut) => {
      const queue = [start],
        seen = new Set(queue);
      while (queue.length) {
        const i = queue.pop();
        if (rooms[i]) return true;
        for (const edge of incident[i]) {
          if (edge.cut === cut) continue;
          const other = edge.i === i ? edge.j : edge.j === i ? edge.i : -1;
          if (other >= 0 && !seen.has(other)) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
      return false;
    };
    for (const edge of edges)
      if (edge.cut.kind === 'tail' && reachesRoom(edge.i, edge.cut) && reachesRoom(edge.j, edge.cut))
        edge.cut.kind = 'neck';
    for (;;) {
      const connections = new Map();
      for (const edge of edges) {
        const a = find(edge.i),
          b = find(edge.j);
        if (a === b) continue;
        const key = [a, b].sort((x, y) => x - y).join(':');
        const item = connections.get(key) || {
          a,
          b,
          width: 0,
          kind: edge.cut.kind,
        };
        if (edge.width > item.width) {
          item.width = edge.width;
          item.kind = edge.cut.kind;
        }
        connections.set(key, item);
      }
      let changed = false;
      for (const { a, b, width, kind } of [...connections.values()].sort((a, b) => b.width - a.width)) {
        const left = find(a),
          right = find(b);
        if (left === right) continue;
        if (
          (tailsOnly && kind === 'neck') ||
          (kind === 'tail' &&
            !landPassages &&
            (Math.min(areas[left], areas[right]) < width * width * 3.5 ||
              Math.max(areas[left], areas[right]) < Math.min(areas[left], areas[right]) * 2.5)) ||
          width * width >= Math.min(areas[left], areas[right]) * 0.7 ||
          (!(landPassages && kind === 'tail') && Math.min(areas[left], areas[right]) < minArea)
        ) {
          parent[right] = left;
          areas[left] += areas[right];
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
    // Rebuild from the ORIGINAL polygon with only genuine separating cuts.
    // Dissolving millimetre-cut cells by snapping their vertices produced
    // internal diagonal slits and sometimes crossing rings.
    // The graph has already accepted these complete cross-sections. Probing
    // them again at a fixed 2 cm offset can land in a neighbouring cut's cell
    // and truncate a section inside the room, leaving a blind hairline notch.
    const separating = [];
    for (const cut of cuts) {
      if (tailsOnly && cut.kind !== 'tail') continue;
      if (!edges.some((edge) => edge.cut === cut && find(edge.i) !== find(edge.j))) continue;
      separating.push(cut);
    }
    result.push(
      ...(separating.length
        ? points(partitionAtCuts([polygon(poly)], separating, { fullSections: true }).geometry).map((rings) =>
            cleanPrecision(rings),
          )
        : [poly]),
    );
  }
  return result;
}
