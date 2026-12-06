import { polygonArea } from '../geometry/line-math.js';

export function areaOutlineVisible(project, feature, style, scale) {
  if (!(Number(style.areaStrokeMinAreaPx) > 0)) return true;
  const rings = [feature.nodes, ...(feature.holes || [])].map((ids) =>
    ids.map((id) => project.nodes[id]).filter(Boolean),
  );
  const area = polygonArea(rings[0]) - rings.slice(1).reduce((sum, ring) => sum + polygonArea(ring), 0);
  return area * scale * scale >= Number(style.areaStrokeMinAreaPx);
}

export function areaOutlinePaths(project, feature, style, scale, path, maskInterior = false) {
  const width = Number(style.areaStrokeWidthPx ?? 0);
  if (!(width > 0) || !areaOutlineVisible(project, feature, style, scale)) return [];
  return [{
    d: path,
    color: style.edgeColor || '#baa99b',
    // The mask removes the inside half of a centered SVG stroke.
    width: width * (maskInterior ? 2 : 1) / scale,
    opacity: Math.max(0, Math.min(1, style.areaStrokeOpacity ?? 1)),
    index: 1,
  }];
}
