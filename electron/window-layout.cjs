const { screen } = require('electron');

function workAreaInsets(content, work) {
  // Windows reports a sentinel off-screen content rectangle while a frameless
  // window is minimized. Treating it as a real rectangle used to write a
  // 20,000 px CSS body padding, leaving the workspace at 0 × 0 on restore.
  if (!content || !work || content.width <= 0 || content.height <= 0 || work.width <= 0 || work.height <= 0)
    return { left: 0, top: 0, right: 0, bottom: 0 };
  const maximum = Math.max(256, Math.max(work.width, work.height) / 2);
  const safe = (value) => (Number.isFinite(value) && value >= 0 && value <= maximum ? Math.round(value) : 0);
  return {
    left: safe(work.x - content.x),
    top: safe(work.y - content.y),
    right: safe(content.x + content.width - work.x - work.width),
    bottom: safe(content.y + content.height - work.y - work.height),
  };
}
function installWindowLayout(win) {
  const update = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    const work = screen.getDisplayMatching(win.getBounds()).workArea;
    // Windows maximized frames and native fullscreen may extend beyond the work area.
    // Reserve the actual overlap in the renderer, including side-mounted taskbars.
    win.webContents.send('work-area', win.isMaximized() && !win.isFullScreen()
      ? workAreaInsets(win.getContentBounds(), work)
      : { left: 0, top: 0, right: 0, bottom: 0 });
  };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen'])
    win.on(event, update);
  screen.on('display-metrics-changed', update);
  win.webContents.on('did-finish-load', update);
  win.once('closed', () => screen.removeListener('display-metrics-changed', update));
}
module.exports = { installWindowLayout, workAreaInsets };
