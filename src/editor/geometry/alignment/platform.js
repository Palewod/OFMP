import { simplifyPolylinePoints } from '../simplify-kernel.js';
import { projectSegment } from '../geometry.js';
import { segmentContact, validArea } from '../topology.js';
import { advance, distance, wrapAngle, sampleAlignment } from './alignment.js';
import { measuredPath, pathPose, pathHit, pathBoxSegments, pathTransverseSegments, withPathQueryScope } from './turnout.js';
import { railwayPlaneAt } from './turnout-plan.js';
import { stationCurve, withStationCurveCache } from './station-curve.js';
import { fishBow,profileValue,equalWidthRange } from './fish-bow.js';

export const PLATFORM_DEFAULTS = Object.freeze({
  side: { length: 160, clearance: 1.7, width: 5, minWidth: 3.5, maxWidth: 6, bodyLength: 40, bodyShift: 0, shape: 'straight', radius: 600, rate: 100 },
  island: { length: 200, clearance: 1.7, width: 10, minWidth: 6, maxWidth: 12, bodyLength: 80, bodyShift: 0, shape: 'straight', radius: 600, rate: 100 },
});
export const platformLocked = (f) => f?.extensions?.platformLocked === true;
// Turnout branches are still real railway alignments and may be the track the
// user is drawing a platform from. Keep them pickable; station-layout decides
// separately which connected tracks can be reshaped around the platform.
export const platformRail = (f) => f?.geometry === 'line';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const dot = (a, b) => a.x * b.x + a.y * b.y;
const normal = (angle) => ({ x: -Math.sin(angle), y: Math.cos(angle) });
const shift = (p, angle, d) => ({ x: p.x - Math.sin(angle) * d, y: p.y + Math.cos(angle) * d });
const CLEARANCE_TOLERANCE = 0.1;
const samePlane = (a, ai, b, bi) => {
  const p = railwayPlaneAt(a, ai), q = railwayPlaneAt(b, bi);
  return p.level === q.level && p.structure === q.structure;
};

// transverseHit already uses a segment index, but it still has to descend
// into a path tree before it can reject a path.  Layout searches commonly
// inspect hundreds of nearby-looking rails, so reject paths whose complete
// bounds cannot enter the search radius first.  The expanded axis-aligned
// box is a conservative superset of the transverse strip; it can only remove
// impossible candidates and therefore cannot change the chosen geometry.
function withinSearchBounds(path, point, limit) {
  const box = path?.bounds;
  if (!box) return true;
  return box.maxX >= point.x - limit && box.minX <= point.x + limit &&
    box.maxY >= point.y - limit && box.minY <= point.y + limit;
}

// An Euler S consists of four linear-curvature pieces. Its end heading and
// curvature equal its start heading/curvature; there is no Bezier surrogate.
export function eulerShift(length, lateral) {
  if (Math.abs(lateral) < 1e-9) return { pieces: [], length, lateral, fraction: (t) => clamp(t, 0, 1) };
  const ratio = Math.abs(lateral) / length;
  const evaluate = (angle) => {
    let p = { x: 0, y: 0, angle: 0 };
    for (const [a, b] of [[0, angle], [angle, 0], [0, -angle], [-angle, 0]]) p = advance(p, 1, a, b);
    return p;
  };
  let lo = 0, hi = 1.2;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2, p = evaluate(m);
    if (p.y / p.x < ratio) lo = m; else hi = m;
  }
  const angle = (lo + hi) / 2, unit = evaluate(angle), t = length / unit.x, k = Math.sign(lateral) * angle / t;
  let pose = { x: 0, y: 0, angle: 0 }, station = 0;
  const pieces = [];
  for (const [k0, k1] of [[0, k], [k, 0], [0, -k], [-k, 0]]) {
    pieces.push({ type: 'spiral', x: pose.x, y: pose.y, heading: pose.angle, length: t, k0, k1, station });
    pose = advance(pose, t, k0, k1); station += t;
  }
  return { pieces, length, lateral, radius: 1 / Math.abs(k), rate: Math.abs(k) / t,
    fraction(f) {
      const x = clamp(f, 0, 1) * length;
      let a = 0, b = station;
      for (let i = 0; i < 24; i++) {
        const s = (a + b) / 2, index = Math.min(3, Math.floor(s / t)), piece = pieces[index];
        const p = advance({ x: piece.x, y: piece.y, angle: piece.heading }, s - index * t,
          piece.k0, piece.k0 + (piece.k1 - piece.k0) * (s - index * t) / t);
        if (p.x < x) a = s; else b = s;
      }
      const s = (a + b) / 2, index = Math.min(3, Math.floor(s / t)), piece = pieces[index];
      return clamp(advance({ x: piece.x, y: piece.y, angle: piece.heading }, s - index * t,
        piece.k0, piece.k0 + (piece.k1 - piece.k0) * (s - index * t) / t).y / lateral, 0, 1);
    },
  };
}

