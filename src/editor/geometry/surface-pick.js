import { nearestBoundary, containsPoint } from './rings.js';
import { nearestOnPoints, pointInPolygon } from './line-math.js';
import { containsWaterSurface, isWaterSurface } from './water-surfaces.js';
import { category } from '../model/model.js';
import { nodeWindow } from './node-window.js';

export const outlineOnlySurface = (project, feature) =>
  feature?.geometry === 'polygon' && category(feature.category, project)?.group !== '建筑';

export function preferContainingSurface(project, candidates, point, waterLayout) {
  if (candidates.length < 2) return candidates[0] || null;
  return (
    candidates.find((feature) =>
      isWaterSurface(feature) && !waterLayout?.uncut?.has(feature.id)
        ? (waterLayout?.surfaces.get(feature.id) || []).some(
            (rings) => pointInPolygon(point, rings[0]) && !rings.slice(1).some((ring) => pointInPolygon(point, ring)),
          )
        : containsPoint(project, feature, point),
    ) || candidates[0]
  );
}

// The outline tolerance extends to both sides of a boundary. Where a
// building and another surface share a segment, use the filled side before
// applying that tolerance. Distinct nearby boundaries keep their paint order.
export function sharedSurfaceSide(project, feature, candidates, point, tolerance, waterLayout) {
  const building = !outlineOnlySurface(project, feature);
  const contains = (item) => isWaterSurface(item)
    ? waterLayout?.uncut?.has(item.id) ? containsPoint(project, item, point) : !!waterLayout && containsWaterSurface(waterLayout, item, point)
    : containsPoint(project, item, point);
  if (contains(feature)) return feature;
  const edge = surfaceEdge(project, feature, point, waterLayout, tolerance);
  if (!edge || edge.d > tolerance || edge.d < 1e-7) return feature;
  return candidates.find((candidate) => {
    if (candidate.geometry !== 'polygon' || building === !outlineOnlySurface(project, candidate) ||
        !['建筑', '用地', '水系'].includes(category(candidate.category, project)?.group) || !contains(candidate)) return false;
    const other = surfaceEdge(project, candidate, point, waterLayout, tolerance);
    return other && Math.hypot(edge.x - other.x, edge.y - other.y) < 1e-4 &&
      Math.abs(edge.ux * other.uy - edge.uy * other.ux) < 1e-6;
  }) || feature;
}

function surfaceEdge(project, feature, point, waterLayout, tolerance) {
  if (!isWaterSurface(feature)) return nearestBoundary(project, feature, point);
  if (waterLayout?.uncut?.has(feature.id)) {
    const hit = nodeWindow(project, feature).nearestSegment(point, tolerance);
    if (!hit) return null;
    const ids = hit.ring ? feature.holes[hit.ring - 1] : feature.nodes;
    const a = project.nodes[ids[hit.index]], b = project.nodes[ids[(hit.index + 1) % ids.length]];
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    return length ? { ...hit, ux: dx / length, uy: dy / length } : null;
  }
  let best = null;
  for (const surface of waterLayout?.surfaces.get(feature.id) || [])
    for (const ring of surface) {
      if (ring.length < 2) continue;
      const edge = nearestOnPoints([...ring, ring[0]], point);
      if (edge && (!best || edge.d < best.d)) best = edge;
    }
  return best;
}

// Filled surfaces paint over a large area, but normal point selection is an
// outline operation. Water must use the clipped, visible shoreline: its raw
// polygon can continue invisibly below a land surface.
export function surfaceBoundaryHit(project, feature, point, tolerance, waterLayout) {
  if (feature?.geometry !== 'polygon') return true;
  // Buildings are opaque filled shapes in the map. A click anywhere inside a
  // building must select it; requiring a boundary hit made interior clicks
  // fall through to land-use or water surfaces underneath.
  if (!outlineOnlySurface(project, feature))
    return (
      containsPoint(project, feature, point) || (nearestBoundary(project, feature, point)?.d ?? Infinity) <= tolerance
    );
  return (surfaceEdge(project, feature, point, waterLayout, tolerance)?.d ?? Infinity) <= tolerance;
}
