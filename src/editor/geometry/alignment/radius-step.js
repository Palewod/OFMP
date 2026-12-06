export function radiusStep(value) {
  if (value === '' || value == null) return null;
  const step = Number(value);
  if (!(step > 0 && Number.isFinite(step))) throw Error('半径步长应大于 0 米');
  return step;
}

export function steppedRadius(radius, step, minimum = 0) {
  if (!step) return Math.max(radius, minimum);
  const count = Math.max(1, Math.ceil(minimum / step - 1e-10), Math.round(radius / step));
  return Number((count * step).toPrecision(14));
}