// The two platform faces follow transverse intersections, not independent
// nearest-point projections (which can fold a platform on converging tracks).
let searchCache = null;
export function withPlatformSearchCache(callback) {
  const previous = searchCache;
  searchCache = new WeakMap();
  try { return withPathQueryScope(() => withStationCurveCache(callback)); }
  finally { searchCache = previous; }
}
export function transverseHit(path, pose, limit = 120) {
  if (!searchCache) return findTransverseHit(path, pose, limit);
  let values = searchCache.get(path);
  if (!values) { values = new Map(); searchCache.set(path, values); }
  // Numeric buckets avoid allocating a coordinate string for every section
  // query. Verify all inputs exactly: hash collisions only replace a bucket,
  // never reuse an answer for different coordinates.
  const key = pose.x * 0.7548776662466927 + pose.y * 0.5698402909980532 + pose.angle * 31 + limit;
  let entry = values.get(key);
  if (!entry || entry.x !== pose.x || entry.y !== pose.y || entry.angle !== pose.angle || entry.limit !== limit) {
    // Exact coordinates only. The cache lives for a single synchronous
    // preview solve, never across edits or source-path mutations.
    if (values.size >= 8192) values.clear();
    entry = { x: pose.x, y: pose.y, angle: pose.angle, limit, hit: findTransverseHit(path, pose, limit) };
    values.set(key, entry);
  }
  const hit = entry.hit;
  return hit && { ...hit };
}
function findTransverseHit(path, pose, limit) {
  const n = normal(pose.angle), t = { x: Math.cos(pose.angle), y: Math.sin(pose.angle) };
  let best = null;
  for (const s of pathTransverseSegments(path,pose,n,limit)) {
    const vx = s.b.x - s.a.x, vy = s.b.y - s.a.y, denominator = vx * t.x + vy * t.y;
    if (Math.abs(denominator) < s.length * 0.45) continue;
    const u = ((pose.x - s.a.x) * t.x + (pose.y - s.a.y) * t.y) / denominator;
    if (u < -1e-7 || u > 1 + 1e-7) continue;
    const p = { x: s.a.x + vx * u, y: s.a.y + vy * u };
    const lateral = (p.x - pose.x) * n.x + (p.y - pose.y) * n.y;
    if (Math.abs(lateral) > limit) continue;
    if (!best || Math.abs(lateral) < Math.abs(best.lateral))
      best = { ...p, lateral, station: s.station + clamp(u, 0, 1) * s.length, angle: s.heading, index: s.index };
  }
  return best;
}

export function platformPick(rails, cursor, mode = 'island', reach = 65) {
  const hits = rails.filter((r) => platformRail(r.feature)).map((r) => ({ r, hit: pathHit(r.path, cursor) }))
    .filter((r) => r.hit?.d <= reach).sort((a, b) => a.hit.d - b.hit.d);
  if (mode === 'side') {
    if (!hits.length) return null;
    const { r, hit } = hits[0], side = Math.sign(dot({ x: cursor.x - hit.x, y: cursor.y - hit.y }, normal(hit.angle))) || 1;
    return { first: r, hit, side };
  }
  let best = null, narrow = null;
  for (const { r: a, hit } of hits.slice(0, 8)) {
    const mouseSide = dot({ x: cursor.x - hit.x, y: cursor.y - hit.y }, normal(hit.angle));
    for (const { r: b } of hits.slice(0, 12)) {
      if (a === b) continue;
      const cross = transverseHit(b.path, hit, reach * 2);
      if (!cross || cross.lateral * mouseSide < -0.05 || Math.abs(mouseSide) > Math.abs(cross.lateral) + 0.1 ||
        Math.abs(cross.lateral) < 0.1 || !samePlane(a.feature, hit.index, b.feature, cross.index)) continue;
      const score = Math.abs(cross.lateral) + Math.abs(Math.sin(hit.angle - cross.angle)) * 10;
      const candidate = { first: a, second: b, hit, side: Math.sign(cross.lateral), score };
      if (Math.abs(cross.lateral) < 2) {
        if (!narrow || score < narrow.score) narrow = candidate;
      } else if (!best || score < best.score) best = candidate;
    }
  }
  return best || narrow;
}

function commonInterval(pick, length, center = pick.hit.station, minimumGap = 0.1) {
  const a = pick.first.path;
  let start = Math.max(0, center - length / 2), end = Math.min(a.length, center + length / 2);
  if (pick.second) {
    const valid = (s) => {
      const hit = transverseHit(pick.second.path, pathPose(a, s));
      return !!hit && hit.lateral * pick.side > minimumGap &&
        samePlane(pick.first.feature, pathHit(a, pathPose(a,s)).index, pick.second.feature, hit.index);
    };
    if (!valid(center)) return null;
    for (const key of ['start', 'end']) {
      let s = key === 'start' ? start : end;
      for (let i=1;i<=32;i++) {
        const at=center+(s-center)*i/32;
        if (!valid(at)) { s=at; break; }
      }
      if (valid(s)) continue;
      let lo = Math.min(s, center), hi = Math.max(s, center);
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        if (valid(mid) === (key === 'start')) hi = mid; else lo = mid;
      }
      if (key === 'start') start = (lo + hi) / 2 + 0.0001; else end = (lo + hi) / 2 - 0.0001;
    }
  }
  return end - start > 2 ? { start, end } : null;
}

