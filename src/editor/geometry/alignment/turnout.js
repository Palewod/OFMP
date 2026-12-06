import { advance, sampleAlignment, wrapAngle, distance } from './alignment.js';
import { nativePrepareSegments, nativeDisposeSegments, nativeNearestSegments, nativeTransverseSegments } from '../../../geometry-native/index.mjs';
export const TURNOUT_RADII = Object.freeze({ 9: 180, 12: 350, 18: 1100, 30: 2700, 42: 5000, 62: 8200 });
// Representative circular guide radii; frog number alone does not specify
// every turnout design. NRA 2006 technical regulations, table 31; the
// larger profiles use the circular part of table 1 in He Huawu (2009),
// Technical studies on high-speed turnouts for China railways. The present
// map tool uses guide circles rather than the complete manufactured layout.
export const TURNOUT_SOURCE = 'https://www.nra.gov.cn/xxgk/gkml/ztjg/gfzd/bmgz/202206/t20220624_327439.shtml';
export const HIGH_SPEED_TURNOUT_SOURCE = 'https://www.engineering.org.cn/sscae/EN/1160099903294726535';
export function measuredPath(points) {
  let length = 0;
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      l = distance(a, b);
    if (l > 1e-8) {
      segments.push({ a, b, length: l, station: length, heading: Math.atan2(b.y - a.y, b.x - a.x), index: i - 1 });
      length += l;
    }
  }
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    bounds.minX = Math.min(bounds.minX, p.x);
    bounds.minY = Math.min(bounds.minY, p.y);
    bounds.maxX = Math.max(bounds.maxX, p.x);
    bounds.maxY = Math.max(bounds.maxY, p.y);
  }
  return { segments, length, bounds };
}
export function pathPose(path, s) {
  s = Math.max(0, Math.min(path.length, s));
  let lo = 0,
    hi = path.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path.segments[mid].station + path.segments[mid].length < s) lo = mid + 1;
    else hi = mid;
  }
  const p = path.segments[lo];
  return {
    x: p.a.x + Math.cos(p.heading) * (s - p.station),
    y: p.a.y + Math.sin(p.heading) * (s - p.station),
    angle: p.heading,
    station: s,
  };
}
const pathTrees=new WeakMap();
const nativePathTrees = new WeakMap();
let pathQueryScope = null;
export function withPathQueryScope(callback) {
  const previous = pathQueryScope, created = new Set();
  pathQueryScope = created;
  try { return callback(); }
  finally { pathQueryScope = previous; for (const prepared of created) nativeDisposeSegments(prepared); }
}
function nativePathTree(path) {
  let prepared = nativePathTrees.get(path);
  if (prepared?.nativeHandle) return prepared;
  prepared = nativePrepareSegments(path.segments, { preserveRecords: true, minimumCount: 8 });
  if (prepared) { nativePathTrees.set(path, prepared); pathQueryScope?.add(prepared); }
  return prepared;
}
function pathTree(path){
  if(pathTrees.has(path))return pathTrees.get(path);
  const build=(from,to)=>{
    const node={from,to,minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
    const include=p=>{node.minX=Math.min(node.minX,p.minX);node.minY=Math.min(node.minY,p.minY);node.maxX=Math.max(node.maxX,p.maxX);node.maxY=Math.max(node.maxY,p.maxY);};
    if(to-from>8){const mid=(from+to)>>1;node.left=build(from,mid);node.right=build(mid,to);include(node.left);include(node.right);}
    else for(let i=from;i<to;i++){const s=path.segments[i];include({minX:Math.min(s.a.x,s.b.x),minY:Math.min(s.a.y,s.b.y),maxX:Math.max(s.a.x,s.b.x),maxY:Math.max(s.a.y,s.b.y)});}
    return node;
  };
  const root=build(0,path.segments.length);pathTrees.set(path,root);return root;
}
export function pathLineSegments(path,pose,normal,limit){
  if(path.segments.length<24)return path.segments;
  const tx=-normal.y,ty=normal.x,out=[];
  const visit=node=>{
    const x=(node.minX+node.maxX)/2-pose.x,y=(node.minY+node.maxY)/2-pose.y,hx=(node.maxX-node.minX)/2,hy=(node.maxY-node.minY)/2;
    if(Math.abs(x*tx+y*ty)>Math.abs(tx)*hx+Math.abs(ty)*hy+1e-7||Math.abs(x*normal.x+y*normal.y)>limit+Math.abs(normal.x)*hx+Math.abs(normal.y)*hy)return;
    if(node.left){visit(node.left);visit(node.right);}else for(let i=node.from;i<node.to;i++)out.push(path.segments[i]);
  };
  visit(pathTree(path));return out;
}
export function pathTransverseSegments(path, pose, normal, limit) {
  if (path.segments.length >= 8) {
    const prepared = nativePathTree(path);
    const candidates = prepared && nativeTransverseSegments(prepared, pose, normal, limit);
    if (candidates) return candidates;
  }
  return pathLineSegments(path, pose, normal, limit);
}
export function pathBoxSegments(path,box){
  const out=[];
  const visit=node=>{
    if(node.maxX<box.minX||node.minX>box.maxX||node.maxY<box.minY||node.minY>box.maxY)return;
    if(node.left){visit(node.left);visit(node.right);}
    else for(let i=node.from;i<node.to;i++){
      const s=path.segments[i];
      if(Math.max(s.a.x,s.b.x)>=box.minX&&Math.min(s.a.x,s.b.x)<=box.maxX&&Math.max(s.a.y,s.b.y)>=box.minY&&Math.min(s.a.y,s.b.y)<=box.maxY)out.push(s);
    }
  };
  visit(pathTree(path));return out;
}
export function pathHit(path, q) {
  let best = null;
  const check=p=>{
    const t = Math.max(
      0,
      Math.min(1, ((q.x - p.a.x) * (p.b.x - p.a.x) + (q.y - p.a.y) * (p.b.y - p.a.y)) / p.length ** 2),
    );
    const at = {x:p.a.x+(p.b.x-p.a.x)*t,y:p.a.y+(p.b.y-p.a.y)*t,angle:p.heading,station:p.station+t*p.length},
      d = distance(q, at);
    if (!best || d < best.d || d===best.d&&p.index<best.index) best = { ...at, d, index: p.index };
  };
  const prepared = path.segments.length >= 8 && nativePathTree(path), candidates = prepared && nativeNearestSegments(prepared, q);
  if (candidates?.length) { for (const p of candidates) check(p); return best; }
  if(path.segments.length<24){for(const p of path.segments)check(p);return best;}
  const boxDistance=node=>Math.hypot(Math.max(0,node.minX-q.x,q.x-node.maxX),Math.max(0,node.minY-q.y,q.y-node.maxY));
  const visit=node=>{
    if(boxDistance(node)>(best?.d??Infinity))return;
    if(node.left){
      const a=boxDistance(node.left)<=boxDistance(node.right)?node.left:node.right,b=a===node.left?node.right:node.left;visit(a);visit(b);
    }else for(let i=node.from;i<node.to;i++)check(path.segments[i]);
  };
  visit(pathTree(path));
  return best;
}
const normal = (a) => ({ x: -Math.sin(a), y: Math.cos(a) });
function arc(start, end, heading, k, station = 0) {
  const n = normal(heading),
    c = { x: start.x + n.x / k, y: start.y + n.y / k };
  let angle = wrapAngle(Math.atan2(end.y - c.y, end.x - c.x) - Math.atan2(start.y - c.y, start.x - c.x));
  if (angle * k < 0) angle += Math.sign(k) * Math.PI * 2;
  if (Math.abs(angle) > Math.PI * 0.95) return null;
  return { type: 'arc', x: start.x, y: start.y, heading, k0: k, k1: k, length: angle / k, station };
}
function joinedArcs(a, b, r, sign) {
  const na = normal(a.angle),
    nb = normal(b.angle),
    ca = { x: a.x + na.x * r * sign, y: a.y + na.y * r * sign },
    cb = { x: b.x - nb.x * r * sign, y: b.y - nb.y * r * sign };
  const m = { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 },
    first = arc(a, m, a.angle, sign / r);
  if (!first) return null;
  const pose = advance({ x: a.x, y: a.y, angle: a.angle }, first.length, first.k0),
    second = arc(m, b, pose.angle, -sign / r, first.length);
  if (!second) return null;
  const end = advance(pose, second.length, second.k0);
  if (distance(end, b) > 0.005 || Math.abs(wrapAngle(end.angle - b.angle)) > 1e-4) return null;
  return { pieces: [first, second], length: first.length + second.length };
}
// Biarcs provide tangent contacts on curved hosts without forcing two
// equal-radius circle centres to satisfy an impossible straight-track layout.
function biarc(a, b, ratio = 1) {
  const vx = b.x - a.x,
    vy = b.y - a.y,
    t0 = { x: Math.cos(a.angle), y: Math.sin(a.angle) },
    t1 = { x: Math.cos(b.angle), y: Math.sin(b.angle) };
  const aa = 2 * ratio * (1 - t0.x * t1.x - t0.y * t1.y),
    bb = 2 * (vx * (t0.x + ratio * t1.x) + vy * (t0.y + ratio * t1.y)),
    cc = -vx * vx - vy * vy;
  const d = Math.abs(aa) < 1e-10 ? -cc / bb : (2 * cc) / (-bb - Math.sqrt(bb * bb - 4 * aa * cc));
  if (!(d > 0 && Number.isFinite(d))) return null;
  const m = { x: (ratio * a.x + b.x + ratio * d * (t0.x - t1.x)) / (1 + ratio),
    y: (ratio * a.y + b.y + ratio * d * (t0.y - t1.y)) / (1 + ratio) };
  const part = (start, end, heading) => {
    const dx = end.x - start.x,
      dy = end.y - start.y,
      n = normal(heading),
      k = (2 * (dx * n.x + dy * n.y)) / (dx * dx + dy * dy);
    if (Math.abs(k) < 1e-12)
      return { type: 'line', x: start.x, y: start.y, heading, k0: 0, k1: 0, length: distance(start, end), station: 0 };
    return arc(start, end, heading, k);
  };
  const first = part(a, m, a.angle),
    reverse = part(b, m, b.angle + Math.PI);
  if (!first || !reverse) return null;
  const mid = advance({ x: b.x, y: b.y, angle: b.angle + Math.PI }, reverse.length, reverse.k0);
  const second = {
    ...reverse,
    x: m.x,
    y: m.y,
    heading: mid.angle + Math.PI,
    k0: -reverse.k0,
    k1: -reverse.k1,
    station: first.length,
  };
  const end = advance({ x: m.x, y: m.y, angle: second.heading }, second.length, second.k0);
  const join = advance({ x: a.x, y: a.y, angle: a.angle }, first.length, first.k0);
  if (distance(end, b) > 0.005 || Math.abs(wrapAngle(join.angle - second.heading)) > 1e-5) return null;
  return { pieces: [first, second], length: first.length + second.length };
}
export function crossover(a, b, q, r = 350, direction = 1, options = {}) {
  if (!(r >= 5 && r <= 1e6)) return null;
  const ah = pathHit(a.path, q),
    bh = pathHit(b.path, q);
  if (!ah || !bh) return null;
  let da = direction,
    db = Math.cos(ah.angle - bh.angle) >= 0 ? direction : -direction;
  if (Math.abs(Math.cos(ah.angle - bh.angle)) < 0.8) return null;
  const terminalA = options.fixedStart || ((ah.station < 1e-5 || ah.station > a.path.length - 1e-5) && ah.d > 2);
  const terminalB = !terminalA&&(bh.station < 1e-5 || bh.station > b.path.length - 1e-5) && bh.d > 2;
  const coefficientA=terminalB?1:terminalA?0:.5,coefficientB=terminalA?1:terminalB?0:.5;
  const maximum=Math.min(coefficientA?(da>0?ah.station:a.path.length-ah.station)/coefficientA:Infinity,coefficientB?(db>0?b.path.length-bh.station:bh.station)/coefficientB:Infinity);
  const pose = (rail, hit, dir, s) => {
    const p = pathPose(rail.path, s);
    return { ...p, angle: p.angle + (dir < 0 ? Math.PI : 0) };
  };
  const calc = (span) => {
    if(span>maximum+1e-7)return null;
    const pa = pose(a, ah, da, ah.station - da * span * (terminalB ? 1 : terminalA ? 0 : 0.5)),
      pb = pose(b, bh, db, bh.station + db * span * (terminalA ? 1 : terminalB ? 0 : 0.5));
    const n = normal(pa.angle),
      delta = { x: pb.x - pa.x, y: pb.y - pa.y },
      sign = Math.sign(delta.x * n.x + delta.y * n.y) || 1,
      na = normal(pa.angle),
      nb = normal(pb.angle);
    const f =
      Math.hypot(pb.x - nb.x * r * sign - pa.x - na.x * r * sign, pb.y - nb.y * r * sign - pa.y - na.y * r * sign) -
      2 * r;
    return { pa, pb, sign, f };
  };
  const finish = (alignment, v, approximate = false) => ({
    ...alignment,
    points: sampleAlignment(alignment),
    sources: [a.id, b.id],
    radius: r,
    direction,
    approximate,
    center: { x: (v.pa.x + v.pb.x) / 2, y: (v.pa.y + v.pb.y) / 2 },
    contacts: [
      { id: a.id, ...v.pa },
      { id: b.id, ...v.pb },
    ],
  });
  const curved = () => {
    const gap = distance(ah, bh),
      nominal = 2 * Math.sqrt(Math.max(1, r * gap - (gap * gap) / 4));
    let best = null;
    // A single coarse candidate was easy to miss when a large-radius turnout
    // landed between the old samples.  Keep this as one solve (rather than a
    // user-visible list of candidates), but sample the contact span densely
    // enough to find the nearby biarc approximation.
    for (const factor of [0.45, 0.6, 0.75, 0.875, 1, 1.125, 1.25, 1.5, 1.75, 2]) {
      // A long-radius turnout often needs more contact length than the
      // available rail provides.  Evaluate the boundary instead of dropping
      // every candidate as out of range; the resulting biarc is then marked
      // approximate and remains subject to the normal collision checks.
      const v = calc(Math.min(maximum, nominal * factor)),
        fit = v&&biarc(v.pa, v.pb);
      if (!fit || fit.length < nominal * 0.55 || fit.length > nominal * 2.1) continue;
      const score =
        Math.abs(Math.log(fit.length / nominal)) +
        fit.pieces.reduce((s, p) => s + Math.abs(Math.log(Math.max(1e-9, Math.abs(p.k0) * r))), 0) * 0.15;
      if (best && score >= best.score) continue;
      const value = finish(fit, v, true);
      if (!options.validate || options.validate(value)) best = { score, value };
    }
    if (best) return best.value;

    // Symmetric contacts exhaust the shorter side of a host first. Search a
    // common longitudinal shift as well, without moving a fixed terminal or
    // silently reversing the requested turnout. The biarc still joins both
    // host tangents exactly; only its guide radii and length are approximate.
    const bounds = (rail, hit, dir) => dir > 0
      ? [-hit.station, rail.path.length - hit.station]
      : [hit.station - rail.path.length, hit.station];
    const [aMin, aMax] = bounds(a, ah, da), [bMin, bMax] = bounds(b, bh, db);
    for (const ratio of [1, .5, 2, .25, 4]) {
      for (const factor of [1, .875, 1.125, .75, 1.25, .6, 1.5, .45, 1.75, 2]) {
        const span = nominal * factor;
        const low = Math.max(aMin + span * coefficientA, bMin - span * coefficientB);
        const high = Math.min(aMax + span * coefficientA, bMax - span * coefficientB);
        if (low > high + 1e-8 || ((terminalA || terminalB) && (low > 0 || high < 0))) continue;
        const shifts = terminalA || terminalB ? [0]
          : [0, -.25, .25, -.5, .5, -.75, .75].map(f => Math.max(low, Math.min(high, nominal * f)));
        for (const shift of new Set(shifts)) {
          const pa = pose(a, ah, da, ah.station + da * (shift - span * coefficientA));
          const pb = pose(b, bh, db, bh.station + db * (shift + span * coefficientB));
          const fit = biarc(pa, pb, ratio);
          if (!fit || fit.length < nominal * .4 || fit.length > nominal * 2.1) continue;
          // Avoid loops and disproportionate bulges even when a tangent biarc
          // exists mathematically. Collision/level validation remains mandatory.
          if (fit.length > distance(pa, pb) * 1.15) continue;
          const score = Math.abs(Math.log(fit.length / nominal)) +
            .35 * fit.pieces.reduce((sum, p) => sum + Math.abs(Math.log(Math.max(1e-9, Math.abs(p.k0) * r))), 0) +
            .1 * Math.abs(shift) / nominal;
          if (best && score >= best.score) continue;
          const value = finish(fit, { pa, pb }, true);
          if (!options.validate || options.validate(value)) best = { score, value };
        }
      }
      if (ratio === 1 && best) break;
    }
    return best?.value || null;
  };
  let lo = 0,
    hi = Math.min(maximum,Math.max(10, Math.sqrt(Math.max(1, Math.abs(ah.d - bh.d)) * r) * 3)),
    left = calc(0),
    right = calc(hi);
  for (let i = 0; i < 12 && right.f < 0; i++) {
    if(hi>=maximum)break;
    hi = Math.min(maximum,hi*1.5);
    right = calc(hi);
  }
  if (left.f > 0 || right.f < 0) {
    const approximate = curved();
    if (approximate) return approximate;
    // The two source paths can be digitised in opposite node directions.
    // In that case one requested travel direction may run into the first
    // sampled endpoint even though the same physical, bidirectional turnout
    // is valid when traversed from the other end.  Reuse that geometry and
    // retain the requested direction in the metadata; this is a geometric
    // fallback, not a relaxation of level or crossing validation.
    if (options.allowReverse !== false) {
      const reverse = crossover(a, b, q, r, -direction, { ...options, allowReverse: false });
      if (reverse) return { ...reverse, direction, approximate: true };
    }
    return null;
  }
  for (let i = 0; i < 45; i++) {
    const mid = (lo + hi) / 2,
      v = calc(mid);
    if (v.f > 0) hi = mid;
    else lo = mid;
  }
  const v = calc((lo + hi) / 2),
    alignment = joinedArcs(v.pa, v.pb, r, v.sign);
  const exact = alignment && finish(alignment, v);
  if (exact && (!options.validate || options.validate(exact))) return exact;
  const approximate = curved();
  if (approximate) return approximate;
  if (options.allowReverse !== false) {
    const reverse = crossover(a, b, q, r, -direction, { ...options, allowReverse: false });
    if (reverse) return { ...reverse, direction, approximate: true };
  }
  return null;
}
export function branchTurnout(rail, q, r = 350, direction = 1) {
  if (!(r >= 5 && r <= 1e6)) return null;
  const hit = pathHit(rail.path, q);
  if (!hit || hit.d < 0.05 || hit.d > 2 * r) return null;
  const estimate = Math.sqrt(Math.max(0, 2 * r * hit.d - hit.d ** 2));
  let best = null;
  for (let sign of [-1, 1]) {
    const f = (s) => {
      const p = pathPose(rail.path, s),
        angle = p.angle + (direction < 0 ? Math.PI : 0),
        n = normal(angle);
      return { p: { ...p, angle }, error: Math.hypot(q.x - p.x - sign * r * n.x, q.y - p.y - sign * r * n.y) - r };
    };
    const center = hit.station - direction * estimate,
      extent = Math.max(20, estimate * 0.8);
    let previous = f(Math.max(0, center - extent)),
      previousS = Math.max(0, center - extent);
    for (let i = 1; i <= 40; i++) {
      let s = Math.min(rail.path.length, Math.max(0, center - extent + (extent * 2 * i) / 40)),
        next = f(s);
      if (next.error * previous.error <= 0) {
        let lo = previousS,
          hi = s;
        for (let j = 0; j < 40; j++) {
          let m = (lo + hi) / 2,
            v = f(m);
          if (v.error * previous.error <= 0) hi = m;
          else lo = m;
        }
        const at = f((lo + hi) / 2).p,
          piece = arc(at, q, at.angle, sign / r);
        if (piece && (!best || piece.length < best.length))
          best = { pieces: [piece], length: piece.length, contacts: [{ id: rail.id, ...at }] };
      }
      previous = next;
      previousS = s;
    }
  }
  return best ? { ...best, points: sampleAlignment(best), sources: [rail.id], radius: r, direction, center: q } : null;
}
