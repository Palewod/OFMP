import { advance, sampleAlignment, distance, wrapAngle } from './alignment.js';
import { measuredPath, pathPose } from './turnout.js';
import { nativeStationOptimize } from '../../../geometry-native/index.mjs';

let fitCache = null;
export function withStationCurveCache(callback) {
  const previous = fitCache;
  fitCache = new Map();
  try { return callback(); }
  finally { fitCache = previous; }
}

function solve(matrix,rhs){
  const n=rhs.length,a=matrix.map((r,i)=>[...r,rhs[i]]);
  for(let c=0;c<n;c++){
    let pivot=c;for(let r=c+1;r<n;r++)if(Math.abs(a[r][c])>Math.abs(a[pivot][c]))pivot=r;
    if(Math.abs(a[pivot][c])<1e-12)return null;
    [a[c],a[pivot]]=[a[pivot],a[c]];
    const d=a[c][c];for(let j=c;j<=n;j++)a[c][j]/=d;
    for(let r=c+1;r<n;r++){const f=a[r][c];for(let j=c;j<=n;j++)a[r][j]-=f*a[c][j];}
  }
  const x=Array(n).fill(0);for(let r=n-1;r>=0;r--){x[r]=a[r][n];for(let j=r+1;j<n;j++)x[r]-=a[r][j]*x[j];}
  return x;
}

// Parallel running tracks share one solved alignment. An offset clothoid is
// not itself a clothoid; subdivide its curvature field before integrating so
// we retain a continuous editable alignment without fitting a second route.
export function offsetStationCurve(source, offset) {
  const first = source.pieces[0];
  let pose = { x: first.x - Math.sin(first.heading) * offset,
    y: first.y + Math.cos(first.heading) * offset, angle: first.heading };
  let station = 0;
  const pieces = [];
  for (const piece of source.pieces) {
    const count = Math.max(1, Math.ceil(piece.length / 10));
    for (let i = 0; i < count; i++) {
      const a = piece.k0 + (piece.k1 - piece.k0) * i / count;
      const b = piece.k0 + (piece.k1 - piece.k0) * (i + 1) / count;
      if (Math.min(1 - offset * a, 1 - offset * b) < 0.5) return null;
      const k0 = a / (1 - offset * a), k1 = b / (1 - offset * b);
      const length = piece.length / count * (1 - offset * (a + b) / 2);
      pieces.push({ type: Math.abs(k0 - k1) > 1e-13 ? 'spiral' : Math.abs(k0) > 1e-12 ? 'arc' : 'line',
        x: pose.x, y: pose.y, heading: pose.angle, length, k0, k1, station });
      pose = advance(pose, length, k0, k1);
      station += length;
    }
  }
  const maximum = Math.max(...pieces.flatMap((p) => [Math.abs(p.k0), Math.abs(p.k1)]));
  const rate = Math.max(...pieces.map((p) => Math.abs(p.k1 - p.k0) / p.length));
  const result = { version: 1, pieces, length: station, end: { x: pose.x, y: pose.y }, endHeading: pose.angle,
    options: { ...source.options, minimumRadius: Math.min(source.options.minimumRadius, 1 / maximum),
      curvatureRate: Math.max(source.options.curvatureRate, rate) } };
  result.points = sampleAlignment(result, 0.002);
  return result;
}

