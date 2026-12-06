import './vendor/clipper.js';
import { nativePaths } from '../../geometry-native/index.mjs';
import { polygonArea, pointInRing } from './geometry.mjs';
const C = globalThis.ClipperLib,
  SCALE = 1000;
const firstPoint = (value) =>
  !Array.isArray(value) || !value.length ? null : typeof value[0] === 'number' ? value : firstPoint(value[0]);
const gridOrigin = (point) => point && point.map(value=>Math.round(value*SCALE)/SCALE);
// Integer clipping and offsetting share one millimetre grid. In particular,
// dense touching building buffers never pass through a floating sweep union.
function paths(geometry, origin) {
  const polygons = typeof geometry?.[0]?.[0]?.[0] === 'number' ? [geometry] : geometry;
  return polygons
    .flatMap((poly) =>
      poly.map((ring, i) => {
        const path = ring.map(([x, y]) => ({
          X: Math.round((x - origin[0]) * SCALE),
          Y: Math.round((y - origin[1]) * SCALE),
        }));
        if (C.Clipper.Orientation(path) !== (i === 0)) path.reverse();
        return path;
      }),
    )
    .filter((r) => r.length >= 3);
}
function fromTree(tree, origin) {
  const ring = (path) => {
    const r = path.map((p) => [p.X / SCALE + origin[0], p.Y / SCALE + origin[1]]);
    return r.length ? [...r, [...r[0]]] : [];
  };
  return C.JS.PolyTreeToExPolygons(tree).map((p) => [ring(p.outer), ...p.holes.map(ring)]);
}
// Parent linkage is not required while the sweep joins contours. Constructing
// a PolyTree there repeatedly walks every output record after each join. Build
// the same hole ownership once, after clipping, using integer bounding boxes.
function fromPaths(result, origin) {
  const record = path => {
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for(const p of path){minX=Math.min(minX,p.X);minY=Math.min(minY,p.Y);maxX=Math.max(maxX,p.X);maxY=Math.max(maxY,p.Y);}
    const ring=path.map(p=>[p.X/SCALE+origin[0],p.Y/SCALE+origin[1]]);
    if(ring.length)ring.push([...ring[0]]);
    return {path,ring,minX,minY,maxX,maxY,area:Math.abs(C.Clipper.Area(path))};
  };
  const records=result.filter(path=>path.length>=3).map(record),outers=records.filter(r=>C.Clipper.Orientation(r.path)),holes=records.filter(r=>!C.Clipper.Orientation(r.path));
  for(const outer of outers)outer.rings=[outer.ring];
  for(const hole of holes) {
    let owner=null;
    for(const outer of outers) {
      if(outer.area<hole.area || owner && owner.area<=outer.area || outer.minX>hole.minX || outer.minY>hole.minY || outer.maxX<hole.maxX || outer.maxY<hole.maxY)continue;
      let inside=0;
      for(const point of hole.path){inside=C.Clipper.PointInPolygon(point,outer.path);if(inside!==-1)break;}
      if(inside!==0)owner=outer;
    }
    if(!owner)return null;
    owner.rings.push(hole.ring);
  }
  return outers.map(r=>r.rings);
}
const clip = Object.fromEntries(
  ['union', 'difference', 'intersection', 'xor'].map((name) => [
    name,
    (...inputs) => {
      const origin = gridOrigin(inputs.map(firstPoint).find(Boolean));
      if (!origin) return [];
      if (inputs.length > 2 && name !== 'union' && name !== 'difference')
        return inputs.slice(1).reduce((out, q) => clip[name](out, q), inputs[0]);
      const subjects=name==='union'?inputs.flatMap(g=>paths(g,origin)):paths(inputs[0],origin),
        clips=name==='union'?[]:inputs.slice(1).flatMap(g=>paths(g,origin)),
        operation=C.ClipType[{ union:'ctUnion',difference:'ctDifference',intersection:'ctIntersection',xor:'ctXor' }[name]],
        native=nativePaths(subjects,clips,[operation,0]);
      if(native){const grouped=fromPaths(native,origin);if(grouped)return grouped;}
      const engine = new C.Clipper(), result = [];
      if (name === 'union')
        engine.AddPaths(
          subjects,
          C.PolyType.ptSubject,
          true,
        );
      else {
        engine.AddPaths(subjects, C.PolyType.ptSubject, true);
        engine.AddPaths(
          clips,
          C.PolyType.ptClip,
          true,
        );
      }
      engine.Execute(operation,
        result,
        C.PolyFillType.pftNonZero,
        C.PolyFillType.pftNonZero,
      );
      const grouped=fromPaths(result,origin);
      if(grouped)return grouped;
      const tree=new C.PolyTree();
      engine.Execute(operation,tree,C.PolyFillType.pftNonZero,C.PolyFillType.pftNonZero);
      return fromTree(tree,origin);
    },
  ]),
);
export const close = (ring) =>
  !ring.length ? [] : ring[0].x === ring.at(-1).x && ring[0].y === ring.at(-1).y ? ring : [...ring, { ...ring[0] }];
