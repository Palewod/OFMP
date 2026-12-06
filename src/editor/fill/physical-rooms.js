import { clip, polygon, points, contains } from './geometry.js';
import { prepareSegments, nearbySegments, hasNearbySegments } from '../../building/src/prepared-ring.mjs';
// Boolean work is partitioned, not the resulting parcel. Dissolving the
// cell edges returns the exact same connected components and holes as one
// global subtraction; cells never become selectable fake blocks.
export function physicalRooms(width, height, masks, cellSize = 1024, origin = { x: 0, y: 0 }) {
  const rectangle = (x, y, w, h) =>
    polygon([
      [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ],
    ]);
  const canvas = [rectangle(origin.x, origin.y, width, height)];
  return differenceInCells(canvas, masks, cellSize);
}
export function differenceInCells(canvas, masks, cellSize = 1024) {
  if (!masks.length) return canvas;
  if (masks.length < 40) return clip.difference(canvas, masks);
  const outlines=points(canvas),indexedContainment=masks.length>256&&outlines.reduce((n,poly)=>n+poly.reduce((m,ring)=>m+ring.length,0),0)>16384;
  const boundary=prepareSegments(outlines.flatMap((poly,pi)=>poly.flatMap((ring,ri)=>ring.slice(1).map((b,i)=>indexedContainment?{a:ring[i],b,pi,ri}:{a:ring[i],b}))));
  const inside=q=>{
    if(!indexedContainment)return outlines.some(rings=>contains(rings,q));
    const parity=new Map();
    for(const {a,b,pi,ri}of nearbySegments(boundary,{minX:q.x,maxX:boundary.box.maxX+1,minY:q.y,maxY:q.y}))
      if((a.y>q.y)!==(b.y>q.y)&&q.x<((b.x-a.x)*(q.y-a.y))/(b.y-a.y||1e-12)+a.x){
        let rings=parity.get(pi);if(!rings)parity.set(pi,rings=new Set());
        if(rings.has(ri))rings.delete(ri);else rings.add(ri);
      }
    return [...parity.values()].some(rings=>rings.has(0)&&rings.size===1);
  };
  // Constraints wholly inside an existing hole cannot change the result. A
  // boundary-free box has a constant inside/outside classification, so this
  // proof also handles masks surrounding a complete small component safely.
  masks=masks.filter(mask=>{
    const box={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
    for(const ring of mask)for(const [x,y]of ring){box.minX=Math.min(box.minX,x);box.minY=Math.min(box.minY,y);box.maxX=Math.max(box.maxX,x);box.maxY=Math.max(box.maxY,y);}
    box.minX-=.002;box.minY-=.002;box.maxX+=.002;box.maxY+=.002;
    if(hasNearbySegments(boundary,box))return true;
    const q=mask[0]?.[0];return q&&inside({x:q[0],y:q[1]});
  });
  if (!masks.length) return canvas;
  if (masks.length < 40) return clip.difference(canvas, masks);
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const poly of canvas)
    for (const ring of poly)
      for (const [x, y] of ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
  if (!Number.isFinite(minX)) return [];
  const origin = { x: minX, y: minY },
    width = maxX - minX,
    height = maxY - minY;
  if (width <= 0 || height <= 0) return [];
  const rectangle = (x, y, w, h) =>
    polygon([
      [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ],
    ]);
  const columns = Math.ceil(width / cellSize),
    rows = Math.ceil(height / cellSize),
    cells = new Map();
  for (const mask of masks) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const ring of mask)
      for (const [x, y] of ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    for (
      let row = Math.max(0, Math.floor((minY - origin.y) / cellSize));
      row <= Math.min(rows - 1, Math.floor((maxY - origin.y) / cellSize));
      row++
    )
      for (
        let col = Math.max(0, Math.floor((minX - origin.x) / cellSize));
        col <= Math.min(columns - 1, Math.floor((maxX - origin.x) / cellSize));
        col++
      ) {
        const key = row * columns + col;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(mask);
      }
  }
  const free = new Map();
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < columns; col++) {
      const localX = col * cellSize,
        localY = row * cellSize,
        x = origin.x + localX,
        y = origin.y + localY,
        w = Math.min(cellSize, width - localX),
        h = Math.min(cellSize, height - localY),
        tile = [rectangle(x, y, w, h)],
        localMasks = cells.get(row * columns + col) || [];
      // A non-zero clipping set represents the union of these constraints.
      // Intersect them in one sweep, rather than one sweep per road segment
      // followed by another union of the same overlapping fragments.
      free.set(row * columns + col, localMasks.length ? clip.intersection(tile, localMasks) : []);
    }
  // Merge neighbours along a balanced spatial tree. Feeding every tile to a
  // single sweep spends quadratic work resolving already known shared edges.
  const merge = (x, y, w, h) => {
    if (w === 1 && h === 1) return free.get(y * columns + x);
    if (w >= h) {
      const half = Math.floor(w / 2);
      return clip.union(merge(x, y, half, h), merge(x + half, y, w - half, h));
    }
    const half = Math.floor(h / 2);
    return clip.union(merge(x, y, w, half), merge(x, y + half, w, h - half));
  };
  return clip.difference(canvas, merge(0, 0, columns, rows));
}