// Local deformation already supplies the intended station geometry. Interpolate
// that geometry with a continuous piecewise-linear curvature field instead of
// running the sketch recognizer and letting it choose a different route.
export function stationCurve(points, options = {}) {
  if (!fitCache) return stationCurveUncached(points, options);
  const key = JSON.stringify([options, points.map(({ x, y }) => [x, y])]);
  if (!fitCache.has(key)) fitCache.set(key, stationCurveUncached(points, options));
  return fitCache.get(key);
}
function stationCurveUncached(points,{sampleError=.012,minimumRadius,maximumRate,smoothness=0.5,startAngle:initialHeading,endAngle:finalHeading}={}){
  // Integrate from the constrained join when only one end is attached. Its
  // position is then exact even when the free terminal needs to move.
  if (initialHeading == null && finalHeading != null) {
    const reversed = stationCurve(points.slice().reverse(), {
      sampleError, minimumRadius, maximumRate, smoothness, startAngle: finalHeading + Math.PI,
    });
    let station = 0;
    const pieces = reversed.pieces.slice().reverse().map((piece) => {
      const end = advance({ x: piece.x, y: piece.y, angle: piece.heading }, piece.length, piece.k0, piece.k1);
      const forward = { ...piece, x: end.x, y: end.y, heading: end.angle + Math.PI,
        k0: -piece.k1, k1: -piece.k0, station };
      station += piece.length;
      return forward;
    });
    return { ...reversed, pieces, points: reversed.points.slice().reverse(), end: points.at(-1), endHeading: finalHeading };
  }
  const path=measuredPath(points),n=Math.max(16,Math.min(44,Math.ceil(path.length/25))),step=path.length/n;
  const targets=Array.from({length:n+1},(_,i)=>pathPose(path,path.length*i/n));
  const curvature=targets.map((p,i)=>{
    if(!i||i===n)return 0;
    const a=targets[i-1],b=targets[i+1],cross=(p.x-a.x)*(b.y-a.y)-(p.y-a.y)*(b.x-a.x);
    return 2*cross/(distance(a,p)*distance(p,b)*distance(a,b)||1);
  });
  curvature[0]=curvature[1];curvature[n]=curvature[n-1];
  const startAngle=initialHeading??Math.atan2(targets[1].y-targets[0].y,targets[1].x-targets[0].x)-curvature[0]*step/2;
  const endAngle=finalHeading??Math.atan2(targets[n].y-targets[n-1].y,targets[n].x-targets[n-1].x)+curvature[n]*step/2;
  const lengths=Array.from({length:n},(_,i)=>distance(targets[i],targets[i+1])*(1+((curvature[i]+curvature[i+1])/2*step)**2/24));
  let values=[startAngle,...curvature.slice(1,-1).map(k=>k*100),1];
  const limit=minimumRadius>0?1/minimumRadius:Infinity;
  const constrain=(v)=>{
    if(!Number.isFinite(limit))return v;
    const clip=(value,low,high)=>Math.max(low,Math.min(high,value));
    const ks=v.slice(1,-1).map(k=>clip(k/100,-limit,limit));
    for(let i=1;i<=n;i++){
      const reach=(maximumRate ?? Infinity)*lengths[i-1]*v.at(-1);
      ks[i]=clip(ks[i],ks[i-1]-reach,ks[i-1]+reach);
    }
    return [v[0],...ks.map(k=>k*100),v.at(-1)];
  };
  if(Number.isFinite(limit)){
    values=constrain([startAngle,...curvature.map(k=>k*100),1]);
  }
  const evaluate=(v,build=false)=>{
    const ks=Number.isFinite(limit)?v.slice(1,-1).map(k=>k/100):[curvature[0],...v.slice(1,-1).map(k=>k/100),curvature[n]],scale=v.at(-1);
    let pose={x:targets[0].x,y:targets[0].y,angle:v[0]},station=0;
    const residual=[],pieces=[];
    for(let i=0;i<n;i++){
      const length=lengths[i]*scale,k0=ks[i],k1=ks[i+1];
      if(build)pieces.push({type:Math.abs(k1-k0)>1e-13?'spiral':Math.abs(k0)>1e-12?'arc':'line',
        x:pose.x,y:pose.y,heading:pose.angle,length,k0,k1,station});
      pose=advance(pose,length,k0,k1);station+=length;
      const weight=i===n-1?(finalHeading==null&&Number.isFinite(limit)?8:2000):1;
      residual.push((pose.x-targets[i+1].x)*weight,(pose.y-targets[i+1].y)*weight);
    }
    residual.push(wrapAngle(v[0]-startAngle)*(initialHeading==null?20:2000),wrapAngle(pose.angle-endAngle)*(finalHeading==null?20:2000),(scale-1)*10);
    for(let i=1;i<n;i++)residual.push((ks[i-1]-2*ks[i]+ks[i+1])*smoothness);
    return build?{version:1,pieces,length:station,end:{x:pose.x,y:pose.y},endHeading:pose.angle}:residual;
  };
  const nativeValues = nativeStationOptimize({ values, curvature, lengths, targets, limit, maximumRate,
    smoothness, startAngle, endAngle, pinStart: initialHeading != null, pinEnd: finalHeading != null });
  if (nativeValues) values = nativeValues;
  let errors=nativeValues?null:evaluate(values),cost=errors?.reduce((s,x)=>s+x*x,0),damping=1e-5;
  for(let iteration=0;!nativeValues&&iteration<(Number.isFinite(limit)?14:6);iteration++){
    const columns=values.map((value,i)=>{
      const trial=values.slice(),delta=i===values.length-1?1e-6:1e-5;trial[i]+=delta;
      return evaluate(trial).map((e,j)=>(e-errors[j])/delta);
    });
    const count=values.length,normal=Array.from({length:count},()=>Array(count).fill(0)),rhs=Array(count).fill(0);
    for(let i=0;i<count;i++){
      for(let row=0;row<errors.length;row++)rhs[i]-=columns[i][row]*errors[row];
      for(let j=0;j<=i;j++){
        let value=0;for(let row=0;row<errors.length;row++)value+=columns[i][row]*columns[j][row];
        normal[i][j]=normal[j][i]=value;
      }
      normal[i][i]+=damping;
    }
    const delta=solve(normal,rhs);if(!delta)break;
    let accepted=false;
    for(const factor of [1,.5,.25,.125]){
      let trial=values.map((v,i)=>v+delta[i]*factor);
      if(trial.at(-1)<.98||trial.at(-1)>1.04)continue;
      if(Number.isFinite(limit))trial=constrain(trial);
      const next=evaluate(trial),price=next.reduce((s,x)=>s+x*x,0);
      if(price<cost){values=trial;errors=next;cost=price;accepted=true;damping=Math.max(1e-9,damping/3);break;}
    }
    if(!accepted)damping*=10;
    if(cost<0.00001)break;
  }
  const result=evaluate(values,true);
  result.points=sampleAlignment(result,sampleError);
  result.options={minimumRadius:minimumRadius??5,curvatureRate:maximumRate??Math.max(...result.pieces.map(p=>Math.abs(p.k1-p.k0)/p.length)),minimumTangent:0,overview:0,variableRate:true};
  return result;
}
