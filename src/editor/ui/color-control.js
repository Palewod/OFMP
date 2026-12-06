import { mobileColorSwatch, usesMobileColors } from './android-color-picker.js';
import { recentColors, normalizedColor } from '../model/color-memory.js';
import { t } from './i18n.js';

export function mountRecentPalette(
  control,
  project,
  { floating = false, host = control.parentElement } = {},
) {
  const colors = recentColors(project);
  if (!colors.length) return;
  const palette = document.createElement('span');
  palette.className = 'recent-colors' + (floating ? ' color-palette-popup' : '');
  palette.setAttribute('aria-label', '最近使用的颜色');
  for (const color of colors) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.recentColor = color;
    button.title = color;
    button.setAttribute('aria-label', '使用颜色 ' + color);
    button.style.setProperty('--recent-color', color);
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      control.value = color;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    };
    palette.append(button);
  }
  host.append(palette);
  return palette;
}

export function enhancePaintColorInput(control, project) {
  if (control.closest('.paint-color-control')) return;
  const value = normalizedColor(control.getAttribute('value') || control.value) || '#000000';
  const wrap = document.createElement('span');
  wrap.className = 'paint-color-control';
  control.before(wrap);
  control.type = 'text';
  control.value = value;
  control.maxLength = 7;
  control.pattern = '#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?';
  control.setAttribute('aria-label', '颜色值');
  const swatch = usesMobileColors() ? mobileColorSwatch(control, project) : document.createElement('input');
  if (!usesMobileColors()) swatch.type = 'color';
  swatch.value = value;
  swatch.setAttribute('aria-label', '选择颜色');
  wrap.append(swatch, control);
  const update = () => {
    const next = normalizedColor(control.value);
    control.setCustomValidity(next ? '' : t('请输入 #RGB 或 #RRGGBB 颜色'));
    if (next) swatch.value = next;
  };
  control.addEventListener('input', update);
  control.addEventListener(
    'change',
    (event) => {
      const next = normalizedColor(control.value);
      if (!next) {
        event.stopImmediatePropagation();
        update();
        return;
      }
      control.value = next;
      update();
    },
    true,
  );
  swatch.oninput = () => {
    control.value = swatch.value;
    update();
  };
  swatch.onchange = () => control.dispatchEvent(new Event('change', { bubbles: true }));
  if (!usesMobileColors()) mountRecentPalette(control, project, { host: wrap });
}
