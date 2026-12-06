import { isRoad } from './catalog.js';

// Road stacking is computed from each rendered segment's structure and level.
// Remove retired whole-road pair records when a project is opened or edited.
// A road/road record is valid only when it names one physical crossing; that
// local decision is expanded onto the matching rendered carriageways later.
export function syncSmartOverlaps(project) {
  const byId = new Map(project.features.map((feature) => [feature.id, feature]));
  project.extensions.lineOverlaps = (project.extensions.lineOverlaps || []).filter((relation) => {
    const a = byId.get(relation.above),
      b = byId.get(relation.below);
    return !(a && b && isRoad(a.category) && isRoad(b.category) && !relation.crossing);
  });
}
