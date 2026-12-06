import { parseSVG, svgSize, sanitizeSVG } from '../import/import.js';
import { layerOpacity } from '../model/layer-opacity.js';
const geometry = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line', 'use', 'text']);
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function hiddenSVGSourceIds(project, selected) {
  const hidden = new Set();
  for (const reference of project.references) {
    const sources = project.features.filter(
      (f) => f.extensions?.svgSource?.refId === reference.id && selected(f.category),
    );
    if (!reference.svgMarkup || !sources.length) continue;
    const doc = parseSVG(reference.svgMarkup),
      keys = new Set();
    for (const el of doc.querySelectorAll('[data-ofmp-source]')) {
      let visibility = null;
      for (let at = el; at?.nodeType === 1; at = at.parentElement) {
        if (visibility == null) visibility = at.style?.visibility || at.getAttribute('visibility') || null;
        if ((at.style?.display || at.getAttribute('display')) === 'none') {
          keys.add(el.getAttribute('data-ofmp-source'));
          break;
        }
      }
      if (['hidden', 'collapse'].includes(visibility)) keys.add(el.getAttribute('data-ofmp-source'));
    }
    for (const f of sources) if (keys.has(f.extensions.svgSource.key)) hidden.add(f.id);
  }
  return hidden;
}
function isolateIds(doc, prefix) {
  const ids = new Map([...doc.querySelectorAll('[id]')].map((el) => [el.id, prefix + el.id]));
  const urls = (value) =>
    value.replace(/url\(\s*(['"]?)#([^\s)'";]+)\1\s*\)/g, (all, q, id) =>
      ids.has(id) ? `url(#${ids.get(id)})` : all,
    );
  for (const el of doc.querySelectorAll('*')) {
    if (el.id) el.id = ids.get(el.id);
    for (const attr of el.attributes) {
      if (attr.name === 'id') continue;
      let value = urls(attr.value);
      if (attr.localName === 'href' && value.startsWith('#') && ids.has(value.slice(1)))
        value = '#' + ids.get(value.slice(1));
      attr.value = value;
    }
    if (el.localName === 'style')
      el.textContent = urls(el.textContent).replace(/([^{}]+)\{/g, (all, selector) => {
        for (const [id, next] of ids)
          selector = selector.replace(new RegExp('#' + escaped(id) + '(?![\\w-])', 'g'), '#' + next);
        return selector + '{';
      });
  }
}
export function exportSVGReferences(project, selected) {
  const references = [];
  let serial = 0;
  for (const reference of project.references) {
    const sources = project.features.filter((f) => f.extensions?.svgSource?.refId === reference.id);
    if (!reference.svgMarkup || !sources.length) {
      if (selected('reference:' + reference.id)) references.push(reference);
      continue;
    }
    for (const id of [...new Set(sources.map((f) => f.category))]) {
      if (!selected(id)) continue;
      const keys = new Set(sources.filter((f) => f.category === id).map((f) => f.extensions.svgSource.key)),
        doc = parseSVG(reference.svgMarkup);
      for (const el of doc.querySelectorAll('[data-ofmp-source]')) {
        if (!keys.has(el.getAttribute('data-ofmp-source'))) el.remove();
        else if (layerOpacity(project, id) < 1) {
          const opacity = Number.parseFloat(el.style.opacity || el.getAttribute('opacity') || '1');
          el.style.opacity = String((Number.isFinite(opacity) ? opacity : 1) * layerOpacity(project, id));
        }
      }
      for (const el of doc.querySelectorAll('*')) {
        if (
          !geometry.has(el.localName) ||
          el.closest('defs,clipPath,mask,pattern,marker,symbol') ||
          el.hasAttribute('data-ofmp-source')
        )
          continue;
        if ((id === 'svg_text') !== (el.localName === 'text')) el.remove();
      }
      isolateIds(doc, 'ofmp-export-source-' + serial++ + '-');
      const root = doc.documentElement,
        box = svgSize(doc);
      root.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
      const data = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(sanitizeSVG(doc))));
      root.setAttribute('x', reference.x);
      root.setAttribute('y', reference.y);
      root.setAttribute('width', reference.width);
      root.setAttribute('height', reference.height);
      root.setAttribute('preserveAspectRatio', 'none');
      references.push({ ...reference, category: id, data, exportVectorMarkup: sanitizeSVG(doc) });
    }
  }
  return references;
}
