import { advance, sampleAlignment } from './alignment.js';
import { nativeStationNarrowing } from '../../../geometry-native/index.mjs';

export function profileValue(pieces,x){
  if(!pieces?.length)return 0;
  if(x<=pieces[0].x)return pieces[0].y;
  let piece=pieces.at(-1);
  for(const p of pieces){const end=advance({x:p.x,y:p.y,angle:p.heading},p.length,p.k0,p.k1);if(x<=end.x+1e-8){piece=p;break;}}
  const end=advance({x:piece.x,y:piece.y,angle:piece.heading},piece.length,piece.k0,piece.k1);
  if(x>=end.x)return end.y;
  let s=Math.max(0,Math.min(piece.length,(x-piece.x)/(end.x-piece.x||1)*piece.length)),pose;
  for(let i=0;i<7;i++){
    pose=advance({x:piece.x,y:piece.y,angle:piece.heading},s,piece.k0,piece.k0+(piece.k1-piece.k0)*s/piece.length);
    s=Math.max(0,Math.min(piece.length,s-(pose.x-x)/(Math.cos(pose.angle)||1)));
  }
  return advance({x:piece.x,y:piece.y,angle:piece.heading},s,piece.k0,piece.k0+(piece.k1-piece.k0)*s/piece.length).y;
}

function halfModel(kp,kn,arc,rate){
  const turn=(kp*kp-kn*kn)/rate+kp*arc,negative=turn/kn;
  if(negative<0||kp*kp/rate+kp*arc>1.3)return null;
  let pose={x:0,y:0,angle:0},station=0;const pieces=[];
  for(const[length,k0,k1]of [[kp/rate,0,kp],[arc,kp,kp],[(kp+kn)/rate,kp,-kn],[negative,-kn,-kn],[kn/rate,-kn,0]]){
    if(length<1e-9)continue;
    pieces.push({type:Math.abs(k1-k0)>1e-14?'spiral':'arc',x:pose.x,y:pose.y,heading:pose.angle,length,k0,k1,station});
    pose=advance(pose,length,k0,k1);station+=length;
  }
  return {pieces,length:station,x:pose.x,y:pose.y};
}

// Solve the throat and narrowing together. Zero curvature at the broad end
// joins the equal-width section without introducing a kink or an extra bend.
function halfBow(kn,height,options){
  const rate=options.rate*1e-6,maximum=1/options.radius;
  let low=kn*(1+1e-10),high=maximum;
  if(low<high){
    high=Math.min(high,Math.sqrt(rate*1.29));
    const atHigh=halfModel(high,kn,0,rate);
    const atLow=halfModel(low,kn,0,rate);
    if(atLow?.y>height+1e-7)return null;
    if(atHigh&&atHigh.y>=height){
      for(let i=0;i<29;i++){const k=(low+high)/2,p=halfModel(k,kn,0,rate);if(p&&p.y>=height)high=k;else low=k;}
      return halfModel((low+high)/2,kn,0,rate);
    }
  }
  const kp=maximum,minimumArc=Math.max(0,(kn*kn-kp*kp)/(rate*kp))+1e-7;
  low=minimumArc;high=(1.29-kp*kp/rate)/kp;
  if(high<=low)return null;
  const minimum=halfModel(kp,kn,low,rate),largest=halfModel(kp,kn,high,rate);
  if(!minimum||!largest||minimum.y>height||largest.y<height)return null;
  for(let i=0;i<29;i++){const arc=(low+high)/2,p=halfModel(kp,kn,arc,rate);if(p.y>=height)high=arc;else low=arc;}
  return halfModel(kp,kn,(low+high)/2,rate);
}

const cache=new Map();
export function equalWidthRange(length,options){
  const body=Math.max(0,Math.min(length,Number(options.bodyLength)||0));
  if(options.terminalStart&&options.terminalEnd)return{start:0,end:length};
  if(options.terminalStart)return{start:0,end:body};
  if(options.terminalEnd)return{start:length-body,end:length};
  const center=Math.max(body/2,Math.min(length-body/2,length/2+(Number(options.bodyShift)||0)));
  return{start:center-body/2,end:center+body/2};
}

