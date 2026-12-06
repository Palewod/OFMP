import { esc } from './render.js';

// Keep real SVG paths/text/images in ordinary Inkscape layers. In particular,
// do not replace editable artwork with raster images or a forest of <use> clones.
export function editableSVGLayers(svg, records, tree = []) {
  const categories = new Map(), stack = [];
  const tags = /<!--[\s\S]*?-->|<\/?[\w:-]+\b(?:"[^"]*"|'[^']*'|[^'">])*>/g;
  const scan = (text) => {
    for (const match of text.matchAll(tags)) {
      const tag = match[0];
      if (tag.startsWith('<!--')) continue;
      const name = /^<\/?([\w:-]+)/.exec(tag)[1];
      if (tag.startsWith('</')) stack.pop();
      else if (!tag.endsWith('/>')) stack.push({ name, tag });
    }
  };
  let at = 0, remaining = '';
  const open = /<!--ofmp-export-open-(\d+)-->/g;
  for (let match; (match = open.exec(svg));) {
    const outside = svg.slice(at, match.index);
    scan(outside);
    remaining += outside;
    const id = Number(match[1]), record = records[id];
    const close = `<!--ofmp-export-close-${id}-->`;
    const end = svg.indexOf(close, open.lastIndex);
    if (end < 0) throw Error('Unbalanced SVG export fragment');
    const markup = svg.slice(open.lastIndex, end);
    const context = stack.filter((s) => s.name === 'g' || s.name === 'svg' && s !== stack[0]);
    // Render-plane groups carry masks, inherited paint and transforms. Copy
    // that context when moving a fragment into its one semantic layer.
    const artwork = context.map((s) => s.tag.replace(/\s+id=("[^"]*"|'[^']*')/g, '')).join('') +
      markup + context.slice().reverse().map((s) => `</${s.name}>`).join('');
    if (!categories.has(record.groupKey))
      categories.set(record.groupKey, { name: record.group, layers: new Map() });
    const category = categories.get(record.groupKey);
    if (!category.layers.has(record.layer)) category.layers.set(record.layer, { name: record.name, fragments: [] });
    category.layers.get(record.layer).fragments.push(artwork);
    at = end + close.length;
    open.lastIndex = at;
  }
  remaining += svg.slice(at);
  // Definitions and the canvas background remain in their original order.
  // Empty painter-plane containers are unnecessary in an editable document.
  let previous;
  do {
    previous = remaining;
    remaining = remaining.replace(/<g\b[^>]*>\s*<\/g>/g, '');
  } while (remaining !== previous);
  let serial = 0;
  const groupOrder = new Map(tree.map((group, i) => [group.id, i]));
  const rank = (order, key) => order.get(key) ?? Number.MAX_SAFE_INTEGER;
  const layers = [...categories].sort(([a], [b]) => rank(groupOrder, a) - rank(groupOrder, b)).map(([key, group]) => {
    const layerOrder = new Map((tree.find((category) => category.id === key)?.layers || []).map((layer, i) => [layer.id, i]));
    const children = [...group.layers].sort(([a], [b]) => rank(layerOrder, a) - rank(layerOrder, b)).map(([id, layer]) =>
      `<g inkscape:groupmode="layer" inkscape:label="${esc(layer.name)}" id="export-layer-${serial++}" data-export-layer="${esc(id)}">${layer.fragments.join('')}</g>`).join('');
    return `<g inkscape:groupmode="layer" inkscape:label="${esc(group.name)}" id="export-category-${serial++}" data-export-category="${esc(key)}">${children}</g>`;
  }).join('');
  const end = remaining.lastIndexOf('</svg>');
  return remaining.slice(0, end) + layers + remaining.slice(end);
}
