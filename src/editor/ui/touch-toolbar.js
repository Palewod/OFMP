export const TOUCH_ACTIONS = [
  [
    '选择',
    [
      ['touchAddSelection', '追加选择', '切换追加选择，点击已选对象可取消选择'],
    ],
  ],
  [
    '编辑',
    [
      ['copy', '复制', '复制选中节点或对象'],
      ['cut', '剪切', '剪切选中节点或对象'],
      ['paste', '粘贴', '将剪贴板内容粘贴到画面中央'],
      ['pasteInPlace', '粘贴到原位置', '按原坐标粘贴剪贴板内容'],
      ['deleteFeature', '删除对象', '删除所选对象或底图'],
      ['changeLayer', '更改图层', '选择图层，将所选对象转移到该图层'],
      ['raiseLevel', '升高层级', '将所选线路升高一个高度层级'],
      ['lowerLevel', '降低层级', '将所选线路降低一个高度层级'],
    ],
  ],
];

export function installTouchToolbar({ button, run, enabled, state }) {
  const popup = document.createElement('div');
  popup.className = 'toolbar-actions-popover';
  popup.id = 'toolbarEditActions';
  popup.hidden = true;
  popup.setAttribute('aria-label', '编辑工具');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', popup.id);
  button.setAttribute('aria-expanded', 'false');
  const section = document.createElement('section');
  for (const [, actions] of TOUCH_ACTIONS) for (const [action, title, description] of actions) {
    const control = document.createElement('button');
    control.type = 'button';
    control.dataset.touchAction = action;
    control.title = description;
    control.setAttribute('aria-label', title);
    control.onclick = () => { close(); run(action); };
    section.append(control);
  }
  popup.append(section);
  document.body.append(popup);
  function close() {
    popup.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }
  function update() {
    const s = state();
    for (const b of popup.querySelectorAll('[data-touch-action]')) {
      const action = b.dataset.touchAction;
      b.disabled = !enabled(action);
      if (Object.hasOwn(s, action)) {
        b.classList.toggle('active', !!s[action]);
        b.setAttribute('aria-pressed', String(!!s[action]));
      }
    }
  }
  button.onclick = () => {
    if (!popup.hidden) return close();
    update();
    popup.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const r = button.getBoundingClientRect(),
      b = popup.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(r.left, innerWidth - b.width - 8)) + 'px';
    popup.style.top = Math.max(8, Math.min(r.bottom + 5, innerHeight - b.height - 8)) + 'px';
  };
  document.addEventListener('pointerdown', (e) => {
    if (!popup.contains(e.target) && !button.contains(e.target)) close();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !popup.hidden) {
        e.preventDefault();
        e.stopPropagation();
        close();
        button.focus();
      }
    },
    true,
  );
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  return { update, close };
}
