import { DEFAULT_SETTINGS } from '../state/settings.js';
import { androidButton } from './android-chrome.js';
import { showFloatingDialog } from './floating-dialog.js';
import { locale, t } from './i18n.js';
import { shortcutLabel } from './operation-hints.js';
import { shortcutName } from './project-settings.js';

const english = () => locale() === 'en';

function helpDialog(id, title, content) {
  const dialog = document.createElement('dialog');
  dialog.id = id;
  dialog.className = 'editor-dialog';
  dialog.setAttribute('aria-labelledby', id + 'Title');
  const header = document.createElement('div');
  header.className = 'dialog-heading';
  const heading = document.createElement('h2');
  heading.id = id + 'Title';
  heading.textContent = title;
  const mobile = document.documentElement.classList.contains('android-editor');
  const close = androidButton(id + 'Close', '关闭', mobile ? 'back' : 'close', () => dialog.close());
  close.classList.add('dialog-close');
  if (mobile) header.append(close, heading);
  else header.append(heading, close);
  content.classList.add('help-content');
  dialog.append(header, content);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  return showFloatingDialog(dialog);
}

export function showAbout() {
  const content = document.createElement('div');
  const identity = document.createElement('h3');
  identity.textContent = 'Open Fictional Map Pointer';
  const license = document.createElement('p');
  license.textContent = english() ? 'Version 1.0 · MIT License' : '版本 1.0 · MIT 协议';
  const copyright = document.createElement('p');
  copyright.textContent = 'Copyright (c) 2026 ofoa';
  const notice = document.createElement('p');
  notice.textContent = english()
    ? 'OFMP source code is available under the MIT License. Third-party libraries, map styles, symbols and data are distributed under their respective licenses.'
    : 'OFMP 源代码以 MIT 协议开源。第三方库、地图样式、图标和数据分别按各自的许可发布。';
  content.append(identity, license, copyright, notice);
  const terms = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = english() ? 'MIT License text' : 'MIT 协议全文';
  terms.append(summary);
  const path = location.origin === 'https://appassets.androidplatform.net' ? '../../../assets/LICENSE' : '../../../LICENSE';
  fetch(new URL(path, import.meta.url)).then(response => {
    if (!response.ok) return '';
    return response.text();
  }).then(text => {
    if (!text) return;
    const body = document.createElement('p');
    body.className = 'help-license';
    body.dataset.noTranslate = '';
    body.textContent = text;
    terms.append(body);
    content.append(terms);
  }).catch(() => {});
  return helpDialog('ofmpAbout', english() ? 'About OFMP' : '关于 OFMP', content);
}

const contextNames = {
  draw: ['绘制 · 切换绘制状态', 'Draw · toggle drawing'],
  continue: ['继续绘制 · 指向路径端点', 'Continue drawing · point at a path endpoint'],
  cancel: ['取消当前操作 · 部分绘制模式会保留已确认节点', 'Cancel the current operation · some drawing modes keep confirmed nodes'],
  engineeringPath: ['工程模式 · 生成路径', 'Engineering · create a path'],
  searchLayer: ['搜索图层', 'Search layers'],
  confirmLayer: ['图层选择 · 确认', 'Layer picker · confirm'],
  finish: ['完成绘制或确认当前操作', 'Finish drawing or confirm the active operation'],
  restyle: ['打开更改图层', 'Change layer'],
  previousChoice: ['图层选择 · 上一个选项', 'Layer picker · previous option'],
  nextChoice: ['图层选择 · 下一个选项', 'Layer picker · next option'],
};

export function showOperationGuide() {
  const content = document.createElement('div');
  const intro = document.createElement('p');
  intro.textContent = english()
    ? 'Choose a layer and start drawing. Drag with the middle mouse button to pan, and scroll to zoom. Click an object to select it, or right-click for actions. Project Settings lets you change the default shortcuts below.'
    : '先选择图层，再绘制对象。按住鼠标中键拖动画面，滚动滚轮缩放。点击对象可选中，右键打开操作菜单。下表列出单按键默认值，可在项目设置中修改。';
  const shortcuts = new Map();
  for (const [action, binding] of Object.entries(DEFAULT_SETTINGS.shortcuts)) {
    if (!binding || binding.includes('+') || /^engineeringCandidate[1-9]$/.test(action)) continue;
    if (!shortcuts.has(binding)) shortcuts.set(binding, []);
    shortcuts.get(binding).push(contextNames[action]?.[english() ? 1 : 0] || t(shortcutName(action)));
  }
  const list = document.createElement('dl');
  for (const [binding, names] of shortcuts) {
    const item = document.createElement('dt');
    const key = document.createElement('kbd');
    key.dataset.noTranslate = '';
    key.textContent = shortcutLabel(binding);
    const description = document.createElement('dd');
    description.textContent = names.join(' / ');
    item.append(key);
    list.append(item, description);
  }
  const modifiers = document.createElement('p');
  modifiers.textContent = english()
    ? 'Use Shift+Space to search objects or Space to search layers. While drawing, hold Ctrl to temporarily disable snapping and Shift to fix the direction.'
    : 'Shift+Space 搜索对象，Space 搜索图层。绘制时按住 Ctrl 临时关闭吸附，按住 Shift 固定方向。';
  content.append(intro, list, modifiers);
  return helpDialog('ofmpGuide', t('操作指南与快捷键'), content);
}