function narrowing(span,value,height,options,swing){
  if(span<1e-6||height-value<1e-6){
    const length=Math.max(1,Math.sqrt(height*options.radius*8),Math.cbrt(height/(options.rate*1e-6)*40));
    return{...swing(length,height),x:length};
  }
  const native = nativeStationNarrowing(span, value, height, options.radius, options.rate);
  if (native) return native;
  if (native === undefined) {
    const evaluate=kn=>{
      const model=halfBow(kn,height,options);
      if(!model)return null;
      return{model,kn,error:(model.x>span?profileValue(model.pieces,model.x-span):0)-value};
    };
    let previous=null,best=null;
    // Logarithmic brackets cover short urban throats and broad mainline curves
    // without a local optimizer selecting a different bend on each mouse move.
    const maximum=1/options.radius;
    for(let i=0;i<=36;i++){
      const candidate=evaluate(maximum*Math.exp((i/36-1)*12));
      if(!candidate)continue;
      if(!best||Math.abs(candidate.error)<Math.abs(best.error))best=candidate;
      if(previous&&previous.error*candidate.error<=0){
        let low=previous,high=candidate;
        for(let j=0;j<26;j++){
          const middle=evaluate((low.kn+high.kn)/2);
          if(!middle)break;
          if(middle.error*low.error<=0)high=middle;else low=middle;
        }
        return Math.abs(low.error)<Math.abs(high.error)?low.model:high.model;
      }
      previous=candidate;
    }
    if(best&&Math.abs(best.error)<.015)return best.model;
  }
  // Very short platforms can have no circular plateau between transitions.
  // Use one continuous Euler S; the platform end remains inside that curve.
  let low=span,high=Math.max(span+1,span*100),model;
  if (options.allowWiderEnds) {
    low=Math.max(low,Math.sqrt(height*options.radius*8),Math.cbrt(height/(options.rate*1e-6)*40));
    let minimum=swing(low,height);
    for(let i=0;i<8&&(minimum.radius<options.radius||minimum.rate>options.rate*1e-6);i++)minimum=swing(low*=1.2,height);
    // Keep the extra width if the minimum permitted wing already passes
    // outside the requested platform end.
    if(minimum.fraction((low-span)/low)*height>=value)return{...minimum,x:low};
    high=Math.max(high,low+1);
  }
  for(let i=0;i<30;i++){
    const x=(low+high)/2,s=swing(x,height);
    if(s.fraction((x-span)/x)*height>value)high=x;else low=x;
    model={...s,x};
  }
  return model;
}

export function fishBow(start,end,first,middle,last,options,swing){
  const sign=Math.sign(middle)||Math.sign(first)||Math.sign(last)||1;
  const a=first*sign,b=last*sign,height=middle*sign,length=end-start;
  if(height<1e-7||a<-.001||b<-.001||height<Math.max(a,b)-.001)return null;
  const body=equalWidthRange(length,options);
  const key=[length,a,height,b,options.radius,options.rate,body.start,body.end,!!options.terminalStart,!!options.terminalEnd,!!options.returnStart,!!options.returnEnd,!!options.allowWiderEnds].map(v=>Number(v).toFixed(5)).join(':');
  let shape=cache.get(key);
  if(!shape){
    const left=options.terminalStart&&!options.returnStart?null:narrowing(body.start,a,height,options,swing);
    const right=options.terminalEnd&&!options.returnEnd?null:narrowing(length-body.end,b,height,options,swing);
    const local=[];
    if(left)for(const p of left.pieces)local.push({...p,x:p.x+body.start-left.x});
    if(body.end>body.start+1e-8)local.push({type:'line',x:body.start,y:height,heading:0,length:body.end-body.start,k0:0,k1:0});
    if(right)for(const p of right.pieces.slice().reverse()){
      const at=advance({x:p.x,y:p.y,angle:p.heading},p.length,p.k0,p.k1);
      local.push({...p,x:body.end+right.x-at.x,y:at.y,heading:-at.angle,k0:p.k1,k1:p.k0});
    }
    const compact=[];
    for(const p of local){const previous=compact.at(-1);
      if(previous?.type==='arc'&&p.type==='arc'&&Math.abs(previous.k0-p.k0)<1e-12)previous.length+=p.length;
      else compact.push({...p});
    }
    let station=0;for(const p of compact){p.station=station;station+=p.length;}
    const samples=sampleAlignment({pieces:compact,length:station},0.004);
    shape={pieces:compact,samples,left:left?Math.max(0,left.x-body.start):0,right:right?Math.max(0,right.x-(length-body.end)):0};
    if(cache.size>128)cache.delete(cache.keys().next().value);cache.set(key,shape);
  }
  return {pieces:shape.pieces.map(p=>({...p,x:p.x+start,y:p.y*sign,heading:p.heading*sign,k0:p.k0*sign,k1:p.k1*sign})),
    left:shape.left,right:shape.right,
    at(x){
      x-=start;const ps=shape.samples;
      if(x<=ps[0].x)return ps[0].y*sign;
      if(x>=ps.at(-1).x)return ps.at(-1).y*sign;
      let lo=0,hi=ps.length-1;
      while(hi-lo>1){const m=(lo+hi)>>1;if(ps[m].x<x)lo=m;else hi=m;}
      return (ps[lo].y+(ps[hi].y-ps[lo].y)*(x-ps[lo].x)/(ps[hi].x-ps[lo].x))*sign;
    }};
}
