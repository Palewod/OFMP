import {smartMemberParts,smartMemberNodeRange,joinSmartMemberBindings} from './smart-member.js';

const EPSILON=1e-7;

// The ordinary path join creates a real connector between the two member
// intervals. Register ownership of that connector on the joined source too;
// otherwise the runtime sees an uncovered interval and draws it a second time.
export function claimJoinedMemberGap(feature, a, b) {
  if(a===b || a.parent!==b.parent || a.band!==b.band || a.role!==b.role ||
    !!a.sourceReversed!==!!b.sourceReversed)return false;
  const from=Number(a.sourceFrom??0),oldTo=Number(a.sourceTo??1),nextTo=Number(b.sourceFrom??0);
  if(nextTo<oldTo-EPSILON)return false;
  const [aStart,aEnd]=smartMemberNodeRange(feature,a),[bStart,bEnd]=smartMemberNodeRange(feature,b);
  const ai=a.sourceReversed?aStart:aEnd,bi=b.sourceReversed?bEnd:bStart;
  if(a.sourceReversed?ai<bi:ai>bi)return false;
  const low=Math.min(ai,bi),high=Math.max(ai,bi);
  for(const other of smartMemberParts(feature)) {
    if(other===a||other===b)continue;
    const [start,end]=smartMemberNodeRange(feature,other);
    if(start<high && end>low)return false;
  }
  if(nextTo>oldTo+EPSILON) {
    for(const entry of a.baseline||[]) {
      const global=from+(a.sourceReversed?1-entry.fraction:entry.fraction)*(oldTo-from);
      const forward=(global-from)/Math.max(EPSILON,nextTo-from);
      entry.fraction=a.sourceReversed?1-forward:forward;
    }
    a.sourceTo=nextTo;
  }
  return true;
}

export function claimMergedMemberGap(feature, aRange, bRange) {
  const parts=smartMemberParts(feature);
  const match=(part,range)=>part.parent===range.parent&&part.band===range.band&&part.role===range.role&&
    Math.abs((part.sourceFrom??0)-(range.sourceFrom??0))<EPSILON&&Math.abs((part.sourceTo??1)-(range.sourceTo??1))<EPSILON;
  const a=parts.find(part=>match(part,aRange)),b=parts.find(part=>match(part,bRange));
  if(a&&b&&claimJoinedMemberGap(feature,a,b))joinSmartMemberBindings(feature,parts);
}

// Repair the same missing ownership in saved data. Only consecutive intervals
// in one existing physical path qualify; separate paths and foreign intervals
// are kept intact. This is metadata repair, never geometry regeneration.
export function normalizeSmartMemberGaps(project) {
  const changed=[];
  for(const feature of project.features) {
    const parts=smartMemberParts(feature);
    if(feature.geometry!=='line'||parts.length<2)continue;
    const groups=new Map();
    for(const part of parts) {
      const key=JSON.stringify([part.parent,part.band,part.role,!!part.sourceReversed]);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(part);
    }
    let repaired=false;
    for(const group of groups.values()) {
      group.sort((a,b)=>(a.sourceFrom??0)-(b.sourceFrom??0));
      for(let i=1;i<group.length;i++) {
        const a=group[i-1],b=group[i];
        if((b.sourceFrom??0)>(a.sourceTo??1)+EPSILON&&claimJoinedMemberGap(feature,a,b))repaired=true;
      }
    }
    if(repaired){joinSmartMemberBindings(feature,parts);changed.push(feature.id)}
  }
  return changed;
}
