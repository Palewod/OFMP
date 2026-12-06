import { categories, category, uid } from './model.js';
import { COMMON_TYPES, objectType } from './catalog.js';
import { isCustomObjectCategory, projectLayerDefinitions, withProjectCatalog } from './project-catalog.js';
import {resolvedStyle,resolvedTextStyle} from './style-resolver.js';
import {paintClass} from '../geometry/paint-order.js';

const clone = (value) => structuredClone(value);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
export function objectLayerAppearance(feature) {
  const style = clone(feature.style || {});
  if (feature.label && Object.keys(feature.label).length)
    style.label = { ...style.label, ...clone(feature.label) };
  return {
    style,
    styleRanges: clone(feature.styleRanges || []),
    minZoom: feature.display?.minZoom ?? 0,
    maxZoom: feature.display?.maxZoom ?? null,
  };
}
export function projectLayerAppearance(project, id) {
  const display = project.extensions?.display || {};
  return {
    style: clone(project.styles[id] || {}),
    styleRanges: clone(display.styleRanges?.[id] || []),
    minZoom: display.minZoom?.[id] ?? 0,
    maxZoom: display.maxZoom?.[id] ?? null,
  };
}
function installAppearance(project, id, appearance, policy) {
  project.styles[id] = clone(appearance.style);
  const display = (project.extensions.display ??= {});
  (display.styleRanges ??= {})[id] = clone(appearance.styleRanges);
  (display.minZoom ??= {})[id] = appearance.minZoom;
  display.maxZoom ??= {};
  delete display.maxZoom[id];
  if (appearance.maxZoom != null) display.maxZoom[id] = appearance.maxZoom;
  (project.extensions.stylePolicies ??= {})[id] = clone(policy);
}
function favorite(project, id) {
  const display = (project.extensions.display ??= {});
  display.favorites = [
    ...new Set([...(display.favorites || [...COMMON_TYPES, 'label_suburb', 'label_neighbourhood']), id]),
  ];
}
export function saveObjectAsLayer(project, feature, { group, name }) {
  return withProjectCatalog(project, () => {
    if (!isCustomObjectCategory(feature?.category) || !project.features.includes(feature))
      throw Error('请选择一个自定义对象');
    if (!categories.some((c) => c.group === group) || group === '矢量对象') throw Error('请选择有效类别');
    name = String(name || '').trim();
    if (!name || name.length > 120) throw Error('图层名称需要 1–120 个字符');
    const source = category(feature.category, project),
      appearance = objectLayerAppearance(feature),
      definitions = (project.extensions.customLayers ??= []);
    const drawMode = feature.geometry === 'polygon' && feature.extensions?.circle ? 'circle' : undefined;
    let layer = definitions.find(
      (c) =>
        c.group === group &&
        c.name === name &&
        objectType(c) === objectType(source) &&
        c.drawMode === drawMode &&
        equal(projectLayerAppearance(project, c.id), appearance),
    );
    if (!layer) {
      layer = {
        id: 'project_layer_' + uid(),
        name,
        group,
        geometry: feature.geometry,
        order:
          categories.find((c) => c.group === group && c.geometry === feature.geometry)?.order ?? source.order,
        ...(objectType(source) === 'text' ? { type: 'text' } : {}),
        ...(drawMode ? { drawMode } : {}),
      };
      definitions.push(layer);
      installAppearance(project, layer.id, appearance, {
        allowColor: false,
        allowLabelPriority: false,
        ...(feature.geometry === 'line'
          ? {
              allowWidth:
                !Number.isFinite(appearance.style.widthPx) && Number.isFinite(appearance.style.widthM),
            }
          : {}),
      });
    }
    const converted = [];
    for (const candidate of project.features)
      if (candidate.category === feature.category && equal(objectLayerAppearance(candidate), appearance))
        converted.push(candidate);
    // Collect before changing the source category, so later candidates still
    // compare against the original custom object type.
    for (const candidate of converted) candidate.category = layer.id;
    favorite(project, layer.id);
    return { layer, converted: converted.map((f) => f.id) };
  });
}

