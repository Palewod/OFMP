import polygonClipping from './vendor/polygon-clipping.mjs';
import { polygonArea, pointInRing } from './geometry.mjs';
import { STREET_STRUCTURE_LIMITS } from './road-structure.mjs';
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function pointDistance(p,a,b){const dx=b.x-a.x,dy=b.y-a.y,t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/Math.max(1e-10,dx*dx+dy*dy),0,1);return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);}
function hit(a,b,c,d){const x=b.x-a.x,y=b.y-a.y,u=d.x-c.x,v=d.y-c.y,den=x*v-y*u;if(Math.abs(den)<1e-9)return null;const q=c.x-a.x,r=c.y-a.y,t=(q*v-r*u)/den,s=(q*y-r*x)/den;return t>1e-6&&t<=1+1e-8&&s>=-1e-8&&s<=1+1e-8?{t,point:{x:a.x+t*x,y:a.y+t*y}}:null;}
function strip(a,b,radius){const len=distance(a,b),nx=-(b.y-a.y)/len*radius,ny=(b.x-a.x)/len*radius;return [[[a.x+nx,a.y+ny],[b.x+nx,b.y+ny],[b.x-nx,b.y-ny],[a.x-nx,a.y-ny],[a.x+nx,a.y+ny]]];}

// Existing lane surfaces become real boundaries. Only the continuation from
// a dead end to another boundary is a thin, non-road puzzle seam. Its route
// is selected by catalogue shape cost, not by a fixed horizontal/vertical cut.
export function lanePartitionPlans(targetRing,roads,{cost,minPartArea=80,maxPlans=3}={}){
 if(!roads.length)return [];
 const origin=targetRing[0],local=p=>({x:Math.round((p.x-origin.x)*1000)/1000,y:Math.round((p.y-origin.y)*1000)/1000});
 const outer=targetRing.map(local);
 const reach=Math.hypot(Math.max(...outer.map(p=>p.x))-Math.min(...outer.map(p=>p.x)),Math.max(...outer.map(p=>p.y))-Math.min(...outer.map(p=>p.y)))*2+1;
 const nodes=new Map(),segments=[],seen=new Set(),lengths=new Map();
 const nodeFor=p=>{const key=Math.round(p.x*1000)+','+Math.round(p.y*1000);if(!nodes.has(key))nodes.set(key,{key,point:p,edges:[],radius:0});return nodes.get(key);};
 for(const road of roads){const points=(road.points??[]).map(local),radius=Math.max(0.05,Number(road.widthM??3)/2),id=String(road.id??'lane').split('#')[0];
  for(let i=1;i<points.length;i++){
   const a=nodeFor(points[i-1]),b=nodeFor(points[i]);if(distance(a.point,b.point)<0.1)continue;
   const key=[a.key,b.key].sort().join('|');if(seen.has(key))continue;seen.add(key);
   const segment={a:a.point,b:b.point,radius,id};segments.push(segment);a.edges.push(segment);b.edges.push(segment);a.radius=Math.max(a.radius,radius);b.radius=Math.max(b.radius,radius);
   lengths.set(id,(lengths.get(id)??0)+distance(segment.a,segment.b));
  }
 }
 if(!segments.length)return [];
 const buffers=segments.map(edge=>strip(edge.a,edge.b,edge.radius));
 for(const node of nodes.values()){
  // Circumscribed caps contain the exact round road surface. The polygon
  // approximation adds <2% of the radius, not another building setback.
  const radius=node.radius/Math.cos(Math.PI/16),circle=Array.from({length:17},(_,i)=>[node.point.x+radius*Math.cos(i*Math.PI/8),node.point.y+radius*Math.sin(i*Math.PI/8)]);
  buffers.push([circle]);
 }
 let land;
 try{land=polygonClipping.difference([outer.map(p=>[p.x,p.y])],...buffers);}catch{return [];}
 if(!land.length)return [];
 const endpoints=[...nodes.values()].filter(node=>{
  if(node.edges.length!==1||!pointInRing(node.point,outer))return false;
  // A polyline may end at the middle of another polyline. That junction
  // already has a connection and must not acquire a fictitious extension.
  if(segments.some(edge=>edge!==node.edges[0]&&pointDistance(node.point,edge.a,edge.b)<0.002))return false;
  return Math.min(...outer.slice(1).map((b,i)=>pointDistance(node.point,outer[i],b)))>node.radius+0.25;
 }).sort((a,b)=>(lengths.get(b.edges[0].id)??0)-(lengths.get(a.edges[0].id)??0)).slice(0,7);
 const outerEdges=outer.slice(1).map((b,i)=>({a:outer[i],b,length:distance(outer[i],b)})).sort((a,b)=>b.length-a.length);
 const unpack=polygons=>{
  const rings=[],reserved=[];let holes=0;
  for(const polygon of polygons){holes+=polygon.length-1;const ring=polygon[0].map(([x,y])=>({x:x+origin.x,y:y+origin.y}));if(polygonArea(ring)<minPartArea)reserved.push(ring);else rings.push(ring);}
  return {rings,reserved,holes};
 };
 const connectorsFor=node=>{
  const edge=node.edges[0],other=distance(node.point,edge.a)<0.01?edge.b:edge.a,len=distance(node.point,other),ux=(node.point.x-other.x)/len,uy=(node.point.y-other.y)/len;
  const directions=[];
  const add=(x,y)=>{const l=Math.hypot(x,y);if(l<0.1)return;x/=l;y/=l;if(x*ux+y*uy<-0.75)return;if(directions.some(d=>d.x*x+d.y*y>0.996))return;directions.push({x,y});};
  add(ux,uy);add(-uy,ux);add(uy,-ux);
  for(const boundary of outerEdges.slice(0,4)){const x=boundary.b.x-boundary.a.x,y=boundary.b.y-boundary.a.y;add(x,y);add(-x,-y);}
  const options=[];
  for(const direction of directions){
   const far={x:node.point.x+direction.x*reach,y:node.point.y+direction.y*reach};let best=null;
   for(const boundary of outerEdges){const crossing=hit(node.point,far,boundary.a,boundary.b);if(crossing&&(!best||crossing.t<best.t))best=crossing;}
   for(const segment of segments){if(segment===edge)continue;const crossing=hit(node.point,far,segment.a,segment.b);if(crossing&&distance(node.point,crossing.point)>node.radius*2&&(!best||crossing.t<best.t))best=crossing;}
   if(best&&distance(node.point,best.point)>node.radius*1.5)options.push({start:node.point,end:best.point,length:distance(node.point,best.point)});
  }
  return options.slice(0,STREET_STRUCTURE_LIMITS.laneConnectors);
 };
 const complete=[],base=unpack(land);
 let beam=[{land,seams:[],...base,score:0}];
 if(!base.holes&&base.rings.length>=2&&base.rings.length<=STREET_STRUCTURE_LIMITS.maximumPieces)complete.push({...beam[0],score:cost(base.rings)+endpoints.length*0.08});
 for(let level=0;level<endpoints.length;level++){
  const options=connectorsFor(endpoints[level]),expanded=[];
  for(const state of beam)for(const connector of options){
   // Continue a few millimetres past the hit. A floating-point intersection
   // 1e-14 m short of an outer edge otherwise leaves the two faces connected.
   const dx=connector.end.x-connector.start.x,dy=connector.end.y-connector.start.y,len=Math.hypot(dx,dy);
   const beyond={x:connector.end.x+dx/len*.02,y:connector.end.y+dy/len*.02};
   let result;try{result=polygonClipping.difference(state.land,strip(connector.start,beyond,0.01));}catch{continue;}
   const parts=unpack(result);if(!parts.rings.length||parts.rings.length>STREET_STRUCTURE_LIMITS.maximumPieces)continue;
   const seams=[...state.seams,{start:{x:connector.start.x+origin.x,y:connector.start.y+origin.y},end:{x:connector.end.x+origin.x,y:connector.end.y+origin.y}}];
   const score=cost(parts.rings)+parts.holes*0.30+(endpoints.length-level-1)*0.08;
   expanded.push({land:result,seams,...parts,score});
  }
  expanded.sort((a,b)=>a.score-b.score);beam=expanded.slice(0,STREET_STRUCTURE_LIMITS.splitBeam);
  for(const state of beam)if(!state.holes&&state.rings.length>=2)complete.push(state);
  if(!beam.length)break;
 }
 const unique=[],keys=new Set();
 for(const plan of complete.sort((a,b)=>a.score-b.score)){
  const key=plan.rings.map(r=>polygonArea(r).toFixed(1)).sort().join('|');if(keys.has(key))continue;keys.add(key);
  unique.push({rings:plan.rings,parts:plan.rings.length,cost:plan.score,kind:'lane-partition',seams:plan.seams,reservedRings:plan.reserved,
   splitLevels:plan.seams.map(seam=>({type:'lane-continuation',...seam}))});
  if(unique.length>=maxPlans)break;
 }
 return unique;
}
