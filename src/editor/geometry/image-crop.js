import { referenceLocal, referencePoint, REFERENCE_HANDLES } from './reference-transform.js';
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
export const fullCrop=()=>({left:0,top:0,right:1,bottom:1});
export function cropFrame(ref,box) {
  const width=ref.width*(box.right-box.left),height=ref.height*(box.bottom-box.top);
  const center=referencePoint(ref,ref.width*((box.left+box.right)/2-.5),ref.height*((box.top+box.bottom)/2-.5));
  return {...ref,id:'crop-frame',width,height,x:center.x-width/2,y:center.y-height/2};
}
export function applyReferenceCrop(ref,box) {
  if(!(box.left>=0 && box.top>=0 && box.right<=1 && box.bottom<=1 && box.right>box.left && box.bottom>box.top)) throw Error('裁剪区域无效');
  const old=ref.crop||{x:0,y:0,w:1,h:1}, frame=cropFrame(ref,box);
  ref.crop={x:old.x+box.left*old.w,y:old.y+box.top*old.h,w:(box.right-box.left)*old.w,h:(box.bottom-box.top)*old.h};
  Object.assign(ref,{x:frame.x,y:frame.y,width:frame.width,height:frame.height});
}
export function dragCrop(ref,initial,handle,start,point,{aspect=0}={}) {
  const a=referenceLocal(ref,start),b=referenceLocal(ref,point),dx=(b.x-a.x)/ref.width,dy=(b.y-a.y)/ref.height;
  const box={...initial},minX=Math.min(.01,1/ref.width),minY=Math.min(.01,1/ref.height);
  if(handle==='move') {
    const x=clamp(dx,-box.left,1-box.right),y=clamp(dy,-box.top,1-box.bottom);
    return {left:box.left+x,right:box.right+x,top:box.top+y,bottom:box.bottom+y};
  }
  const [,hx,hy]=REFERENCE_HANDLES.find(([name])=>name===handle)||[];
  if(hx===undefined) return box;
  if(hx<0) box.left=clamp(initial.left+dx,0,box.right-minX);
  if(hx>0) box.right=clamp(initial.right+dx,box.left+minX,1);
  if(hy<0) box.top=clamp(initial.top+dy,0,box.bottom-minY);
  if(hy>0) box.bottom=clamp(initial.bottom+dy,box.top+minY,1);
  if(aspect>0) {
    const ratio=aspect*ref.height/ref.width;
    let width=box.right-box.left,height=box.bottom-box.top;
    if(!hx) width=height*ratio;else height=width/ratio;
    const anchorX=hx<0?initial.right:hx>0?initial.left:(initial.left+initial.right)/2;
    const anchorY=hy<0?initial.bottom:hy>0?initial.top:(initial.top+initial.bottom)/2;
    const maxW=hx<0?anchorX:hx>0?1-anchorX:2*Math.min(anchorX,1-anchorX);
    const maxH=hy<0?anchorY:hy>0?1-anchorY:2*Math.min(anchorY,1-anchorY);
    const factor=Math.min(1,maxW/width,maxH/height);width*=factor;height*=factor;
    box.left=hx<0?anchorX-width:hx>0?anchorX:anchorX-width/2;box.right=box.left+width;
    box.top=hy<0?anchorY-height:hy>0?anchorY:anchorY-height/2;box.bottom=box.top+height;
  }
  return box;
}
