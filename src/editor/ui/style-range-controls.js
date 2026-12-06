import { setRangeAppearance, removeRangeAppearance } from '../model/style-range-authoring.js';
import { t } from './i18n.js';

const read = (o, key) => key.split('.').reduce((v, k) => v?.[k], o);
const merge = (a, b) => {
  const out = { ...(a || {}) };
  for (const [key, value] of Object.entries(b || {}))
    out[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(out[key] && typeof out[key] === 'object' ? out[key] : {}, value)
      : value;
  return out;
};
const opacityLabels = {
  opacity: '整体不透明度 / %',
  casingOpacity: '描边不透明度 / %',
  areaStrokeOpacity: '边线不透明度 / %',
  'areaIcon.opacity': '图标不透明度 / %',
  'label.opacity': '文字不透明度 / %',
  'fillPattern.opacity': '纹理不透明度 / %',
  'fillPattern.backgroundOpacity': '纹理底色不透明度 / %',
};
export const styleOpacityLabel = (path) => Object.hasOwn(opacityLabels, path) ? opacityLabels[path] : undefined;
const friendlyPath = (path) => styleOpacityLabel(path) || ({
  'fillPattern.width': '纹理宽度 / px',
  'fillPattern.height': '纹理高度 / px',
  'fillPattern.strokeWidth': '纹理线宽 / px',
  'fillPattern.background': '纹理底色',
}[path] || path.replaceAll('.', ' · '));

function inferAuthoredChoice(path, value) {
  const type = typeof value === 'number' && styleOpacityLabel(path) ? 'percent' : Array.isArray(value)
    ? /dashArray/i.test(path) ? 'sequence' : 'json'
    : value && typeof value === 'object' ? 'json'
      : typeof value === 'boolean' ? 'boolean'
        : typeof value === 'number' ? 'number'
          : /color|background/i.test(path) ? 'color'
            : /\.svg$/i.test(path) ? 'textarea' : 'text';
  return [path, friendlyPath(path), type];
}

export function authoredRangeChoices(range, scope, offered = []) {
  const paths = new Set(offered.map(([key]) => key));
  const source = scope
    ? range?.style?.structureStyles?.[scope]
    : Object.fromEntries(Object.entries(range?.style || {}).filter(([key]) => key !== 'structureStyles'));
  if (!source) return [];
  const result = [];
  const visit = (value, prefix = '') => {
    if (!isRangeAppearanceEditable(prefix)) return;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) visit(child, prefix ? `${prefix}.${key}` : key);
      return;
    }
    if (!paths.has(prefix)) result.push(inferAuthoredChoice(prefix, value));
  };
  visit(source);
  return result;
}

const specialRangePaths = {
  dashArray: 'dashArray', secondaryDashArray: 'secondaryDashArray', casingDashArray: 'casingDashArray',
  texture: 'fillPattern.type', textureColor: 'fillPattern.color', textureSize: 'fillPattern.size',
};
export const GLOBAL_WIDTH_AND_REFERENCE_FIELDS = ['widthUnits', 'roadWidthPreset', 'widthFactor', 'screenFloorPx', 'roadRef'];
const globalOnly = new Set([...GLOBAL_WIDTH_AND_REFERENCE_FIELDS, 'lineFamily', 'paintClass']);
export const isRangeAppearanceEditable = (path) => !globalOnly.has(path.split('.')[0]);

export function rangeChoicesFromControls(sections, bindings) {
  const paths = new Map(bindings.map(({ key, path }) => [key, path.join('.')]));
  const seen = new Set();
  return sections.flatMap((fields) => fields.flatMap((field) => {
    const key = paths.get(field.id) || specialRangePaths[field.id];
    if (!key || !isRangeAppearanceEditable(key) || seen.has(key)) return [];
    seen.add(key);
    const type = styleOpacityLabel(key) ? 'percent' : field.id === 'labelWeight' ? 'select-number' :
      field.options ? 'select' : field.type === 'checkbox' ? 'boolean' : /dashArray$/i.test(key) ? 'sequence' : field.type || 'text';
    const options = key === 'fillPattern.type' ? field.options.filter(([id]) => id !== 'svg') : field.options;
    return [[key, field.label, type, options, field]];
  }));
}

