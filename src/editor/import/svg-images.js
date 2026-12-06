import { sanitizeSVG } from './import.js';

export function separateSVGImages(doc) {
  const href = node => node.getAttribute('href') || node.getAttribute('xlink:href') || '';
  const containsImage = (node, seen = new Set()) => {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.localName === 'image') return true;
    if (node.localName === 'use' && href(node).startsWith('#') &&
        containsImage(doc.getElementById(href(node).slice(1)), seen)) return true;
    return [...node.children].some(child => containsImage(child, seen));
  };
  const images = [...doc.querySelectorAll('image,use')].filter((node) =>
    !node.closest('defs,clipPath,mask') && containsImage(node));
  if (!images.length) return null;
  // Match nodes before sanitizing. Removing metadata/unknown elements first
  // shifts the parallel node indexes and can silently discard the image.
  const imageDoc = doc.cloneNode(true);
  const preserve = new Set();
  const originalElements = [...doc.documentElement.querySelectorAll('*')];
  const clonedElements = [...imageDoc.documentElement.querySelectorAll('*')];
  for (let i = 0; i < originalElements.length; i++) {
    const element = originalElements[i];
    if (element.localName !== 'image' && !(element.localName === 'use' && containsImage(element))) continue;
    const clone = clonedElements[i];
    for (let element = clone; element; element = element.parentElement) preserve.add(element);
  }
  for (const element of [...imageDoc.documentElement.querySelectorAll('*')]) {
    if (!preserve.has(element) && element.localName !== 'defs' &&
        !element.closest('clipPath,mask,linearGradient,radialGradient,style')) element.remove();
  }
  // Keep <use> and its vector definitions in the vector source. Removing only
  // its image leaves preserves mixed image/vector groups without duplication.
  for (const image of [...doc.querySelectorAll('image')])
    if (!image.closest('clipPath,mask')) image.remove();
  return sanitizeSVG(imageDoc);
}