const profileCache = new Map();
function profileFraction(length, lateral, f) {
  const key = `${length.toFixed(3)}:${lateral.toFixed(3)}`;
  if (!profileCache.has(key)) {
    if (profileCache.size > 96) profileCache.delete(profileCache.keys().next().value);
    const profile = eulerShift(Math.max(1, length), Math.max(0.0001, Math.abs(lateral)));
    profileCache.set(key, Array.from({ length: 129 }, (_, i) => profile.fraction(i / 128)));
  }
  const values = profileCache.get(key), at = clamp(f, 0, 1) * 128, i = Math.min(127, Math.floor(at));
  return values[i] + (values[i + 1] - values[i]) * (at - i);
}
export function platformWidth(options, fraction) {
  if (options.shape !== 'belly') return options.width;
  if(options.maxWidth-options.minWidth<1e-8)return options.minWidth;
  const gap=Math.min(options.profileGap??4.8,options.minWidth+options.clearance*2-.2),
    first=(options.minWidth+options.clearance*2-gap)/2,peak=(options.maxWidth+options.clearance*2-gap)/2;
  const bow=fishBow(0,options.length,first,peak,first,options,eulerShift);
  return bow ? clamp(gap - options.clearance * 2 + 2 * bow.at(clamp(fraction, 0, 1) * options.length),
    options.minWidth, options.maxWidth) : options.maxWidth;
}

function reverseOptions(options,reverse){
  return reverse?{...options,terminalStart:options.terminalEnd,terminalEnd:options.terminalStart,bodyShift:-(options.bodyShift||0)}:options;
}

export function approachLength(delta, options) {
  let length = Math.max(45, Math.sqrt(Math.abs(delta) * options.radius * 8),
    Math.cbrt(Math.abs(delta) / (options.rate * 1e-6) * 40));
  for (let i = 0; i < 6; i++) {
    const s = eulerShift(length, delta);
    if ((!s.radius || s.radius >= options.radius) && (!s.rate || s.rate <= options.rate * 1e-6)) break;
    length *= 1.2;
  }
  return length;
}

function makeWarp(rail, start, end, displacement, options, toPrimary) {
  options={...options,returnStart:options.terminalStart&&start>1.5,returnEnd:options.terminalEnd&&end<rail.path.length-1.5};
  const before = displacement(start), after = displacement(end);
  if(options.shape==='belly'){
    const body=equalWidthRange(end-start,options),peak=start+(body.start+body.end)/2;
    const bow=fishBow(start,end,before,displacement(peak),after,options,eulerShift);
    if(bow)return{rail,start,end,approach:Math.max(bow.left,bow.right),at:bow.at,toPrimary,bow,options};
  }
  // A fish-belly platform completes part of its widening inside the station.
  // Its throat is sized for the narrow end, never for the middle width.
  const approach = approachLength(Math.max(Math.abs(before), Math.abs(after)), options);
  const at = (s) => {
    if (s < start) return before * profileFraction(approach, before, (s - start + approach) / approach);
    if (s > end) return after * (1 - profileFraction(approach, after, (s - end) / approach));
    return displacement(s);
  };
  return { rail, start, end, approach, at, toPrimary };
}

function warpPoints(warp) {
  const { path } = warp.rail, from = Math.max(0, warp.start - warp.approach), to = Math.min(path.length, warp.end + warp.approach);
  const stations = new Set([0, path.length, from, to, warp.start, warp.end]);
  for (const seg of path.segments) stations.add(seg.station);
  const count = Math.max(16, Math.ceil((to - from) / 10));
  for (let i = 0; i <= count; i++) stations.add(from + (to - from) * i / count);
  return [...stations].sort((a, b) => a - b).map((s) => {
    const p = pathPose(path, s);
    return { ...shift(p, p.angle, warp.at(s)), sourceStation: s };
  });
}

