import { createNameLibrary } from '../model/name-library.js';
const key = 'ofmp.nameLibrary.v1';
export const nameLibrary = createNameLibrary({
  read: () =>
    window.desktop?.readNameLibrary ? window.desktop.readNameLibrary() : JSON.parse(localStorage.getItem(key) || '{}'),
  write: (value) =>
    window.desktop?.writeNameLibrary
      ? window.desktop.writeNameLibrary(value)
      : localStorage.setItem(key, JSON.stringify(value)),
});
