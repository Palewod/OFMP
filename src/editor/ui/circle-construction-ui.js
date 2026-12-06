export function createRadiusPrompt(map, label) {
  const root = document.createElement('label'), input = document.createElement('input');
  root.className = 'engineering-radius-prompt'; root.hidden = true;
  input.type = 'text'; input.inputMode = 'decimal'; input.setAttribute('aria-label', label);
  root.append(input); map.parentElement.append(root);
  return { root, input };
}

export function sizeRadiusInput(input) {
  input.size = Math.max(3, input.value.length);
  input.style.width = `${Math.max(3, input.value.length + 0.2)}ch`;
}

export function reverseRadiusInput(input, enabled) {
  input.addEventListener('beforeinput', (event) => {
    if (!enabled() || !event.cancelable || event.isComposing) return;
    const { inputType, data } = event;
    const insert = inputType === 'insertText' || inputType === 'insertFromPaste';
    if (!insert && inputType !== 'deleteContentBackward') return;
    const start = input.selectionStart, end = input.selectionEnd;
    if (insert && typeof data !== 'string') return;
    event.preventDefault();
    input.setRangeText(insert ? data : '', start,
      !insert && start === end ? Math.min(end + 1, input.value.length) : end, 'start');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export function positionRadiusPrompt(root, geometry, view, scale) {
  const midpoint = { x: (geometry.center.x + geometry.radialPoint.x) / 2,
    y: (geometry.center.y + geometry.radialPoint.y) / 2 };
  root.style.left = `${(midpoint.x - view.x) * scale}px`;
  root.style.top = `${(midpoint.y - view.y) * scale}px`;
}

export function circleDraftMarkup(geometry, pending, cursor, scale) {
  const circle = geometry ? `<circle cx="${geometry.center.x}" cy="${geometry.center.y}" r="${geometry.radius}" fill="none" stroke="#298365" stroke-width="${2 / scale}"/>` : '';
  const radial = pending.length === 1 && cursor
    ? `<path d="M${pending[0].x},${pending[0].y}L${geometry?.radialPoint.x ?? cursor.x},${geometry?.radialPoint.y ?? cursor.y}" fill="none" stroke="#298365" stroke-width="${1 / scale}" stroke-dasharray="${3 / scale} ${3 / scale}"/>` : '';
  return circle + radial;
}
