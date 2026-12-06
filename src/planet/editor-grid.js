import { isPlanet } from './coordinates.js';
import { projectedGridPlan } from './grid-plan.js';

// The local editor uses an affine window of the same projected world. Build
// the world graticule once, then express its vertices in that editor frame.
export function editorGraticulePlan(project, view, pixels) {
  const origin = project.extensions?.planetOrigin;
  if (isPlanet(project)) return projectedGridPlan(project.extensions.planet, view, pixels);
  if (origin?.editMode !== 'full-geometry') return null;
  const scale = project.extensions.planetWorkspaceScale || 1;
  const world = { x: origin.box.x + view.x * scale, y: origin.box.y + view.y * scale,
    w: view.w * scale, h: view.h * scale };
  const plan = projectedGridPlan(origin.planet, world, pixels);
  const local = point => ({ ...point, x: (point.x - origin.box.x) / scale, y: (point.y - origin.box.y) / scale });
  return { lines: plan.lines.map(line => ({ ...line, points: line.points.map(local) })), labels: plan.labels.map(local) };
}

export const usesGraticule = project => isPlanet(project) || project.extensions?.planetOrigin?.editMode === 'full-geometry';
