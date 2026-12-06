import { androidButton } from './android-chrome.js';

export function createAndroidTransformView(preferences, close) {
  const { mode } = preferences;
  const panel = document.createElement('section');
  panel.className = 'android-transform-view';
  const body = document.createElement('form');
  body.className = 'android-transform-form';
  const fields = document.createElement('div');
  fields.className = 'android-transform-fields';
  const controls = document.createElement('div');
  controls.className = 'android-transform-controls';
  const error = document.createElement('output');
  error.className = 'android-transform-validation';
  error.setAttribute('role', 'status');
  panel.append(body);
  const reset = () => {
    fields.replaceChildren();
    controls.replaceChildren();
    error.textContent = '';
    body.replaceChildren(fields, controls, error);
  };
  function showSelectedFields() {
    const rows = [...fields.querySelectorAll('label')];
    const has = name => rows.some(row => row.querySelector('input').name === name);
    const moveFields = preferences.basis === 'destination'
      ? has('longitude') ? ['longitude', 'latitude'] : ['absoluteX', 'absoluteY']
      : has('dLon') && preferences.basis !== 'meters' ? ['dLon', 'dLat'] : ['dx', 'dy'];
    const names = mode === 'move' ? moveFields : mode === 'scale' && has('width')
      ? preferences.basis === 'size' ? ['width', 'height'] : ['scaleX', 'scaleY'] : null;
    if (!names) return;
    for (const row of rows) row.hidden = !names.includes(row.querySelector('input').name);
  }
  const addField = (input, label, unit) => {
    const row = document.createElement('label');
    const caption = document.createElement('span');
    const numeric = document.createElement('span');
    const suffix = document.createElement('span');
    const shortLabels = {
      dx: 'X', dy: 'Y', absoluteX: 'X', absoluteY: 'Y',
      dLon: '经度', dLat: '纬度', longitude: '经度', latitude: '纬度',
      scaleX: '水平', scaleY: '垂直', width: '水平', height: '垂直',
    };
    caption.textContent = shortLabels[input.name] || label;
    caption.hidden = input.name === 'rotation';
    caption.title = label;
    numeric.className = 'android-transform-number';
    suffix.textContent = unit;
    suffix.setAttribute('aria-hidden', 'true');
    input.inputMode = 'decimal';
    numeric.append(input, suffix);
    row.append(caption, numeric);
    fields.append(row);
  };
  const toggle = (name, icon, pressed, action, disabled, update) => {
    const button = androidButton('', name, icon);
    button.removeAttribute('id');
    button.disabled = disabled;
    const render = () => {
      button.setAttribute('aria-pressed', String(pressed));
      update?.(button, pressed);
    };
    render();
    button.onclick = () => { pressed = !pressed; render(); action(pressed); };
    controls.append(button);
  };
  return {
    mode, panel, body, error, reset, addField,
    aspect(linked, change, disabled) { toggle('保持宽高比例', 'ratio', linked, change, disabled); },
    direction(current, change, disabled) {
      toggle('旋转方向', 'rotate', current === 'counterclockwise',
        reversed => change(reversed ? 'counterclockwise' : 'clockwise'), disabled,
        (button, reversed) => {
          button.classList.toggle('counterclockwise', reversed);
          button.setAttribute('aria-label', reversed ? '逆时针旋转' : '顺时针旋转');
        });
    },
    flip(axis, label, apply, disabled = false) {
      const button = androidButton('', label, axis === 'horizontal' ? 'flipX' : 'flipY', () => apply(axis));
      button.removeAttribute('id');
      button.disabled = disabled;
      const text = document.createElement('span');
      text.textContent = label;
      button.append(text);
      fields.append(button);
    },
    actions(label, disabled) {
      showSelectedFields();
      if (mode !== 'flip') {
        const apply = androidButton('', label, 'finish');
        apply.removeAttribute('id');
        apply.type = 'submit';
        apply.className = 'android-transform-apply';
        apply.disabled = disabled;
        controls.append(apply);
      }
      controls.append(androidButton('androidCloseTransform', '关闭', 'close', close));
    },
  };
}

export function createAndroidSelectionToolbar(options, cancel, apply) {
  const bar = document.createElement('div');
  bar.className = 'android-selection-transform android-floating-tools';
  const tools = document.createElement('template');
  tools.innerHTML = options;
  const status = document.createElement('output');
  status.className = 'selection-tool-status';
  const cancelButton = androidButton('androidSelectionTransformCancel', '取消', 'close', cancel);
  const applyButton = androidButton('androidSelectionTransformApply', '应用', 'finish', apply);
  cancelButton.dataset.selectionCancel = '';
  applyButton.dataset.selectionApply = '';
  bar.append(tools.content, status, cancelButton, applyButton);
  return bar;
}
