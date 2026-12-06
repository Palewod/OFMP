// A project may define additional layers. Built-in taxonomy stays immutable;
// no project layer is ever appended to the application's global layer list.
let currentProject = null;
const indexes = new WeakMap();
export function setProjectCatalog(project) {
  currentProject = project;
}
export function withProjectCatalog(project, callback) {
  if (currentProject === project) return callback();
  const previous = currentProject;
  currentProject = project;
  try {
    return callback();
  } finally {
    currentProject = previous;
  }
}
export function projectLayerDefinitions(project = currentProject) {
  return Array.isArray(project?.extensions?.customLayers) ? project.extensions.customLayers : [];
}
export function projectCategory(id, project = currentProject) {
  if (!project) return undefined;
  const definitions = projectLayerDefinitions(project);
  let index = indexes.get(project);
  if (!index || index.definitions !== definitions || index.length !== definitions.length) {
    index = { definitions, length: definitions.length, byId: new Map(definitions.map((c) => [c.id, c])) };
    indexes.set(project, index);
  }
  return index.byId.get(id);
}
export const isCustomObjectCategory = (id) =>
  ['custom_point', 'custom_line', 'custom_polygon', 'custom_text'].includes(id);
export const isCircleCategory = (id, project) => projectCategory(id, project)?.drawMode === 'circle';

const retiredCircle = 'custom_circle';

function forgetCircleLayer(styles, display, policies, theme) {
  delete styles?.[retiredCircle];
  delete policies?.[retiredCircle];
  for (const [key, value] of Object.entries(display || {})) {
    if (Array.isArray(value) && value.includes(retiredCircle)) display[key] = value.filter(id => id !== retiredCircle);
    else if (value && typeof value === 'object') delete value[retiredCircle];
  }
  if (Array.isArray(theme?.layerOrder) && theme.layerOrder.includes(retiredCircle))
    theme.layerOrder = theme.layerOrder.filter(id => id !== retiredCircle);
}

export function migrateCircleStyleBundle(bundle) {
  if (!Object.hasOwn(bundle.styles || {}, retiredCircle) &&
      !Object.values(bundle.display || {}).some(value => value?.[retiredCircle] != null || (Array.isArray(value) && value.includes(retiredCircle))) &&
      !Object.hasOwn(bundle.policies || {}, retiredCircle) && !bundle.theme?.layerOrder?.includes?.(retiredCircle)) return bundle;
  const migrated = structuredClone(bundle);
  forgetCircleLayer(migrated.styles, migrated.display, migrated.policies, migrated.theme);
  return migrated;
}

export function migrateCircleLayer(project) {
  const { display, layers, planetAtlas, stylePolicies, styleTheme } = project.extensions;
  for (const features of [project.features, Object.values(planetAtlas?.features || {})]) {
    for (const feature of features) {
      if (feature?.category !== retiredCircle) continue;
      const oldStyle = project.styles[retiredCircle] || {};
      feature.style = { ...structuredClone(oldStyle), ...feature.style };
      const ranges = display?.styleRanges?.[retiredCircle];
      if (!feature.styleRanges && ranges?.length) feature.styleRanges = structuredClone(ranges);
      feature.display ??= {};
      feature.display.minZoom ??= display?.minZoom?.[retiredCircle] ?? 0;
      const maxZoom = display?.maxZoom?.[retiredCircle];
      if (maxZoom != null) feature.display.maxZoom ??= maxZoom;
      feature.category = 'custom_polygon';
    }
  }
  forgetCircleLayer(project.styles, display, stylePolicies, styleTheme);
  delete project.defaults?.[retiredCircle];
  for (const key of ['hidden', 'locked'])
    if (Array.isArray(layers?.[key]) && layers[key].includes(retiredCircle)) layers[key] = layers[key].filter(id => id !== retiredCircle);
  if (layers?.viewOnly === retiredCircle) layers.viewOnly = null;
}

export function validateProjectCatalog(project, builtins) {
  const records = project.extensions?.customLayers;
  if (records === undefined) return;
  if (!Array.isArray(records)) throw Error('项目自定义图层列表无效');
  const ids = new Set(builtins.map((c) => c.id));
  const groups = new Set(builtins.map((c) => c.group));
  groups.delete('矢量对象');
  for (const c of records) {
    if (
      !c ||
      typeof c.id !== 'string' ||
      !c.id ||
      ids.has(c.id) ||
      typeof c.name !== 'string' ||
      !c.name.trim() ||
      !groups.has(c.group) ||
      !['point', 'line', 'polygon'].includes(c.geometry) ||
      (c.type !== undefined && c.type !== 'text') ||
      (c.type === 'text' && c.geometry !== 'point') ||
      (c.drawMode !== undefined && c.drawMode !== 'circle') ||
      (c.drawMode === 'circle' && c.geometry !== 'polygon') ||
      !Number.isFinite(c.order)
    )
      throw Error('项目自定义图层定义无效：' + (c?.name || c?.id || ''));
    ids.add(c.id);
  }
}