function straightWarpAlignment(w, options) {
  options=w.options||options;
  const sourcePath=w.rail.path, stored=w.rail.feature.extensions?.stationRailProfile;
  const storedValid=stored?.result?.length===w.rail.points?.length&&stored.result.every((p,i)=>distance(p,w.rail.points[i])<1e-6);
  let heading = sourcePath.segments[0].heading, origin=sourcePath.segments[0].a, path=sourcePath;
  let start=w.start,end=w.end,body=equalWidthRange(end-start,options),first=w.at(start),middle=w.at(start+(body.start+body.end)/2),last=w.at(end),approach=w.approach;
  if(storedValid){
    heading=stored.axis.heading;origin=stored.axis.origin;
    const localX=p=>(p.x-origin.x)*Math.cos(heading)+(p.y-origin.y)*Math.sin(heading);
    const x0=localX(pathPose(sourcePath,w.start)),x1=localX(pathPose(sourcePath,w.end));
    if(x1<stored.start-20||x0>stored.end+20)return null;
    const oldAt=x=>{
      if(stored.analytic)return profileValue(stored.analytic,x);
      if(x<stored.start)return stored.first*profileFraction(stored.approach,stored.first,(x-stored.start+stored.approach)/stored.approach);
      if(x>stored.end)return stored.last*(1-profileFraction(stored.approach,stored.last,(x-stored.end)/stored.approach));
      const f=(x-stored.start)/(stored.end-stored.start);
      return f<0.5?stored.first+(stored.middle-stored.first)*profileFraction((stored.end-stored.start)/2,stored.middle-stored.first,f*2):
        stored.middle+(stored.last-stored.middle)*profileFraction((stored.end-stored.start)/2,stored.last-stored.middle,(f-.5)*2);
    };
    const total=x=>{
      const old=oldAt(x),point={x:origin.x+x*Math.cos(heading)-old*Math.sin(heading),y:origin.y+x*Math.sin(heading)+old*Math.cos(heading)};
      const hit=pathHit(sourcePath,point);
      return old+w.at(hit.station)*Math.cos(hit.angle-heading);
    };
    start=x0;end=x1;
    body=equalWidthRange(end-start,options);
    first=total(start);middle=total(start+(body.start+body.end)/2);last=total(end);
    approach=Math.max(approachLength(Math.max(Math.abs(first),Math.abs(last)),options),stored.approach);
    path=measuredPath([origin,{x:origin.x+stored.axis.length*Math.cos(heading),y:origin.y+stored.axis.length*Math.sin(heading)}]);
  }else if(path.segments.some((s) => Math.abs(wrapAngle(s.heading - heading)) > 1e-6)) return null;
  const local = [];
  const line = (from, to, y) => {
    if (to > from + 1e-8) local.push({ type: 'line', x: from, y, heading: 0, length: to - from, k0: 0, k1: 0 });
  };
  const ramp = (from, to, y0, y1) => {
    if (Math.abs(y1 - y0) < 1e-8) return line(from, to, y0);
    const s = eulerShift(to - from, y1 - y0);
    for (const p of s.pieces) local.push({ ...p, x: p.x + from, y: p.y + y0 });
  };
  const bow=options.shape==='belly'&&fishBow(start,end,first,middle,last,options,eulerShift);
  if(bow){
    line(0,bow.pieces[0].x,0);local.push(...bow.pieces);
    const lastPiece=bow.pieces.at(-1),tip=advance({x:lastPiece.x,y:lastPiece.y,angle:lastPiece.heading},lastPiece.length,lastPiece.k0,lastPiece.k1);
    line(tip.x,path.length,0);approach=Math.max(bow.left,bow.right);
  }else{
    line(0, start - approach, 0);ramp(start - approach, start, 0, first);
    ramp(start, (start + end) / 2, first, middle);ramp((start + end) / 2, end, middle, last);
    ramp(end, end + approach, last, 0);line(end + approach, path.length, 0);
  }
  const pieces = [];
  let station = 0;
  for (const p of local) {
    const end = advance({ x: p.x, y: p.y, angle: p.heading }, p.length, p.k0, p.k1);
    if (end.x < -1e-8 || p.x > path.length + 1e-8) continue;
    const atX = (x) => {
      let lo = 0, hi = p.length;
      for (let i = 0; i < 35; i++) {
        const m = (lo + hi) / 2, pose = advance({ x: p.x, y: p.y, angle: p.heading }, m,
          p.k0, p.k0 + (p.k1 - p.k0) * m / p.length);
        if (pose.x < x) lo = m; else hi = m;
      }
      return (lo + hi) / 2;
    };
    const from = p.x < 0 ? atX(0) : 0, to = end.x > path.length ? atX(path.length) : p.length;
    if (to - from < 1e-7) continue;
    const pose = advance({ x: p.x, y: p.y, angle: p.heading }, from,
      p.k0, p.k0 + (p.k1 - p.k0) * from / p.length);
    pieces.push({ ...p, x: origin.x + pose.x * Math.cos(heading) - pose.y * Math.sin(heading),
      y: origin.y + pose.x * Math.sin(heading) + pose.y * Math.cos(heading), heading: heading + pose.angle,
      k0: p.k0 + (p.k1 - p.k0) * from / p.length, k1: p.k0 + (p.k1 - p.k0) * to / p.length,
      length: to - from, station });
    station += to - from;
  }
  const out = { version: 1, pieces, length: station, options: { minimumRadius: options.radius,
    curvatureRate: options.rate * 1e-6, minimumTangent: 0, overview: 0 } };
  out.points = sampleAlignment(out, 0.012);
  const maxCurvature=Math.max(...pieces.flatMap(p=>[Math.abs(p.k0),Math.abs(p.k1)]));
  out.options={...out.options,minimumRadius:Math.min(options.radius,1/(maxCurvature||1e-12)),
    curvatureRate:Math.max(1e-12,...pieces.map(p=>Math.abs(p.k1-p.k0)/p.length)),variableRate:true};
  out.stationProfile={axis:{origin:{...origin},heading,length:path.length},start,end,first,middle,last,approach,...(bow?{analytic:local.map(p=>({...p}))}:{})};
  return out;
}

function outwardCapacity(rails, rail, station, direction) {
  if (platformLocked(rail.feature)) return 0;
  const pose=pathPose(rail.path,station), ownIndex=pathHit(rail.path,pose).index;
  const neighbors=rails.filter(r=>r.id!==rail.id&&platformRail(r.feature) && withinSearchBounds(r.path, pose, 180))
    .map(r=>({r,hit:transverseHit(r.path,pose,180)}))
    .filter(({r,hit})=>hit&&hit.lateral*direction>0.1&&samePlane(rail.feature,ownIndex,r.feature,hit.index))
    .sort((a,b)=>Math.abs(a.hit.lateral)-Math.abs(b.hit.lateral));
  let previous=0,capacity=0;
  for(const {r,hit}of neighbors){
    const at=Math.abs(hit.lateral),gap=at-previous;
    capacity+=Math.max(0,gap-4.5);previous=at;
    if(platformLocked(r.feature))return capacity;
  }
  return Infinity;
}

