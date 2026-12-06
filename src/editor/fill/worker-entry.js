import '../../webview-compat.js';
// Install the receiver before importing any asynchronous WASM dependency.
// Module top-level await yields to the worker event loop; messages delivered
// during compilation must be retained until the calculator is installed.
const pending=[];
self.onmessage=event=>pending.push(event);
await import('./worker.js');
const calculate=self.onmessage;
if(typeof calculate!=='function')throw Error('填充计算线程未能启动');
for(const event of pending)calculate.call(self,event);
pending.length=0;
