export const BUILDING_STYLES = Object.freeze([
  ['japan', '日本住宅街区'],
  ['europe', '欧洲城市街区'],
  ['north-america', '北美住宅街区'],
  ['china', '中国住宅小区'],
  ['global-mixed-residential', '综合住宅'],
  ['global-commercial', '传统商业街区'],
  ['global-office', '办公街区'],
  ['global-industrial', '工业街区'],
]);
export const majorRoads = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
]);
export const minorPaths = new Set(['bridleway', 'footway', 'steps', 'path', 'cycleway', 'footbridge']);
export const defaultIgnoreLowRoads = (style) => ['china', 'global-office', 'global-industrial'].includes(style);
export const FILL_DEFAULTS = Object.freeze({
  ignoreLowRoads: true,
  ignoreTunnels: true,
  excludeLand: true,
  excludeBuildings: true,
  administrative: false,
  setback: 1,
  randomness: 0.25,
  buildingGap: 10,
  buildingClearance: 2,
  buildingFit: 0.5,
  minWidth: 8,
  minArea: 40,
  simplify: 0.7,
  style: 'japan',
  buildingMode: 'block',
  roadClearance: 3,
  pathClearance: 1.5,
  alleyClearance: 0,
  maxBlockArea: 500000,
  edgeDepth: 50,
  edgeLength: 100,
  houseGap: 4,
  singleBuildingGap: 3,
  singleSizeStep: 75,
  fitGap: true,
  houseArea: 100,
  sizeRandomness: 0.35,
  houseSimilarity: 0.7,
  houseSizeSimilarity: 0.65,
  houseOrientation: 'long-perpendicular',
  seed: '',
});
export function fillOptions(value = {}) {
  const mode = value.buildingMode || FILL_DEFAULTS.buildingMode;
  const defaults = buildingModeDefaults(mode, value.style || FILL_DEFAULTS.style);
  const out = {
    ...defaults,
    ...value,
  };
  for (const key of [
    'setback',
    'randomness',
    'buildingGap',
    'buildingClearance',
    'buildingFit',
    'minWidth',
    'minArea',
    'simplify',
    'roadClearance',
    'pathClearance',
    'alleyClearance',
    'maxBlockArea',
    'edgeDepth',
    'edgeLength',
    'houseGap',
    'singleBuildingGap',
    'houseArea',
    'sizeRandomness',
    'houseSimilarity',
    'houseSizeSimilarity',
  ]) {
    const n = key === 'maxBlockArea' && (out[key] == null || out[key] === '') ? NaN : Number(out[key]);
    out[key] = Number.isFinite(n) ? Math.max(0, n) : defaults[key];
  }
  if (out.maxBlockArea === 0) out.maxBlockArea = FILL_DEFAULTS.maxBlockArea;
  if (value.edgeDepth === 90 && value.edgeLength === 160 && !value.generatorVersion) {
    out.edgeDepth = 50;
    out.edgeLength = 100;
  }
  out.generatorVersion = 2;
  if (!value.singleSizeStepVersion && Number(value.singleSizeStep) === 25) out.singleSizeStep = 75;
  out.singleSizeStepVersion = 1;
  out.singleSizeStep = Math.max(1, Math.min(200, Number(out.singleSizeStep) || FILL_DEFAULTS.singleSizeStep));
  out.houseArea = Math.max(12, Math.min(10000, out.houseArea));
  out.sizeRandomness = Math.min(1, out.sizeRandomness);
  out.houseSimilarity = Math.min(1, out.houseSimilarity);
  out.houseSizeSimilarity = Math.min(1, out.houseSizeSimilarity);
  if (!['long-perpendicular', 'short-perpendicular', 'source'].includes(out.houseOrientation))
    out.houseOrientation = FILL_DEFAULTS.houseOrientation;
  out.randomness = Math.min(1, out.randomness);
  out.buildingFit = Math.min(1, out.buildingFit);
  out.minWidth = Math.min(100, out.minWidth);
  out.buildingGap = Math.min(100, out.buildingGap);
  out.edgeDepth = Math.max(20, Math.min(500, out.edgeDepth));
  out.edgeLength = Math.max(20, Math.min(600, out.edgeLength));
  if (!BUILDING_STYLES.some(([id]) => id === out.style)) out.style = 'japan';
  return out;
}

export function singleSizeRequest(previous, direction, percent = FILL_DEFAULTS.singleSizeStep, random = Math.random) {
  if (!(previous > 0) || !direction) return null;
  const amount = Math.max(0.01, percent / 100) * (0.45 + Math.max(0, Math.min(1, random())) * 1.1);
  return {
    target: previous * (direction > 0 ? 1 + amount : 1 / (1 + amount)),
    previous,
    direction,
  };
}

export function rowDefaults(style) {
  return {
    houseArea: style === 'north-america' ? 150 : style === 'japan' ? 75 : 120,
    houseGap: style === 'north-america' ? 6 : style === 'japan' ? 2.5 : 4,
    houseSimilarity: 0.75,
    sizeRandomness: 0.25,
    roadClearance: style === 'north-america' ? 8 : 3,
  };
}
function buildingModeDefaults(mode, style) {
  return {
    ...FILL_DEFAULTS,
    ...(mode !== 'block' ? { roadClearance: 1, pathClearance: 0.5 } : {}),
    ...(mode === 'line' ? rowDefaults(style) : {}),
  };
}
const rememberedKeys = [
  'ignoreLowRoads',
  'administrative',
  'roadClearance',
  'pathClearance',
  'alleyClearance',
  'buildingGap',
  'minWidth',
  'minArea',
  'simplify',
  'maxBlockArea',
  'edgeDepth',
  'edgeLength',
  'houseGap',
  'houseArea',
  'houseSimilarity',
  'houseSizeSimilarity',
  'houseOrientation',
  'sizeRandomness',
  'singleBuildingGap',
  'fitGap',
];
export function switchBuildingMode(value, buildingMode) {
  const saved = {
    ...(value.modeSettings || {}),
    [value.buildingMode || 'block']: Object.fromEntries(rememberedKeys.map((k) => [k, value[k]])),
  };
  const defaults = buildingModeDefaults(buildingMode, value.style);
  return fillOptions({
    ...value,
    ...Object.fromEntries(rememberedKeys.map((k) => [k, defaults[k]])),
    ...saved[buildingMode],
    modeSettings: saved,
    buildingMode,
  });
}
