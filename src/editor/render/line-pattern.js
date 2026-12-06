// SVG line textures are sampled in screen-space arc length, retaining the
// authored SVG's orientation and phase through bends. Only visible segment
// ranges are expanded, so a long map-wide cliff does not create offscreen DOM.
const textures=new WeakMap();
export function visibleLineRange(a, dx, dy, bounds) {
  let lo = 0, hi = 1;
  for (const [start, delta, min, max] of [[a.x, dx, bounds.x, bounds.x2], [a.y, dy, bounds.y, bounds.y2]]) {
    if (Math.abs(delta) < 1e-12) {
      if (start < min || start > max) return null;
    } else {
      const t1 = (min - start) / delta, t2 = (max - start) / delta;
      lo = Math.max(lo, Math.min(t1, t2));
      hi = Math.min(hi, Math.max(t1, t2));
      if (lo > hi) return null;
    }
  }
  return [lo, hi];
}
function texture(pattern) {
  if(textures.has(pattern))return textures.get(pattern);
  const raw=pattern.svg;
  const box=raw.match(/viewBox=["']([^"']+)["']/i)?.[1]?.split(/[ ,]+/).map(Number);
  if(!box||box.length!==4||!box.every(Number.isFinite)||box[2]<=0||box[3]<=0)return null;
  const width=Number(pattern.widthPx)||box[2],height=Number(pattern.heightPx)||box[3];
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return null;
  const body=raw.replace(/^[\s\S]*?<svg\b[^>]*>/i,'').replace(/<\/svg>[\s\S]*$/i,'')
    .replace(/<(script|foreignObject|image|use)\b[\s\S]*?<\/\1\s*>/gi,'')
    .replace(/<(script|foreignObject|image|use)\b[^>]*\/?>/gi,'')
    .replace(/\s(?:on[a-z]+|href|xlink:href|id)\s*=\s*(["']).*?\1/gi,'')
    .replace(/url\([^)]*\)/gi,'none');
  const result={box,width,height,body};textures.set(pattern,result);return result;
}
export function linePatternMarkup(points, pattern, scale, id, viewport = null) {
  if (!pattern?.svg || points.length < 2 || !(scale > 0)) return '';
  const parsed=texture(pattern);
  if(!parsed)return '';
  const {box,width,height,body}=parsed;
  const symbolId = 'line-pattern-' + String(id).replace(/[^\w-]/g, '-');
  const step = width / scale, pad = Math.hypot(width, height) / scale;
  const v = viewport && { x: viewport.x - pad, y: viewport.y - pad,
    x2: viewport.x + (viewport.w ?? viewport.width) + pad, y2: viewport.y + (viewport.h ?? viewport.height) + pad };
  let station = 0, stamps = '';
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (!(length > 1e-9)) continue;
    const range = v ? visibleLineRange(a, dx, dy, v) : [0, 1];
    if (range) {
      const [lo, hi] = range;
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      for (let d = (Math.ceil((station + lo * length) / step - .5) + .5) * step;
        d < station + hi * length; d += step) {
        const t = (d - station) / length;
        stamps += `<use href="#${symbolId}" transform="translate(${a.x + t * dx} ${a.y + t * dy}) rotate(${angle}) scale(${1 / scale})"/>`;
      }
    }
    station += length;
  }
  return `<g data-line-pattern="${symbolId}"><defs><svg id="${symbolId}" x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" viewBox="${box.join(' ')}">${body}</svg></defs>${stamps}</g>`;
}
