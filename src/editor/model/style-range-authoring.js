import { editStyleProperty } from './style-authoring.js';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const widths = new Set([
  'widthPx',
  'widthM',
  'screenFloorPx',
  'casingWidthPx',
  'backgroundWidthPx',
  'secondaryWidthRatio',
]);

export function removePolygonLineWidths(style, ranges) {
  // Polygon outlines have their own width. Old presets stored a line width
  // alongside it, which produced an editable-looking but inert range field.
  const clear = (paint) => {
    if (!object(paint)) return;
    for (const key of ['width', 'widthM', 'widthPx']) delete paint[key];
  };
  clear(style);
  if (Array.isArray(ranges)) {
    for (const range of ranges) clear(range?.style);
    normalizeStyleZoomRanges(ranges);
  }
}

// Repair the short-lived preset revision that assigned plazas a fixed border
// incompatible with the pedestrian layer. Match the old stock appearance and
// keep separately authored width rules.
export function repairStockPlazaOutline(style, ranges, stock) {
  if (!style || !stock || style.color !== stock.styles.plaza.color ||
      ![1, 0.5].includes(style.areaStrokeWidthPx) ||
      ![stock.styles.plaza.edgeColor, '#808080'].includes(style.edgeColor) ||
      !Array.isArray(ranges) ||
      ranges.some(range => range?.style?.areaStrokeWidthPx !== undefined)) return ranges;
  const savedLabel = { ...style.label }, stockLabel = { ...stock.styles.plaza.label };
  if (savedLabel.minZoom !== stockLabel.minZoom || savedLabel.sizePx !== stockLabel.sizePx ||
      savedLabel.wrapWidthPx !== stockLabel.wrapWidthPx || savedLabel.areaMinPx !== stockLabel.areaMinPx) return ranges;
  style.edgeColor = stock.styles.plaza.edgeColor;
  style.areaStrokeWidthPx = stock.styles.plaza.areaStrokeWidthPx;
  return [...ranges, ...(stock.display.styleRanges.plaza || []).filter(range =>
    range.style.areaStrokeWidthPx !== undefined,
  ).map(range => structuredClone(range))];
}

export function removeRetiredAppearance(style, geometry) {
  if (!style || typeof style !== 'object') return;
  delete style.extraStrokes;
  delete style.icon;
  if (style.label && typeof style.label === 'object') {
    for (const key of ['textDy', 'offsetX', 'offsetY']) delete style.label[key];
    if (geometry === 'line') delete style.label.dy;
    if (geometry === 'polygon') delete style.label.position;
    if (!Object.keys(style.label).length) delete style.label;
  }
  if (typeof style.fillPattern === 'string') style.fillPattern = { type: 'svg', svg: style.fillPattern };
  if (object(style.fillPattern)) {
    const pattern = style.fillPattern;
    if (!pattern.svg && typeof pattern.markup === 'string') pattern.svg = pattern.markup;
    if (pattern.svg && !pattern.type) pattern.type = 'svg';
    delete pattern.markup;
    delete pattern.units;
  }
  for (const part of Object.values(style.structureStyles || {})) removeRetiredAppearance(part, geometry);
}

export function normalizeStyleZoomRanges(table) {
  const lists = Array.isArray(table) ? [table] : Object.values(table || {});
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const range of list) {
      if (!range || typeof range !== 'object') continue;
      removeRetiredAppearance(range.style);
      if (range.minZoom !== null && range.minZoom !== '' && range.minZoom !== undefined && Number.isFinite(Number(range.minZoom)))
        range.minZoom = Math.max(0, Math.min(24, Math.round(Number(range.minZoom))));
      if (range.maxZoom !== null && range.maxZoom !== '' && range.maxZoom !== undefined && Number.isFinite(Number(range.maxZoom)))
        // Legacy n.999999 upper bounds denote the inclusive integer n.
        range.maxZoom = Math.max(0, Math.min(24, Math.floor(Number(range.maxZoom))));
    }
    // Empty rules have no effect. Remove them before coalescing so imported
    // ranges cannot leave blank cards in the editor.
    for (let i = list.length - 1; i >= 0; i--)
      if (!list[i]?.style || !Object.keys(list[i].style).length) list.splice(i, 1);

    // Category edits remain separate so an appended rule stays editable in
    // each layer even when it has the same interval as the previous entry.
    // Other consecutive rules with the same interval are a single rule with nested
    // appearance scopes. In particular, bridge and tunnel overrides can be
    // authored on the same zoom row. Keep original order and deep-merge so
    // the last declaration still wins for duplicate leaves.
    const merge = (a, b) => {
      const out = { ...(a || {}) };
      for (const [key, value] of Object.entries(b || {}))
        out[key] = object(value) ? merge(object(out[key]) ? out[key] : {}, value) : value;
      return out;
    };
    for (let i = 1; i < list.length;) {
      const previous = list[i - 1], current = list[i];
      if (!previous.categoryRule && !current.categoryRule &&
          previous.minZoom === current.minZoom && previous.maxZoom === current.maxZoom) {
        previous.style = merge(previous.style, current.style);
        list.splice(i, 1);
      } else i++;
    }

    // Identical adjacent rules need only one inclusive interval. Restrict
    // this to adjacent declarations to preserve precedence against overlaps.
    for (let i = 1; i < list.length;) {
      const previous = list[i - 1], current = list[i];
      if (!previous.categoryRule && !current.categoryRule &&
          previous.maxZoom + 1 === current.minZoom && equal(previous.style, current.style)) {
        previous.maxZoom = current.maxZoom;
        list.splice(i, 1);
      } else i++;
    }
  }
  return table;
}

