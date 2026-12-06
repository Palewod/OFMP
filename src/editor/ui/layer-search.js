import { pinyin } from '../../../assets/vendor/pinyin-pro/core/pinyin/index.mjs';
import { groupName } from './layer-groups.js';

// Bounded text cache also handles renamed assets and switching projects.
const pronunciations = new Map();
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const compact = value => normalize(value).replace(/[\s_'’-]+/g, '');
function romanize(text) {
  if (!pronunciations.has(text)) {
    if (pronunciations.size >= 4096) pronunciations.clear();
    pronunciations.set(text, compact(pinyin(text, {toneType:'none', type:'string', v:true})));
  }
  return pronunciations.get(text);
}

export function matchesSearchText(values, query, config = {}, english = []) {
  const term = normalize(query);
  if (!term) return true;
  const texts = values.map(normalize);
  const han = /\p{Script=Han}/u;
  if (config.layerSearchChinese !== false && han.test(term) &&
      texts.some(text => text.includes(term))) return true;
  if (config.layerSearchEnglish !== false && !han.test(term) &&
      [...texts, ...english.map(normalize)].some(text => text.includes(term))) return true;
  return config.layerSearchPinyin !== false && /^[a-zü\s'’-]+$/i.test(term) &&
    texts.some(text => han.test(text) && romanize(text).includes(compact(term)));
}

export function matchesLayerSearch(c, query, config = {}) {
  return matchesSearchText([c.name, c.group, groupName(c.group)], query, config,
    [c.id, ...Object.values(c.osm || {})]);
}
