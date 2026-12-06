import { referenceCorners } from '../editor/geometry/reference-transform.js';
import { referenceMarkup } from '../editor/render/reference.js';

// Keep both the canonical vector source and its decoration-only preview as
// SVG. Cropping an affine reference's unrotated rectangle changes the image
// transform; rendering it to a bitmap instead loses detail at planet zooms.
export function cropAffineReference(reference, box) {
  const corners=referenceCorners(reference),
    x=Math.max(box.x,Math.min(...corners.map(q=>q.x))),
    y=Math.max(box.y,Math.min(...corners.map(q=>q.y))),
    width=Math.min(box.x+box.w,Math.max(...corners.map(q=>q.x)))-x,
    height=Math.min(box.y+box.h,Math.max(...corners.map(q=>q.y)))-y;
  if(!(width>0&&height>0))return null;
  const wrap=content=>`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">${content}</svg>`;
  const markup=reference.svgMarkup?.replace(/<svg\b([^>]*)>/,(_tag,attrs)=>{
    const match=/\bviewBox\s*=\s*["']([^"']*)["']/i.exec(attrs),
      values=match?.[1].trim().split(/[\s,]+/).map(Number),
      original=values?.length===4&&values.every(Number.isFinite)?values:[0,0,reference.width,reference.height],
      crop=reference.crop||{x:0,y:0,w:1,h:1},
      view=[original[0]+original[2]*crop.x,original[1]+original[3]*crop.y,original[2]*crop.w,original[3]*crop.h];
    const rest=attrs.replace(/\s(?:x|y|width|height|viewBox|preserveAspectRatio)\s*=\s*(?:"[^"]*"|'[^']*')/gi,'');
    return `<svg${rest} x="${reference.x}" y="${reference.y}" width="${reference.width}" height="${reference.height}" viewBox="${view.join(' ')}" preserveAspectRatio="none" overflow="hidden">`;
  });
  const svgMarkup=markup?wrap(referenceMarkup({...reference,opacity:1,exportVectorMarkup:markup},'')):null,
    preview=wrap(referenceMarkup({...reference,opacity:1},reference.previewData||reference.data));
  const next={...reference,x,y,width,height,rotation:0,shearX:0,shearY:0,flipX:false,flipY:false,
    ...(svgMarkup?{svgMarkup}:{}),data:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(preview)};
  delete next.previewData;delete next.crop;delete next.clipPolygon;delete next.svgSignature;
  return next;
}
