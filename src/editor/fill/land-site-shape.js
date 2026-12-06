import { polygon, points, close, area, clip, contains, offset } from './geometry.js';
import { selfIntersects } from '../../building/src/geometry.mjs';
import { segmentsIntersect } from '../../building/src/geometry.mjs';
import { prepareSegments, nearbySegments } from '../../building/src/prepared-ring.mjs';

const bounds = (ring) => {
  const b = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  for (const p of ring) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
};
function frameOf(ring) {
  const edges = ring.slice(1).map((b, i) => ({
      angle: Math.atan2(b.y - ring[i].y, b.x - ring[i].x),
      length: Math.hypot(b.x - ring[i].x, b.y - ring[i].y),
    })),
    longest = edges.reduce((v, e) => Math.max(v, e.length), 0);
  const anchor = edges.reduce((best, e) => (e.length > best.length ? e : best), edges[0]);
  const coherent = edges.filter((e) => e.length > longest * 0.2 && Math.cos(4 * (e.angle - anchor.angle)) > 0.85);
  return (
    Math.atan2(
      coherent.reduce((s, e) => s + Math.sin(4 * e.angle) * e.length, 0),
      coherent.reduce((s, e) => s + Math.cos(4 * e.angle) * e.length, 0),
    ) / 4
  );
}
function plotMask(poly, angle, margin) {
  const raw = poly[0].map(([x, y]) => ({ x, y })),
    origin = raw[0],
    c = Math.cos(angle),
    s = Math.sin(angle),
    local = raw.map((p) => ({
      x: (p.x - origin.x) * c + (p.y - origin.y) * s,
      y: -(p.x - origin.x) * s + (p.y - origin.y) * c,
    })),
    b = bounds(local),
    rectangle = (b.maxX - b.minX) * (b.maxY - b.minY);
  // A courtyard or an L-shaped complex must not be swallowed by a giant box.
  // Simple footprints can instead propose a coherent small yard/plot outline.
  if (rectangle > area([poly]) * 1.55) return margin ? offset([poly], margin, { angular: true }) : [poly];
  const ring = close(
    [
      [b.minX - margin, b.minY - margin],
      [b.maxX + margin, b.minY - margin],
      [b.maxX + margin, b.maxY + margin],
      [b.minX - margin, b.maxY + margin],
    ].map(([x, y]) => ({
      x: origin.x + x * c - y * s,
      y: origin.y + x * s + y * c,
    })),
  );
  return [[polygon([ring])[0], ...poly.slice(1)]];
}
function acuteAt(a, b, c, orientation) {
  const u = { x: a.x - b.x, y: a.y - b.y },
    v = { x: c.x - b.x, y: c.y - b.y };
  if ((u.y * v.x - u.x * v.y) * orientation <= 0) return 0;
  const angle = Math.acos(
    Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)))),
  );
  return Math.max(0, Math.PI * 0.43 - angle) ** 2;
}
function acuteWeights(ring) {
  const r = close(ring).slice(0, -1),
    orientation = Math.sign(
      r.reduce((v, a, i) => {
        const b = r[(i + 1) % r.length];
        return v + a.x * b.y - b.x * a.y;
      }, 0),
    );
  return r.map((b, i) => {
    return acuteAt(r[(i + r.length - 1) % r.length], b, r[(i + 1) % r.length], orientation);
  });
}
const acutePenalty = (ring) => acuteWeights(ring).reduce((sum, value) => sum + value, 0);
// A lawn/parking site has its own outline. Nearby buildings propose simple
// yard envelopes; they do not require tracing each wall recess. All changes
// remove land inside the already selected site, preserving hard constraints.
export function shapeLandSite(current, available, context = {}) {
  const fit = context.buildingFit ?? 0.5;
  if (fit > 0.8 || !context.buildings?.length || !context.point) return current;
  const originalArea = area([polygon(current)]),
    point = context.point,
    angle = frameOf(current[0]),
    box = bounds(current[0]),
    reach = (context.minWidth || 8) * (1 - fit);
  const select = (geometry) => points(geometry).find((r) => contains(r, point));
  const accept = (geometry) => {
    const rings = select(geometry);
    // These candidates are differences of the current site. They are already
    // subsets of available; a second whole-site boolean cannot add evidence.
    return rings &&
      area([polygon(rings)]) >= originalArea * 0.88
      ? rings
      : null;
  };
  let result = current;
  const boundary = prepareSegments(current.flatMap(r=>close(r).slice(1).map((b,i)=>({a:r[i],b}))));
  // A hole can be a river or an entire neighbouring street block. Only a
  // building-led boundary is a yard proposal; reshaping every hole produced
  // large artificial rectangles and thousands of unrelated boolean edits.
  const holes = current.slice(1).filter(r=>!context.nearBuilding ||
    r.filter(p=>context.nearBuilding(p)&&!context.nearRoad?.(p)).length >= r.length*.5).map((r) => polygon([r]));
  const nearby = context.buildings.filter((poly) => {
    const b = bounds(poly[0].map(([x, y]) => ({ x, y })));
    if(!(
      b.minX < box.maxX + reach && b.maxX > box.minX - reach && b.minY < box.maxY + reach && b.maxY > box.minY - reach
    ))return false;
    const margin=reach+.03;
    return nearbySegments(boundary,{minX:b.minX-margin,minY:b.minY-margin,maxX:b.maxX+margin,maxY:b.maxY+margin}).length>0;
  });
  const proposals = [...holes.map((p) => [p, reach + 0.02]), ...nearby.map((p) => [p, reach * 0.25])];
  function apply(proposals) {
    if(proposals.length>1) {
      const made=accept(clip.difference([polygon(result)],proposals.flatMap(([poly,extra])=>plotMask(poly,angle,extra))));
      if(made){result=made;return;}
      const half=Math.floor(proposals.length/2);
      apply(proposals.slice(0,half));apply(proposals.slice(half));return;
    }
    for (const [poly, extra] of proposals) {
      for (const margin of new Set([extra, extra / 2, 0])) {
        const mask = plotMask(poly, angle, margin),
          made = accept(clip.difference([polygon(result)], mask));
        if (made && area([polygon(result)]) - area([polygon(made)]) > 0.005) {
          result = made;
          break;
        }
      }
    }
  }
  apply(proposals);
  return result;
}
export function trimSiteSpurs(current, available, context = {}, minimumArea = area([polygon(current)]) * 0.88) {
  if ((context.buildingFit ?? 0.5) > 0.8 || !context.buildings?.length || !context.point) return current;
  const originalArea = area([polygon(current)]),
    point = context.point;
  const accept = (geometry) => {
    const rings = points(geometry).find((r) => contains(r, point));
    return rings && area([polygon(rings)]) >= minimumArea
      ? rings
      : null;
  };
  let result = current;
  // Remove a short projecting chain as a whole. Removing only its tip can
  // move the acute angle to its neighbour and leave the same arrow-shaped spur.
  for (let pass = 0; pass < 6; pass++) {
    const raw = close(result[0]).slice(0, -1),
      weights = acuteWeights(raw),
      old = weights.reduce((sum, value) => sum + value, 0);
    const orientation = Math.sign(
      raw.reduce((s, a, i) => {
        const b = raw[(i + 1) % raw.length];
        return s + a.x * b.y - b.x * a.y;
      }, 0),
    );
    const simple = !selfIntersects(close(raw)),
      edges = simple ? prepareSegments(result.flatMap((r,ri)=>close(r).slice(1).map((b,i)=>({a:r[i],b,i,ri})))) : null;
    let best = null;
    if (raw.length < 6 || old < 0.01) break;
    for (let i = 0; i < raw.length; i++)
      for (let count = 1; count <= Math.min(3, raw.length - 4); count++) {
        // Only removed corners and their two neighbours can change angle.
        // Smooth distant frontage samples cannot improve a local spike.
        if (
          !Array.from({ length: count + 2 }, (_, j) => weights[(i - 1 + j + raw.length) % raw.length]).some(
            (value) => value > 0,
          )
        )
          continue;
        const removed = Array.from({ length: count }, (_, j) => raw[(i + j) % raw.length]);
        const chain = [raw[(i + raw.length - 1) % raw.length], ...removed, raw[(i + count) % raw.length]];
        if (context.nearBuilding && !chain.some((p) => context.nearBuilding(p))) continue;
        if (
          context.nearRoad &&
          chain.slice(1).every((b, j) =>
            context.nearRoad({
              x: (chain[j].x + b.x) / 2,
              y: (chain[j].y + b.y) / 2,
            }),
          )
        )
          continue;
        const before = raw[(i + raw.length - 1) % raw.length],
          after = raw[(i + count) % raw.length],
          previousWeight = Array.from(
            { length: count + 2 },
            (_, j) => weights[(i - 1 + j + raw.length) % raw.length],
          ).reduce((s, w) => s + w, 0),
          penalty =
            old -
            previousWeight +
            acuteAt(raw[(i + raw.length - 2) % raw.length], before, after, orientation) +
            acuteAt(before, after, raw[(i + count + 1) % raw.length], orientation);
        if (penalty >= old - 0.015) continue;
        const ring = close(Array.from({ length: raw.length - count }, (_, j) => raw[(i + count + j) % raw.length]));
        if (simple) {
          const removedEdges = new Set(
            Array.from({ length: count + 1 }, (_, j) => (i - 1 + j + raw.length) % raw.length),
          );
          if (
            nearbySegments(edges, {
              minX: Math.min(before.x, after.x),
              maxX: Math.max(before.x, after.x),
              minY: Math.min(before.y, after.y),
              maxY: Math.max(before.y, after.y),
            }).some((e) => (e.ri!==0 || !removedEdges.has(e.i)) && segmentsIntersect(before, after, e.a, e.b))
          )
            continue;
        } else if (selfIntersects(ring)) continue;
        // An internal chord crossing no retained edge removes precisely this
        // boundary pocket. Validate the local change, not a whole-city sweep
        // for every proposed tip. Holes entirely removed by the pocket vanish.
        const patchArea=chain.reduce((sum,a,j)=>{const b=chain[(j+1)%chain.length];return sum+a.x*b.y-b.x*a.y;},0)*orientation/2;
        let made;
        if(simple && patchArea>=-0.000001 && contains([result[0]],{x:(before.x+after.x)/2,y:(before.y+after.y)/2})) {
          const candidate=[ring,...result.slice(1).filter(h=>contains([ring],h[0]))];
          made=contains(candidate,point)&&area([polygon(candidate)])>=minimumArea?candidate:null;
        } else {
          made=accept(clip.intersection([polygon([ring,...result.slice(1)])],[polygon(result)]));
        }
        if (!made || made[0].length >= result[0].length || acutePenalty(made[0]) >= old - 0.015) continue;
        const loss = area([polygon(result)]) - area([polygon(made)]),
          score = old - acutePenalty(made[0]) - loss / originalArea;
        if (!best || score > best.score) best = { rings: made, score };
      }
    if (!best) break;
    // Weakly simple imported contours may touch at an existing vertex. The
    // spatial chord proof deliberately uses proper crossings; clip the chosen
    // winner once so such contacts cannot let a pocket add land through a hole.
    const final = accept(clip.intersection([polygon(best.rings)], [polygon(result)]));
    if (!final) break;
    result = final;
  }
  return result;
}
