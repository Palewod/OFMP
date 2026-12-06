import { projectSettings, shortcutSettings, fitCanvasToContent } from './project-settings.js';
import { settings, RETIRED_DISPLAY_SETTINGS } from '../state/settings.js';
import { changeGlobalDrivingSide } from '../../smart-roads/model/driving-side.js';
import { defaultMapName } from './i18n.js';

export function openSettings(action, { project, before, cancel, preview, commit, commands }) {
  const apply = (values, mode) => {
    const { name, width, height, padding, canvasColor, shortcuts, ...display } = values;
    const old = settings(project);
    const rendering = [
      'lodEnabled',
      'labelCollision',
      'arrowMinZoom',
      'drivingSide',
      'engineeringBisectorSnapping',
      'engineeringRadiusLabels',
    ];
    const redraw =
      rendering.some((key) => display[key] !== undefined && display[key] !== old[key]) ||
      (width !== undefined && (width !== project.extent.width || height !== project.extent.height)) ||
      (canvasColor !== undefined && canvasColor !== project.extensions?.styleTheme?.background);
    if (action === 'projectSettings') {
      project.name = name.trim() || defaultMapName();
      project.extent = { width, height };
      project.extensions.styleTheme = { ...(project.extensions.styleTheme || {}), background: canvasColor || '#f2f0e7' };
    }
    if (display.drivingSide !== undefined) changeGlobalDrivingSide(project, display.drivingSide);
    project.extensions.display = {
      ...project.extensions.display,
      ...display,
      shortcuts: { ...old.shortcuts, ...shortcuts },
    };
    for (const key of RETIRED_DISPLAY_SETTINGS) delete project.extensions.display[key];
    preview(redraw);
    if (!mode?.preview) commit(before);
    return true;
  };
  const dialog =
    action === 'shortcuts'
      ? shortcutSettings(project, apply, cancel)
      : projectSettings(project, apply, cancel, (padding) => {
        fitCanvasToContent(project, padding);
        preview(true);
        if (commands) commit(before);
      }, commands);
  if (project.coordinateSystem.type === 'planet')
    for (const id of ['width', 'height', 'fitContent']) {
      const field = dialog.querySelector('#' + id);
      if (field) field.disabled = true;
    }
  return dialog;
}
