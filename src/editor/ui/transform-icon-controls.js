const svg = (content) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`;

export function rotationDirectionControl(value, onChange, disabled = false) {
  const row = document.createElement('div');
  row.className = 'transform-direction-field';
  const group = document.createElement('div');
  group.className = 'transform-direction-buttons';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '旋转方向');
  const update = (direction) => {
    for (const button of group.children) {
      const pressed = button.dataset.rotationDirection === direction;
      button.setAttribute('aria-pressed', String(pressed));
      button.classList.toggle('active', pressed);
    }
  };
  for (const [direction, name, shape] of [
    ['clockwise', '顺时针旋转', '<path d="M20 4v6h-6 M20 10a8 8 0 1 0 0 6"/>'],
    ['counterclockwise', '逆时针旋转', '<path d="M4 4v6h6 M4 10a8 8 0 1 1 0 6"/>'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'transform-icon-toggle';
    button.dataset.rotationDirection = direction;
    button.disabled = disabled;
    button.title = name;
    button.setAttribute('aria-label', name);
    button.innerHTML = svg(shape);
    button.onclick = () => {
      update(direction);
      onChange(direction);
    };
    group.append(button);
  }
  update(value === 'counterclockwise' ? value : 'clockwise');
  row.append(group);
  return row;
}

export function aspectRatioControl(linked, onChange, disabled = false) {
  const row = document.createElement('label');
  row.className = 'transform-aspect-control';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'transform-icon-toggle transform-link';
  button.dataset.transformLink = '';
  button.disabled = disabled;
  button.setAttribute('aria-label', '保持宽高比例');
  const update = () => {
    button.setAttribute('aria-pressed', String(linked));
    button.classList.toggle('active', linked);
    button.title = linked ? '保持宽高比例（已开启），点击取消' : '保持宽高比例（已关闭），点击开启';
    button.innerHTML = svg(
      linked
        ? '<path d="m10 13 4-4 M8 15l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M13 9l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 1)"/>'
        : '<path d="m8 15-1 1a4 4 0 0 1-6-6l3-3 M14 8a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0 M9 3v3 M15 18v3 M4 20l3-3" transform="translate(1 0)"/>',
    );
  };
  update();
  button.onclick = () => {
    linked = !linked;
    update();
    onChange(linked);
  };
  row.append(button, '保持宽高比例');
  return row;
}

export function flipAxisControl(axis, label, onFlip, disabled = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'transform-icon-toggle';
  button.disabled = disabled;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.innerHTML = svg(axis === 'horizontal'
    ? '<path d="M4 12h16 M8 8l-4 4 4 4 M16 8l4 4-4 4"/>'
    : '<path d="M12 4v16 M8 8l4-4 4 4 M8 16l4 4 4-4"/>');
  button.onclick = () => onFlip(axis);
  const text = document.createElement('span');
  text.textContent = label;
  button.className = 'primary transform-flip-button';
  button.append(text);
  return button;
}
