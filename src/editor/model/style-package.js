import { zipSync, unzipSync, strToU8, strFromU8 } from '../../../assets/vendor/fflate/fflate.js';
import { validateStyleBundle,STYLE_FORMAT,SUPPORTED_STYLE_VERSIONS } from './style-io.js';
import { stylePreset } from './style-resource.js';
import { categories } from './model.js';
import { mapSymbol } from '../render/map-symbols.js';
import { STYLE_LICENSES } from './style-licenses.js';
import { STYLE_PRESET_URLS } from './style-resource.js';

const safePath = name => !name.startsWith('/') && !name.includes('\\') && !name.includes(':') && !name.replace(/\/$/,'').split('/').some(p=>p==='..'||p==='');
function standaloneSVG(text) {
  if(/(?:href\s*=\s*["']\s*(?!#|data:)[^"']+|url\(\s*["']?(?!#|data:)[^)]*\))/i.test(text))throw Error('SVG 含有外部文件引用，请将图像嵌入 SVG 后导入');
  return text;
}
// SVG fields are archived as real files, then inlined on import. Project files
// and the renderer therefore never depend on the original archive's location.
export function createStyleArchive(input) {
  const bundle=structuredClone(validateStyleBundle(input));
  for(const c of categories) if(c.geometry==='point' && !bundle.styles[c.id]?.iconSvg) {
    const icon=mapSymbol(c.id,bundle.styles[c.id]?.color||'#000000');
    if(icon) bundle.styles[c.id]={...bundle.styles[c.id],iconSvg:icon};
  }
  const files={}, used=new Map();
  function visit(value, path='styles') {
    if(!value || typeof value!=='object') return;
    for(const [key,item] of Object.entries(value)) {
      if(typeof item==='string' && (key==='iconSvg'||key==='svg'||key==='fillPattern') && /^\s*<(?:svg|pattern)\b/.test(item)) {
        let name=used.get(item);
        if(!name) {name=`icons/${path.replace(/[^\w-]/g,'-')}-${key}.svg`;files[name]=strToU8(standaloneSVG(item));used.set(item,name);}
        value[key]=name;
      } else visit(item,`${path}-${key}`);
    }
  }
  visit(bundle);
  files['style.json']=strToU8(JSON.stringify(bundle,null,2));
  files['README.txt']=strToU8('OFMP portable style package\nEdit style.json and icons/*.svg, then ZIP the contents with style.json at the root.\nImport the .style or .zip file in OFMP. No external files are required.\n');
  for(const [name,content] of Object.entries(STYLE_LICENSES)) files[`LICENSES/${name}`]=strToU8(content);
  return zipSync(files,{level:6});
}

export function recoverStyleLayers(input) {
  if(!input||input.format!==STYLE_FORMAT||!SUPPORTED_STYLE_VERSIONS.includes(input.version)||
    !input.styles||typeof input.styles!=='object'||Array.isArray(input.styles))throw Error('样式文件格式无效');
  const bundle=structuredClone(input),fallback=stylePreset('osm'),recovered=[];
  for(const c of categories){
    const id=c.id;
    try{
      if(!bundle.styles[id]||!Object.keys(bundle.styles[id]).length)throw Error('missing layer');
      validateStyleBundle({format:bundle.format,version:bundle.version,styles:{[id]:bundle.styles[id]},
        display:{styleRanges:bundle.display?.styleRanges?.[id]===undefined?{}:{[id]:bundle.display.styleRanges[id]}}});
      const low=bundle.display?.minZoom?.[id],high=bundle.display?.maxZoom?.[id];
      for(const value of [low,high])if(value!=null&&(!Number.isFinite(Number(value))||Number(value)<0||Number(value)>24))throw Error('invalid zoom');
      if(low!=null&&high!=null&&Number(low)>Number(high))throw Error('inverted zoom');
      const policy=bundle.policies?.[id];
      if(policy!=null&&(typeof policy!=='object'||Array.isArray(policy)||Object.values(policy).some(value=>typeof value!=='boolean')))throw Error('invalid policy');
    }catch{
      bundle.styles[id]=structuredClone(fallback.styles[id]||{});
      bundle.display??={};
      for(const key of ['minZoom','maxZoom','styleRanges']){
        bundle.display[key]??={};delete bundle.display[key][id];
        if(fallback.display?.[key]?.[id]!==undefined)bundle.display[key][id]=structuredClone(fallback.display[key][id]);
      }
      bundle.policies??={};delete bundle.policies[id];
      if(fallback.policies?.[id]!==undefined)bundle.policies[id]=structuredClone(fallback.policies[id]);
      recovered.push(id);
    }
  }
  const validated = validateStyleBundle(bundle);
  Object.defineProperty(validated,'recoveredLayers',{value:recovered,enumerable:false});
  return validated;
}

export function readStyleFile(bytes) {
  const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  if(data[0]!==0x50 || data[1]!==0x4b) return recoverStyleLayers(JSON.parse(strFromU8(data)));
  const files=unzipSync(data,{filter:entry=>{
    if(!safePath(entry.name)) throw Error('样式压缩包路径无效');
    return !entry.name.endsWith('/');
  }});
  if(!files['style.json']) throw Error('样式压缩包根目录缺少 style.json');
  const bundle=JSON.parse(strFromU8(files['style.json']));
  function visit(value) {
    if(!value || typeof value!=='object') return;
    for(const [key,item] of Object.entries(value)) {
      if(typeof item==='string' && ['iconSvg','svg','fillPattern'].includes(key) && !item.trim().startsWith('<') && /\.svg$/i.test(item)) {
        if(!safePath(item) || !files[item]) throw Error('样式缺少图标：'+item);
        value[key]=standaloneSVG(strFromU8(files[item]));
      } else visit(item);
    }
  }
  // An absent/corrupt symbol invalidates its own layer, rather than discarding
  // the other valid layers in a portable package.
  for(const [id,style]of Object.entries(bundle.styles||{}))try{
    visit(style);visit(bundle.display?.styleRanges?.[id]);
  }catch{bundle.styles[id]=null;}
  return recoverStyleLayers(bundle);
}

export async function loadStylePreset(id) {
  if (id === 'osm') return stylePreset(id);
  const url=STYLE_PRESET_URLS[id];
  if(!url) throw Error('未知预设样式：'+id);
  const response=await fetch(url);
  if(!response.ok) throw Error('无法读取预设样式文件');
  return readStyleFile(await response.arrayBuffer());
}
