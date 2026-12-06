import { SOURCE_UNITS, MAP_UNITS } from './import-units.js';

export const IMPORT_PREFERENCES_KEY = 'ofmp.import-preferences';
export function importPreferences(value = {}) {
  value = value && typeof value === 'object' ? value : {};
  return {
    source: value.source in SOURCE_UNITS || ['width', 'height'].includes(value.source) ? value.source : 'px',
    world: value.world in MAP_UNITS ? value.world : 'm',
    scale: Number.isFinite(value.scale) && value.scale > 0 ? value.scale : 1,
    placement: value.placement === 'view' ? 'view' : 'origin',
  };
}
export function readImportPreferences(project, storage) {
  if (project.extensions?.importPreferences) return importPreferences(project.extensions.importPreferences);
  try { return importPreferences(JSON.parse(storage?.getItem(IMPORT_PREFERENCES_KEY) || '{}')); }
  catch { return importPreferences(); }
}
export function rememberImportPreferences(project, value, storage) {
  const preferences = importPreferences(value);
  project.extensions ??= {};
  project.extensions.importPreferences = preferences;
  try { storage?.setItem(IMPORT_PREFERENCES_KEY, JSON.stringify(preferences)); } catch { /* Import still works without storage. */ }
}
