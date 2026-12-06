import { showForm } from '../editor/ui/form.js';
import { projectSettingFields } from '../editor/ui/project-settings.js';
import { createProject } from '../editor/model/model.js';
import { createPlanet } from './project.js';
import { planetParameters } from './coordinates.js';
import { defaultMapName, defaultPlanetName } from '../editor/ui/i18n.js';

function advanced(dialog, firstId) {
  const form = dialog.querySelector('form');
  const first = form.querySelector('#' + firstId)?.closest('label');
  if (!first) return;
  const details = document.createElement('details');
  details.className = 'setup-advanced';
  details.innerHTML = '<summary>高级选项</summary>';
  const fields = document.documentElement.classList.contains('android-editor')
    ? Object.assign(document.createElement('div'), { className: 'setup-advanced-fields' })
    : details;
  if (fields !== details) details.append(fields);
  let node = first.nextElementSibling;
  while (node && !node.classList.contains('dialog-actions') && !node.classList.contains('form-error')) {
    const next = node.nextElementSibling;
    fields.append(node);
    node = next;
  }
  first.after(details);
}
export function newMapDialog(load, defaults) {
  const p = createProject();
  if (defaults) {
    Object.assign(p.extensions.display, defaults.display);
    if (defaults.background) p.extensions.styleTheme.background = defaults.background;
    if (defaults.extent) p.extent = defaults.extent;
  }
  p.name = defaults?.name || defaultMapName();
  const allFields = projectSettingFields(p).filter((field) => !['name', 'language'].includes(field.id));
  // Canvas colour and dimensions are part of the basic plane-map setup. Keep those fields
  // visible, but omit the internal “画布” heading so the dialog does not add
  // a redundant section title above the first controls.
  const canvasIds = new Set(['canvasColor', 'width', 'height']);
  const canvasFields = allFields.filter((field) => field.id && canvasIds.has(field.id));
  const fields = [
    { id: 'name', label: '地图名称', value: p.name },
    ...canvasFields,
    ...allFields.filter((field) => !canvasIds.has(field.id) && field.heading !== '画布'),
  ];
  const dialog = showForm({
    id: 'newMapSettings',
    modal: !!window.ofmpWelcome,
    title: '新建平面地图',
    submit: '创建',
    fields,
    apply: (values, mode) => {
      const { name, width, height, canvasColor, ...display } = values;
      p.name = name.trim() || defaultMapName();
      p.extent = { width, height };
      Object.assign(p.extensions.display, display);
      p.extensions.styleTheme = { ...(p.extensions.styleTheme || {}), background: canvasColor };
      if (!mode?.preview) load(p);
      return true;
    },
    cancel: () => {},
  });
  // A new plane map starts with the same compact surface as a new planet:
  // only the name is immediate. Interface, canvas, display and autosave
  // choices stay behind one advanced disclosure.
  advanced(dialog, 'height');
  return dialog;
}
export function planetDialog(initial, apply, defaults) {
  const p = planetParameters(initial);
  const candidate = createPlanet({ ...p, display: initial?.display ?? defaults?.display });
  const background = initial ? undefined : defaults?.background;
  if (background) candidate.extensions.styleTheme.background = background;
  const dialog = showForm({
    id: 'planetSettings',
    modal: !!window.ofmpWelcome,
    title: initial ? '星球设置' : '新星球',
    submit: initial ? '应用' : '创建',
    fields: [
      { id: 'planetName', label: '名称', value: initial?.name || defaultPlanetName() },
      {
        id: 'planetRadius',
        label: '赤道半径 / m',
        type: 'number',
        value: p.radius,
        min: 1,
        max: 1e8,
        step: 'any',
        required: true,
      },
      {
        id: 'planetCircumference',
        label: '赤道周长 / m',
        type: 'number',
        value: p.radius * 2 * Math.PI,
        min: 2 * Math.PI,
        step: 'any',
        required: true,
      },
      {
        id: 'planetFlattening',
        label: '扁率',
        type: 'number',
        value: p.flattening,
        min: 0,
        max: 0.499999,
        step: 'any',
        required: true,
      },
      {
        id: 'planetCRS',
        label: '坐标投影',
        value: p.crs,
        options: [
          ['EPSG:3857', 'WGS84 / Web Mercator · EPSG:3857'],
          ['EPSG:3395', 'WGS84 / World Mercator · EPSG:3395'],
        ],
      },
      {
        id: 'cutMeridian',
        label: '墨卡托拆分经线 / °E',
        type: 'number',
        value: ((p.centralMeridian + 360) % 360) - 180,
        min: -180,
        max: 180,
        step: 'any',
      },
      { id: 'oceanWorld', label: '从充满海洋的世界开始', type: 'checkbox', value: initial?.oceanWorld ?? false },
      ...projectSettingFields(candidate).filter(
        (field) => !['name', 'language', 'width', 'height', 'fitContent', 'padding'].includes(field.id) && field.heading !== '画布',
      ),
    ],
    apply: (v) => {
      const value = {
        name: v.planetName,
        ...planetParameters({
          radius: v.planetRadius,
          flattening: v.planetFlattening,
          crs: v.planetCRS,
          centralMeridian: ((v.cutMeridian + 360) % 360) - 180,
          editorProjection: p.editorProjection,
        }),
        oceanWorld: v.oceanWorld,
        background: v.canvasColor,
        display: Object.fromEntries(
          Object.entries(v).filter(
            ([key]) =>
              ![
                'planetName',
                'planetRadius',
                'planetCircumference',
                'planetFlattening',
                'planetCRS',
                'cutMeridian',
                'oceanWorld',
                'canvasColor',
              ].includes(key),
          ),
        ),
      };
      apply(value);
      return true;
    },
  });
  const radius = dialog.querySelector('#planetRadius'),
    circumference = dialog.querySelector('#planetCircumference');
  radius.addEventListener('input', () => {
    if (radius.checkValidity()) circumference.value = Number(radius.value) * 2 * Math.PI;
  });
  circumference.addEventListener('input', () => {
    if (circumference.checkValidity()) radius.value = Number(circumference.value) / (2 * Math.PI);
  });
  advanced(dialog, 'planetFlattening');
  const note = document.createElement('p');
  note.textContent = '默认采用 WGS84 地球参数。墨卡托视图覆盖南北纬 85.051129° 之间；极点不能展开为有限平面。';
  (dialog.querySelector('.setup-advanced-fields') || dialog.querySelector('details.setup-advanced')).append(note);
  return dialog;
}
export function welcome({ load, open }) {
  const root = document.querySelector('.start-screen');
  const progress = root.querySelector('.welcome-progress');
  const nativeStartup = window.desktop?.startupStatus;
  if (nativeStartup) root.hidden = true;
  const map = '<path d="M3 6L10 3L18 6L25 3V23L18 26L10 23L3 26Z M10 3V23 M18 6V26"/>';
  const globe = '<circle cx="14" cy="14" r="11"/><ellipse cx="14" cy="14" rx="5" ry="11"/><path d="M3 14H25 M5 7Q14 12 23 7 M5 21Q14 16 23 21"/>';
  const folder = '<path d="M3 23V6H11L14 9H25V23Z M3 12H25"/>';
  root.insertAdjacentHTML('beforeend', `<div class="start-choices">${[
    [map, '新地图'], [globe, '新星球'], [folder, '打开…'],
  ].map(([icon, text], i) =>
    `<button type="button" data-start="${i}"><svg viewBox="0 0 28 28" aria-hidden="true">${icon}</svg><span>${text}</span></button>`
  ).join('')}</div>`);
  root.querySelector('[data-start="0"]').onclick = () => newMapDialog(load);
  root.querySelector('[data-start="1"]').onclick = () => planetDialog(null, values => load(createPlanet(values)));
  root.querySelector('[data-start="2"]').onclick = open;
  if (window.ofmpWelcome?.close) {
    const exit = document.createElement('button');
    exit.className = 'welcome-close';
    exit.type = 'button';
    exit.setAttribute('aria-label', '关闭');
    exit.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 9 23 23M23 9 9 23"/><path d="M9 9 23 23M23 9 9 23"/></svg>';
    exit.onclick = () => window.ofmpWelcome.close();
    root.append(exit);
  }
  const error = document.createElement('p');
  error.className = 'welcome-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  root.append(error);
  return {
    active: () => root.isConnected,
    loading(message) {
      if (!root.isConnected) return;
      root.dataset.loading = '';
      progress.textContent = message;
      error.hidden = true;
      nativeStartup?.('loading', message, document.documentElement.lang);
    },
    show(message) {
      if (!root.isConnected) return;
      delete root.dataset.loading;
      error.hidden = !message;
      error.textContent = message || '';
      nativeStartup?.('choice', message, document.documentElement.lang);
    },
    async close() {
      await window.desktop?.revealEditorWindow?.();
      root.remove();
      document.body.classList.remove('welcome-open');
    },
  };
}
