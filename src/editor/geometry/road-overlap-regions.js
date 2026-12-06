import '../../vendor/polygon-clipping.js';
import { category } from '../model/model.js';
import { bounds, pointInPolygon, polygonArea } from './line-math.js';

const clip = globalThis.polygonClipping;
const polygon = (ring) => [ring.map((point) => [point.x, point.y])];
const segmentStroke = (a, b, radius, startCap = 'round', endCap = 'round', steps = 8) => {
  const angle = Math.atan2(b.y - a.y, b.x - a.x),
    ux = Math.cos(angle),
    uy = Math.sin(angle),
    start = startCap === 'square' ? { x: a.x - ux * radius, y: a.y - uy * radius } : a,
    end = endCap === 'square' ? { x: b.x + ux * radius, y: b.y + uy * radius } : b,
    points = [];
  if (endCap === 'round')
    for (let index = 0; index <= steps; index++) {
      const at = angle + Math.PI / 2 - (index * Math.PI) / steps;
      points.push({ x: end.x + Math.cos(at) * radius, y: end.y + Math.sin(at) * radius });
    }
  else
    points.push({ x: end.x - uy * radius, y: end.y + ux * radius }, { x: end.x + uy * radius, y: end.y - ux * radius });
  if (startCap === 'round')
    for (let index = 0; index <= steps; index++) {
      const at = angle - Math.PI / 2 - (index * Math.PI) / steps;
      points.push({ x: start.x + Math.cos(at) * radius, y: start.y + Math.sin(at) * radius });
    }
  else
    points.push(
      { x: start.x + uy * radius, y: start.y - ux * radius },
      { x: start.x - uy * radius, y: start.y + ux * radius },
    );
  return points;
};

export function metricRoadWidth(project, feature) {
  const style = { ...category(feature.category), ...project.styles?.[feature.category], ...feature.style };
  return Math.max(1e-6, Number(style.widthM) || 1);
}

// Return the actual filled surface of a stroked road centreline. Segment
// round segment capsules are unioned first, so later intersections
// are split solely by connected surface geometry rather than by a distance or
// an estimated crossing radius.
export function roadFootprint(project, feature, width = metricRoadWidth(project, feature)) {
  const points = feature.nodes.map((id) => project.nodes[id]).filter(Boolean);
  if (points.length < 2 || !(width > 0)) return [];
  const half = width / 2,
    parts = [];
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1],
      b = points[index],
      length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length <= 1e-9) continue;
    // Internal nodes are round joins. External bridge/tunnel ends and
    // structure-fragment boundaries are butt ends, exactly as painted by
    // render.js; otherwise two close crossings can be joined by an imaginary
    // half-width cap that is not visible on screen.
    const forcedButt = feature.structure === 'bridge' || feature.structure === 'tunnel',
      startCap = index > 1 ? 'round' : forcedButt ? 'butt' : feature.style?.startCap || 'round',
      endCap = index < points.length - 1 ? 'round' : forcedButt ? 'butt' : feature.style?.endCap || 'round';
    parts.push(polygon(segmentStroke(a, b, half, startCap, endCap)));
  }
  if (!parts.length) return [];
  return parts.length === 1 ? [parts[0]] : clip.union(...parts);
}

export function footprintRegions(first, second) {
  if (!first.length || !second.length) return [];
  return clip
    .intersection(first, second)
    .filter((surface) => surface[0]?.length >= 4 && polygonArea(surface[0].map(([x, y]) => ({ x, y }))) > 1e-8);
}

export function regionsOverlap(first, second) {
  return footprintRegions([first], [second]).length > 0;
}

export function roadOverlapRegions(project, first, second, width = (feature) => metricRoadWidth(project, feature)) {
  return footprintRegions(roadFootprint(project, first, width(first)), roadFootprint(project, second, width(second)));
}

export function regionContains(region, point) {
  const rings = region.map((ring) => ring.map(([x, y]) => ({ x, y })));
  return pointInPolygon(point, rings[0]) && !rings.slice(1).some((hole) => pointInPolygon(point, hole));
}

export function regionPoint(region) {
  const ring = region[0] || [];
  if (!ring.length) return { x: 0, y: 0 };
  let twiceArea = 0,
    x = 0,
    y = 0;
  for (let index = 0; index < ring.length - 1; index++) {
    const a = ring[index],
      b = ring[index + 1],
      cross = a[0] * b[1] - b[0] * a[1];
    twiceArea += cross;
    x += (a[0] + b[0]) * cross;
    y += (a[1] + b[1]) * cross;
  }
  const point =
    Math.abs(twiceArea) > 1e-9
      ? { x: x / (3 * twiceArea), y: y / (3 * twiceArea) }
      : {
          x: ring.reduce((sum, value) => sum + value[0], 0) / ring.length,
          y: ring.reduce((sum, value) => sum + value[1], 0) / ring.length,
        };
  if (regionContains(region, point)) return point;
  const box = bounds(ring.map(([px, py]) => ({ x: px, y: py })));
  return { x: (box.x + box.x2) / 2, y: (box.y + box.y2) / 2 };
}

export function regionPath(region) {
  return region
    .map(
      (ring) =>
        ring
          .slice(0, -1)
          .map(([x, y], index) => `${index ? 'L' : 'M'}${x},${y}`)
          .join(' ') + ' Z',
    )
    .join(' ');
}
