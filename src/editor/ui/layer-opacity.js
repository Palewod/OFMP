import { layerOpacity } from '../model/layer-opacity.js';
let popup;
let dismissPrevious;
export function showLayerOpacity(project, key, anchor, change) {
  dismissPrevious?.();
  const box = document.createElement('div');
  box.className = 'layer-opacity-popup opacity-editor';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', '图层不透明度');
  box.innerHTML = '<span class="opacity-label">不透明度</span><div class="opacity-control"><input class="opacity-slider" type="range" min="0" max="100" step="1" aria-label="图层不透明度"><output class="opacity-output" aria-live="polite"></output></div>';
  const slider = box.querySelector('.opacity-slider'),
    output = box.querySelector('output');
  slider.value = Math.round(layerOpacity(project, key) * 100);
  box.style.setProperty('--opacity-value', `${slider.value}%`);
  output.value = `${slider.value}%`;
  output.textContent = output.value;
  const update = (input) => {
    if (input.value === '' || !input.checkValidity()) return;
    const value = Math.max(0, Math.min(100, Math.round(Number(input.value))));
    slider.value = value;
    box.style.setProperty('--opacity-value', `${value}%`);
    output.value = `${value}%`;
    output.textContent = output.value;
    change(value / 100);
  };
  slider.oninput = () => update(slider);
  const bounds = anchor?.getBoundingClientRect() || { left: 20, bottom: 100 };
  // Measure after insertion and clamp the complete border box.  Layer controls
  // can sit at the extreme left or right of a sidebar; positioning from a
  // hard-coded width used to clip the heading and the percent field there.
  document.body.append(box);
  const width = box.getBoundingClientRect().width,
    height = box.getBoundingClientRect().height,
    left = Math.max(8, Math.min(innerWidth - width - 8, bounds.left)),
    top = Math.max(8, Math.min(innerHeight - height - 8, bounds.bottom + 6));
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  popup = box;
  const abort = new AbortController();
  const close = () => {
    box.remove();
    abort.abort();
    if (popup === box) popup = null;
  };
  dismissPrevious = close;
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (!box.contains(event.target)) close();
    },
    { signal: abort.signal, capture: true },
  );
  box.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (['Escape', 'Enter'].includes(event.key)) close();
  });
  slider.focus({ preventScroll: true });
}
