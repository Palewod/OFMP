export const gaussian = (random) =>
  Math.sqrt(-2 * Math.log(Math.max(Number.MIN_VALUE, random()))) *
  Math.cos(2 * Math.PI * random());
export function gamma(shape, random) {
  if (shape < 1)
    return (
      gamma(shape + 1, random) *
      Math.pow(Math.max(Number.MIN_VALUE, random()), 1 / shape)
    );
  const d = shape - 1 / 3,
    c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const z = gaussian(random),
      v = (1 + c * z) ** 3;
    if (v <= 0) continue;
    const u = random();
    if (
      u < 1 - 0.0331 * z ** 4 ||
      Math.log(u) < (z * z) / 2 + d * (1 - v + Math.log(v))
    )
      return d * v;
  }
}
export function shopCount(model, random) {
  const trials = Math.max(
    0,
    Math.ceil(model.maximum || model.meanWhenPresent) - 1,
  );
  if (!trials) return 1;
  const p = Math.max(0, Math.min(1, (model.meanWhenPresent - 1) / trials)),
    binomialVariance = trials * p * (1 - p);
  if (!binomialVariance) return 1 + Math.round(trials * p);
  const rho =
    trials > 1
      ? Math.max(
          0,
          Math.min(
            1,
            ((model.varianceWhenPresent ?? binomialVariance) /
              binomialVariance -
              1) /
              (trials - 1),
          ),
        )
      : 0;
  let chance = p;
  if (rho >= 1 - 1e-10) chance = random() < p ? 1 : 0;
  else if (rho > 0) {
    const concentration = 1 / rho - 1,
      a = gamma(p * concentration, random),
      b = gamma((1 - p) * concentration, random);
    chance = a + b ? a / (a + b) : p;
  }
  let count = 1;
  for (let i = 0; i < trials; i++) count += random() < chance;
  return count;
}