export function platformPlacement(pick,options,interval=null){
  if (!pick?.first || (pick.mode === 'island' && !pick.second)) return null;
  // Mixed bridge/tunnel boundaries may still share a continuous corridor.
  // Use the first host's interval as a seed, keeping both hosts in the solve.
  const range = interval || commonInterval(pick, options.length) ||
    (pick.second && commonInterval({ ...pick, second: null }, options.length));
  if (!range) return null;
  const { start, end } = range, a = pick.first, b = pick.second;
  const sample = (s) => {
    const p = pathPose(a.path, s), q = b && transverseHit(b.path, p);
    return { p, q, gap: q ? Math.abs(q.lateral) : 0 };
  };
  const terminal=s=>{
    if(Math.min(s,a.path.length-s)<=1.5)return true;
    if(!b)return false;
    const q=sample(s).q||pathHit(b.path,pathPose(a.path,s));
    return Math.min(q.station,b.path.length-q.station)<1.5;
  };
  options={...options,length:end-start,terminalStart:terminal(start),terminalEnd:terminal(end),profileGap:sample((start+end)/2).gap||4.8};
  return{pick,options,interval:range};
}

export function platformPlan(rails, pick, options, { final = false, interval = null } = {}) {
  const placement=platformPlacement(pick,options,interval);if(!placement)return null;
  options=placement.options;
  const range=placement.interval,{start,end}=range,a=pick.first,b=pick.second,side=pick.side,warps=[];
  if (b && [a, b].every(rail => rail.fixed || platformLocked(rail.feature))) {
    const surface = fixedIslandSurface(pick, options, range);
    return surface && { ...surface, changes: [], ...placement, blocked: [] };
  }
  const sample=s=>{const p=pathPose(a.path,s),q=b&&transverseHit(b.path,p);return{p,q,gap:q?Math.abs(q.lateral):0};};
  if (b) {
    const extra = (s) => Math.max(0, platformWidth(options, (s - start) / (end - start)) + options.clearance * 2 - sample(s).gap + 0.12);
    const center=sample((start+end)/2), bDirection=Math.cos(center.p.angle-center.q.angle)>=0?1:-1;
    const capacityA=outwardCapacity(rails,a,(start+end)/2,-side),
      capacityB=outwardCapacity(rails,b,center.q.station,side*bDirection);
    const allocation=(s)=>{
      const total=Math.min(extra(s),capacityA+capacityB);
      let left=Math.min(total/2,capacityA),right=total-left;
      if(right>capacityB){right=capacityB;left=total-right;}
      return [left,right];
    };
    if (capacityA>0) warps.push(makeWarp(a, start, end, (s) => -side * allocation(s)[0], options));
    if (capacityB>0) {
      const s0 = sample(start).q, s1 = sample(end).q;
      if (!s0 || !s1) return null;
      const reverse = s1.station < s0.station ? -1 : 1;
      const primary = (s) => start + (end - start) * (s - s0.station) / (s1.station - s0.station);
      warps.push(makeWarp(b, Math.min(s0.station, s1.station), Math.max(s0.station, s1.station),
        (s) => side * reverse * allocation(primary(s))[1], reverseOptions(options,reverse<0), primary));
    }
  }
  // Push a corridor outwards one track at a time, keeping the pre-existing
  // spacing if it was tighter than the ordinary 4.5 m station track spacing.
  const blocked = new Set(), byId = new Map(warps.map((w) => [w.rail.id, w]));
  for (const w of warps) {
    const mid=(w.start+w.end)/2,base=pathPose(w.rail.path,mid),direction=Math.sign(w.at(mid));
    const ownIndex=pathHit(w.rail.path,base).index;
    const neighbors=rails.filter(r=>r!==a&&r!==b&&platformRail(r.feature) && withinSearchBounds(r.path, base, 2000))
      .map(r=>({r,q:transverseHit(r.path,base,2000)}))
      .filter(({r,q})=>q&&q.lateral*direction>0.1&&samePlane(w.rail.feature,ownIndex,r.feature,q.index))
      .sort((a,b)=>Math.abs(a.q.lateral)-Math.abs(b.q.lateral));
    let previousDistance=0,free=0;
    for(const {r,q}of neighbors){
      const at=Math.abs(q.lateral);free+=Math.max(0,at-previousDistance-4.5);previousDistance=at;
      const available=free;
      const required=Math.max(0,Math.abs(w.at(mid))-available);
      if(required<0.03)break;
      if(platformLocked(r.feature)){blocked.add(r.id);break;}
      const orientation=Math.cos(q.angle-base.angle)>=0?1:-1;
      const s0=pathHit(r.path,pathPose(w.rail.path,w.start)).station,
        s1=pathHit(r.path,pathPose(w.rail.path,w.end)).station;
      const primary=s=>w.start+(w.end-w.start)*(s-s0)/(s1-s0||1);
      const next=makeWarp(r,Math.min(s0,s1),Math.max(s0,s1),s=>
        orientation*direction*Math.max(0,Math.abs(w.at(primary(s)))-available),reverseOptions(w.options||options,s1<s0));
      const previous=byId.get(r.id);
      if(!previous||Math.abs(previous.at(q.station))<required-0.005)byId.set(r.id,next);
    }
  }
  // A locked outer track is a physical limit. Fit the platform into the
  // existing corridor rather than silently moving the lock or crossing it.
  if (blocked.size) byId.clear();
  const changes = [];
  for (const w of byId.values()) {
    const points = warpPoints(w);
    if (points.every((p) => Math.abs(w.at(p.sourceStation)) < 1e-5)) continue;
    let alignment = null;
    if (final) {
      alignment = straightWarpAlignment(w, options);
      if(alignment){
        const path=measuredPath(alignment.points),stride=Math.max(1,Math.floor(points.length/40));
        if(points.some((p,i)=>p.sourceStation>=w.start&&p.sourceStation<=w.end&&i%stride===0&&pathHit(path,p).d>0.18))alignment=null;
      }
      alignment ||= stationCurve(points);
    }
    changes.push({ id: w.rail.id, points: alignment?.points || points, alignment, warp: w });
  }
  const paths = new Map(rails.map((r) => [r.id, r.path]));
  for (const c of changes) paths.set(c.id, measuredPath(c.points));
  const built = platformSurface(pick, options, range, paths);
  if (!built) return null;
  return { ...built, changes, pick, options: { ...options }, interval: range, blocked: [...blocked] };
}

