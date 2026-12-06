import {ringPoints} from '../geometry/rings.js';
import {gradeAt} from '../geometry/structure-grade.js';
import {compareGrade} from '../geometry/paint-order.js';
import {category} from '../model/model.js';

// Index supporting lines rather than testing every pair of segments. Different
// subdivisions, reversed directions and polygon closing edges share one index.
export function partialOverlaps(project, features, duplicateKeys) {
  const angleStep=1e-8,offsetStep=1e-5,tolerance=1e-6;
  const buckets=new Map(),reported=new Set(),result=[];
  const buildings = new Set(features.filter((f) => f.geometry === 'polygon' &&
    category(f.category, project)?.osm?.building).map((f) => f.id));
  for(const f of features) {
    if(f.geometry==='point')continue;
    for(const points of ringPoints(project,f)) {
      const closed=f.geometry==='polygon'&&!f.openPath;
      for(let i=0,n=points.length-(closed?0:1);i<n;i++) {
        const a=points[i],b=points[(i+1)%points.length],length=Math.hypot(b.x-a.x,b.y-a.y);
        if(length<tolerance)continue;
        let ux=(b.x-a.x)/length,uy=(b.y-a.y)/length;
        if(ux<0||(ux===0&&uy<0)){ux=-ux;uy=-uy}
        const angle=Math.round(Math.atan2(uy,ux)/angleStep),offset=Math.round((-uy*a.x+ux*a.y)/offsetStep);
        for(let da=-1;da<=1;da++)for(let dd=-1;dd<=1;dd++) {
          for(const s of buckets.get(`${angle+da}:${offset+dd}`)||[]) {
            if(s.f===f || buildings.has(f.id) && buildings.has(s.f.id))continue;
            const key=[s.f.id,f.id].sort().join('|');
            if(reported.has(key)||duplicateKeys.get(s.f.id)===duplicateKeys.get(f.id))continue;
            if(Math.abs(ux*(s.a.y-a.y)-uy*(s.a.x-a.x))>tolerance||Math.abs(ux*(s.b.y-a.y)-uy*(s.b.x-a.x))>tolerance)continue;
            const at=q=>(q.x-a.x)*ux+(q.y-a.y)*uy;
            const low=Math.max(Math.min(0,at(b)),Math.min(at(s.a),at(s.b))),high=Math.min(Math.max(0,at(b)),Math.max(at(s.a),at(s.b)));
            if(high-low<=tolerance)continue;
            const point={x:a.x+ux*(low+high)/2,y:a.y+uy*(low+high)/2};
            if(compareGrade(gradeAt(project,f,point),gradeAt(project,s.f,point)))continue;
            reported.add(key);result.push({features:[s.f.id,f.id],point});
          }
        }
        const key=`${angle}:${offset}`;
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push({f,a,b});
      }
    }
  }
  return result;
}
