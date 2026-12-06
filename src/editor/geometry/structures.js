import { uid } from '../model/model.js';
import { nearestOnPoints } from './line-math.js';

// A smart-road design centreline is not a physical deck. Heights belong to
// its real member paths and to ordinary paths, including independently edited members.
export const ownsPathHeight = (feature) => feature?.geometry === 'line' &&
  !feature.extensions?.smartRoad?.enabled;

export function setWholeStructure(feature, kind) {
  if (feature.geometry !== 'line') return;
  feature.structure = kind === 'elevated' ? 'bridge' : kind;
  const previousLevel = Number(feature.level);
  feature.level = Math.abs(previousLevel) > 1 && Number.isFinite(previousLevel)
    ? previousLevel
    : feature.structure === 'bridge' ? 1 : feature.structure === 'tunnel' ? -1 : 0;
  feature.spans = [];
  if (['bridge', 'tunnel'].includes(feature.structure)) {
    // A whole-road span inherits `feature.level`. A local level becomes
    // explicit only when the mapper edits that interval in the span list.
    feature.spans.push({ id: uid(), kind: feature.structure, from: feature.nodes[0], to: feature.nodes.at(-1) });
    feature.style = { ...feature.style, startCap: 'butt', endCap: 'butt' };
  }
}

export const wholeStructureSpan = (feature, span) =>
  !!feature?.nodes?.length && !!span &&
  ((span.from === feature.nodes[0] && span.to === feature.nodes.at(-1)) ||
   (span.to === feature.nodes[0] && span.from === feature.nodes.at(-1)));

export function spanAt(project, feature, point, tolerance) {
  let result = null;
  for (const span of feature?.spans || []) {
    const a = feature.nodes.indexOf(span.from),
      b = feature.nodes.indexOf(span.to);
    if (a < 0 || b < 0) continue;
    const hit = nearestOnPoints(
      feature.nodes.slice(Math.min(a, b), Math.max(a, b) + 1).map((id) => project.nodes[id]),
      point,
    );
    if (hit && hit.d <= tolerance && (!result || hit.d < result.distance))
      result = {
        featureId: feature.id, spanId: span.id, distance: hit.d,
        anchor: { x: hit.x, y: hit.y, ux: hit.ux, uy: hit.uy },
      };
  }
  return result;
}

export function removeStructureSpan(feature, id) {
  feature.spans = (feature.spans || []).filter((span) => span.id !== id);
  // Whole-line styling must not recreate a deleted interval.
  if (['bridge', 'tunnel', 'elevated'].includes(feature.structure)) {
    feature.structure = 'ground';
    feature.level = 0;
  }
}
