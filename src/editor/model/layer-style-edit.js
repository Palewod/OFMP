import { projectZoomRuleStarts, removeInvisibleZoomRules } from './style-range-authoring.js';

export function categoryStyleLayers(layers, active) {
  if (active.group !== '水系') return layers.filter(layer => layer.group === active.group);
  if (active.id === 'island') return [active];
  return layers.filter(layer => layer.group === active.group && layer.id !== 'island' && layer.geometry === active.geometry);
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
export function equalStyleValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equalStyleValue(v, b[i]));
  return !!(record(a) && record(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && equalStyleValue(a[key], b[key])));
}

export function sharedStyleValues(values) {
  const first = values[0] || {};
  return Object.fromEntries(Object.entries(first).flatMap(([key, value]) => {
    const entries = values.map(item => item?.[key]);
    if (entries.every(item => equalStyleValue(value, item))) return [[key, value]];
    if (entries.every(record)) {
      const shared = sharedStyleValues(entries);
      if (Object.keys(shared).length) return [[key, shared]];
    }
    return [];
  }));
}

export function applySharedStyleChanges(target, before, after) {
  const result = { ...target };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (equalStyleValue(before[key], after[key])) continue;
    if (!Object.hasOwn(after, key)) {
      if (record(before[key]) && record(target?.[key])) {
        const next = applySharedStyleChanges(target[key], before[key], {});
        if (Object.keys(next).length) { result[key] = next; continue; }
      }
      delete result[key];
    } else if (record(after[key])) {
      result[key] = applySharedStyleChanges(target?.[key], record(before[key]) ? before[key] : {}, after[key]);
    } else result[key] = after[key];
  }
  return result;
}

