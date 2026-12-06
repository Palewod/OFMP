// Exact segment BVH used by containment checks. Query cost follows nearby
// boundary geometry instead of multiplying every footprint edge by every
// vertex of a detailed OFMP road outline.
import {nativePrepareSegments,nativeSegmentQuery,nativeContains} from '../../geometry-native/index.mjs';
function bounds(items) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.minX);
    minY = Math.min(minY, item.minY);
    maxX = Math.max(maxX, item.maxX);
    maxY = Math.max(maxY, item.maxY);
  }
  return { minX, minY, maxX, maxY };
}
const intersects = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
function build(items) {
  const box = bounds(items);
  if (items.length <= 8) return { ...box, items };
  if(items.length>64)return packed(items,box);
  const axis = box.maxX - box.minX >= box.maxY - box.minY ? 'X' : 'Y';
  const minimum = 'min' + axis,
    maximum = 'max' + axis;
  items.sort((a, b) => a[minimum] + a[maximum] - (b[minimum] + b[maximum]));
  const middle = items.length >> 1;
  return { ...box, left: build(items.slice(0, middle)), right: build(items.slice(middle)) };
}
// Sort a large boundary once in two dimensions, then build bounds bottom-up.
// Segment coordinates and query predicates are unchanged; no outline is
// simplified and every intersecting segment remains eligible.
function packed(items,box){
  const sx=65535/(box.maxX-box.minX||1),sy=65535/(box.maxY-box.minY||1);
  const spread=v=>{v=(v|v<<8)&0x00ff00ff;v=(v|v<<4)&0x0f0f0f0f;v=(v|v<<2)&0x33333333;return(v|v<<1)&0x55555555;};
  const keys=new Uint32Array(items.length),order=new Uint32Array(items.length);
  for(let i=0;i<items.length;i++){
    const a=items[i],x=Math.max(0,Math.min(65535,((a.minX+a.maxX)/2-box.minX)*sx)),y=Math.max(0,Math.min(65535,((a.minY+a.maxY)/2-box.minY)*sy));
    keys[i]=(spread(x)|(spread(y)<<1))>>>0;order[i]=i;
  }
  order.sort((a,b)=>keys[a]-keys[b]||a-b);
  const node=(start,end)=>{
    if(end-start<=8){const values=[];for(let i=start;i<end;i++)values.push(items[order[i]]);return{...bounds(values),items:values};}
    const mid=(start+end)>>1,left=node(start,mid),right=node(mid,end);
    return{minX:Math.min(left.minX,right.minX),minY:Math.min(left.minY,right.minY),maxX:Math.max(left.maxX,right.maxX),maxY:Math.max(left.maxY,right.maxY),left,right};
  };
  return node(0,items.length);
}
export function prepareRing(ring) {
  const segments = [];
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1],
      b = ring[i];
    segments.push({ a, b, index: i - 1 });
  }
  return prepareSegments(segments);
}
export function prepareSegments(items) {
  const native=nativePrepareSegments(items);
  if(native){let fallback=null;Object.defineProperty(native,'tree',{get(){return fallback??=build(native.items);}});return native;}
  const segments = items.map((item, index) => ({
    ...item,
    index: item.index ?? index,
    minX: Math.min(item.a.x, item.b.x),
    minY: Math.min(item.a.y, item.b.y),
    maxX: Math.max(item.a.x, item.b.x),
    maxY: Math.max(item.a.y, item.b.y),
  }));
  return { tree: build(segments), box: bounds(segments) };
}
export function nearbySegments(prepared, box) {
  const native=nativeSegmentQuery(prepared,box);if(native!==null)return native;
  const output = [],
    stack = [prepared.tree];
  while (stack.length) {
    const node = stack.pop();
    if (!intersects(node, box)) continue;
    if (node.items) {
      for (const item of node.items) if (intersects(item, box)) output.push(item);
    } else stack.push(node.left, node.right);
  }
  return output;
}
export function hasNearbySegments(prepared, box) {
  const native=nativeSegmentQuery(prepared,box,1);if(native!==null)return native;
  const stack=[prepared.tree];
  while(stack.length){
    const node=stack.pop();
    if(!intersects(node,box))continue;
    if(node.items){for(const item of node.items)if(intersects(item,box))return true;}
    else stack.push(node.left,node.right);
  }
  return false;
}
// Infinite-line query for exact cross sections. A diagonal line must not
// fetch every edge in its axis-aligned bounding rectangle.
export function segmentsOnLine(prepared,point,dx,dy,end=null){
  const native=nativeSegmentQuery(prepared,{minX:point.x,minY:point.y,maxX:end?.x??0,maxY:end?.y??0},2,dx,dy,!!end);if(native!==null)return native;
  const result=[],stack=[prepared.tree];
  const touches=b=>{if(end&&(b.maxX<Math.min(point.x,end.x)||b.minX>Math.max(point.x,end.x)||b.maxY<Math.min(point.y,end.y)||b.minY>Math.max(point.y,end.y)))return false;const x1=(b.minX-point.x)*dy,x2=(b.maxX-point.x)*dy,y1=-(b.minY-point.y)*dx,y2=-(b.maxY-point.y)*dx;return Math.min(x1,x2)+Math.min(y1,y2)<=1e-8&&Math.max(x1,x2)+Math.max(y1,y2)>=-1e-8};
  while(stack.length){const node=stack.pop();if(!touches(node))continue;if(node.items){for(const item of node.items)if(touches(item))result.push(item);}else stack.push(node.left,node.right);}
  return result;
}
// Parity-only containment, matching pointInRing without a boundary tolerance.
// The index may include the outer boundary and all holes of one polygon.
export function containsPreparedPolygon(prepared,point){
 const native=nativeContains(prepared,point);if(native!==null)return native;
 let inside=false;
 for(const{a,b}of nearbySegments(prepared,{minX:point.x,maxX:prepared.box.maxX+1,minY:point.y,maxY:point.y}))
  if((a.y>point.y)!==(b.y>point.y)&&point.x<((b.x-a.x)*(point.y-a.y))/(b.y-a.y||1e-12)+a.x)inside=!inside;
 return inside;
}
export function pointInPreparedRing(point, prepared, tolerance = 1e-7) {
  const native=nativeContains(prepared,point,tolerance,true);if(native!==null)return native;
  if (prepared.tree.items) {
    let inside = false;
    for (const { a, b, minX, minY, maxX, maxY } of prepared.tree.items) {
      if (
        point.x >= minX - tolerance &&
        point.x <= maxX + tolerance &&
        point.y >= minY - tolerance &&
        point.y <= maxY + tolerance
      ) {
        const dx = b.x - a.x,
          dy = b.y - a.y,
          len = dx * dx + dy * dy,
          t = len ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len)) : 0;
        if (Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) <= tolerance) return true;
      }
      if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
    return inside;
  }
  const near = nearbySegments(prepared, {
    minX: point.x - tolerance,
    maxX: point.x + tolerance,
    minY: point.y - tolerance,
    maxY: point.y + tolerance,
  });
  for (const { a, b } of near) {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len)) : 0;
    if (Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) <= tolerance) return true;
  }
  let inside = false;
  const crossing = nearbySegments(prepared, {
    minX: point.x,
    maxX: prepared.box.maxX + 1,
    minY: point.y,
    maxY: point.y,
  });
  for (const { a, b } of crossing)
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  return inside;
}
