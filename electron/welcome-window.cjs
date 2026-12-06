const { BaseWindow, WebContentsView, screen } = require('electron');
const path = require('node:path');
const { version: packageVersion } = require('../package.json');
const version = packageVersion.replace(/\.0$/, '');

function createWelcomeWindow(onClose) {
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(715, workArea.width), height = Math.min(496, workArea.height);
  const window = new BaseWindow({
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width, height, show: false, frame: false, transparent: true,
    backgroundColor: '#00000000', hasShadow: false, resizable: false, maximizable: false, fullscreenable: false,
    icon: path.join(__dirname, '../assets/ofmp.ico'),
  });
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, 'welcome-preload.cjs'),
    contextIsolation: true, backgroundThrottling: false,
  } });
  view.setBackgroundColor('#00000000');
  view.setBounds({ x: 0, y: 0, width, height });
  window.contentView.addChildView(view);
  const contents = view.webContents;
  let dismissed = false;
  let state = { step: 'loading', message: '正在启动…', version };
  let markShown;
  const shown = new Promise(resolve => { markShown = resolve; });
  window.on('closed', () => {
    markShown(false);
    if (!contents.isDestroyed()) contents.close();
    if (!dismissed) onClose();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.once('did-finish-load', () => {
    if (window.isDestroyed()) return;
    window.show();
    contents.focus();
    setTimeout(() => markShown(!window.isDestroyed()), 32);
  });
  contents.loadFile(path.join(__dirname, 'welcome.html')).catch(() => markShown(false));

  return {
    owns: sender => !contents.isDestroyed() && sender === contents,
    shown,
    get state() { return state; },
    update(step, message, locale) {
      state = { step, message, locale, version };
      if (!contents.isDestroyed()) contents.send('welcome-state', state);
    },
    close() { if (!window.isDestroyed()) window.close(); },
    dismiss() {
      dismissed = true;
      if (!window.isDestroyed()) window.destroy();
    },
  };
}

module.exports = { createWelcomeWindow };