export function platformSurface(pick, options, interval, paths = null, fillGap = false) {
  if(pick.second){
    const pose=pathPose(paths?.get(pick.first.id)||pick.first.path,(interval.start+interval.end)/2),hit=transverseHit(paths?.get(pick.second.id)||pick.second.path,pose,2200);
    if(hit&&Math.abs(hit.lateral)>.01)pick={...pick,side:Math.sign(hit.lateral)};
  }
  const a = paths?.get(pick.first.id) || pick.first.path, b = pick.second && (paths?.get(pick.second.id) || pick.second.path);
  // Track positions are stored as fractions so insert/delete/simplify and
  // re-fitting a rail do not invalidate a platform's two end stations.
  const mapStation=s=>{
    if(a===pick.first.path)return s;
    const original=pathPose(pick.first.path,s);
    return (transverseHit(a,original,2000)||pathHit(a,original)).station;
  };
  let start = Math.max(0,mapStation(interval.start));
  let end = Math.min(a.length,mapStation(interval.end));
  const minimumWidth = fillGap ? 1e-6 : 0.1;
  const availableWidth = (p, q) => Math.abs(q.lateral) - options.clearance -
    options.clearance / Math.abs(Math.cos(q.angle - p.angle));
  if(b){
    const valid=s=>{
      const p=pathPose(a,s), q=transverseHit(b,p);
      return !!q && q.lateral*pick.side>options.clearance*2+minimumWidth &&
        (!fillGap || (availableWidth(p, q) > minimumWidth &&
          samePlane(pick.first.feature, pathHit(a, p).index, pick.second.feature, q.index)));
    };
    let middle=(start+end)/2;
    if(!valid(middle)){
      const candidates=Array.from({length:33},(_,i)=>start+(end-start)*i/32).filter(valid);
      if(!candidates.length)return null;
      middle=candidates.reduce((best,s)=>Math.abs(s-middle)<Math.abs(best-middle)?s:best,candidates[0]);
    }
    for(const edge of ['start','end']){
      let outside=edge==='start'?start:end;
      for(let i=1;i<=48;i++){
        const at=middle+(outside-middle)*i/48;
        if(!valid(at)){outside=at;break;}
      }
      if(valid(outside))continue;
      let inside=middle;
      for(let i=0;i<35;i++){
        const mid=(inside+outside)/2;
        if(valid(mid))inside=mid;else outside=mid;
      }
      if(edge==='start')start=inside+0.0001;else end=inside-0.0001;
    }
  }
  if(end-start<2)return null;
  const shapeOptions = b ? { ...options, length: end - start } : {
    ...options, length: end - start, terminalStart: start < 1.5, terminalEnd: a.length - end < 1.5,
  };
  const count = Math.max(8, Math.ceil((end - start) / 4));
  const samples = Array.from({ length: count + 1 }, (_, i) => start + (end - start) * i / count);
  const left = [], right = [], center = [], width = [];
  let clearanceError = 0, clearanceExcess = 0;
  for (const s of samples) {
    const p = pathPose(a, s), q = b && transverseHit(b, p);
    let first, second;
    if (b) {
      if (!q || q.lateral * pick.side <= options.clearance * 2 + minimumWidth) return null;
      // The far edge is offset from its own track, which may cross this
      // section obliquely. Both faces share any sub-tolerance width trim.
      const trackAngle = Math.abs(Math.cos(q.angle - p.angle));
      const farClearance = options.clearance / trackAngle;
      const limit = options.shape === 'belly' ? options.maxWidth : options.width;
      const available = Math.abs(q.lateral) - options.clearance - farClearance;
      if (available <= minimumWidth) return null;
      const extra = fillGap ? 0 : Math.max(0, available - limit) / (1 + trackAngle);
      clearanceExcess = Math.max(clearanceExcess, extra, extra * trackAngle);
      first = shift(p, p.angle, pick.side * (options.clearance + extra * trackAngle));
      second = shift(q, p.angle, -pick.side * (farClearance + extra));
      clearanceError = Math.max(clearanceError,
        options.clearance - pathHit(a, first).d, options.clearance - pathHit(b, second).d);
    } else {
      first = shift(p, p.angle, pick.side * options.clearance);
      second = shift(first, p.angle, pick.side * platformWidth(shapeOptions, (s - start) / (end - start)));
    }
    // Keep the requested clearance as a hard geometric constraint after the
    // transverse projection. On tight curves the nearest path point may be
    // slightly closer than the nominal normal offset; compensate only that
    // deficit, leaving already-valid surfaces unchanged.
    const firstHit = pathHit(a, first), secondHit = b && pathHit(b, second);
    const firstDeficit = Math.max(0, options.clearance - (firstHit?.d ?? 0));
    const secondDeficit = b ? Math.max(0, options.clearance - (secondHit?.d ?? 0)) : 0;
    const pushAway = (point, hit, deficit, fallbackAngle) => {
      if (!hit || deficit <= 1e-6) return point;
      const angle = hit.angle ?? fallbackAngle, n = normal(angle);
      const sign = ((point.x - hit.x) * n.x + (point.y - hit.y) * n.y) >= 0 ? 1 : -1;
      return { x: point.x + n.x * sign * deficit, y: point.y + n.y * sign * deficit };
    };
    if (firstDeficit > 1e-6) first = pushAway(first, firstHit, firstDeficit, p.angle);
    if (secondDeficit > 1e-6) second = pushAway(second, secondHit, secondDeficit, q.angle);
    left.push(first); right.push(second);
    center.push({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 });
    const measuredWidth = distance(first, second);
    width.push(options.shape === 'straight' && Math.abs(measuredWidth - options.width) < 1e-7 ? options.width : measuredWidth);
  }
  // The station solver may replace a host rail with a sampled/alignment path.
  // Its local tangent can differ slightly from the sampling tangent used above,
  // so validate the actual nearest-point distance once more before simplifying.
  // Clearance is a hard lower bound: move a face farther into the platform,
  // never toward its host rail, when the rebuilt path makes it undershoot.
  if (b) {
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (let i = 0; i < left.length; i++) {
        const aHit = pathHit(a, left[i]);
        if (aHit.d < options.clearance - 1e-6) {
          left[i] = shift(left[i], aHit.angle, pick.side * (options.clearance - aHit.d + 1e-5));
          changed = true;
        }
        const bHit = pathHit(b, right[i]);
        if (bHit.d < options.clearance - 1e-6) {
          right[i] = shift(right[i], bHit.angle, -pick.side * (options.clearance - bHit.d + 1e-5));
          changed = true;
        }
      }
      if (!changed) break;
    }
    clearanceError = 0;
    for (let i = 0; i < left.length; i++) {
      clearanceError = Math.max(clearanceError,
        options.clearance - pathHit(a, left[i]).d,
        options.clearance - pathHit(b, right[i]).d);
      center[i] = { x: (left[i].x + right[i].x) / 2, y: (left[i].y + right[i].y) / 2 };
      const measuredWidth = distance(left[i], right[i]);
      width[i] = options.shape === 'straight' && Math.abs(measuredWidth - options.width) < 1e-7 ? options.width : measuredWidth;
    }
  }
  let points = [...left, ...right.slice().reverse()];
  if (options.simplifyTolerance > 0) {
    // Keep the two edges paired and limit each chord's deviation near narrow tracks.
    const minimumWidth = width.reduce((minimum, value) => Math.min(minimum, value), Infinity);
    const tolerance = Math.min(options.simplifyTolerance, options.clearance / 4, minimumWidth / 4, CLEARANCE_TOLERANCE / 3);
    const leftKept = new Set(simplifyPolylinePoints(left, tolerance));
    const rightKept = new Set(simplifyPolylinePoints(right, tolerance));
    const indices = left.map((_, i) => i).filter(i => leftKept.has(left[i]) || rightKept.has(right[i]));
    if (indices.length < left.length) {
      const simplified = indices.map(i => left[i]).concat(indices.reverse().map(i => right[i]));
      if (validArea([simplified])) points = simplified;
    }
  }
  if (b) {
    const half = points.length / 2;
    const finalClearance = Math.min(
      ...Array.from({ length: half }, (_, i) => Math.min(
        pathHit(a, points[i]).d,
        pathHit(b, points[points.length - 1 - i]).d,
      )),
    );
    // Chords introduced by simplification can bow a little toward a curved
    // host even when every sampled vertex is valid. Keep the paired samples
    // in that case; the hard clearance constraint is more important than the
    // optional node reduction.
    if (finalClearance < options.clearance - 1e-6) points = [...left, ...right.slice().reverse()];
  }
  return { points, center, width, stations: samples, clearanceError, clearanceExcess, length: end - start, stationRange:{start,end} };
}

