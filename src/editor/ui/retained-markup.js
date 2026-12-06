const rendered = new WeakMap();

export function updateMarkup(element, markup) {
  const previous = rendered.get(element);
  if (previous?.markup === markup && previous.first === element.firstChild && previous.count === element.childNodes.length) return false;
  element.innerHTML = markup;
  rendered.set(element,{markup,first:element.firstChild,count:element.childNodes.length});
  return true;
}
