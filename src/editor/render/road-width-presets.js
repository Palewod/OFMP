// These profiles only map metres to display pixels. Line/band presentation,
// casing, visibility and physical topology remain independent style settings.
export const WIDTH_RULES = Object.freeze({
  motorway: {
    name: '高速道路',
    stops: [
      [6, 0.4],
      [7, 0.8],
      [8, 1],
      [9, 1.4],
      [10, 1.9],
      [11, 2],
    ],
  },
  trunk: {
    name: '快速道路',
    stops: [
      [6, 0.4],
      [7, 0.6],
      [8, 1],
      [9, 1.4],
      [10, 1.9],
    ],
  },
  primary: {
    name: '主干道 / 次干道',
    stops: [
      [8, 1],
      [9, 1.4],
      [10, 1.8],
    ],
  },
  tertiary: { name: '三级道路', stops: [[0, 0.7]] },
  unclassified: { name: '普通公路', stops: [[0, 0.8]] },
  residential: { name: '居住区道路 / 小径', stops: [[0, 0.5]] },
  living: { name: '生活街道', stops: [[0, 1]] },
  service: {
    name: '服务道路',
    stops: [
      [14, 2],
      [15, 0.9],
    ],
  },
  pedestrian: {
    name: '步行街',
    stops: [
      [14, 3],
      [15, 1.9],
    ],
  },
  bus: { name: '公交专用道路', stops: [[0, 0.6]] },
  raceway: { name: '赛道', stops: [[0, 1.2]] },
  construction: { name: '在建道路', stops: [[0, 3]] },
  metric: { name: '真实比例', stops: [[0, 0]], easing: false },
  water: { name: '水道', stops: [[0, 0.8]], easing: false },
});
export const ROAD_WIDTH_PRESETS = Object.freeze([
  ['road', '道路'],
  ['water', '水道'],
  ['metric', '真实比例'],
]);
export const metricWidthMode = (preset) => preset === 'water' || preset === 'metric' ? preset : 'road';
export const metricWidthFloor = (style, zoom) =>
  style.roadWidthPreset === 'metric' ? 0
    : Number.isFinite(Number(style.screenFloorPx)) ? Math.max(0, Number(style.screenFloorPx))
      : widthRuleFloor(style.roadWidthPreset || 'residential', zoom);

export function widthRuleFloor(preset, zoom) {
  const stops = WIDTH_RULES[preset === 'secondary' ? 'primary' : preset]?.stops || [[0, 0.5]];
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, a] = stops[i - 1],
      [z1, b] = stops[i];
    if (zoom <= z1) return a + ((b - a) * (zoom - z0)) / (z1 - z0);
  }
  return stops.at(-1)[1];
}

export function displayedRoadPixels(widthM, scale, floor, preset = 'cartographic', fixed = 3, factor = 1) {
  const natural = widthM * scale;
  const coefficient = Math.max(0, Math.min(3, Number(factor) || 0));
  const eased = scale < 0.03 ? widthM * 0.03 * Math.pow(scale / 0.03, 1 - 0.3 * coefficient) : natural;
  if (preset === 'metric') return natural;
  if (WIDTH_RULES[preset]?.easing === false) return Math.max(natural, floor);
  if (preset === 'fine') return Math.max(natural, Math.min(floor, 1));
  if (preset === 'bold') return Math.max(natural * 1.3, floor * 1.3, eased * 1.3);
  if (preset === 'compact') return Math.max(natural * 0.75, floor * 0.65);
  if (preset === 'overview')
    return Math.max(natural, floor * 1.5, scale < 0.03 ? widthM * 0.03 * Math.pow(scale / 0.03, 0.5) : natural);
  if (preset === 'fixed') return Number(fixed) > 0 ? Number(fixed) : 3;
  return Math.max(natural, floor, eased);
}
