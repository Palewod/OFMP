export const libraryKey = (country, category) => `${country}:${category}`;
export function normalizeNames(value) {
  const values = Array.isArray(value)
    ? value
    : String(value ?? '')
        .replace(/^\uFEFF/, '')
        .split(/\s+/u);
  return [
    ...new Set(
      values
        .filter((v) => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}
export function sampleNames(values, count, random = Math.random) {
  const names = normalizeNames(values);
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  return names.slice(0, Math.max(0, count));
}
// Software configuration only: no project, undo state or project export is involved.
export function createNameLibrary({ read, write }) {
  let data = {},
    queue;
  const listeners = new Set();
  const ready = Promise.resolve()
    .then(read)
    .then((value) => {
      if (value && typeof value === 'object' && !Array.isArray(value))
        for (const [key, names] of Object.entries(value)) if (Array.isArray(names)) data[key] = normalizeNames(names);
    });
  queue = ready;
  const list = (country, category) => [...(data[libraryKey(country, category)] || [])];
  const mutate = (country, category, change) => {
    const work = queue.then(async () => {
      const key = libraryKey(country, category),
        next = { ...data, [key]: change(list(country, category)) };
      await write(next);
      data = next;
      listeners.forEach((fn) => fn());
    });
    queue = work.catch(() => {});
    return work;
  };
  return {
    ready,
    list,
    add: (c, t, name) => mutate(c, t, (old) => normalizeNames([...old, name])),
    addText: (c, t, text) => mutate(c, t, (old) => normalizeNames([...old, ...normalizeNames(text)])),
    remove: (c, t, name) => mutate(c, t, (old) => old.filter((v) => v !== name)),
    importText: (c, t, text) => mutate(c, t, (old) => normalizeNames([...old, ...normalizeNames(text)])),
    exportText: (c, t) => {
      const names = list(c, t);
      return names.length ? names.join('\n') + '\n' : '';
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
