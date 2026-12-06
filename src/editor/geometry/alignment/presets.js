// Drawing profiles combine representative alignment scales, not statutory
// speed certification. Sources and the equivalent-rate calculation are kept
// with each profile so that future changes remain attributable.
const cn = 'https://source.nra.gov.cn/xxgk/gkml/ztjg/gfzd/bmgz/202206/t20220624_327439.shtml';
const cnHigh =
  'https://www.chinautc.com/upload/fckeditor/%E9%AB%98%E9%80%9F%E9%93%81%E8%B7%AF%E8%AE%BE%E8%AE%A1%E8%A7%84%E8%8C%83.pdf';
const jp = 'https://www.mlit.go.jp/tetudo/content/20240315interpretation.pdf';
const de = 'https://www.gesetze-im-internet.de/ebo/__6.html';
const gb =
  'https://consultations.rssb.co.uk/_entity/sharepointdocumentlocation/e755957b-950b-ee11-8f6e-000d3aba3cb5/2ab10dab-d681-4911-b881-cc99413f07b6?file=06.+GCRT5021+Issue+6.pdf';
const us = 'https://www.bnsf.com/ship-with-bnsf/rail-development/pdf/indytrkstds.pdf';
const metro = 'https://gf.cabr-fire.com/article-11359.htm';
const lightRail = 'https://azmag.gov/portals/0/Documents-Ext/Spine-docs/2016-02-15d_MAG_Spine_Design_Criteria.pdf';
// Drawing increments chosen for each profile's radius scale. The cited
// standards supply design radii, not a universal mandatory rounding rule.
// See docs/radius-increment.md for the choices and their limitations.
const radiusSteps = Object.freeze({
  metro: 10, 'metro-compact': 10, 'metro-fast': 10,
  'light-rail': 5, 'street-tram': 1,
  mainline: 50, 'fast-mainline': 50, regional: 50,
  local: 10, industrial: 5,
  shinkansen: 100, 'highspeed-250': 100, 'highspeed-300': 100, 'highspeed-350': 100,
});
const preset = (id, name, radius, spiral, tangent, sources, basis) =>
  Object.freeze({
    id,
    name,
    minimumRadius: radius,
    radiusStep: radiusSteps[id],
    curvatureRate: 1 / (radius * spiral),
    maximumTransitionLength: spiral,
    minimumTangent: tangent,
    overview: 0.5,
    sources: Object.freeze(sources),
    basis,
  });
export const RAILWAY_PRESETS = Object.freeze(
  [
    preset(
      'metro',
      '常规地铁',
      350,
      50,
      30,
      [metro],
      'GB 50157—2013 A型车正线一般最小半径350m；按60km/h的50m缓和长度换算定曲率变化率，夹直线采用0.5V。',
    ),
    preset(
      'metro-compact',
      '紧凑地铁',
      250,
      45,
      25,
      [metro],
      'GB 50157—2013 B型车困难地段250m；按50km/h的45m缓和长度和25m夹直线换算。',
    ),
    preset(
      'metro-fast',
      '快速地铁',
      800,
      85,
      50,
      [metro],
      'GB 50157—2013 100km/h、800m圆曲线的85m缓和长度，夹直线采用0.5V；为地图线形档位。',
    ),
    preset(
      'light-rail',
      '独立路权轻轨',
      100,
      25,
      15,
      [lightRail],
      'Valley Metro桥梁段300英尺（91.44m）最小半径的量级取100m；25m缓和及15m夹直线为制图等效参数。',
    ),
    preset(
      'street-tram',
      '街道轻轨',
      35,
      10,
      6,
      [lightRail],
      'Valley Metro街道轨道100英尺（30.48m）最小半径的量级取35m；10m缓和及6m夹直线为制图等效参数。',
    ),
    preset(
      'mainline',
      '普速干线',
      1200,
      140,
      80,
      [cn, gb],
      '中国普速 120 km/h 半径尺度，结合英国回旋线与超高变化原则；缓和段为制图等效参考。',
    ),
    preset(
      'fast-mainline',
      '快速干线',
      2000,
      160,
      130,
      [cn, gb, de],
      '中国 160 km/h 客货共线半径尺度；英德干线原则归并，缓和段为制图等效参考。',
    ),
    preset(
      'regional',
      '区域铁路',
      600,
      60,
      50,
      [cn, jp, gb],
      '中国 80 km/h 及日本传统铁路常用线形尺度归并；不采用法规允许的极端小半径作一般默认。',
    ),
    preset(
      'local',
      '山区与地方支线',
      180,
      40,
      20,
      [jp, de],
      '参考日本普通铁路 160 m、德国支线 180 m 的半径下限，采用 180 m；缓和和夹直线为制图参考。',
    ),
    preset(
      'industrial',
      '工业与货场线路',
      185,
      20,
      16,
      [us],
      '参考 BNSF 2023 工业线一般最大 10°弦定义曲率（约 175 m），采用 185 m 半径；20 m 缓和与 16 m 夹直线为制图参考，并非 AREMA 逐项校核。',
    ),
    preset(
      'shinkansen',
      '新干线式高速铁路',
      4000,
      250,
      200,
      [jp, 'https://www.mlit.go.jp/common/000112485.pdf'],
      '日本整备新干线 4000 m 主要线形尺度；采用回旋线等效缓和段，非半正弦曲线的标准复现。',
    ),
    preset(
      'highspeed-250',
      '高速铁路 · 250 km/h',
      3500,
      480,
      200,
      [cnHigh],
      'TB 10621—2009 有砟参考，正常推荐缓和长度及一般条件夹直线，换算恒定曲率变化率。',
    ),
    preset(
      'highspeed-300',
      '高速铁路 · 300 km/h',
      5000,
      540,
      240,
      [cnHigh, 'https://www.hannover-bielefeld.de/info-markt-2024/trassieren'],
      '中国高铁 300 km/h 参考；DB InfraGO 汉诺威—比勒费尔德项目大于 4300 m 的 300 km/h 尺度归入同档，采用中国参考参数。',
    ),
    preset(
      'highspeed-350',
      '高速铁路 · 350 km/h',
      7000,
      670,
      280,
      [cnHigh],
      'TB 10621—2009 正常推荐缓和长度和一般条件夹直线；换算恒定曲率变化率。',
    ),
  ].sort(
    (a, b) =>
      Number(['metro', 'metro-compact', 'metro-fast', 'light-rail', 'street-tram'].includes(a.id)) -
      Number(['metro', 'metro-compact', 'metro-fast', 'light-rail', 'street-tram'].includes(b.id)),
  ),
);
export const railwayPreset = (id) => RAILWAY_PRESETS.find((p) => p.id === id);
export const defaultRailwayPreset = (category) =>
  ['subway', 'metro'].includes(category)
    ? 'metro'
    : category === 'light_rail'
      ? 'light-rail'
      : category === 'tram'
        ? 'street-tram'
        : category === 'rail_highspeed'
          ? 'highspeed-350'
          : ['rail_industrial', 'rail_disused'].includes(category)
            ? 'industrial'
            : ['rail_branch', 'narrow_gauge', 'rail_preserved', 'tram', 'light_rail'].includes(category)
              ? 'regional'
              : 'mainline';
