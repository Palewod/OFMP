import '../../vendor/polygon-clipping.js';
import {prepareSegments,nearbySegments} from '../../building/src/prepared-ring.mjs';
import {area} from './geometry.js';

// A hole sharing a length of the outer boundary is an open notch. Clipper's
// weakly-simple output can retain it as a hole even with StrictlySimple enabled.
// Repair just that exceptional representation; ordinary parcels keep their
// integer result and never enter a second boolean engine.
export function repairLandContacts(geometry) {
  const needsRepair=geometry.some(poly=>{
    if(poly.length<2)return false;
    const previous=[];
    for(let ri=0;ri<poly.length;ri++){
      const ring=poly[ri].map(([x,y])=>({x:Math.round(x*1000),y:Math.round(y*1000)}));
      if(ri){
        const index=prepareSegments(previous);
        for(let i=1;i<ring.length;i++){
          const a=ring[i-1],b=ring[i],dx=b.x-a.x,dy=b.y-a.y;
          for(const edge of nearbySegments(index,{minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)})){
            if(dx*(edge.a.y-a.y)-dy*(edge.a.x-a.x)||dx*(edge.b.y-a.y)-dy*(edge.b.x-a.x))continue;
            const key=Math.abs(dx)>=Math.abs(dy)?'x':'y';
            if(Math.min(Math.max(a[key],b[key]),Math.max(edge.a[key],edge.b[key]))>Math.max(Math.min(a[key],b[key]),Math.min(edge.a[key],edge.b[key])))return true;
          }
        }
      }
      for(let i=1;i<ring.length;i++)previous.push({a:ring[i-1],b:ring[i]});
    }
    return false;
  });
  if(!needsRepair)return geometry;
  const origin=geometry[0][0][0],
    integer=geometry.map(poly=>poly.map(ring=>ring.map(([x,y])=>[Math.round((x-origin[0])*1000),Math.round((y-origin[1])*1000)]))),
    normalized=globalThis.polygonClipping.union(integer).map(poly=>poly.map(ring=>ring.map(([x,y])=>[x/1000+origin[0],y/1000+origin[1]])));
  if(Math.abs(area(normalized)-area(geometry))>.01)throw Error('用地轮廓校验未通过，请重新选择该区域');
  return normalized;
}
