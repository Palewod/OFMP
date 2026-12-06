// Editable objects store opaque hex paint. The canonical SVG retains gradients,
// opacity and paint servers; its sampled edit handles need a valid solid color.
export function svgSolidColor(value, fallback = '#778899') {
  const text=String(value||'').trim();
  if(/^#[0-9a-f]{6}$/i.test(text))return text.toLowerCase();
  if(/^#[0-9a-f]{3}$/i.test(text))return '#'+[...text.slice(1)].map(c=>c+c).join('').toLowerCase();
  const rgb=/^rgba?\(\s*([^)]*)\)/i.exec(text);
  if(rgb) {
    const parts=rgb[1].split(/[\s,\/]+/).slice(0,3);
    if(parts.length===3 && parts.every(p=>Number.isFinite(parseFloat(p))))
      return '#'+parts.map(p=>Math.round(Math.max(0,Math.min(255,parseFloat(p)*(p.endsWith('%')?2.55:1)))).toString(16).padStart(2,'0')).join('');
  }
  return fallback;
}
