export function installWindowControls() {
  if (!window.desktop) return;

  // Keep Electron's native caption buttons. On Windows this preserves the
  // system maximize/restore behavior and the Snap Layouts hover affordance.
  const isMac = window.desktop.platform === 'darwin';
  document.body.classList.add(isMac ? 'desktop-mac' : 'desktop-frameless');
  if (!isMac) document.documentElement.style.setProperty('--window-radius', '9px');

  const logo = document.querySelector('.brand > img');
  if (logo) {
    logo.draggable = false;
    logo.setAttribute('draggable', 'false');
  }

  window.desktop.onWindowStateChange?.(({ maximized, fullscreen } = {}) => {
    const square = !!maximized || !!fullscreen;
    document.body.dataset.maximized = String(!!maximized);
    document.body.dataset.fullscreen = String(!!fullscreen);
    if (!isMac) document.documentElement.style.setProperty('--window-radius', square ? '0px' : '9px');
  });
}
