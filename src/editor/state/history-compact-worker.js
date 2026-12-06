import '../../webview-compat.js';
import { gzipSync, strToU8 } from '../../../assets/vendor/fflate/fflate.js';
import { assetDigest } from './history-asset-store.js';

self.onmessage = ({data:{id,text}}) => {
  try {
    const bytes=gzipSync(strToU8(text),{level:1}), key=assetDigest(text);
    self.postMessage({id,bytes,key},[bytes.buffer]);
  } catch(error) { self.postMessage({id,error:error.message}); }
};
