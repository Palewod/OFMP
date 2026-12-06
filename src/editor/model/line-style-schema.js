import { isRoad, isRail, BASE_CATEGORIES } from './catalog.js';
import { widthRuleFloor } from '../render/road-width-presets.js';
import { CATEGORY_DEFAULT_WIDTHS } from './category-defaults.js';
import { normalizeStyleZoomRanges } from './style-range-authoring.js';

const aliases = {
  motorway_link: 'motorway',
  trunk_link: 'trunk',
  primary_link: 'primary',
  secondary: 'primary',
  secondary_link: 'primary',
  tertiary_link: 'tertiary',
  street: 'residential',
  track: 'residential',
  footway: 'residential',
  bridleway: 'residential',
  steps: 'residential',
  path: 'residential',
  cycleway: 'residential',
  living_street: 'living',
  road: 'living',
  bus_guideway: 'bus',
};
export const categoryWidthRule = (id) => aliases[id] || id;
const lines = new Set(BASE_CATEGORIES.filter((c) => c.geometry === 'line').map((c) => c.id));
const transportLines = new Set(BASE_CATEGORIES.filter(c => c.geometry === 'line' && c.group === '交通路线').map(c => c.id));
const clone = (value) => structuredClone(value);

// Only legacy imports consult category semantics. Rendering consumes the
// resulting explicit units, width rule, line pattern and casing properties.
export function normalizeLineStyle(style, ranges = [], id = 'custom_line', { partial = false } = {}) {
  if (!style || typeof style !== 'object') return;
  for (const record of [style, ...ranges.map((range) => range?.style)]) {
    if (record?.roadWidthPreset === 'secondary') record.roadWidthPreset = 'primary';
    for (const branch of Object.values(record?.structureStyles || {}))
      if (branch?.roadWidthPreset === 'secondary') branch.roadWidthPreset = 'primary';
  }
  const road = isRoad(id),
    rail = isRail(id),
    family =
      style.lineFamily ||
      (road ? 'road' : rail ? 'rail' : BASE_CATEGORIES.find((c) => c.id === id)?.group === '水系' ? 'water' : 'plain');
  const needsPaint = (value) =>
    value &&
    ([
      'renderMode',
      'dashLength',
      'dashGap',
      'casingDashLength',
      'casingDashGap',
      'secondaryDashLength',
      'secondaryDashGap',
    ].some((k) => Object.hasOwn(value, k)) ||
      (family === 'rail' && value.secondaryColor && value.secondaryPattern === 'dashed') ||
      Object.values(value.structureStyles || {}).some(needsPaint));
  if ((partial || style.widthUnits) && !needsPaint(style) && !ranges.some((r) => needsPaint(r.style))) return style;
  const legacy = !style.widthUnits;
  if (!partial) {
    style.lineFamily ??= family;
    style.widthUnits ??= Number(style.widthPx) > 0 || (!road && (rail || style.renderMode === 'line')) ? 'px' : 'm';
    if (style.widthUnits === 'm')
      style.roadWidthPreset ??= road ? categoryWidthRule(id) : family === 'water' ? 'water' : 'metric';
    if (style.roadWidthPreset === 'cartographic') style.roadWidthPreset = road ? categoryWidthRule(id) : 'residential';
    if (style.roadWidthPreset === 'fixed') {
      style.widthUnits = 'px';
      style.widthPx ||= 3;
      delete style.roadWidthPreset;
    }
    if (style.widthUnits === 'px') style.widthPx ??= rail ? Number(style.widthM) || 3 : 1;
    if (style.widthUnits === 'm') style.widthM ??= Number(CATEGORY_DEFAULT_WIDTHS[id]?.widthM) || 1;
  }
  const original = clone(style);
  const parts = [style, ...ranges.map((r) => r.style).filter(Boolean)];
  const defaultPattern = [
    'boundary',
    'path',
    'footway',
    'bridleway',
    'track',
    'cycleway',
    'steps',
    'ferry',
    'construction',
    'rail_construction',
    'rail_disused',
  ].includes(id)
    ? 'dashed'
    : 'solid';
  for (const [i, part] of parts.entries()) {
    const inherited = { ...original, ...part };
    normalizePaint(part, inherited, { root: i === 0 && !partial, family, defaultPattern });
    if (
      legacy &&
      road &&
      style.roadWidthPreset &&
      !['fine', 'bold', 'compact', 'overview'].includes(style.roadWidthPreset)
    ) {
      // Stock range floors become one selectable rule. Nonstock authored
      // floors remain explicit overrides rather than disappearing.
      const expected = widthRuleFloor(style.roadWidthPreset, i ? (ranges[i - 1]?.minZoom ?? 0) : 24);
      const own = Number(part.screenFloorPx);
      const stockBase = i === 0 && ((id === 'service' && own === 2) || (id === 'pedestrian' && own === 3));
      const stockLink = i > 0 && id.endsWith('_link') && ranges[i - 1]?.minZoom === 12 && own === 3.5;
      if (stockBase || stockLink || !Number.isFinite(own) || Math.abs(own - expected) < 1e-8) delete part.screenFloorPx;
    }
    for (const branch of Object.values(part.structureStyles || {}))
      normalizePaint(branch, { ...inherited, ...branch }, { root: false, family, defaultPattern });
  }
  return style;
}
function normalizePaint(own, inherited, { root, family, defaultPattern }) {
  const changesPattern =
    root ||
    ['pattern', 'secondaryPattern', 'secondaryDashArray', 'secondaryWidthRatio', 'secondaryColor'].some((k) =>
      Object.hasOwn(own, k),
    );
  if (
    family === 'rail' &&
    changesPattern &&
    inherited.secondaryColor &&
    inherited.secondaryPattern === 'dashed' &&
    !inherited.linePattern?.svg &&
    !Object.hasOwn(own, 'pattern')
  ) {
    own.pattern = 'sleepers';
    own.sleeperColor = inherited.secondaryColor;
    own.innerWidthRatio = inherited.secondaryWidthRatio ?? 0.42;
    own.dashArray = clone(
      inherited.secondaryDashArray || [inherited.secondaryDashLength || 3, inherited.secondaryDashGap || 3],
    );
    own.secondaryPattern = 'none';
    delete own.secondaryColor;
    delete own.secondaryDashArray;
    delete own.secondaryWidthRatio;
  } else if (own.secondaryPattern === 'none' && own.pattern === undefined) own.pattern = 'solid';
  if (root) own.pattern ??= defaultPattern;
  if (root)
    own.casingPattern ??=
      own.renderMode === 'band' ||
      (family === 'road' && own.renderMode !== 'line') ||
      own.casingWidthPx > 0 ||
      own.edgeWidthPx > 0
        ? 'solid'
        : 'none';
  if (root && own.casingPattern !== 'none' && own.edgeWidthPx === undefined && own.casingWidthPx === undefined)
    own.edgeWidthPx = 0.5;
  for (const prefix of ['', 'casing', 'secondary']) {
    const array = prefix ? prefix + 'DashArray' : 'dashArray',
      length = prefix ? prefix + 'DashLength' : 'dashLength',
      gap = prefix ? prefix + 'DashGap' : 'dashGap';
    if (!own[array] && (own[length] !== undefined || own[gap] !== undefined))
      own[array] = [Number(own[length] ?? 3), Number(own[gap] ?? 3)];
    delete own[length];
    delete own[gap];
  }
  if (root) own.dashUnits ??= family === 'rail' ? 'px' : 'px';
  if (['dashed', 'dotted', 'sleepers'].includes(own.pattern) && !own.dashArray)
    own.dashArray = own.pattern === 'dotted' ? [1, 3] : [4, 2];
  const casing = own.casingPattern ?? inherited.casingPattern;
  if (casing === 'none')
    for (const key of [
      'casingWidthPx',
      'edgeWidthPx',
      'edgeColor',
      'casingDashArray',
      'backgroundColor',
      'backgroundWidthPx',
    ])
      delete own[key];
  if (['dashed', 'dotted'].includes(casing) && !own.casingDashArray && root)
    own.casingDashArray = casing === 'dotted' ? [1, 3] : [4, 2];
  delete own.renderMode;
}

