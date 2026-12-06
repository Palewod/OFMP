import { category } from '../model/model.js';
import { isRail } from '../model/catalog.js';
import { resolvedStyle } from '../model/style-resolver.js';

// Appearance and topology keep the real structure. Only painter planes use
// the authored remapping, shared by all line families and structure fragments.
export const paintStructure = (project, feature, zoom = null) => {
  const style = project ? resolvedStyle(project, feature, zoom) : feature?.style;
  // Explicit painter classes replace legacy structure remapping. Physical
  // structure still controls bridges, deck geometry and topology.
  return (
    (style?.paintClass && style.paintClass !== 'default' ? null : style?.occlusionStructure) ||
    feature?.structure ||
    'ground'
  );
};

// Structure is the primary vertical band; level only orders objects within it.
export const structureRank = (structure) =>
  structure === 'tunnel' ? -1 : ['bridge', 'elevated'].includes(structure) ? 1 : 0;
export const compareGrade = (a, b) =>
  structureRank(a.structure) - structureRank(b.structure) || (a.level || 0) - (b.level || 0);
export const gradeKey = (f) => `${structureRank(f.structure)}:${f.level || 0}`;
export const PAINT_CLASSES = Object.freeze([
  ['bottom', '置底'],
  ['above-images', '置底但高于图片'],
  ['land', '用地'],
  ['water', '水系'],
  ['entity', '实体'],
  ['administrative', '行政区划'],
  ['below-icons', '置顶但低于点图标'],
  ['top', '置顶'],
]);
const order = {
  bottom: 0, 'above-images': 1, land: 2, water: 3, entity: 4,
  administrative: 6, 'below-icons': 7, top: 9,
};
const legacyEntities = ['building', 'road', 'rail'];
const pointClasses = new Set(['marker', 'land', 'water', 'administrative', 'entity', ...legacyEntities]);
export const POINT_ICON_PAINT_BAND = 8;
const stationLayers = new Set(['rail_station', 'rail_halt', 'metro_station', 'tram_stop', 'platform_area', 'platform_point']);
const railwayForeground = (f, context) => context?.railwayEditing &&
  (isRail(f.category) || stationLayers.has(f.category));

function normalizePaintClass(value) {
  if (legacyEntities.includes(value)) return 'entity';
  if (value === 'marker') return 'below-icons';
  return Object.hasOwn(order, value) ? value : null;
}

export const validPaintClass = (value) =>
  value === 'default' || value === 'marker' || legacyEntities.includes(value) || Object.hasOwn(order, value);

export function migrateGeometryPaintClass(style, ranges) {
  const update = (record) => {
    if (legacyEntities.includes(record?.paintClass) || record?.paintClass === 'marker')
      record.paintClass = normalizePaintClass(record.paintClass);
  };
  const updateStyle = (record) => {
    update(record);
    if (record?.structureStyles)
      for (const branch of Object.values(record.structureStyles)) update(branch);
  };
  updateStyle(style);
  if (Array.isArray(ranges)) for (const range of ranges) updateStyle(range?.style);
}

export const paintClass = (f, project = null, zoom = null, context = null) => {
  if (f.geometry !== 'point' && railwayForeground(f, context)) return 'top';
  const authored = project ? resolvedStyle(project, f, zoom).paintClass : f.style?.paintClass;
  // Keep the painter planes already stored on point and text objects.
  if (f.geometry === 'point') return pointClasses.has(authored) ? authored : 'marker';
  const chosen = normalizePaintClass(authored);
  if (chosen) return chosen;
  const layer = category(f.category, project);
  if (layer?.group === '行政区划' || layer?.osm?.boundary === 'administrative' ||
      String(f.category || '').startsWith('boundary_')) return 'administrative';
  if (layer?.group === '水系') return 'water';
  if (layer?.group === '用地' && !f.extensions?.roadSurface && !f.extensions?.smartPart?.role?.startsWith('junction-'))
    return 'land';
  return 'entity';
};

const bandFor = (kind) => order[kind] ?? (kind === 'marker' ? POINT_ICON_PAINT_BAND : order.entity);
export const paintBand = (f, project = null, zoom = null, context = null) => bandFor(paintClass(f, project, zoom, context));

function paintKey(f, project, zoom, context) {
  const kind = paintClass(f, project, zoom, context);
  return [
    bandFor(kind),
    Number(f.geometry === 'point' && !!railwayForeground(f, context)),
    structureRank(project ? paintStructure(project, f, zoom) : f.structure),
    f.level || 0,
    kind === 'building' || (kind === 'entity' && category(f.category, project)?.group === '建筑') ? 0 : 1,
  ];
}
function compareKeys(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
export const comparePaint = (a, b, project = null, zoom = null, context = null) =>
  compareKeys(paintKey(a, project, zoom, context), paintKey(b, project, zoom, context));

export function preparedPaintOrder(project = null, zoom = null, context = null) {
  const keys = new WeakMap();
  const key = (f) => {
    if (!keys.has(f)) keys.set(f, paintKey(f, project, zoom, context));
    return keys.get(f);
  };
  return (a, b) => compareKeys(key(a), key(b));
}
