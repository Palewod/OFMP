import { projectedReferenceMarkup } from '../../planet/reference-projection.js';
import { referenceMatrix } from '../geometry/reference-transform.js';

export function updateReferenceImage(element, reference, url) {
  if (element?.localName !== 'image' || element.getAttribute('href') !== url ||
      element.dataset.referenceId !== String(reference.id) || reference.projectionMesh ||
      reference.exportVectorMarkup || reference.crop || reference.clipPolygon?.length >= 3) return false;
  for (const [name, value] of Object.entries({
    x: reference.x, y: reference.y, width: reference.width, height: reference.height,
    opacity: reference.opacity, transform: referenceMatrix(reference),
  })) {
    if (element.getAttribute(name) !== String(value)) element.setAttribute(name, value);
  }
  return true;
}

const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export function referenceMarkup(r, url) {
  if (r.projectionMesh) return `<g data-reference-id="${escape(r.id)}">${projectedReferenceMarkup(r, url, escape)}</g>`;
  const transform = referenceMatrix(r);
  const common = `x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" opacity="${r.opacity}" transform="${transform}"`;
  const image = r.exportVectorMarkup
    ? `<g data-reference-id="${escape(r.id)}" opacity="${r.opacity}" transform="${transform}">${r.exportVectorMarkup}</g>`
    : r.crop
    ? `<svg data-reference-id="${escape(r.id)}" ${common} viewBox="${r.crop.x} ${r.crop.y} ${r.crop.w} ${r.crop.h}" preserveAspectRatio="none" overflow="hidden"><image href="${escape(url)}" x="0" y="0" width="1" height="1" preserveAspectRatio="none"/></svg>`
    : `<image data-reference-id="${escape(r.id)}" href="${escape(url)}" ${common} preserveAspectRatio="none"/>`;
  if (r.clipPolygon?.length >= 3) {
    const id = `ofmp-reference-clip-${String(r.id || 'reference').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const points = r.clipPolygon.map((q) => `${q.x},${q.y}`).join(' ');
    return `<defs><clipPath id="${id}" clipPathUnits="userSpaceOnUse"><polygon points="${points}"/></clipPath></defs><g clip-path="url(#${id})">${image}</g>`;
  }
  return image;
}