export function removeInvisibleZoomRules(styles, display, geometryStarts = display?.minZoom) {
  if (display?.lodEnabled === false) return;
  for (const [id, ranges] of Object.entries(display?.styleRanges || {})) {
    if (!Array.isArray(ranges) || !Number.isFinite(geometryStarts?.[id])) continue;
    const geometryStart = geometryStarts[id], style = styles[id] || {};
    // Text and road references can appear while geometry is hidden. Keep any
    // rule that can reach their independent visibility ranges.
    const earliest = (key, fallback) => Math.min(
      style[key]?.minZoom ?? fallback,
      ...ranges.map(range => range?.style?.[key]?.minZoom ?? Infinity),
    );
    const textStart = earliest('label', 2), refStart = earliest('roadRef', 13);
    for (let index = ranges.length - 1; index >= 0; index--) {
      const rule = ranges[index];
      if (rule?.maxZoom == null || !rule.style || rule.categoryRule) continue;
      const end = Math.floor(rule.maxZoom) + 1;
      if (end <= geometryStart && end <= (rule.style.label ? textStart : Infinity) &&
          end <= (rule.style.roadRef ? refStart : Infinity)) ranges.splice(index, 1);
    }
  }
}

export function projectZoomRuleStarts(project, ids = null) {
  const starts = { ...project.extensions?.display?.minZoom };
  for (const list of [project.features, Object.values(project.extensions?.planetAtlas?.features || {})])
    for (const feature of list || []) {
      const id = feature.category;
      if ((ids && !ids.has(id)) || !Number.isFinite(starts[id])) continue;
      if (feature.extensions?.svgSource || feature.display?.minZoom < starts[id] ||
          feature.label?.minZoom != null || feature.style?.label?.minZoom != null || feature.style?.roadRef?.minZoom != null ||
          feature.styleRanges?.some(range => range.style?.label?.minZoom != null || range.style?.roadRef?.minZoom != null))
        starts[id] = -Infinity;
    }
  return starts;
}

export function migrateLegacyLayerPlane(style, ranges = []) {
  const branches = style.structureStyles || {};
  const elevatedOverlay = ['ground', 'bridge', 'tunnel'].every(
    (kind) => branches[kind]?.occlusionStructure === 'bridge',
  );
  if (elevatedOverlay) style.paintClass ??= 'administrative';
  for (const own of [style, ...ranges.map((r) => r.style).filter(Boolean)]) {
    for (const [kind, part] of Object.entries(own.structureStyles || {})) {
      if (elevatedOverlay || part.occlusionStructure === kind) delete part.occlusionStructure;
      if (!Object.keys(part).length) delete own.structureStyles[kind];
    }
    if (own.structureStyles && !Object.keys(own.structureStyles).length) delete own.structureStyles;
  }
  return style;
}

// Width stops also drive interpolation. Keep those stops until their dedicated
// editor is redesigned; compact only appearance whose inheritance is exact.
function compact(part, inherited, keepWidths = false, earlier = []) {
  for (const key of Object.keys(part)) {
    if (key === 'structureStyles' || (keepWidths && widths.has(key))) continue;
    if (['label', 'areaIcon', 'roadRef'].includes(key) && object(part[key]) && object(inherited?.[key])) {
      compact(part[key], inherited[key], keepWidths, earlier.map(previous => previous?.[key]));
      if (!Object.keys(part[key]).length) delete part[key];
    } else if (equal(part[key], inherited?.[key]) &&
      !earlier.some(previous => previous?.[key] !== undefined && !equal(previous[key], part[key]))) delete part[key];
  }
  return part;
}

