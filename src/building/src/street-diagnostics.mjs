import { polygonArea } from './geometry.mjs';
import { describeStreetStructure } from './road-structure.mjs';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function edges(ring){return ring.slice(1).map((b,i)=>{const a=ring[i],dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);return{a,b,dx,dy,length,angle:Math.atan2(dy,dx)};}).filter(e=>e.length>1e-7);}
function nearest(point,segments){let distance=Infinity,angle=0;for(const edge of segments){const t=clamp(((point.x-edge.a.x)*edge.dx+(point.y-edge.a.y)*edge.dy)/edge.length2,0,1);const gap=Math.hypot(point.x-edge.a.x-t*edge.dx,point.y-edge.a.y-t*edge.dy);if(gap<distance){distance=gap;angle=edge.angle;}}return{distance,angle};}

// Audit only. The generator never ranks or changes buildings by wall angle.
export function measureStreetAlignment(buildings,targetRing,roads=[]){
 const context=describeStreetStructure(targetRing,roads),errors=[];
 let sum=0,total=0,beyondTen=0,count=0,withinFive=0;
 for(const building of buildings){
  const faces=edges(building),area=polygonArea(building);
  let x=0,y=0,length=0;for(const face of faces){x+=Math.cos(face.angle*4)*face.length;y+=Math.sin(face.angle*4)*face.length;length+=face.length;}
  const confidence=Math.hypot(x,y)/Math.max(1e-8,length);if(confidence<0.15)continue;
  const selected=faces.filter(face=>face.length>=Math.max(2,Math.sqrt(area)*0.18)).map(face=>({face,road:nearest({x:(face.a.x+face.b.x)/2,y:(face.a.y+face.b.y)/2},context.streetSegments)}));
  const gap=Math.min(...selected.map(f=>f.road.distance));let counted=false;
  for(const {face,road}of selected){
   if(road.distance>gap+Math.max(6,context.span*0.14))continue;
   const degrees=Math.acos(clamp(Math.abs(Math.cos(face.angle-road.angle)),0,1))*180/Math.PI;if(degrees>65)continue;
   const weight=face.length*confidence/(1+road.distance/Math.max(8,context.span*0.25));
   sum+=degrees*weight;total+=weight;beyondTen+=degrees>10?weight:0;errors.push(degrees);withinFive+=Number(degrees<=5);counted=true;
  }
  count+=Number(counted);
 }
 errors.sort((a,b)=>a-b);
 return {meanDegrees:total?sum/total:null,p90Degrees:errors[Math.min(errors.length-1,Math.floor(errors.length*0.9))]??null,
  frontageBuildings:count,frontageFacades:errors.length,withinFiveDegreeShare:errors.length?withinFive/errors.length:null,beyondTenDegreeLengthShare:total?beyondTen/total:null};
}
