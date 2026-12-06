import {gunzipSync} from '../../../assets/vendor/fflate/fflate.js';
import {restoreTemplateMetrics} from './ofmp-generator.mjs';
import {restoreSourceIdentities} from './source-identities.mjs';

async function bytes(url) {
  if(typeof process!=='undefined'&&process.versions?.node){const {readFile}=await import('node:fs/promises');return readFile(url);}
  const response=await fetch(url);if(!response.ok)throw Error('无法读取建筑风格模板');return new Uint8Array(await response.arrayBuffer());
}
async function decode(data) {
  if(typeof process!=='undefined'&&process.versions?.node){const {gunzipSync:unzip}=await import('node:zlib');return JSON.parse(unzip(data).toString('utf8'));}
  if(typeof DecompressionStream!=='undefined')return JSON.parse(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  return JSON.parse(new TextDecoder().decode(gunzipSync(data)));
}
async function digest(data) {
  if(typeof process!=='undefined'&&process.versions?.node){const {createHash}=await import('node:crypto');return createHash('sha256').update(data).digest('hex');}
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(b=>b.toString(16).padStart(2,'0')).join('');
}
export async function loadRuntimePack(url) {
  const [raw,compiled]=await Promise.all([bytes(url),bytes(new URL('runtime-v1.json.gz',url)).then(decode).catch(()=>null)]);
  const pack=await decode(raw);
  if(compiled?.version===1&&compiled.templateCount===pack.templates.length&&compiled.sha256===await digest(raw)) {
    restoreTemplateMetrics(pack,compiled.templates);
    restoreSourceIdentities(pack,compiled.identities);
  }
  return pack;
}