export function compactRangeAppearance(style, ranges) {
  for (let index = 0; index < ranges.length; index++) {
    const range = ranges[index];
    if (range.categoryRule) continue;
    const own = (range.style ??= {});
    const earlier = ranges.slice(0, index).filter(previous =>
      (previous.minZoom ?? -Infinity) < Math.floor(range.maxZoom ?? Infinity) + 1 &&
      (range.minZoom ?? -Infinity) < Math.floor(previous.maxZoom ?? Infinity) + 1);
    compact(own, style, true, earlier.map(previous => previous.style));
    const inherited = { ...style, ...own };
    delete inherited.structureStyles;
    for (const [kind, branch] of Object.entries(own.structureStyles || {})) {
      compact(branch, inherited, true, earlier.flatMap(previous =>
        [previous.style, previous.style?.structureStyles?.[kind]]));
      if (!Object.keys(branch).length) delete own.structureStyles[kind];
    }
    if (own.structureStyles && !Object.keys(own.structureStyles).length) delete own.structureStyles;
  }
  return { style, ranges };
}

// Legacy global bridge/tunnel paint is expanded into the same zoom stops,
// preserving precedence. Afterwards an absent branch genuinely inherits the
// current stop's default rather than an invisible global structure override.
export function editableStyleRanges(style, ranges) {
  normalizeStyleZoomRanges(ranges);
  migrateLegacyLayerPlane(style, ranges);
  if (Object.keys(style.structureStyles || {}).length) {
    if (!ranges.length) ranges.push({ minZoom: 0, maxZoom: 24, style: {} });
    else {
      const first = Math.min(...ranges.map((r) => r.minZoom ?? 0));
      if (first > 0) ranges.unshift({ minZoom: 0, maxZoom: first - 0.000001, style: {} });
    }
    for (const range of ranges) {
      const own = (range.style ??= {}),
        branches = own.structureStyles || {};
      own.structureStyles = Object.fromEntries(
        [...new Set([...Object.keys(style.structureStyles), ...Object.keys(branches)])].map((kind) => [
          kind,
          { ...style.structureStyles[kind], ...branches[kind] },
        ]),
      );
    }
    delete style.structureStyles;
  }
  compactRangeAppearance(style, ranges);
  for (const range of ranges) {
    const own = (range.style ??= {}),
      branches = own.structureStyles || {},
      ground = branches.ground;
    if (ground) {
      const previous = { ...style, ...own };
      delete previous.structureStyles;
      for (const kind of ['bridge', 'tunnel']) {
        const effective = { ...previous, ...branches[kind] };
        branches[kind] = Object.fromEntries(
          Object.entries(effective).filter(([key, value]) => !equal(value, { ...previous, ...ground }[key])),
        );
        if (!Object.keys(branches[kind]).length) delete branches[kind];
      }
      Object.assign(own, ground);
      delete branches.ground;
    }
    for (const [kind, branch] of Object.entries(branches)) {
      if (
        branch.casingPattern === undefined &&
        ['edgeColor', 'edgeWidthPx', 'casingWidthPx', 'casingDashArray'].some((key) => branch[key] !== undefined)
      )
        branch.casingPattern = branch.casingDashArray?.length
          ? 'dashed'
          : Number(branch.casingWidthPx) > 0 || Number(branch.edgeWidthPx) > 0
            ? 'solid'
            : (own.casingPattern ?? style.casingPattern ?? (kind === 'tunnel' ? 'dashed' : 'solid'));
      if (branch.pattern === undefined && branch.dashArray?.length) branch.pattern = 'dashed';
    }
  }
  return { style, ranges };
}

export function setRangeAppearance(style, path, value) {
  // A line-pattern change must mask SVG/composite paint inherited from the
  // default. Reuse the renderer's authoring contract for these sibling keys.
  editStyleProperty(style, [], path, value);
}

export function removeRangeAppearance(style, path) {
  let parent = style;
  for (const key of path.slice(0, -1)) parent = parent?.[key];
  if (!parent) return;
  delete parent[path.at(-1)];
  if (path.at(-1) === 'pattern') {
    if (parent.linePattern?.svg === '') delete parent.linePattern;
    delete parent.dashArray;
  }
  if (['casingPattern', 'secondaryPattern'].includes(path.at(-1)))
    delete parent[path.at(-1).replace('Pattern', 'DashArray')];
  const parents = [style];
  for (const key of path.slice(0, -1)) parents.push(parents.at(-1)?.[key]);
  for (let i = path.length - 2; i >= 0; i--)
    if (object(parents[i + 1]) && !Object.keys(parents[i + 1]).length) delete parents[i][path[i]];
}
