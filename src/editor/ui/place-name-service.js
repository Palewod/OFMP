export const COUNTRIES = [
  {
    id: 'CN',
    name: '中国 · 简体中文',
    symbol: '中',
    categories: { admin: '县级以上 · 城市与区县', town: '村镇 · 小型聚落', urban: '城区社区 · 街道地名' },
  },
  {
    id: 'JP',
    name: '日本 · 日语汉字',
    symbol: '日',
    categories: { admin: '市区町村 · 都道府县与市区', town: '町村 · 小型聚落', urban: '城区街坊 · 町丁目与社区' },
  },
  { id: 'EN', name: 'English · 英语', style: 'english' },
  { id: 'FR', name: 'French · 法语', style: 'french' },
  { id: 'ESPT', name: 'Spanish–Portuguese · 西葡语', style: 'spanish-portuguese' },
  { id: 'IT', name: 'Italian · 意大利语', style: 'italian' },
  { id: 'GERN', name: 'Germanic–Nordic · 日耳曼与北欧', style: 'germanic-nordic' },
  { id: 'SLAV', name: 'Slavic–Cyrillic · 西里尔字母斯拉夫语', style: 'slavic-cyrillic' },
];
const CATEGORIES = [
  ['admin', '县级以上 · 城市与区县'],
  ['town', '村镇 · 小型聚落'],
  ['urban', '城区社区 · 街道地名'],
];
const ASSETS = [
  'data/cn-admin.js',
  'data/cn-town.js',
  'data/cn-urban.js',
  'data/jp-admin.js',
  'data/jp-town.js',
  'data/jp-urban.js',
  'data/blacklist.js',
  'data/latin-english.js',
  'data/latin-french.js',
  'data/latin-spanish-portuguese.js',
  'data/latin-italian.js',
  'data/latin-germanic-nordic.js',
  'data/slavic-cyrillic.js',
  'js/random.js',
  'js/scorer.js',
  'js/generator.js',
  'js/latin-generator.js',
];
const scriptCache = new Map();
const html = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

function loadScript(path) {
  if (scriptCache.has(path)) return scriptCache.get(path);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = false;
    script.src = new URL(`src/name_generator/${path}`, document.baseURI).href;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`地名生成器资源加载失败：${path}`));
    document.head.append(script);
  });
  scriptCache.set(path, promise);
  return promise;
}

export function clampCount(value) {
  const count = Number(value);
  return Number.isInteger(count) ? Math.max(1, Math.min(50, count)) : 10;
}

let loaded, generator, latinGenerator;
export async function prepareNameGenerator() {
  if (!loaded)
    loaded = Promise.all(ASSETS.map(loadScript))
      .then(() => {
        const Place = window.PlaceNameGeneratorModule?.PlaceNameGenerator;
        const Latin = window.LatinPlaceNameGeneratorModule?.LatinPlaceNameGenerator;
        if (!Place || !Latin) throw Error('地名生成器初始化失败');
        generator = new Place(window.PlaceNameData || {});
        latinGenerator = new Latin(window.LatinPlaceData || {});
      })
      .catch((error) => {
        loaded = null;
        throw error;
      });
  return loaded;
}
export const nameTypes = (countryId) => {
  const country = COUNTRIES.find((c) => c.id === countryId) || COUNTRIES[0];
  return country.style
    ? [['settlement', '聚落名称']]
    : CATEGORIES.map(([id, label]) => [id, country.categories?.[id] || label]);
};
export const nameType = (country, category) =>
  nameTypes(country).some(([id]) => id === category) ? category : nameTypes(country)[0][0];
export function generatePlaceNames({ country = 'CN', category = 'admin', count = 10 } = {}) {
  const c = COUNTRIES.find((c) => c.id === country) || COUNTRIES[0];
  const seed = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return c.style
    ? latinGenerator.generate({ style: c.style, count: clampCount(count), seed })
    : generator.generate({ country: c.id, category: nameType(c.id, category), count: clampCount(count), seed });
}
export function nameResultsMarkup(
  names,
  { attribute = 'data-name-generator-apply', target = '', title = '点击应用' } = {},
) {
  return names
    .map(
      (name) =>
        `<button type="button" class="name-generator-result name-generator-name" data-name-generator-for="${html(target)}" ${attribute}="${encodeURIComponent(name)}" title="${html(title)}">${html(name)}</button>`,
    )
    .join('');
}
