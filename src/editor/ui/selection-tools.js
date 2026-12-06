import { matchesKey } from '../input/bindings.js';
import { settings } from '../state/settings.js';
import { fullCrop, cropFrame, dragCrop, applyReferenceCrop } from '../geometry/image-crop.js';
import { referenceLocal, referencePoint, referenceCorners, referenceHandleHit, dragReference, referenceCursor, REFERENCE_HANDLES } from '../geometry/reference-transform.js';
import { selectionFrameMarkup } from '../render/selection-frame.js';
import { prepareAffineSelection, applyAffineSelection, applyGeographicSelection, rebaseAffineSelection } from '../geometry/affine-selection.js';
import { allNodes } from '../geometry/rings.js';
import { groundBounds, groundDrag, groundFrame, localPlanetCoordinates, projectedGroundTransform } from '../../planet/ground-transform.js';

export function installSelectionTools({map,getProject,getSelected,getReference,isEditable,coord,scale,render,panels,notify,setTool,snapshot,restore,commit,edit,invalidate,createMobileToolbar}) {
  let state=null,gesture=null,bar=null,inlineConsumedClick=false;
  let pendingMove = null, moveFrame = null;
  const repaint=()=>{render();if(state?.kind==='crop')bar.querySelector('.selection-tool-status').textContent=`${Math.round((state.box.right-state.box.left)*100)}% × ${Math.round((state.box.bottom-state.box.top)*100)}%`;};
  function clearMove() {
    if (moveFrame !== null) cancelAnimationFrame(moveFrame);
    moveFrame = null;
    pendingMove = null;
  }
  function publishMove() {
    const pending = pendingMove;
    clearMove();
    if (!pending || pending.state !== state || pending.gesture !== gesture) return;
    const { point, shift } = pending;
    if (state.kind === 'crop') {
      state.box = dragCrop(state.original, gesture.initial, gesture.handle, gesture.start, point,
        { aspect: state.aspect || (shift ? state.original.width / state.original.height : 0) });
    } else {
      if (state.coordinates) {
        const { coordinates } = state;
        try {
          const transform = groundDrag(gesture.ground, coordinates.planet, gesture.groundBox,
            gesture.handle, coordinates.toGeo(gesture.start), coordinates.toGeo(point), shift);
          const apply = projectedGroundTransform(coordinates, transform, point.x);
          const box = groundBounds(referenceCorners(gesture.initial).map(apply), state.frame.id);
          applyGeographicSelection(state.prepared, apply, { finalize: false });
          Object.assign(state.frame, box, { rotation: 0, shearX: 0, shearY: 0 });
          state.geographicTransform = apply;
        } catch {
          return; // Keep the last valid preview outside the geographic chart.
        }
      } else {
        dragReference(state.frame, gesture.initial, gesture.handle, gesture.start, point,
          { keepAspect: !shift, snapRotation: shift });
        applyAffineSelection(state.prepared, state.initial, state.frame);
      }
      state.dirty = true;
      const work = state.prepared.work;
      const simple = work.objects.length <= 256 && !work.dependentRoads.length && work.objects.every(feature =>
        !feature.extensions?.smartRoad?.enabled && !feature.extensions?.smartPart && !feature.extensions?.svgSource);
      invalidate(simple ? { affine: work } : undefined);
      if (simple) state.preview ??= { type: 'objects', ids: [...work.objectIds] };
    }
    repaint();
  }
  function close(){clearMove();bar?.remove();bar=null;state=null;gesture=null;render();panels();}
  function cancel(){if(!state)return;const old=state;if(old.kind==='free'&&(!old.inline||old.dirty))restore(old.before);close();}
  function apply(){if(!state)return;publishMove();const old=state;state=null;bar?.remove();bar=null;
    if(old.kind==='crop')edit(()=>applyReferenceCrop(old.ref,old.box),'裁剪图片');
    else if(old.dirty){
      if(old.geographicTransform)applyGeographicSelection(old.prepared,old.geographicTransform);
      commit(old.before,'自由变换');
    }else restore(old.before);
    gesture=null;render();panels();
  }
  function toolbar(title,options='') {
    if (createMobileToolbar) {
      bar=createMobileToolbar(state.kind==='crop'?options:'',cancel,apply);
      map.parentElement.append(bar);
      return;
    }
    bar=document.createElement('div');bar.className='selection-tool-bar';
    bar.innerHTML=`<strong>${title}</strong>${options}<span class="selection-tool-status"></span><button data-selection-cancel>取消</button><button class="primary" data-selection-apply>应用</button>`;
    map.parentElement.append(bar);bar.querySelector('[data-selection-cancel]').onclick=cancel;bar.querySelector('[data-selection-apply]').onclick=apply;
  }
  function beginCrop(){
    cancel();const ref=getReference();
    if(!ref||ref.locked||ref.kind==='vector'||ref.svgMarkup||ref.projectionMesh)return notify('请选择一张可编辑的平面图片');
    setTool('select');state={kind:'crop',ref,original:structuredClone(ref),box:fullCrop(),aspect:0};
    toolbar('裁剪图片','<select aria-label="裁剪比例"><option value="0">自由比例</option><option value="original">原始比例</option><option value="1">1:1</option><option value="1.3333333333333333">4:3</option><option value="1.7777777777777777">16:9</option></select>'+(createMobileToolbar?'':'<button data-crop-reset>重置</button>'));
    const choose=bar.querySelector('select');choose.onchange=()=>{
      state.aspect=choose.value==='original'?ref.width/ref.height:Number(choose.value);
      const ratio=state.aspect;if(ratio){const w=Math.min(1,ratio*ref.height/ref.width),h=w*ref.width/(ratio*ref.height);state.box={left:(1-w)/2,right:(1+w)/2,top:(1-h)/2,bottom:(1+h)/2};}repaint();
    };
    const reset = bar.querySelector('[data-crop-reset]'); if (reset) reset.onclick=()=>{state.box=fullCrop();state.aspect=0;choose.value='0';repaint();};repaint();
  }
  function beginFree({inline=false}={}){
    cancel();const p=getProject(),features=getSelected().filter(isEditable);
    if(!features.length)return notify('请先选择可编辑对象');
    const points=features.flatMap(f=>allNodes(f).map(id=>p.nodes[id]).filter(Boolean));
    if(!points.length)return;
    // The ordinary renderer owns the painted family bounds, including smart
    // carriageways, offsets and line widths. Do not frame only its centreline.
    const selectedIds=new Set(features.map(f=>f.id));
    let left = Infinity, top = Infinity, rightEdge = -Infinity, bottomEdge = -Infinity;
    for (const el of document.querySelectorAll('#scene [data-id], [data-label]')) {
      if (!selectedIds.has(el.dataset.id) && !selectedIds.has(el.getAttribute('data-label'))) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height && !el.hasAttribute('data-label')) continue;
      left = Math.min(left, r.left); top = Math.min(top, r.top);
      rightEdge = Math.max(rightEdge, r.right); bottomEdge = Math.max(bottomEdge, r.bottom);
    }
    if (Number.isFinite(left))
      points.push(coord({ clientX: left, clientY: top }), coord({ clientX: rightEdge, clientY: bottomEdge }));
    for(const f of features)if(f.geometry==='point'&&f.nodes.length){const q=p.nodes[f.nodes[0]],pad=8/scale();points.push({x:q.x-pad,y:q.y-pad},{x:q.x+pad,y:q.y+pad});}
    let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
    for(const p of points){x=Math.min(x,p.x);y=Math.min(y,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);}
    const frame={id:'free-transform',x,y,width:Math.max(12/scale(),right-x),height:Math.max(12/scale(),bottom-y),rotation:0};
    if(!inline)setTool('select');const before=snapshot();const prepared=prepareAffineSelection(p,features.map(f=>f.id));
    state={kind:'free',before,prepared,initial:structuredClone(frame),frame,dirty:false,inline,project:p,
      coordinates:localPlanetCoordinates(p),ids:features.map(f=>f.id)};
    if(!inline)toolbar('自由变换','<span>拖动手柄缩放 / 旋转 · Shift 切换约束</span>');
    invalidate();repaint();
  }
  function syncInspector(tab){
    const features=getSelected().filter(isEditable),ids=features.map(f=>f.id).join(',');
    if(tab!=='transform'||!features.length||getReference()){
      if(state?.inline){clearMove();state=null;gesture=null;render()}
      return;
    }
    if(state&&!state.inline)return;
    if(state?.inline&&state.project===getProject()&&state.ids.join(',')===ids&&!state.prepared.points.some(p=>p.target.x!==p.x||p.target.y!==p.y))return;
    if(gesture)return;
    // Numeric inspector transforms already committed their own history entry.
    // Reframe their result without restoring the earlier interactive snapshot.
    if(state?.inline)state=null;
    beginFree({inline:true});
  }
  function overlay(){
    if(!state)return '';
    if(state.kind==='free')return selectionFrameMarkup(state.frame,scale());
    const outer=referenceCorners(state.original),frame=cropFrame(state.original,state.box),inner=referenceCorners(frame);
    const path=points=>points.map((p,i)=>(i?'L':'M')+p.x+' '+p.y).join('')+'Z';
    const grid=[1/3,2/3].flatMap(t=>{
      const a=referencePoint(frame,(t-.5)*frame.width,-frame.height/2),b=referencePoint(frame,(t-.5)*frame.width,frame.height/2);
      const c=referencePoint(frame,-frame.width/2,(t-.5)*frame.height),d=referencePoint(frame,frame.width/2,(t-.5)*frame.height);
      return [`M${a.x} ${a.y}L${b.x} ${b.y}`,`M${c.x} ${c.y}L${d.x} ${d.y}`];
    }).join('');
    return `<g data-crop-overlay pointer-events="none"><path d="${path(outer)}${path(inner)}" fill="#000" fill-opacity=".6" fill-rule="evenodd"/><path d="${grid}" fill="none" stroke="white" stroke-opacity=".65" stroke-width="${.7/scale()}"/>${selectionFrameMarkup(frame,scale(),{crop:true})}</g>`;
  }
  function hit(point){
    if(state.kind==='free')return referenceHandleHit(state.frame,point,scale());
    const frame=cropFrame(state.original,state.box);
    const candidates=REFERENCE_HANDLES.map(([name,x,y])=>({name,...referencePoint(frame,x*frame.width/2,y*frame.height/2)}));
    const handle=candidates.map(h=>({...h,d:Math.hypot(h.x-point.x,h.y-point.y)*scale()})).filter(h=>h.d<=11).sort((a,b)=>a.d-b.d)[0];
    if(handle)return handle.name;
    const local=referenceLocal(frame,point);return Math.abs(local.x)<=frame.width/2&&Math.abs(local.y)<=frame.height/2?'move':null;
  }
  map.addEventListener('pointerdown',event=>{
    if(!state||event.button!==0)return;
    const point=coord(event),handle=hit(point);
    if(state.inline&&!handle)return;
    event.preventDefault();event.stopImmediatePropagation();inlineConsumedClick=!!state.inline;
    if(!handle)return;
    gesture={handle,start:point,initial:structuredClone(state.kind==='crop'?state.box:state.frame)};
    if(state.coordinates){
      const {coordinates,frame}=state;
      gesture.ground=groundFrame(coordinates.toGeo(referencePoint(frame,0,0)),coordinates.planet);
      gesture.groundBox=groundBounds(referenceCorners(frame).map(q=>gesture.ground.forward(coordinates.toGeo(q))));
    }
    map.setPointerCapture(event.pointerId);
  },true);
  map.addEventListener('pointermove',event=>{
    if(!state || event.buttons & 4)return;event.stopImmediatePropagation();const point=coord(event);
    if(!gesture){map.style.cursor=referenceCursor(state.kind==='crop'?cropFrame(state.original,state.box):state.frame,hit(point));return;}
    pendingMove = { state, gesture, point, shift: event.shiftKey };
    if (moveFrame === null) moveFrame = requestAnimationFrame(publishMove);
  },true);
  map.addEventListener('pointerup',event=>{
    if(!state||!gesture)return;event.preventDefault();event.stopImmediatePropagation();publishMove();gesture=null;
    state.preview = null;
    if(map.hasPointerCapture(event.pointerId))map.releasePointerCapture(event.pointerId);
    if(state.kind==='free'&&state.inline&&state.dirty){
      const before=state.before;
      if(state.geographicTransform)applyGeographicSelection(state.prepared,state.geographicTransform);
      state.initial=structuredClone(state.frame);state.prepared=rebaseAffineSelection(state.prepared);state.dirty=false;
      state.geographicTransform=null;
      commit(before,'自由变换');state.before=snapshot();
    }
    repaint();
  },true);
  map.addEventListener('pointercancel',event=>{
    if(!state||!gesture)return;
    event.stopImmediatePropagation();
    clearMove();
    state.preview = null;
    if(state.kind==='crop')state.box=gesture.initial;
    else if(state.coordinates) {
      state.frame=gesture.initial;
      applyGeographicSelection(state.prepared,q=>q,{finalize:false});
      state.geographicTransform=null;state.dirty=false;invalidate();
    } else {state.frame=gesture.initial;applyAffineSelection(state.prepared,state.initial,state.frame);invalidate();}
    gesture=null;repaint();
  },true);
  for(const type of ['click','dblclick','contextmenu'])map.addEventListener(type,event=>{if(!state)return;if(state.inline){if(!inlineConsumedClick)return;inlineConsumedClick=false;event.preventDefault();event.stopImmediatePropagation();return;}event.preventDefault();event.stopImmediatePropagation();if(type==='dblclick')apply();},true);
  window.addEventListener('keydown',event=>{
    if(!state||event.target.closest('input,textarea,select'))return;
    const keys = settings(getProject()).shortcuts;
    if(matchesKey(event, keys.undo)){if(!state.inline){apply();}return;}
    if(state.inline&&!gesture)return;
    if([keys.cancel,keys.finish].some(key=>matchesKey(event,key))){event.preventDefault();event.stopImmediatePropagation();if(matchesKey(event,keys.cancel))cancel();else apply();}
    else if([keys.cut,keys.copy,keys.paste,keys.delete].some(key=>matchesKey(event,key))){event.preventDefault();event.stopImmediatePropagation();}
  },true);
  map.addEventListener('editor-tool-change',()=>{if(state)cancel();});
  return {beginCrop,beginFree,cancel,overlay,syncInspector,isActive:()=>!!state,kind:()=>state?.kind,
    affinePreview:()=>gesture && state?.preview};
}