// Land edits require simple contours. Standard Clipper unions may legally
// return a contour which touches itself at a vertex; split that contact into
// separate real polygons instead of letting a diagonal slit reach the editor.
export function simpleGeometry(geometry) {
  const origin=gridOrigin(firstPoint(geometry));if(!origin)return [];
  const native=nativePaths(paths(geometry,origin),[],[C.ClipType.ctUnion,1]);
  if(native){const grouped=fromPaths(native,origin);if(grouped)return grouped;}
  const engine=new C.Clipper(),result=[];engine.StrictlySimple=true;
  engine.AddPaths(paths(geometry,origin),C.PolyType.ptSubject,true);
  engine.Execute(C.ClipType.ctUnion,result,C.PolyFillType.pftNonZero,C.PolyFillType.pftNonZero);
  const grouped=fromPaths(result,origin);
  if(grouped)return grouped;
  const tree=new C.PolyTree();engine.Execute(C.ClipType.ctUnion,tree,C.PolyFillType.pftNonZero,C.PolyFillType.pftNonZero);
  return fromTree(tree,origin);
}
export const polygon = (rings) => rings.map((r) => close(r).map((q) => [q.x, q.y]));
export const points = (geometry) => geometry.map((poly) => poly.map((r) => r.map(([x, y]) => ({ x, y }))));
// Remove sub-precision backtracking spikes created where several integer
// cuts meet. Unlike a general simplification, this only cleans neighbouring
// vertices and collinear slits; it does not regularize the selected parcel.
export function cleanPrecision(rings, tolerance = 0.02) {
  return rings.map((ring) => {
    const open = close(ring).slice(0, -1);
    for (let changed = true; changed && open.length > 3;) {
      changed = false;
      for (let i = 0; i < open.length; i++) {
        const a = open[(i + open.length - 1) % open.length],
          b = open[i],
          c = open[(i + 1) % open.length];
        if (Math.hypot(a.x - c.x, a.y - c.y) <= tolerance && Math.hypot(a.x - b.x, a.y - b.y) > tolerance * 2) {
          open.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    return close(open);
  });
}
const coordinateRingArea = (ring) => {
  if(ring.length<3)return 0;
  const [x,y]=ring[0];let sum=0;
  for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];sum+=(a[0]-x)*(b[1]-y)-(b[0]-x)*(a[1]-y);}
  return Math.abs(sum/2);
};
export const area = (geometry) => geometry.reduce((sum,rings)=>{
  let holes=0;for(let i=1;i<rings.length;i++)holes+=coordinateRingArea(rings[i]);
  return sum+coordinateRingArea(rings[0])-holes;
},0);
export const contains = (poly, q) => pointInRing(q, poly[0]) && !poly.slice(1).some((r) => pointInRing(q, r));
export function stroke(a, b, radius) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-8 || radius <= 0) return [];
  const nx = (-(b.y - a.y) / length) * radius,
    ny = ((b.x - a.x) / length) * radius;
  return [
    [
      [
        [a.x + nx, a.y + ny],
        [b.x + nx, b.y + ny],
        [b.x - nx, b.y - ny],
        [a.x - nx, a.y - ny],
        [a.x + nx, a.y + ny],
      ],
    ],
  ];
}
// Physical line footprints, including their rounded endpoints. Topological
// faces still use centre lines; only their buildable interiors use this mask.
export function lineBuffer(ring, radius, {startCap='round',endCap='round'}={}) {
  if (ring.length < 2 || radius <= 0) return [];
  const bothButt=startCap==='butt'&&endCap==='butt';
  if(bothButt&&ring.length===2)return stroke(ring[0],ring[1],radius);
  const origin = gridOrigin([ring[0].x, ring[0].y]),
    input=ring.map(p=>({X:Math.round((p.x-origin[0])*SCALE),Y:Math.round((p.y-origin[1])*SCALE)})),
    native=nativePaths([input],null,[radius*SCALE,2,0.05*SCALE,1,bothButt?2:4]);
  let result=native?fromPaths(native,origin):null;
  if(!result){
    const engine=new C.ClipperOffset(2,0.05*SCALE),solution=[];
    engine.AddPath(input,C.JoinType.jtRound,bothButt?C.EndType.etOpenButt:C.EndType.etOpenRound);
    engine.Execute(solution,radius*SCALE);result=fromPaths(solution,origin);
    if(!result){const tree=new C.PolyTree();engine.Execute(tree,radius*SCALE);result=fromTree(tree,origin);}
  }
  if(!bothButt)for(const [cap,a,b]of [[startCap,ring[0],ring[1]],[endCap,ring.at(-1),ring.at(-2)]])if(cap==='butt'){
    const length=Math.hypot(b.x-a.x,b.y-a.y);if(!length)continue;
    const nx=-(b.y-a.y)/length,ny=(b.x-a.x)/length,dx=(a.x-b.x)/length,dy=(a.y-b.y)/length,pad=radius+0.01;
    const mask=polygon([[{x:a.x+nx*pad,y:a.y+ny*pad},{x:a.x-nx*pad,y:a.y-ny*pad},{x:a.x-nx*pad+dx*pad,y:a.y-ny*pad+dy*pad},{x:a.x+nx*pad+dx*pad,y:a.y+ny*pad+dy*pad}]]);
    result=clip.difference(result,[mask]);
  }
  return result;
}
// Buffer complete rings, including hole edges. Erosion followed by dilation
// removes thin tendrils; closing nearby building footprints groups alleys.
export function offset(geometry, radius, { angular = false, miterLimit = angular ? 1000 : 2 } = {}) {
  if (!geometry.length || Math.abs(radius) < 1e-8) return geometry;
  const origin = gridOrigin(firstPoint(geometry));
  // The C++ library numbers EndType differently from its JavaScript port.
  const input=paths(geometry,origin),native=nativePaths(input,null,[radius*SCALE,miterLimit,0.05*SCALE,angular?C.JoinType.jtMiter:C.JoinType.jtRound,0]);
  if(native){const grouped=fromPaths(native,origin);if(grouped)return grouped;}
  const
    engine = new C.ClipperOffset(miterLimit, 0.05 * SCALE),
    result = [];
  engine.AddPaths(
    input,
    angular ? C.JoinType.jtMiter : C.JoinType.jtRound,
    C.EndType.etClosedPolygon,
  );
  engine.Execute(result, radius * SCALE);
  const grouped=fromPaths(result, origin);
  if(grouped)return grouped;
  const tree=new C.PolyTree();engine.Execute(tree,radius*SCALE);return fromTree(tree,origin);
}
export function removeNarrow(geometry, width, options = {}) {
  if (!geometry.length || width <= 0) return geometry;
  const core = offset(geometry, -width / 2, options);
  return core.length ? clip.intersection(geometry, offset(core, width / 2, options)) : [];
}
function pointDistance(q, a, b) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
}
export function simplifyRing(input, tolerance) {
  const ring = close(input),
    open = ring.slice(0, -1);
  if (open.length < 5 || tolerance <= 0) return ring;
  // Start at an extreme point so a closed ring never collapses onto its
  // duplicated endpoint. Iterate rather than recursing on imported outlines.
  let start = 0;
  for (let i = 1; i < open.length; i++) if (open[i].x < open[start].x) start = i;
  const ordered = [...open.slice(start), ...open.slice(0, start), open[start]],
    keep = new Set([0, ordered.length - 1]),
    stack = [[0, ordered.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1,
      best = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = pointDistance(ordered[i], ordered[a], ordered[b]);
      if (d > best) {
        best = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep.add(far);
      stack.push([a, far], [far, b]);
    }
  }
  const result = ordered.filter((_, i) => keep.has(i));
  return result.length >= 4 ? result : ring;
}
export function regularize(geometry, { minWidth = 8, minArea = 40, simplify = 0.7, angular = false } = {}) {
  const opened = removeNarrow(geometry, minWidth, { angular });
  // With no vertex approximation there is nothing to validate by clipping
  // each component against the entire arrangement again.
  if(simplify<=0)return points(opened).filter(poly=>polygonArea(poly[0])>=minArea).map(polygon);
  return points(opened)
    .filter((poly) => polygonArea(poly[0]) >= minArea)
    .map((poly) => {
      const candidate = poly.map((r) => simplifyRing(r, simplify)),
        shape = polygon(candidate);
      // Simplification may not cut across an exclusion hole or escape the raw
      // block. Intersect with the original and keep all surviving components.
      return clip.intersection(shape, opened);
    })
    .flat();
}
export function buildingGroups(features, gap = 10, clearance = 2, {angular=false}={}) {
  const shapes = features.filter((f) => f.role === 'building').map((f) => polygon(f.rings));
  if (!shapes.length) return [];
  const expanded = shapes.map((shape) => offset([shape], gap / 2,{angular}));
  let merged = clip.union(...expanded);
  if (gap > 0) {
    const grouped = offset(merged, -gap / 2, { angular });
    // A miter-limited expansion and contraction can shave off acute corners
    // after two buffers join. Grouping may occupy a gap, but every original
    // footprint still belongs to the occupied ground before adding clearance.
    merged = clip.union([...grouped, ...shapes]);
  }
  return offset(merged, clearance,{angular});
}
export { clip, polygonArea, pointInRing, pointDistance };
