import { BASE_CATEGORIES, LABEL_TYPES } from './catalog.js';
import { OSM_CARTO_STYLE, STYLE_PRESETS } from './style-resource.js';

const placeIds = new Set(BASE_CATEGORIES.filter((c) => c.group === '标记' && c.type === 'text').map((c) => c.id));
const placeAdditions = {
  label_admin1: ['label_country', 2, 9, 100],
  label_admin3: ['label_state', 4, 11, 96],
  label_admin5: ['label_city', 7, 13, 88],
  label_admin7: ['label_town', 10, 16, 80],
};

export function migratePlaceCatalog(project) {
  project.extensions ??= {};
  project.styles ??= {};
  const display = (project.extensions.display ??= {});
  for (const [id, [source, min, max, priority]] of Object.entries(placeAdditions)) {
    if (project.styles[id]) continue;
    project.styles[id] = structuredClone(
      project.styles[source] || OSM_CARTO_STYLE.styles[id] || OSM_CARTO_STYLE.styles[source],
    );
    (project.styles[id].label ??= {}).priority = priority;
    (display.minZoom ??= {})[id] = min;
    (display.maxZoom ??= {})[id] = max;
    const ranges = structuredClone(display.styleRanges?.[source] || []);
    if (ranges.length) ranges[0].minZoom = min;
    (display.styleRanges ??= {})[id] = ranges;
    (project.extensions.stylePolicies ??= {})[id] = {
      ...structuredClone(project.extensions.stylePolicies?.[source] || OSM_CARTO_STYLE.policies[source]),
      allowVisibility: true,
    };
  }
  if (project.extensions.placeCatalogVersion !== 1) {
    const all = LABEL_TYPES.map((type) => 'label_' + type.id),
      levels = new Map(LABEL_TYPES.map((type) => ['label_' + type.id, type.adminLevel])),
      order = [...new Set([...(project.extensions.layerOrder?.['标记'] || all), ...all])];
    order.sort((a, b) => (levels.get(a) ?? 99) - (levels.get(b) ?? 99));
    (project.extensions.layerOrder ??= {})['标记'] = order;
    project.extensions.placeCatalogVersion = 1;
  }
}

export function migrateObjectStylePolicies(project) {
  project.extensions ??= {};
  const policies = (project.extensions.stylePolicies ??= {}),
    background = project.extensions.styleTheme?.background,
    defaults =
      Object.values(STYLE_PRESETS).find((preset) => background && preset.theme?.background === background)?.policies ||
      OSM_CARTO_STYLE.policies;
  const legacyLineLayers = new Set();
  for (const id of Object.keys(project.styles || {})) {
    const policy = (policies[id] ??= {});
    if (policy.allowStyle === true) legacyLineLayers.add(id);
    if (policy.allowVisibility === undefined)
      policy.allowVisibility = policy.allowStyle === true || defaults[id]?.allowVisibility === true;
    else if (typeof policy.allowVisibility !== 'boolean') throw Error('对象显示级别权限无效：' + id);
    if (typeof policy.allowLabelPriority !== 'boolean') {
      if (defaults[id]?.allowLabelPriority === true) policy.allowLabelPriority = true;
      else delete policy.allowLabelPriority;
    }
    delete policy.allowStyle;
    delete policy.allowLabelColor;
  }
  if (!legacyLineLayers.size) return;
  for (const feature of project.features || []) {
    if (feature.geometry !== 'line' || !legacyLineLayers.has(feature.category) ||
        feature.category === 'svg_path' || feature.category.startsWith('custom_')) continue;
    const layer = project.styles[feature.category];
    const overrides = ['pattern'].filter((key) =>
      feature.style?.[key] !== undefined && feature.style[key] !== layer[key],
    );
    if (overrides.length && !feature.extensions?.lineSectionStyle)
      (feature.extensions ??= {}).lineSectionStyle = overrides;
  }
}

// Older place styles authored both a point colour and a text colour. Preserve
// their actual text appearance while moving to the single text colour field.
export function migratePlaceTextColors(project) {
  project.extensions ??= {};
  const display = project.extensions.display ??= {};
  if (display.pointTextStyleVersion === 1) return;
  const normalize = (style) => {
    if (!style?.label || style.label.color === undefined) return;
    if (style.label.color != null) style.color = style.label.color;
    delete style.label.color;
  };
  for (const id of placeIds) {
    for (const key of ['minZoom', 'maxZoom']) {
      const label = project.styles?.[id]?.label;
      if (label?.[key] !== undefined) {
        const display = ((project.extensions ??= {}).display ??= {});
        (display[key] ??= {})[id] = label[key];
        delete label[key];
      }
      for (const range of project.extensions?.display?.styleRanges?.[id] || [])
        if (range.style?.label) delete range.style.label[key];
    }
    normalize(project.styles?.[id]);
    for (const range of project.extensions?.display?.styleRanges?.[id] || []) normalize(range.style);
  }
  for (const feature of project.features || []) {
    if (!placeIds.has(feature.category)) continue;
    for (const key of ['minZoom', 'maxZoom']) {
      const old = feature.label?.[key] ?? feature.style?.label?.[key];
      if (old !== undefined) (feature.display ??= {})[key] ??= old;
      if (feature.label) delete feature.label[key];
      if (feature.style?.label) delete feature.style.label[key];
    }
    normalize(feature.style);
    // Inline label edits used to take precedence over the object's label
    // style; retain that precedence while moving its color to one field.
    if (feature.label?.color !== undefined) {
      if (feature.label.color != null) (feature.style ??= {}).color = feature.label.color;
      delete feature.label.color;
    }
    for (const range of feature.styleRanges || []) {
      normalize(range.style);
      if (range.style?.label) {
        delete range.style.label.minZoom;
        delete range.style.label.maxZoom;
      }
    }
  }
  display.pointTextStyleVersion = 1;
}
