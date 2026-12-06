// One selectable SVG path layer contains both open and closed source paths.
export const legacySVGGeometry = (id) => ({ svg_line: 'line', svg_polygon: 'polygon' })[id];
export function migrateSVGLayers(project) {
  for (const feature of project.features) {
    if (!legacySVGGeometry(feature.category)) continue;
    // Retain the effective old style before merging the two layer defaults.
    feature.style = { ...project.styles?.[feature.category], ...feature.style };
    feature.category = 'svg_path';
  }
  const remap = id => legacySVGGeometry(id) ? 'svg_path' : id;
  const layers = project.extensions?.layers;
  for (const key of ['hidden', 'locked'])
    if (layers?.[key]) layers[key] = [...new Set(layers[key].map(remap))];
  if (layers?.viewOnly) layers.viewOnly = remap(layers.viewOnly);
  if (layers?.opacity && ('svg_line' in layers.opacity || 'svg_polygon' in layers.opacity)) {
    layers.opacity.svg_path ??= layers.opacity.svg_line ?? layers.opacity.svg_polygon ?? 1;
    delete layers.opacity.svg_line; delete layers.opacity.svg_polygon;
  }
  const order = project.extensions?.layerOrder?.['矢量对象'];
  if (order) project.extensions.layerOrder['矢量对象'] = [...new Set(order.map(remap))];
  if (project.extensions?.display?.favorites)
    project.extensions.display.favorites = [...new Set(project.extensions.display.favorites.map(remap))];
  for (const key of ['styles', 'defaults']) {
    if (!project[key]) continue;
    if (project[key].svg_line || project[key].svg_polygon)
      project[key].svg_path ??= project[key].svg_line || project[key].svg_polygon;
    delete project[key].svg_line; delete project[key].svg_polygon;
  }
}
