import { svgSize, parseSVG, sanitizeSVG } from './import.js';
import { addFeature, uid } from '../model/model.js';
import { svgSolidColor } from './svg-color.js';

export function upgradeSVGText(project) {
  for (const ref of project.references) {
    if (!ref.svgMarkup || ref.textIndexed) continue;
    const doc = parseSVG(ref.svgMarkup),
      newKeys = new Set();
    for (const element of doc.querySelectorAll('text:not([data-ofmp-source])')) {
      if (element.closest('defs,clipPath,mask')) continue;
      const key = uid();
      newKeys.add(key);
      element.setAttribute('data-ofmp-source', key);
    }
    const size = svgSize(doc),
      sx = ref.width / size.width,
      sy = ref.height / size.height;
    for (const text of extractSVGText(doc))
      if (newKeys.has(text.key)) {
        const dx = text.x * sx - ref.width / 2,
          dy = text.y * sy - ref.height / 2,
          angle = ((ref.rotation || 0) * Math.PI) / 180;
        const point = {
          x: ref.x + ref.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle),
          y: ref.y + ref.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle),
        };
        addFeature(project, 'svg_text', [point], {
          name: text.name,
          extensions: {
            svgSource: { refId: ref.id, key: text.key },
            svgTextBox: {
              x: text.bounds.x * sx,
              y: text.bounds.y * sy,
              x2: text.bounds.x2 * sx,
              y2: text.bounds.y2 * sy,
            },
          },
          label: { sizePx: text.size * sx },
          style: { color: text.color },
        });
      }
    ref.svgMarkup = sanitizeSVG(doc);
    ref.textIndexed = true;
    delete ref.svgSignature;
  }
}

export function extractSVGText(document) {
  const size = svgSize(document);
  const root = window.document.importNode(document.documentElement, true);
  root.setAttribute('width', size.width);
  root.setAttribute('height', size.height);
  root.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none';
  window.document.body.append(root);
  try {
    const inverse = root.getScreenCTM().inverse();
    return [...root.querySelectorAll('text[data-ofmp-source]')].flatMap((element) => {
      const name = element.textContent.trim();
      if (!name || !element.getNumberOfChars()) return [];
      const matrix = inverse.multiply(element.getScreenCTM());
      const point = element.getStartPositionOfChar(0).matrixTransform(matrix);
      const style = getComputedStyle(element);
      const box = element.getBBox();
      const corners = [
        [box.x, box.y],
        [box.x + box.width, box.y],
        [box.x, box.y + box.height],
        [box.x + box.width, box.y + box.height],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
      return [
        {
          key: element.getAttribute('data-ofmp-source'),
          name,
          x: point.x - size.x,
          y: point.y - size.y,
          color: svgSolidColor(style.fill),
          size: (parseFloat(style.fontSize) || 14) * Math.hypot(matrix.a, matrix.b),
          bounds: {
            x: Math.min(...corners.map((q) => q.x)) - point.x,
            y: Math.min(...corners.map((q) => q.y)) - point.y,
            x2: Math.max(...corners.map((q) => q.x)) - point.x,
            y2: Math.max(...corners.map((q) => q.y)) - point.y,
          },
        },
      ];
    });
  } finally {
    root.remove();
  }
}
