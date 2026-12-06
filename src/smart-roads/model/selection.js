import { nearestOnPoints } from '../../editor/geometry/line-math.js';

// A displayed main carriageway can be a saved member, while its design
// centreline remains a different saved object. Resolve that distinction from
// current geometry before either picker gives priority to a painted member.
export function smartSourceAt(project, scene, child, point, scale, editable = () => true) {
  const part = child?.extensions?.smartPart;
  if (!part?.parent || !['main', 'side'].includes(part.role)) return null;
  const parent = project.features.find((feature) => feature.id === part.parent);
  if (!parent?.extensions?.smartRoad?.enabled || !editable(parent)) return null;
  const center = nearestOnPoints(parent.nodes.map((id) => project.nodes[id]).filter(Boolean), point);
  const physical = nearestOnPoints(child.nodes.map((id) => scene.nodes[id]).filter(Boolean), point);
  // Use the same screen-space gate as an ordinary road.  The former fixed
  // 7 px centreline threshold was too narrow after a divided v1 member had
  // been selected, so a click intended for the design line fell through to
  // the engineering/object picker.  The physical-distance comparison still
  // prevents a nearby carriageway from being mistaken for its source.
  const sourceWidth = Number(parent.style?.widthM) || 0,
    tolerance = Math.max(12 / scale, sourceWidth / 2 + 8 / scale);
  if (!center || !physical || center.d > tolerance) return null;
  // A legacy v1 main band can share the source centreline.  Keep a narrow
  // centreline core for selecting the intelligent source, while a tied point
  // farther out is on the persisted member and must remain independently
  // selectable.  A strictly closer member always wins.
  if (center.d > physical.d + 1e-7) return null;
  if (Math.abs(center.d - physical.d) <= 1e-7 &&
      center.d > Math.max(2 / scale, sourceWidth * 0.25)) return null;
  return parent;
}
