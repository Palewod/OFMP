import { isRail } from './catalog.js';

export function lockNewRailway(project, feature) {
  if (project.extensions?.platformTool?.autoLockRailway === true &&
      feature.geometry === 'line' && isRail(feature.category))
    (feature.extensions ??= {}).platformLocked = true;
}
