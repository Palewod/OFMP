const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('./storage.cjs');
function createRecentFiles(directory) {
  const file = path.join(directory, 'recent-files.json');
  let state = { seen: false, files: [] };
  const ready = fs
    .readFile(file, 'utf8')
    .then((data) => {
      const saved = JSON.parse(data);
      state.seen = saved.seen === true;
      state.files = Array.isArray(saved.files)
        ? saved.files.filter((f) => typeof f.path === 'string' && path.isAbsolute(f.path)).slice(0, 12)
        : [];
    })
    .catch(() => {});
  const persist = async () => {
    await fs.mkdir(directory, { recursive: true });
    await atomicWrite(file, JSON.stringify(state));
  };
  return {
    async list() {
      await ready;
      return state.files.map((f) => ({ ...f }));
    },
    async seen() {
      await ready;
      return state.seen;
    },
    async markSeen() {
      await ready;
      state.seen = true;
      await persist();
    },
    async remember(filePath, name) {
      await ready;
      state.seen = true;
      state.files = [
        { path: filePath, name: name || path.basename(filePath), time: Date.now() },
        ...state.files.filter((f) => f.path !== filePath),
      ].slice(0, 12);
      await persist();
    },
    async last() {
      await ready;
      const item = state.files[0];
      if (!item) return null;
      try {
        return {
          data: await fs.readFile(item.path, 'utf8'),
          path: item.path,
          time: (await fs.stat(item.path)).mtimeMs,
        };
      } catch {
        return null;
      }
    },
  };
}
module.exports = { createRecentFiles };
