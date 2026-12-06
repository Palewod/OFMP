import {osmZoom}from '../state/settings.js';
export function niceFloor(value) {
  const power = 10 ** Math.floor(Math.log10(value)),
    fraction = value / power;
  return ([1, 2, 2.5, 5].filter((n) => n <= fraction).at(-1) || 1) * power;
}
export const scaleDistance = (scale) => {
  const unit = 180 / scale >= 1000 ? 1000 : 1;
  return niceFloor(180 / scale / unit) * unit;
};
// Keep the user-configurable threshold in actual map zoom units, independent
// of layout-tile density and the scale bar's rounded distance.
export const directionVisible = (scale, minimumZoom = 17) =>
  osmZoom(Math.max(1e-9,Number(scale)||0)) >= minimumZoom;
