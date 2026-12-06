import { gzipSync, gunzipSync, strToU8, strFromU8 } from '../../../assets/vendor/fflate/fflate.js';

// All public reads remain strings. Cold acknowledged assets retain compressed
// bytes instead of permanently pinning every historical SVG/geometry string.
export class HistoryAssetStore extends Map {
  constructor() { super(); this.decoded=new Map(); this.decodedChars=0; }
  get(id) {
    const value=super.get(id);
    if(typeof value==='string'||value===undefined)return value;
    let text=this.decoded.get(id);
    if(text!==undefined)return text;
    text=strFromU8(gunzipSync(value.bytes));
    if(text.length<=2*1024*1024){
      while(this.decodedChars+text.length>2*1024*1024&&this.decoded.size){const first=this.decoded.keys().next().value;this.decodedChars-=this.decoded.get(first).length;this.decoded.delete(first);}
      this.decoded.set(id,text);this.decodedChars+=text.length;
    }
    return text;
  }
  set(id,text) { if(this.decoded.has(id)){this.decodedChars-=this.decoded.get(id).length;this.decoded.delete(id);}return super.set(id,text); }
  *entries(){for(const id of super.keys())yield[id,this.get(id)];}
  *values(){for(const id of super.keys())yield this.get(id);}
  [Symbol.iterator](){return this.entries();}
  clear(){super.clear();this.decoded?.clear();this.decodedChars=0;}
  compact(id){
    const text=super.get(id);if(typeof text!=='string'||text.length<8192)return null;
    const bytes=gzipSync(strToU8(text),{level:1});
    if(bytes.length>=text.length)return null;
    super.set(id,{bytes,characters:text.length});return text;
  }
  stats(){let characters=0,residentBytes=this.decodedChars*2,compressed=0;
    for(const value of super.values()){if(typeof value==='string'){characters+=value.length;residentBytes+=value.length*2;}else{characters+=value.characters;residentBytes+=value.bytes.byteLength;compressed++;}}
    return {assets:this.size,assetCharacters:characters,assetResidentBytes:residentBytes,compressedAssets:compressed};
  }
}
export function assetDigest(text){
  let a=2166136261,b=5381;
  for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);a=Math.imul(a^c,16777619);b=Math.imul(b,33)^c;}
  return text.length+':'+(a>>>0)+':'+(b>>>0);
}
