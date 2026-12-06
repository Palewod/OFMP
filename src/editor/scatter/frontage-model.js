import data from './frontage-profiles-data.js';
import { frontagePoint } from './frontage-geometry.js';
export { data as FRONTAGE_DATA };
import { usesFrontage } from './placement-kinds.js';
export { usesFrontage };
const layoutCategories = Object.keys(data.models).filter(usesFrontage);
export function frontageRate(category, group, face) {
  if (category === 'layout')
    return layoutCategories.reduce((n, c) => n + frontageRate(c, group, face), 0);
  const model = data.models[category],
    g = model?.groups[group] || model?.groups['*'];
  if (!g?.length) return 0;
  const c = face.category ?? face[0],
    distance = face.distance ?? face[1],
    cell = g.classes[c];
  let bin = 0;
  for (let i = 1; i < model.edges.length; i++) if (distance >= model.edges[i]) bin++;
  // Empirical shrinkage: one mean host-frontage exposure prevents a handful
  // of observations from giving a rare street class an extreme probability.
  const prior = g.length / g.hosts,
    base = g.count / g.length;
  return ((cell?.counts[bin] || 0) + base * prior) / ((cell?.lengths[bin] || 0) + prior);
}
export function dominantFrontage(faces, category, group) {
  const totals = new Map();
  for (const f of faces) {
    const c = f.category ?? f[0],
      length = f.length ?? f[2],
      weight = length * frontageRate(category, group, f);
    totals.set(c, (totals.get(c) || 0) + weight);
  }
  let best = 'none', bestWeight = -Infinity;
  for (const [street, weight] of totals)
    if (weight > bestWeight || (weight === bestWeight && street.localeCompare(best) < 0)) {
      best = street;
      bestWeight = weight;
    }
  return best;
}
export function frontageWeights(faces, category, group) {
  let total = 0;
  const weights = faces.map((f) => {
    const weight = f.length * frontageRate(category, group, f);
    total += weight;
    return weight;
  });
  return { faces, weights, total };
}
export function placeAtFrontage(rings, prepared, sourceId, category, index, random) {
  const slot = data.hosts[sourceId]?.slots[category]?.[index];
  if (!slot || !prepared.total) return null;
  let pick = random() * prepared.total,
    chosen = prepared.faces.at(-1);
  for (let i = 0; i < prepared.faces.length; i++) {
    pick -= prepared.weights[i];
    if (pick <= 0) {
      chosen = prepared.faces[i];
      break;
    }
  }
  return {
    ...frontagePoint(rings, chosen, slot),
    frontage: chosen.category,
    depthFraction: slot[2],
  };
}
