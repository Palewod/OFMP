import { projectedGridPlan, gridMarkup } from './grid-plan.js';
export function graticuleMarkup(planet, view, scale) {
  return gridMarkup(
    projectedGridPlan(planet, view, { width: view.w * scale, height: view.h * scale }),
    scale,
    ['north', 'south'].includes(planet.editorProjection),
  );
}