export function surfaceBodyRange(length, options) {
  if (!options.bodyRange) return equalWidthRange(length, options);
  return { start: options.bodyRange.start * length, end: options.bodyRange.end * length };
}

export function stationWidthFits(surface, options) {
  if (!surface || surface.clearanceError > CLEARANCE_TOLERANCE) return false;
  const tolerance = 0.025;
  if (options.shape !== 'belly') return surface.width.every(width => width >= options.width - 1e-5);
  if (surface.width.some(width => width < options.minWidth - 1e-5)) return false;
  const { start, end } = surfaceBodyRange(surface.length, options), origin = surface.stationRange.start;
  const body = surface.width.filter((_, i) => surface.stations[i] - origin >= start - 1e-7 &&
    surface.stations[i] - origin <= end + 1e-7);
  if (!body.length) body.push(surface.width[Math.round((start + end) / 2 / surface.length * (surface.width.length - 1))]);
  return body.some(width => width >= options.maxWidth - 1e-5) &&
    body.every(width => width >= options.maxWidth - tolerance);
}

export function fitStationBody(surface, options) {
  if (!surface || surface.clearanceError > CLEARANCE_TOLERANCE || options.shape !== 'belly' ||
      surface.width.some(width => width < options.minWidth - 1e-5)) return null;
  const desired = surfaceBodyRange(surface.length, options), origin = surface.stationRange.start;
  const ranges = [];
  let start;
  for (const [i, width] of surface.width.entries()) {
    if (width < options.maxWidth - 1e-5) { start = null; continue; }
    const end = surface.stations[i] - origin;
    if (start == null) { start = end; ranges.push({ start, end }); }
    else ranges.at(-1).end = end;
  }
  const best = ranges.sort((a, b) => Math.abs(a.start - desired.start) + Math.abs(a.end - desired.end) -
    Math.abs(b.start - desired.start) - Math.abs(b.end - desired.end))[0];
  return best && { start: best.start / surface.length, end: best.end / surface.length };
}

