import { referenceCorners, referenceHandles, REFERENCE_HANDLES, referencePoint } from '../geometry/reference-transform.js';
export function selectionFrameMarkup(ref,scale,{crop=false, outline=referenceCorners(ref), handles: overrides}={}) {
  const path=outline.map((q,i)=>(i?'L':'M')+q.x+' '+q.y).join('')+'Z';
  const handles=overrides ?? (crop?REFERENCE_HANDLES.map(([name,x,y])=>({name,...referencePoint(ref,x*ref.width/2,y*ref.height/2),angle:Math.atan2(y,x)})):referenceHandles(ref,scale));
  const arrow='M-6 0L-2.5-3.5V-1.3H2.5V-3.5L6 0L2.5 3.5V1.3H-2.5V3.5Z';
  const buttons=handles.filter(h=>h.name!=='rotate').map(h=>{
    const handle=REFERENCE_HANDLES.find(([name])=>name===h.name),[,x,y]=handle;
    const shape=crop?(x&&y?`M${-x*10} 0H0V${-y*10}`:x?'M0-7V7':'M-7 0H7'):arrow;
    return `<g data-${crop?'crop':'reference'}-handle="${h.name}" transform="translate(${h.x} ${h.y}) ${crop?'':`rotate(${h.angle*180/Math.PI})`} scale(${1/scale})"><path d="${shape}" fill="${crop?'none':'#16211c'}" stroke="${crop?'white':'#f6f8f2'}" stroke-width="${crop?5:.65}" stroke-linejoin="round"/>${crop?`<path d="${shape}" fill="none" stroke="black" stroke-width="3"/>`:''}</g>`;
  }).join('');
  const rotation=handles.find(h=>h.name==='rotate');
  const rotate=rotation?`<g data-reference-handle="rotate" transform="translate(${rotation.x} ${rotation.y}) scale(${1/scale})"><path d="M5-4A6.5 6.5 0 1 0 5 4" fill="none" stroke="#f6f8f2" stroke-width="3"/><path d="M5-4A6.5 6.5 0 1 0 5 4" fill="none" stroke="#16211c" stroke-width="1.7" stroke-linecap="round"/><path d="M5-8L6-2 0-3Z" fill="#16211c" stroke="#f6f8f2" stroke-width=".65" stroke-linejoin="round"/></g>`:'';
  return `<g data-${crop?'crop':'reference'}-selection="${ref.id}" pointer-events="none"><path data-reference-outline="true" d="${path}" fill="none" stroke="${crop?'#000000':'#426a58'}" stroke-width="${(crop?1.5:1)/scale}" ${crop?'':`stroke-dasharray="${3/scale} ${3/scale}"`}/>${buttons}${rotate}</g>`;
}