export function renderRangeControls({
  row,
  range,
  style,
  effectiveStyle = null,
  choices,
  line,
  save,
  render,
  enhanceColors,
  canEdit = () => true,
}) {
  const details = document.createElement('div');
  details.className = 'style-range-dimensions';
  const groups = [
    ['', '默认外观'],
    ...(line
      ? [
          ['bridge', '桥梁'],
          ['tunnel', '隧道'],
        ]
      : []),
  ];
  for (const [kind, title] of groups) {
    const section = document.createElement('section');
    section.className = 'style-range-scope';
    section.dataset.rangeScope = kind || 'default';
    const heading = document.createElement('h4');
    heading.textContent = title;
    section.append(heading);
    const prefix = kind ? `structureStyles.${kind}.` : '';
    const base = merge(style, effectiveStyle || range.style);
    const properties = choices.filter(([key]) => !kind || !/^(label|areaIcon|fillPattern|roadRef)\./.test(key));
    const authoredExtras = authoredRangeChoices(range, kind, properties);
    const displayProperties = [...properties, ...authoredExtras];
    const add = document.createElement('select');
    add.className = 'style-range-add-property';
    add.setAttribute('aria-label', kind ? `添加${title}外观属性` : '添加外观属性');
    add.add(new Option('＋ 添加外观属性', ''));
    for (const [key, caption, type, options, spec] of displayProperties) {
      const path = prefix + key,
        authoredValue = read(range.style, path),
        offered = properties.some(([candidate]) => candidate === key);
      if (!canEdit(path)) continue;
      // A range is a rule, not a second copy of the fully resolved layer
      // appearance. Show only values authored by this rule; inherited values
      // remain available from the add-property menu when a user wants an
      // explicit override.
      if (authoredValue === undefined) {
        if (offered) add.add(new Option(caption, key));
        continue;
      }
      const value = authoredValue;
      const label = document.createElement('label'),
        captionNode = document.createElement('span');
      captionNode.className = 'style-range-caption';
      captionNode.textContent = caption;
      captionNode.title = caption;
      label.append(captionNode);
      const field = document.createElement('span');
      field.className = 'style-range-field';
      const control = type === 'textarea'
        ? document.createElement('textarea')
        : document.createElement(['select', 'select-number', 'boolean'].includes(type) ? 'select' : 'input');
      if (type === 'boolean') {
        control.add(new Option('启用', 'true'));
        control.add(new Option('停用', 'false'));
      } else if (type === 'select' || type === 'select-number') {
        for (const [v, name] of options) control.add(new Option(name, v));
        if (key === 'fillPattern.type' && value === 'svg') control.add(new Option('SVG', 'svg'));
        else if (value != null && !options.some(([id]) => String(id) === String(value))) control.add(new Option(value, value));
      }
      else if (type !== 'textarea') control.type = type === 'percent' ? 'number' : type === 'number' || type === 'color' ? type : 'text';
      control.value = type === 'percent' ? Number((value * 100).toPrecision(14)) : type === 'sequence' ? value.join(' ') : type === 'json' ? JSON.stringify(value) : value;
      control.dataset.rangeField = path;
      if (type === 'color') control.dataset.authoredColor = value;
      if (type === 'number' || type === 'percent') {
        control.step = 'any';
        if (!/(?:priority|Phase|\.lineSpacing|\.offsetPx|\.dy|\.textDy|\.angle)$/.test(key)) control.min = '0';
        if (type === 'percent') control.max = '100';
        for (const attribute of ['min', 'max', 'step']) if (spec?.[attribute] !== undefined) control[attribute] = spec[attribute];
      }
      const commit = () => {
        let next = control.value;
        try {
          if (['number', 'percent', 'select-number'].includes(type)) {
            if (!next || !control.checkValidity()) return;
            next = Number(next) / (type === 'percent' ? 100 : 1);
          }
          if (type === 'boolean') next = next === 'true';
          if (type === 'json') next = JSON.parse(next);
          if (type === 'sequence') {
            next = next
              .trim()
              .split(/[\s,]+/)
              .filter(Boolean)
              .map(Number);
            if (
              next.length % 2 ||
              next.some((n) => !Number.isFinite(n) || n < 0) ||
              (next.length && !next.some((n) => n > 0))
            )
              throw Error('虚线序列需要偶数个非负数');
          }
          control.setCustomValidity('');
          setRangeAppearance((range.style ??= {}), path.split('.'), next);
          save();
        } catch (error) {
          control.setCustomValidity(t(error.message));
        }
      };
      control.addEventListener('input', commit);
      if (['pattern', 'casingPattern', 'label.boundaryNames'].includes(key))
        control.addEventListener('change', () => { commit(); render(); });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.className = 'style-range-reset';
      remove.setAttribute('aria-label', `恢复默认${caption}`);
      remove.onclick = () => {
        removeRangeAppearance(range.style, path.split('.'));
        save();
        render();
      };
      field.append(control, remove);
      label.append(field);
      section.append(label);
    }
    add.onchange = () => {
      const [key, , type, options, spec] = properties.find(([key]) => key === add.value) || [];
      if (!key) return;
      const fallback =
        read(base, key) ?? (spec?.value !== '' && spec?.value != null && type !== 'sequence'
          ? type === 'percent' ? Number(spec.value) / 100 : type === 'select-number' ? Number(spec.value) : spec.value : undefined) ??
        (type === 'color'
          ? '#ffffff'
          : type === 'select'
            ? options[0][0]
            : type === 'sequence'
              ? [4,2]
              : type === 'json'
                ? []
                : type === 'boolean'
                  ? true
                  : type === 'text'
                    ? ''
                    : 0);
      let target = (range.style ??= {}),
        keys = (prefix + key).split('.');
      for (const k of keys.slice(0, -1)) target = target[k] ??= {};
      target[keys.at(-1)] = structuredClone(fallback);
      save();
      render();
    };
    section.append(add);
    details.append(section);
  }
  row.append(details);
  enhanceColors(row);
  return details;
}
