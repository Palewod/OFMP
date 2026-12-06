export function transitionLength(delta, control) {
  const change = Math.abs(delta);
  if (typeof control === 'number') return change / control;
  if (control.transitionControl === 'length') {
    // Both preset controls agree from a tangent to the minimum-radius arc.
    const { maximumTransitionLength: limit, minimumRadius } = control;
    return Math.min(limit, change * minimumRadius * limit);
  }
  return change / control.curvatureRate;
}

export function transitionReferenceRate(control) {
  return control.transitionControl === 'length'
    ? 1 / (control.minimumRadius * control.maximumTransitionLength)
    : control.curvatureRate;
}

export const transitionControlOptions = [
  ['rate', '曲率变化率'],
  ['length', '缓和曲线长度'],
];
