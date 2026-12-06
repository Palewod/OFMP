import { category } from './model.js';
export function layerOpacity(project, key) {
  const value = project.extensions?.layers?.opacity?.[key];
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}
export function featureOpacity(project, feature) {
  if (feature.extensions?.smartPart) {
    const part = feature.extensions.smartPart;
    // Runtime parts inherit their displayed category from the generated
    // feature. This fallback also keeps a partially imported v3 scene from
    // crashing paint planning before it can be repaired.
    const id = part.category || feature.category;
    const group = category(id)?.group;
    return layerOpacity(project, id) * (group ? layerOpacity(project, 'group:' + group) : 1) * (part.preview ? 0.5 : 1);
  }
  const key = feature.category, group = category(feature.category)?.group;
  return layerOpacity(project, key) * (group ? layerOpacity(project, 'group:' + group) : 1);
}
export function opacityIcon(value) {
  return `<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="3" fill="currentColor" fill-opacity="${value}" stroke="currentColor" stroke-width="1"/></svg>`;
}