// The caller remaps feature categories with this map. Definitions are merged
// by complete appearance, never by a coincidentally reused UUID alone.
export function mergeProjectLayers(target, source) {
  const records = projectLayerDefinitions(source);
  if (!records.length) return new Map();
  target.extensions ??= {};
  target.styles ??= {};
  const definitions = (target.extensions.customLayers ??= []),
    mapping = new Map();
  for (const original of records) {
    const appearance = projectLayerAppearance(source, original.id),
      policy = source.extensions.stylePolicies?.[original.id] || {};
    const same = definitions.find(
      (c) =>
        c.name === original.name &&
        c.group === original.group &&
        c.geometry === original.geometry &&
        (c.type || '') === (original.type || '') &&
        (c.drawMode || '') === (original.drawMode || '') &&
        equal(projectLayerAppearance(target, c.id), appearance) &&
        equal(target.extensions.stylePolicies?.[c.id] || {}, policy),
    );
    if (same) {
      mapping.set(original.id, same.id);
      continue;
    }
    const id =
      definitions.some((c) => c.id === original.id) || categories.some((c) => c.id === original.id)
        ? 'project_layer_' + uid()
        : original.id;
    definitions.push({ ...clone(original), id });
    installAppearance(target, id, appearance, policy);
    favorite(target, id);
    mapping.set(original.id, id);
    if (source.defaults?.[original.id]) (target.defaults ??= {})[id] = clone(source.defaults[original.id]);
  }
  return mapping;
}

// Removing a definition is not deleting map content. Materialize its effective
// paint and zoom rules on every object before returning it to the base type.
export function deleteProjectLayer(project,id){
  return withProjectCatalog(project,()=>{
    const layer=projectLayerDefinitions(project).find(c=>c.id===id);
    if(!layer)throw Error('请选择项目自定义图层');
    const fallback=layer.type==='text'?'custom_text':
      layer.geometry==='point'?'custom_point':layer.geometry==='line'?'custom_line':'custom_polygon';
    const appearance=projectLayerAppearance(project,id),converted=[];
    const objects=[...project.features,...Object.values(project.extensions.planetAtlas?.features||{})];
    for(const f of objects)if(f.category===id){
      const plane=paintClass(f,project);
      const effective=resolvedStyle(project,f),keys=new Set([...Object.keys(appearance.style),...Object.keys(f.style||{}),'widthM','widthPx']);
      f.style=clone(Object.fromEntries([...keys].filter(k=>effective[k]!==undefined).map(k=>[k,effective[k]])));
      f.style.label=clone(resolvedTextStyle(project,f));
      f.style.paintClass=plane;
      f.styleRanges=clone(f.styleRanges||appearance.styleRanges);
      const maxZoom = f.display?.maxZoom ?? appearance.maxZoom;
      f.display = { ...f.display, minZoom: f.display?.minZoom ?? appearance.minZoom };
      if (maxZoom == null) delete f.display.maxZoom;
      else f.display.maxZoom = maxZoom;
      f.category=fallback;converted.push(f.id);
    }
    project.extensions.customLayers=projectLayerDefinitions(project).filter(c=>c.id!==id);
    delete project.styles[id];delete project.defaults?.[id];delete project.extensions.stylePolicies?.[id];
    const display=project.extensions.display||{};
    for(const key of ['styleRanges','minZoom','maxZoom'])if(display[key])delete display[key][id];
    for(const key of ['favorites','layerOrder'])if(Array.isArray(display[key]))display[key]=display[key].filter(v=>v!==id);
    const layers=project.extensions.layers||{};
    for(const key of ['hidden','locked'])if(Array.isArray(layers[key]))layers[key]=layers[key].filter(v=>v!==id);
    if(layers.viewOnly===id)layers.viewOnly=null;
    return{category:fallback,converted};
  });
}