export function stationBodyOptions(options, fallback) {
  if (options.shape !== 'belly' || (fallback?.bodyLength == null && fallback?.bodyShift == null && !fallback?.bodyRange)) return options;
  return { ...options, bodyLength: (Number(options.bodyLength) || 0) * (fallback.bodyLength ?? 1),
    bodyShift: (Number(options.bodyShift) || 0) * (fallback.bodyShift ?? 1), bodyRange: fallback.bodyRange };
}

function edgeClearanceDeficit(a, b, path, clearance) {
  const nearby = pathBoxSegments(path, {
    minX: Math.min(a.x, b.x) - clearance, minY: Math.min(a.y, b.y) - clearance,
    maxX: Math.max(a.x, b.x) + clearance, maxY: Math.max(a.y, b.y) + clearance,
  });
  let deficit = 0;
  for (const { a: c, b: d } of nearby) {
    if (segmentContact(a, b, c, d)) return clearance;
    deficit = Math.max(deficit, clearance - Math.min(projectSegment(a, c, d).d, projectSegment(b, c, d).d,
      projectSegment(c, a, b).d, projectSegment(d, a, b).d));
  }
  return deficit;
}

export function fixedIslandSurface(pick, { clearance }, interval) {
  if (!pick.second) return null;
  const surface = platformSurface(pick, { clearance }, interval, null, true);
  if (!surface) return null;
  const count = surface.center.length;
  const left = surface.points.slice(0, count), right = surface.points.slice(count).reverse();
  const paths = [pick.first.path, pick.second.path];
  const tolerance = 1e-6;
  // On curves, even valid vertices can form chords inside the required clearance.
  for (let pass = 0; pass <= 8; pass++) {
    const corrections = [left, right].map((edge, side) => {
      const offsets = Array(count).fill(0);
      for (let i = 1; i < count; i++) {
        const deficit = edgeClearanceDeficit(edge[i - 1], edge[i], paths[side], clearance);
        if (deficit <= tolerance) continue;
        offsets[i - 1] = Math.max(offsets[i - 1], deficit + tolerance);
        offsets[i] = Math.max(offsets[i], deficit + tolerance);
      }
      return offsets;
    });
    if (corrections.every(offsets => offsets.every(offset => !offset))) {
      for (let i = 1; i < count; i++) {
        if (edgeClearanceDeficit(left[i - 1], left[i], paths[1], clearance) > tolerance ||
            edgeClearanceDeficit(right[i - 1], right[i], paths[0], clearance) > tolerance) return null;
      }
      for (const i of [0, count - 1]) {
        if (paths.some(path => edgeClearanceDeficit(left[i], right[i], path, clearance) > tolerance)) return null;
      }
      const points = [...left, ...right.slice().reverse()];
      return validArea([points]) ? { ...surface, points, clearanceError: 0,
        center: left.map((a, i) => ({ x: (a.x + right[i].x) / 2, y: (a.y + right[i].y) / 2 })),
        width: left.map((a, i) => distance(a, right[i])) } : null;
    }
    if (pass === 8) return null;
    for (let i = 0; i < count; i++) {
      const a = left[i], b = right[i], width = distance(a, b);
      const near = corrections[0][i], far = corrections[1][i];
      if (near + far >= width) return null;
      const x = (b.x - a.x) / width, y = (b.y - a.y) / width;
      if (near) left[i] = { x: a.x + x * near, y: a.y + y * near };
      if (far) right[i] = { x: b.x - x * far, y: b.y - y * far };
    }
  }
  return null;
}

export function availablePlatformSurface(pick, options, interval) {
  const surface = platformSurface(pick, options, interval);
  return stationWidthFits(surface, options) && validArea([surface.points]) ? surface : null;
}
