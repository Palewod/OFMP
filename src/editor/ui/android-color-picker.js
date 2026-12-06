import { recentColors } from '../model/color-memory.js';

const bounded = (value, max) => Math.max(0, Math.min(max, Number(value) || 0));
const hexOf = values => '#' + values.map(v => Math.round(bounded(v, 255)).toString(16).padStart(2, '0')).join('');
function channelsOf(value) {
  if (!CSS.supports('color', value)) return [0, 0, 0];
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = value;
  const hex = ctx.fillStyle;
  return hex[0] === '#' ? hex.slice(1).match(/../g).map(c => parseInt(c, 16))
    : hex.match(/[\d.]+/g).slice(0, 3).map(Number);
}
function toHsl(rgb) {
  const [r, g, b] = rgb.map(value => value / 255);
  const hi = Math.max(r, g, b), low = Math.min(r, g, b), delta = hi - low;
  const l = (hi + low) / 2;
  const h = delta === 0 ? 0 : hi === r ? ((g - b) / delta + 6) % 6 :
    hi === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [h * 60, delta ? delta / (1 - Math.abs(2 * l - 1)) * 100 : 0, l * 100].map(Math.round);
}
export const usesMobileColors = () => document.documentElement.classList.contains('android-editor');
export function mobileColorSwatch(control, project) {
  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = 'android-color-swatch';
  let value = '#000000';
  Object.defineProperty(swatch, 'value', {
    get: () => value,
    set(next) { value = next; swatch.style.setProperty('--chosen-color', next); },
  });
  swatch.onclick = event => {
    event.preventDefault();
    const picker = document.createElement('dialog');
    picker.className = 'android-color-picker android-exit-dialog';
    picker.setAttribute('aria-label', '选择颜色');
    const preview = document.createElement('div');
    preview.className = 'android-color-preview';
    const form = document.createElement('form');
    const hex = document.createElement('input');
    hex.type = 'text';
    hex.maxLength = 7;
    hex.pattern = '#[a-fA-F0-9]{6}';
    hex.setAttribute('aria-label', '十六进制');
    function row(label, controls) {
      const line = document.createElement('div');
      line.className = 'android-color-channel';
      const title = document.createElement('span');
      title.textContent = label;
      line.append(title, ...controls);
      form.append(line);
    }
    const input = (label, max) => Object.assign(document.createElement('input'), {
      type: 'number', min: 0, max, inputMode: 'numeric', ariaLabel: label,
    });
    const rgb = ['R', 'G', 'B'].map(label => input(label, 255));
    const hsl = ['H', 'S', 'L'].map((label, index) => input(label, index ? 100 : 360));
    const hue = input('H', 360);
    hue.type = 'range';
    hue.className = 'android-color-hue';
    row('HEX', [hex]);
    row('RGB', rgb);
    row('HSL', hsl);
    const alpha = control.dataset.colorFor?.endsWith('haloColor') ? input('不透明度 / %', 100) : null;
    if (alpha) {
      const serialized = document.createElement('canvas').getContext('2d');
      serialized.fillStyle = control.value || value;
      const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)/.exec(serialized.fillStyle);
      alpha.value = rgba ? Math.round(Number(rgba[1]) * 100) : 100;
      row('A %', [alpha]);
      alpha.oninput = () => update(current, alpha);
    }
    form.prepend(preview, hue);
    let current;
    function update(next, source) {
      current = next;
      preview.style.background = alpha ? `rgba(${channelsOf(next).join(',')},${bounded(alpha.value, 100) / 100})` : next;
      if (source !== hex) hex.value = next;
      const channels = channelsOf(next), hslValues = toHsl(channels);
      if (source !== rgb) rgb.forEach((field, i) => { field.value = channels[i]; });
      if (source !== hsl) hsl.forEach((field, i) => { field.value = hslValues[i]; });
      if (source !== hue) hue.value = hslValues[0];
    }
    hex.oninput = () => { if (hex.checkValidity()) update(hex.value, hex); };
    rgb.forEach(field => { field.oninput = () => update(hexOf(rgb.map(field => field.value)), rgb); });
    const fromHsl = (h, s, l) => hexOf(channelsOf(`hsl(${bounded(h, 360)} ${bounded(s, 100)}% ${bounded(l, 100)}%)`));
    hsl.forEach(field => { field.oninput = () => update(fromHsl(...hsl.map(field => field.value)), hsl); });
    hue.oninput = () => update(fromHsl(hue.value, Math.max(35, Number(hsl[1].value)), Math.min(80, Math.max(20, Number(hsl[2].value)))), hue);
    const recent = document.createElement('div');
    recent.className = 'android-color-recent';
    recent.setAttribute('aria-label', '最近使用的颜色');
    for (const color of recentColors(project)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', color);
      button.style.background = color;
      button.onclick = () => update(color);
      recent.append(button);
    }
    const actions = document.createElement('div');
    actions.className = 'android-exit-actions';
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: '取消' });
    const apply = Object.assign(document.createElement('button'), { type: 'submit', className: 'primary', textContent: '应用' });
    cancel.onclick = () => picker.close();
    actions.append(cancel, apply);
    form.append(recent, actions);
    form.onsubmit = e => {
      e.preventDefault();
      if (!hex.reportValidity()) return;
      swatch.value = alpha && bounded(alpha.value, 100) < 100
        ? `rgba(${channelsOf(current).join(',')},${bounded(alpha.value, 100) / 100})` : current;
      swatch.dispatchEvent(new Event('input', { bubbles: true }));
      swatch.dispatchEvent(new Event('change', { bubbles: true }));
      picker.close();
    };
    picker.append(form);
    picker.addEventListener('close', () => picker.remove(), { once: true });
    document.body.append(picker);
    update(hexOf(channelsOf(control.value || value)));
    picker.showModal();
    picker.tabIndex = -1;
    picker.focus({ preventScroll: true });
  };
  return swatch;
}
