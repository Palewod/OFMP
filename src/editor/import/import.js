import { svgSolidColor } from './svg-color.js';
// SVG is parsed as inert XML. Only a small, explicit geometry subset enters the live DOM.
const NS = 'http://www.w3.org/2000/svg';
export function parseSVG(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') throw Error('SVG 文件无效');
  return doc;
}
export function svgSize(doc) {
  const root = doc.documentElement,
    box = (root.getAttribute('viewBox') || '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)
    return { x: box[0], y: box[1], width: box[2], height: box[3] };
  const unit = (s) => {
    const m = String(s || '').match(/^([\d.]+)(px|mm|cm|in|pt|pc)?$/);
    return m ? +m[1] * ({ px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 }[m[2]] || 1) : 0;
  };
  return {
    x: 0,
    y: 0,
    width: unit(root.getAttribute('width')) || 1000,
    height: unit(root.getAttribute('height')) || 1000,
  };
}
export function svgGroups(doc) {
  return [...doc.querySelectorAll('g')].map((g, i) => ({
    index: i,
    name: g.getAttribute('inkscape:label') || g.getAttribute('id') || `分组 ${i + 1}`,
  }));
}
export function svgPixelWidth(doc) {
  const raw = doc.documentElement.getAttribute('width') || '',
    m = raw.trim().match(/^([\d.]+)(px|mm|cm|in|pt|pc)?$/);
  return m && +m[1] > 0
    ? +m[1] * ({ px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 }[m[2]] || 1)
    : svgSize(doc).width;
}
export function importFactor(size, doc, mode, value) {
  if (!Number.isFinite(value) || value <= 0) throw Error('比例必须为正数');
  if (mode === 'width') return value / size.width;
  if (mode === 'height') return value / size.height;
  if (mode === 'unit') return value;
  const pixels = doc ? svgPixelWidth(doc) : size.width;
  return ((value * pixels) / size.width) * (mode === 'mm' ? 25.4 / 96 : 1);
}
export function sanitizeSVG(doc) {
  const clone = doc.documentElement.cloneNode(true);
  const allowed = new Set([
    'svg',
    'g',
    'path',
    'line',
    'polyline',
    'polygon',
    'rect',
    'circle',
    'ellipse',
    'text',
    'tspan',
    'defs',
    'linearGradient',
    'radialGradient',
    'stop',
    'clipPath',
    'mask',
    'title',
    'desc',
    'image',
    'use',
  ]);
  const styleProperties = new Set([
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'opacity',
    'font-size',
    'font-family',
    'font-weight',
    'text-anchor',
    'display',
    'visibility',
    'stop-color',
    'stop-opacity',
  ]);
  for (const el of [clone, ...clone.querySelectorAll('*')]) {
    if (!allowed.has(el.localName)) {
      el.remove();
      continue;
    }
    for (const a of [...el.attributes]) {
      if (a.name === 'style') {
        const safe = a.value
          .split(';')
          .filter((rule) => {
            const [key, ...value] = rule.split(':');
            return styleProperties.has(key.trim()) && !/url\s*\(|expression|@|\\/i.test(value.join(':'));
          })
          .join(';');
        el.setAttribute('style', safe);
      } else if (/href/i.test(a.name)) {
        // Raster data URIs may carry a charset, use URL encoding, or use the
        // common image/jpg alias. SVG/script payloads remain disallowed here.
        if (!/^#[-\w:.]+$/.test(a.value) && !/^data:image\/(?:png|jpe?g|webp|gif|bmp|avif)(?:;charset=[\w-]+)?(?:;base64)?,[a-z\d+/=%\s._~-]+$/i.test(a.value))
          el.removeAttribute(a.name);
        else if (/^data:image\/jpg[;,]/i.test(a.value)) el.setAttribute(a.name, a.value.replace(/^data:image\/jpg/i, 'data:image/jpeg'));
      } else if (/^on/i.test(a.name) || /url\s*\(\s*(?!#)/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return new XMLSerializer().serializeToString(clone);
}
export function extractSVG(doc, groupIndex = -1) {
  const size = svgSize(doc);
  const host = document.createElementNS(NS, 'svg');
  host.setAttribute('viewBox', `${size.x} ${size.y} ${size.width} ${size.height}`);
  host.setAttribute('width', size.width);
  host.setAttribute('height', size.height);
  host.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none';
  document.body.append(host);
  const target = groupIndex < 0 ? null : doc.querySelectorAll('g')[groupIndex];
  const output = [];
  let skipped = 0;
  const sources = [],
    styles = [];
  let current = null,
    currentStyle = null;
  const push = output.push.bind(output);
  output.push = (points) => {
    sources.push(current);
    styles.push(currentStyle);
    return push(points);
  };
  const walk = (source, parent, included) => {
    for (const el of source.children) {
      const type = el.localName;
      const include = included || el === target;
      if (['svg', 'g'].includes(type)) {
        const g = document.createElementNS(NS, 'g');
        for (const key of ['transform', 'fill', 'stroke', 'stroke-width', 'style'])
          if (el.hasAttribute(key)) g.setAttribute(key, el.getAttribute(key));
        parent.append(g);
        walk(el, g, include);
        continue;
      }
      if (!include) continue;
      if (!['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse'].includes(type)) {
        if (!['defs', 'title', 'desc'].includes(type)) skipped++;
        continue;
      }
      current = el.getAttribute('data-ofmp-source');
      const shape = document.createElementNS(NS, type);
      for (const key of [
        'd',
        'points',
        'x',
        'y',
        'x1',
        'y1',
        'x2',
        'y2',
        'cx',
        'cy',
        'r',
        'rx',
        'ry',
        'width',
        'height',
        'transform',
        'fill',
        'stroke',
        'stroke-width',
        'style',
      ])
        if (el.hasAttribute(key)) shape.setAttribute(key, el.getAttribute(key));
      parent.append(shape);

      try {
        const matrix = host.getCTM().inverse().multiply(shape.getCTM());
        const computed = getComputedStyle(shape),
          color = computed.stroke !== 'none' ? computed.stroke : computed.fill;
        currentStyle = {
          color: svgSolidColor(color),
          widthM: (parseFloat(computed.strokeWidth) || 1) * Math.hypot(matrix.a, matrix.b),
        };
        const transform = (q) => {
          const p = new DOMPoint(q.x, q.y).matrixTransform(matrix);
          return { x: p.x - size.x, y: p.y - size.y };
        };
        if (type === 'line') {
          output.push(
            [
              { x: shape.x1.baseVal.value, y: shape.y1.baseVal.value },
              { x: shape.x2.baseVal.value, y: shape.y2.baseVal.value },
            ].map(transform),
          );
          continue;
        }
        if (type === 'polyline' || type === 'polygon') {
          const points = Array.from({ length: shape.points.numberOfItems }, (_, i) =>
            transform(shape.points.getItem(i)),
          );
          if (type === 'polygon' && points.length) points.push({ ...points[0] });
          if (points.length >= 2) output.push(points);
          else skipped++;
          continue;
        }
        if (type === 'rect' && !el.hasAttribute('rx') && !el.hasAttribute('ry')) {
          const x = shape.x.baseVal.value,
            y = shape.y.baseVal.value,
            w = shape.width.baseVal.value,
            h = shape.height.baseVal.value;
          output.push(
            [
              { x, y },
              { x: x + w, y },
              { x: x + w, y: y + h },
              { x, y: y + h },
              { x, y },
            ].map(transform),
          );
          continue;
        }
        if (type === 'path' && ((el.getAttribute('d') || '').match(/[mM]/g) || []).length > 1) {
          const parts = (el.getAttribute('d') || '').match(/[mM][^mM]*/g) || [];
          let last = { x: 0, y: 0 };
          for (let part of parts) {
            if (part[0] === 'm') {
              const match = part.match(/^m\s*([-+\d.eE]+)[\s,]+([-+\d.eE]+)/);
              if (!match) continue;
              const rest = part.slice(match[0].length);
              part =
                'M' +
                (+match[1] + last.x) +
                ' ' +
                (+match[2] + last.y) +
                (rest.trim() && !/^[a-z]/i.test(rest.trim()) ? ' l' : '') +
                rest;
            }
            shape.setAttribute('d', part);
            const length = shape.getTotalLength();
            if (!length) continue;
            last = shape.getPointAtLength(length);
            const count = Math.min(4096, Math.max(2, Math.ceil((length / Math.max(size.width, size.height)) * 1200))),
              points = [];
            for (let i = 0; i <= count; i++) points.push(transform(shape.getPointAtLength((length * i) / count)));
            output.push(points);
          }
          continue;
        }
        const len = shape.getTotalLength();
        if (!Number.isFinite(len) || len === 0) {
          skipped++;
          continue;
        }
        const steps = Math.min(4096, Math.max(2, Math.ceil((len / Math.max(size.width, size.height)) * 1200)));
        const points = [];
        for (let i = 0; i <= steps; i++) points.push(transform(shape.getPointAtLength((len * i) / steps)));
        output.push(points);
      } catch {
        skipped++;
      }
    }
  };
  try {
    walk(doc.documentElement, host, groupIndex < 0);
    return { paths: output, sources, styles, skipped, size };
  } finally {
    host.remove();
  }
}
