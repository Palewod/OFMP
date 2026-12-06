function isSpace(input) {
  return input.code === 'Space' || [' ', 'Space', 'Spacebar'].includes(input.key);
}

function spaceEvent(input) {
  const modifiers = input.modifiers || [];
  return {
    key: ' ', code: 'Space', bubbles: true, cancelable: true,
    ctrlKey: input.control ?? modifiers.includes('control'),
    shiftKey: input.shift ?? modifiers.includes('shift'),
    altKey: input.alt ?? modifiers.includes('alt'),
    metaKey: input.meta ?? modifiers.includes('meta'),
    repeat: !!input.isAutoRepeat,
  };
}

const MODIFIED_SPACE = new Map(Array.from({ length: 7 }, (_, index) => {
  const mask = index + 1;
  const modifiers = [['ctrl', 'Control', 'ctrlKey'], ['shift', 'Shift', 'shiftKey'], ['alt', 'Alt', 'altKey']];
  const held = modifiers.filter((_, bit) => mask & (1 << bit));
  return [[...held.map(([key]) => key), 'space'].join('+'), {
    accelerator: [...held.map(([, name]) => name), 'Space'].join('+'),
    keys: spaceEvent(Object.fromEntries(held.map(([, name]) => [name.toLowerCase(), true]))),
  }];
}));

function createWindowsSpaceRouter(send) {
  let pressed = null;
  let releasedModifiers = null;
  const modifierKeys = new Map([
    ['Control', 'ctrlKey'], ['Shift', 'shiftKey'], ['Alt', 'altKey'], ['Meta', 'metaKey'],
  ]);
  const isModified = keys => keys.ctrlKey || keys.shiftKey || keys.altKey || keys.metaKey;
  return {
    reset() { pressed = releasedModifiers = null; },
    hotkey(keys) {
      // A Windows hotkey can take the native press before Chromium sees it.
      // Pair it here and ignore any orphan Space release in the router.
      releasedModifiers = null;
      pressed = { hotkey: true };
      send([{ ...keys, type: 'keydown' }, { ...keys, type: 'keyup' }]);
    },
    handle(event, input) {
      const keys = spaceEvent(input);
      if (!isSpace(input)) {
        const modifier = modifierKeys.get(input.key);
        if (input.type === 'keyUp' && modifier) {
          releasedModifiers ??= { ...keys, [modifier]: true };
        } else if (input.type === 'keyDown' && input.key !== 'Process') {
          releasedModifiers = null;
        }
        return;
      }
      if (input.type === 'keyDown') {
        // Alt+Space belongs to the native window menu on Windows.
        const route = input.isAutoRepeat && pressed ? pressed.route :
          keys.altKey && !keys.ctrlKey && !keys.shiftKey && !keys.metaKey;
        pressed = { route };
        releasedModifiers = null;
        if (!route) return;
        event.preventDefault();
        send([{ ...keys, type: 'keydown' }]);
      } else if (input.type === 'keyUp') {
        const previous = pressed;
        const chord = isModified(keys) ? keys : releasedModifiers || keys;
        pressed = null;
        releasedModifiers = null;
        if (previous?.hotkey) {
          event.preventDefault();
          return;
        }
        if (previous && !previous.route) return;
        // Windows IMEs can consume Space keydown for a modified chord, yet
        // still deliver the release. Restore the missing event for the editor.
        if (!previous && !isModified(chord)) return;
        event.preventDefault();
        const release = { ...keys, type: 'keyup' };
        send(previous ? [release] : [{ ...chord, type: 'keydown' }, release]);
      }
    },
  };
}

function installWindowsSpaceShortcuts(win, ipcMain, globalShortcut) {
  const router = createWindowsSpaceRouter(events => win.webContents.send('shortcut-space', events));
  const registered = new Map();
  let scope = [];
  const update = () => {
    // Windows can reserve a chord before the IME sees it. Limit those
    // reservations to focused shortcut inputs or the active search bindings.
    const wanted = !win.isFocused() ? [] : scope === 'capture' ? [...MODIFIED_SPACE.keys()] : scope;
    for (const [binding, accelerator] of registered) {
      if (wanted.includes(binding)) continue;
      globalShortcut.unregister(accelerator);
      registered.delete(binding);
    }
    for (const binding of wanted) {
      if (registered.has(binding)) continue;
      const { accelerator, keys } = MODIFIED_SPACE.get(binding);
      if (globalShortcut.register(accelerator, () => {
        if (win.isFocused()) router.hotkey(keys);
      })) registered.set(binding, accelerator);
    }
  };
  const setScope = (event, value) => {
    if (event.sender !== win.webContents) return;
    scope = value === 'capture' ? value : Array.isArray(value)
      ? [...new Set(value.filter(binding => MODIFIED_SPACE.has(binding)))].slice(0, 2) : [];
    update();
  };
  const clear = () => {
    for (const accelerator of registered.values()) globalShortcut.unregister(accelerator);
    registered.clear();
    router.reset();
  };
  ipcMain.on('shortcut-space-scope', setScope);
  win.webContents.on('before-input-event', router.handle);
  win.on('focus', update);
  win.on('blur', clear);
  win.once('closed', () => {
    clear();
    ipcMain.removeListener('shortcut-space-scope', setScope);
  });
}

module.exports = { createWindowsSpaceRouter, installWindowsSpaceShortcuts };
