// Patch moved geometry in its existing painter positions. Appending a small
// scene on top of the map changes bridge/building/road ordering during a drag.
export const dragPaintSelector =
  '[data-id],[data-casing],[data-label],[data-direction],[data-width-transition-features]';
const attributes = [
  'data-id',
  'data-casing',
  'data-label',
  'data-direction',
  'data-width-transition-features',
];
export function dragPaintOwners(node) {
  return attributes.flatMap((attribute) => (node.getAttribute(attribute) || '').split(' ').filter(Boolean));
}
function paintKey(node) {
  const attribute = attributes.find((attribute) => node.hasAttribute(attribute));
  return [
    attribute,
    node.getAttribute(attribute),
    node.closest('[data-smart-child]')?.getAttribute('data-smart-child') || '',
    node.closest('[data-structure-layer]')?.getAttribute('data-structure-layer') || '',
    node.getAttribute('data-bridge') || node.getAttribute('data-tunnel') || '',
  ].join('|');
}
export function patchDragScene(scene, originals, markup) {
  const fragment = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  // A local patterned polygon must not share the global scene's definition ids.
  fragment.innerHTML = markup
    .replace(/(\s)id="([^"]+)"/g, '$1id="drag-$2"')
    .replace(/url\(#([^)]+)\)/g, 'url(#drag-$1)')
    .replace(/href="#([^"]+)"/g, 'href="#drag-$1"');
  const anchors = new Map();
  for (const node of originals) {
    const key = paintKey(node);
    if (!anchors.has(key)) anchors.set(key, []);
    anchors.get(key).push(node);
  }
  const patches = [],
    newLabels = [];
  for (const node of fragment.querySelectorAll(dragPaintSelector)) {
    const anchor = anchors.get(paintKey(node))?.shift();
    // A gesture that changes the number/type of paint fragments uses the full
    // renderer, rather than silently losing newly introduced geometry.
    if (!anchor) {
      // A point/area name may have been suppressed by the unchanged scene's
      // collision layout. Its first visible drag frame has no old text node
      // to replace. Add that straight label in the existing decoration plane
      // rather than falling back to a label-free full-scene redraw.
      if (!node.hasAttribute('data-label') || node.querySelector('textPath')) return false;
      let opacity = 1;
      for (let parent = node.parentElement; parent && parent !== fragment; parent = parent.parentElement)
        if (parent.hasAttribute('opacity')) opacity *= Number(parent.getAttribute('opacity'));
      newLabels.push({ node, opacity });
      continue;
    }
    patches.push({ node, anchor });
  }
  for (const definitions of fragment.querySelectorAll('defs')) {
    definitions.setAttribute('data-fast-drag-overlay', 'true');
    scene.prepend(definitions);
  }
  for (const { node, anchor } of patches) {
    node.setAttribute('data-fast-drag-overlay', 'true');
    anchor.before(node);
  }
  const decorations =
    scene.querySelector(':scope > g[stroke-linecap="round"][stroke-linejoin="round"]') || scene;
  for (const { node, opacity } of newLabels) {
    const wrapper = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    wrapper.setAttribute('data-fast-drag-overlay', 'true');
    wrapper.setAttribute('opacity', String(opacity));
    wrapper.append(node);
    decorations.append(wrapper);
  }
  return true;
}
