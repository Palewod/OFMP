import { layerOpacity } from './layer-opacity.js';

export const REFERENCE_GROUP = 'group:图片';
export const SVG_GROUP = 'group:矢量对象';
export const referenceGroupKey = (reference) => reference.kind === 'vector' && !reference.planetReference ? SVG_GROUP : REFERENCE_GROUP;
export const referenceLayerKey = (id) => `reference:${id}`;
export const isReferenceLayerKey = (key) => typeof key === 'string' && key.startsWith('reference:');

export function referenceVisible(project, reference) {
  const layers = project.extensions?.layers || {};
  const key = referenceLayerKey(reference.id);
  const group = referenceGroupKey(reference);
  return reference.visible !== false &&
    !layers.hidden?.includes(group) && !layers.hidden?.includes(key) &&
    (!layers.viewOnly || layers.viewOnly === group || layers.viewOnly === key ||
      (reference.sourceReferenceId && layers.viewOnly === referenceLayerKey(reference.sourceReferenceId)) ||
      (reference.kind === 'vector' && ['svg_path', 'svg_text'].includes(layers.viewOnly)));
}

export function referenceLocked(project, reference) {
  const locked = project.extensions?.layers?.locked || [];
  return !!reference.locked || locked.includes(referenceGroupKey(reference)) || locked.includes(referenceLayerKey(reference.id));
}

export function planetBasemapLocked(project, reference) {
  const locked = project.extensions?.layers?.locked || [];
  return !!reference.locked || locked.includes(REFERENCE_GROUP) ||
    locked.includes(referenceLayerKey(reference.id)) ||
    locked.includes(referenceLayerKey(reference.sourceReferenceId || reference.id));
}

export function referenceOpacity(project, reference) {
  return (reference.opacity ?? 1) * layerOpacity(project, referenceGroupKey(reference)) *
    layerOpacity(project, referenceLayerKey(reference.id));
}

export function migrateReferenceLayers(project) {
  if (!project.references?.length) return;
  project.extensions ??= {};
  const layers = (project.extensions.layers ??= {});
  const hidden = new Set(layers.hidden || []);
  const locked = new Set(layers.locked || []);
  layers.opacity ??= {};
  for (const reference of project.references || []) {
    const key = referenceLayerKey(reference.id);
    if (reference.visible === false) hidden.add(key);
    if (reference.locked) locked.add(key);
    if (reference.opacity !== undefined && reference.opacity !== 1 && layers.opacity[key] === undefined)
      layers.opacity[key] = reference.opacity;
    reference.visible = true;
    reference.locked = false;
    reference.opacity = 1;
  }
  layers.hidden = [...hidden];
  layers.locked = [...locked];
}
