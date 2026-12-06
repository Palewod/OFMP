const path = require("node:path");
function projectPaths(argv, packaged, cwd = process.cwd()) {
  const files = [],
    seen = new Set();
  for (let value of argv.slice(packaged ? 1 : 2)) {
    if (typeof value !== "string" || value.startsWith("-")) continue;
    value = value.replace(/^"|"$/g, "");
    if (!/\.(ofmp|json)$/i.test(value)) continue;
    const file = path.resolve(cwd, value),
      key = process.platform === "win32" ? file.toLowerCase() : file;
    if (!seen.has(key)) {
      seen.add(key);
      files.push(file);
    }
  }
  return files;
}
function createOpenQueue(getWindow, canShow = () => true) {
  const pending = [];
  return {
    enqueue(files) {
      for (const file of files) if (!pending.includes(file)) pending.push(file);
      const win = getWindow();
      if (!win || win.isDestroyed?.()) return;
      if (canShow()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      if (!win.webContents.isLoadingMainFrame())
        win.webContents.send("external-projects");
    },
    take() {
      return pending.splice(0);
    },
  };
}
module.exports = { projectPaths, createOpenQueue };