// Colour is authored at several levels in a cartographic style. A basic colour
// edit deliberately recolours those levels together; later advanced edits may
// still assign a different colour to an individual zoom or structure.
export function recolorLayer(style, ranges, key, color) {
  function change(value, root = false) {
    if (!value || typeof value !== 'object') return;
    if (
      key === 'color' &&
      value.fillPattern &&
      typeof value.color === 'string' &&
      value.fillPattern.background?.toLowerCase() === value.color.toLowerCase()
    )
      value.fillPattern = { ...value.fillPattern, background: color };
    if (key === 'color' && typeof value.iconSvg === 'string' && /^#[0-9a-f]{6}$/i.test(value.color || '')) {
      const old = value.color.toLowerCase();
      value.iconSvg = value.iconSvg
        .replace(/(\b(?:fill|stroke|color)\s*=\s*["'])(#[0-9a-f]{6})(["'])/gi, (match, before, paint, after) =>
          paint.toLowerCase() === old ? before + 'currentColor' + after : match,
        )
        .replace(/(\b(?:fill|stroke|color)\s*:\s*)(#[0-9a-f]{6})(?=[;\s"'])/gi, (match, before, paint) =>
          paint.toLowerCase() === old ? before + 'currentColor' : match,
        );
    }
    if (root || Object.hasOwn(value, key)) value[key] = color;
    for (const [child, item] of Object.entries(value)) {
      if (['structureStyles', 'ground', 'bridge', 'tunnel', 'style'].includes(child)) change(item, child === 'style');
    }
  }
  change(style, true);
  for (const range of ranges) change(range.style);
}

export function applyCategoryStyleEdit(project, edits) {
  const ids = new Set(edits.map(([id]) => id));
  initializeObjectPaint(project, project.features.filter(feature => ids.has(feature.category)));
  for (const [id, values] of edits) applyLayerStyleEdit(project, id, values, { categoryBatch: true });
}

export function applyLayerStyleEdit(project, id, values, { categoryBatch = false } = {}) {
  if (!categoryBatch) initializeObjectPaint(
    project,
    project.features.filter((feature) => feature.category === id),
  );
  project.extensions ??= {};
  project.extensions.display ??= {};
  project.styles ??= {};
  const before = project.styles[id] || {};
  const next = structuredClone(values.style);
  if (values.preserveRangeOverrides) next.rangeInheritance = 'defaults';
  const ranges = structuredClone(values.styleRanges || []);
  for (const [key, value] of Object.entries(next.roadRef || {}))
    if (!values.preserveRangeOverrides && JSON.stringify(value) !== JSON.stringify(before.roadRef?.[key]))
      for (const range of ranges)
        if (range.style?.roadRef && Object.hasOwn(range.style.roadRef, key))
          range.style.roadRef[key] = structuredClone(value);
  if (next.color && next.color !== before.color && before.color) {
    // The form already contains the new colour. Match SVG primary paint
    // against the previous colour before replacing it with currentColor.
    next.color = before.color;
    recolorLayer(next, [], 'color', values.style.color);
  }
  for (const key of ['iconStrokeWidthPx', 'iconStrokeColor'])
    if (!values.preserveRangeOverrides && next[key] !== before[key])
      for (const range of ranges) {
        range.style ??= {};
        if (next[key] === undefined) delete range.style[key];
        else range.style[key] = next[key];
      }
  for (const key of ['color', 'edgeColor'])
    if (values.style[key] && values.style[key] !== before[key]) recolorLayer(next, values.preserveRangeOverrides ? [] : ranges, key, values.style[key]);
  for (const [flag, key] of Object.entries({
    removeFillPattern: 'fillPattern',
    removeStructureStyles: 'structureStyles',
    removeDashArray: 'dashArray',
    removeLinePattern: 'linePattern',
  }))
    if (values[flag]) delete next[key];
  project.styles[id] = next;
  if (values.canvasColor)
    project.extensions.styleTheme = { ...project.extensions.styleTheme, background: values.canvasColor };
  const display = project.extensions.display;
  display.styleRanges = { ...display.styleRanges, [id]: ranges };
  Object.defineProperty(display, '__ofmpBaselineRanges', {
    value: null,
    enumerable: false,
    configurable: true,
  });
  display.minZoom = { ...display.minZoom, [id]: values.minZoom };
  if (!categoryBatch)
    removeInvisibleZoomRules(project.styles, { ...display, styleRanges: { [id]: ranges } },
      projectZoomRuleStarts(project, new Set([id])));
  display.maxZoom = { ...display.maxZoom };
  if (values.maxZoom == null) delete display.maxZoom[id];
  else display.maxZoom[id] = values.maxZoom;
  project.extensions.stylePolicies = { ...project.extensions.stylePolicies, [id]: values.policies };
  display.styleRevision = (display.styleRevision || 0) + 1;
  display.styleRevisionByLayer = {
    ...(display.styleRevisionByLayer || {}),
    [id]: (display.styleRevisionByLayer?.[id] || 0) + 1,
  };
  // Keep text overrides separate from the layer-wide revision.  A paint-only
  // edit must never make the base label replace the active zoom-range label.
  // This small project bookkeeping field is outside the .style format and is
  // retained through normal project save/load.
  const baselineLabel = project.extensions.display.__ofmpBaselineStyles?.[id]?.label;
  const prior = new Set(display.styleLabelOverridesByLayer?.[id] || []);
  const labelKeys = new Set([...Object.keys(before.label || {}), ...Object.keys(next.label || {})]);
  for (const key of labelKeys) {
    const value = next.label?.[key];
    const baseline = baselineLabel?.[key];
    if(!baselineLabel && JSON.stringify(value)===JSON.stringify(before.label?.[key]))continue;
    if (
      Object.prototype.hasOwnProperty.call(next.label || {}, key) &&
      (!baselineLabel || !Object.prototype.hasOwnProperty.call(baselineLabel, key) || JSON.stringify(value) !== JSON.stringify(baseline))
    )
      prior.add(key);
    else prior.delete(key);
  }
  const labelOverrides = { ...(display.styleLabelOverridesByLayer || {}) };
  if (prior.size) labelOverrides[id] = [...prior];
  else delete labelOverrides[id];
  if (Object.keys(labelOverrides).length) display.styleLabelOverridesByLayer = labelOverrides;
  else delete display.styleLabelOverridesByLayer;
  for (const color of values.recentColors || []) rememberColor(project, color);
}

// Custom features own their paint and zoom ranges. Reuse the same editor
// payload as layer styles, but keep the change on the selected object so a
// custom object never mutates the category preset or its permission policy.
export function applyObjectStyleEdit(feature, values, project = null) {
  if (!feature || !values?.style || typeof values.style !== 'object') return false;
  const respectPolicy = project && !isCustomObjectCategory(feature.category);
  const filter = (next, previous = {}, label = false, structure = null) => {
    const result = structuredClone(next || {});
    for (const key of new Set([...Object.keys(result), ...Object.keys(previous)])) {
      if (key === 'label') {
        result.label = filter(result.label, previous.label || {}, true, structure);
        continue;
      }
      if (key === 'structureStyles') {
        result.structureStyles = Object.fromEntries(
          [
            ...new Set([...Object.keys(result.structureStyles || {}), ...Object.keys(previous.structureStyles || {})]),
          ].map((kind) => [
            kind,
            filter(result.structureStyles?.[kind], previous.structureStyles?.[kind] || {}, false, kind),
          ]),
        );
        continue;
      }
      if (!objectPropertyAllowed(project, feature, key, { label, structure })) {
        if (Object.hasOwn(previous, key)) result[key] = structuredClone(previous[key]);
        else delete result[key];
      }
    }
    return result;
  };
  feature.style = respectPolicy ? filter(values.style, feature.style || {}) : structuredClone(values.style);
  // The applied appearance owns these paint values. Old inline label edits
  // must not silently override the style dialog; unrelated placement stays.
  for (const key of Object.keys(feature.style.label || {}))
    if (!respectPolicy || objectPropertyAllowed(project, feature, key, { label: true })) delete feature.label?.[key];
  feature.styleRanges = respectPolicy
    ? (values.styleRanges || []).map((range, index) => ({
        ...structuredClone(range),
        style: filter(range.style, feature.styleRanges?.[index]?.style || {}),
      }))
    : structuredClone(values.styleRanges || []);
  feature.display ??= {};
  if (!values.preserveDisplay && (!respectPolicy || objectVisibilityAllowed(project, feature))) {
    if (values.minZoom == null || values.minZoom === '') delete feature.display.minZoom;
    else feature.display.minZoom = Number(values.minZoom);
    if (values.maxZoom == null || values.maxZoom === '') delete feature.display.maxZoom;
    else feature.display.maxZoom = Number(values.maxZoom);
  }
  if (project) for (const color of values.recentColors || []) rememberColor(project, color);
  return true;
}
import { category } from './model.js';
import { isCustomObjectCategory } from './project-catalog.js';
import { rememberColor } from './color-memory.js';
import {
  resolvedStyle,
  resolvedTextStyle,
  initializeObjectPaint,
  objectPropertyAllowed,
  objectVisibilityAllowed,
} from './style-resolver.js';
import { baseMinimumZoom } from '../state/settings.js';
import { objectType } from './catalog.js';
import {paintClass}from '../geometry/paint-order.js';
import { mapSymbolAppearance } from '../render/map-symbols.js';

// A detached appearance snapshot, never a reference to a category's paint.
// Custom objects can use it as a starting point and remain independently editable.
export function objectAppearanceFromCategory(project, id) {
  const c = category(id, project);
  if (!c || isCustomObjectCategory(id)) throw Error('请选择已有图层的外观');
  const source = { category: id, geometry: c.geometry, style: {} };
  const style = structuredClone(resolvedStyle(project, source));
  style.paintClass=paintClass(source,project);
  for (const key of Object.keys(c)) delete style[key];
  if (objectType(c) === 'point' && !style.iconSvg) {
    const icon = mapSymbolAppearance(id, style.color);
    if (icon) {
      style.iconSvg = icon.iconSvg;
      style.iconSizePx ??= icon.iconSizePx;
    }
  }
  const styleRanges = structuredClone(project.extensions?.display?.styleRanges?.[id] || []);
  // Keep all authored zoom colors, but make the primary paint in each SVG
  // follow that appearance's color. Multicolored details stay unchanged.
  function followColor(paint, fallback) {
    if (!paint?.iconSvg || !(paint.color || fallback)) return;
    const color = (paint.color || fallback).toLowerCase();
    paint.iconSvg = paint.iconSvg
      .replace(/(\b(?:fill|stroke|color)\s*=\s*["'])(#[0-9a-f]{6})(["'])/gi, (match, before, value, after) =>
        value.toLowerCase() === color ? before + 'currentColor' + after : match,
      )
      .replace(/(\b(?:fill|stroke|color)\s*:\s*)(#[0-9a-f]{6})(?=[;\s"'])/gi, (match, before, value) =>
        value.toLowerCase() === color ? before + 'currentColor' : match,
      );
  }
  if (objectType(c) === 'point') {
    followColor(style);
    for (const range of styleRanges) followColor(range.style, style.color);
  }
  style.label = structuredClone(resolvedTextStyle(project, source));
  return {
    style,
    styleRanges,
    minZoom: project.extensions?.display?.minZoom?.[id] ?? baseMinimumZoom(c, project),
    maxZoom: project.extensions?.display?.maxZoom?.[id],
  };
}
