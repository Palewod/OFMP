import { isShortcutTrigger, matchesKey, releasesShortcutTrigger } from '../input/bindings.js';
import { settings } from '../state/settings.js';

// The keyboard search is deliberately a small controller around the existing
// layer picker.  It owns only the query and focus; filtering and confirmation
// stay in the picker so the sidebar, picker and overlay cannot drift apart.
export function installLayerSearchOverlay({ getProject, picker, onQuery = () => {} }) {
  const root = document.createElement('div');
  root.className = 'layer-search-overlay';
  root.hidden = true;
  root.setAttribute('role', 'search');
  root.innerHTML = `
    <span class="layer-search-icon" aria-hidden="true">⌕</span>
    <input type="search" autocomplete="off" spellcheck="false" aria-label="搜索图层" placeholder="搜索图层" />
    <button type="button" class="layer-search-clear" aria-label="清空搜索">×</button>
    <button type="button" class="layer-search-close" aria-label="关闭搜索">Esc</button>`;
  // Keep the transient search surface inside the actual canvas so its
  // position follows the editor viewport rather than the application chrome.
  const viewport = document.getElementById('viewport');
  (viewport || document.body).append(root);
  const input = root.querySelector('input');
  const clear = root.querySelector('.layer-search-clear');
  const closeButton = root.querySelector('.layer-search-close');
  let active = false;

  const setQuery = (value) => {
    input.value = value;
    onQuery(value);
    picker.refresh();
  };
  const close = () => {
    if (!active) return;
    active = false;
    root.hidden = true;
    setQuery('');
  };
  const open = () => {
    active = true;
    root.hidden = false;
    setQuery('');
    input.focus({ preventScroll: true });
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
  };
  const isTextEntry = (target) => {
    const tag = target?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
  };

  input.addEventListener('input', () => setQuery(input.value));
  clear.addEventListener('click', () => {
    setQuery('');
    input.focus({ preventScroll: true });
  });
  closeButton.addEventListener('click', close);
  root.addEventListener('pointerdown', (event) => event.stopPropagation());

  const closeAfterSidebarPress = () => {
    active = false;
    root.hidden = true;
    // Keep the pressed row alive until Chromium has delivered its click.
    // Clearing the filter during pointerdown replaces that row and loses it.
    const finish = () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setTimeout(() => { if (!active) setQuery(''); }, 0);
    };
    window.addEventListener('pointerup', finish, { once: true });
    window.addEventListener('pointercancel', finish, { once: true });
  };

  window.addEventListener('pointerdown', (event) => {
    if (!active || root.contains(event.target)) return;
    // The picker captures the same press first and confirms its current row.
    // With no picker open, a blank canvas click simply dismisses the search.
    if (!picker.isOpen()) {
      if (event.target.closest?.('#layerList')) closeAfterSidebarPress();
      else close();
    }
  }, true);
  window.addEventListener('keydown', (event) => {
    const config = settings(getProject());
    const shortcuts = config.shortcuts;
    if (event.isComposing || event.keyCode === 229) return;

    if (active) {
      // The search binding must remain typeable when it is Space or Ctrl+F.
      if (event.target === input && matchesKey(event, shortcuts.searchLayer)) return;
      // Escape first dismisses the transient search field.  Leave an open
      // layer picker intact so a second Escape can cancel that picker.
      if (matchesKey(event, shortcuts.cancel) && event.target === input) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        input.blur();
        return;
      }
      if (event.target === input && picker.handleSearchKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    if (isTextEntry(event.target)) return;
  }, false);
  let pendingLayerSearch = null;
  window.addEventListener('keydown', (event) => {
    const binding = settings(getProject()).shortcuts.searchLayer;
    if (event.repeat && pendingLayerSearch && isShortcutTrigger(event, pendingLayerSearch)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!active && (!event.isComposing || isShortcutTrigger(event, 'space')) && !isTextEntry(event.target) &&
        !document.querySelector('dialog[open]') && matchesKey(event, binding)) {
      pendingLayerSearch = binding;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('keyup', (event) => {
    if (!pendingLayerSearch || !releasesShortcutTrigger(event, pendingLayerSearch)) return;
    pendingLayerSearch = null;
    if ((event.isComposing && !isShortcutTrigger(event, 'space')) || isTextEntry(event.target) ||
        active || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    open();
  }, true);
  window.addEventListener('blur', () => { pendingLayerSearch = null; });

  return {
    open,
    close,
    isOpen: () => active,
    query: () => input.value,
    input,
  };
}