function removeDisabledSecondaryRanges(style, ranges) {
  if (style?.secondaryPattern !== 'none' || !ranges.length) return;
  const hasSecondary = record => record?.secondaryPattern != null && record.secondaryPattern !== 'none';
  if ([style, ...ranges.map(range => range?.style)].some(record =>
    hasSecondary(record) || Object.values(record?.structureStyles || {}).some(hasSecondary))) return;
  let changed = false;
  const clear = paint => {
    for (const key of ['secondaryColor', 'secondaryWidthRatio', 'secondaryDashArray']) {
      if (!paint || !Object.hasOwn(paint, key)) continue;
      delete paint[key];
      changed = true;
    }
  };
  for (const { style: rule } of ranges) {
    clear(rule);
    for (const [kind, paint] of Object.entries(rule?.structureStyles || {})) {
      clear(paint);
      if (!Object.keys(paint).length) delete rule.structureStyles[kind];
    }
    if (rule?.structureStyles && !Object.keys(rule.structureStyles).length) delete rule.structureStyles;
  }
  if (changed) normalizeStyleZoomRanges(ranges);
}

export function normalizeProjectLineStyles(project) {
  for (const [id, style] of Object.entries(project.styles || {}))
    if (lines.has(id) || project.extensions?.customLayers?.some?.((c) => c.id === id && c.geometry === 'line')) {
      const ranges = project.extensions?.display?.styleRanges?.[id] || [];
      normalizeLineStyle(style, ranges, id);
      if (transportLines.has(id)) removeDisabledSecondaryRanges(style, ranges);
    }
  for (const f of project.features || [])
    if (f.geometry === 'line' && f.style) {
      const custom = String(f.category).startsWith('custom_') || f.style.widthUnits;
      normalizeLineStyle(f.style, f.styleRanges || [], f.category, { partial: !custom });
    }
  return project;
}
