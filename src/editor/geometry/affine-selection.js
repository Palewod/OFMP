import { moveObjects } from './object-edit.js';
import { referencePoint, referenceLocal, referenceAxes } from './reference-transform.js';
import { smartMemberParts } from '../../smart-roads/model/smart-member.js';
import { releaseSmartEndTargets } from '../../smart-roads/geometry/end-target.js';
import { reflowSmartRoadMembers } from '../../smart-roads/model/member-reflow.js';
import { nativeTransformPoints, releaseNativeTransformPoints } from '../../geometry-native/index.mjs';

export function prepareAffineSelection(project, ids) {
  const gesture = {};
  moveObjects(project, ids, { x: 0, y: 0 }, gesture);
  const work = gesture.work;
  return {
    project,
    work,
    points: selectionPoints(project, work).map((target) => ({ target, x: target.x, y: target.y })),
  };
}
function selectionPoints(project, work) {
  const points = new Set(work.nodeIds.map((id) => project.nodes[id]).filter(Boolean));
  for (const f of work.objects) {
    for (const target of Object.values(f.extensions?.smartEndTargets || {}))
      if (work.objectIds.has(target.targetId)) for (const q of target.path || []) points.add(q);
    for (const cut of f.extensions?.roadCuts || [])
      if (cut.points) cut.points.forEach((q) => points.add(q));
      else if (Number.isFinite(cut.x)) points.add(cut);
    // A rigid/group transform must carry inherited geometry with it; otherwise
    // the next smart-road edit would mistake the transform for a manual edit.
    for (const part of smartMemberParts(f))
      for (const q of part.baseline || [])
        if (Number.isFinite(q.x) && Number.isFinite(q.y)) points.add(q);
  }
  work.relations.forEach((r) => points.add(r.anchor));
  return [...points];
}
export function rebaseAffineSelection(prepared) {
  releaseNativeTransformPoints(prepared.points);
  prepared.points = selectionPoints(prepared.project, prepared.work).map((target) => ({
    target,
    x: target.x,
    y: target.y,
  }));
  return prepared;
}
export function applyAffineSelection(prepared, before, after) {
  const a = referenceAxes(before),
    b = referenceAxes(after),
    det = a.a * a.d - a.b * a.c;
  const sx = after.width / before.width,
    sy = after.height / before.height;
  const m00 = (b.a * sx * a.d - b.c * sy * a.b) / det,
    m01 = (-b.a * sx * a.c + b.c * sy * a.a) / det;
  const m10 = (b.b * sx * a.d - b.d * sy * a.b) / det,
    m11 = (-b.b * sx * a.c + b.d * sy * a.a) / det;
  const bx = before.x + before.width / 2,
    by = before.y + before.height / 2,
    ax = after.x + after.width / 2,
    ay = after.y + after.height / 2;
  if (!nativeTransformPoints(prepared.points, bx, by, ax, ay, m00, m01, m10, m11)) {
    for (const { target, x, y } of prepared.points) {
      const dx = x - bx,
        dy = y - by;
      target.x = ax + m00 * dx + m01 * dy;
      target.y = ay + m10 * dx + m11 * dy;
    }
  }
  const changed = releaseSelectionTargets(prepared);
  // Reflow can replace endpoint objects and baseline records. Continue the
  // gesture from those live records, expressed in the original frame.
  if (changed) {
    releaseNativeTransformPoints(prepared.points);
    prepared.points = selectionPoints(prepared.project, prepared.work).map((target) => {
      const q = referenceLocal(after, target),
        initial = referencePoint(before, (q.x * before.width) / after.width, (q.y * before.height) / after.height);
      return { target, x: initial.x, y: initial.y };
    });
  }
}

function releaseSelectionTargets(prepared) {
  let changed = false;
  for (const feature of new Set([...prepared.work.objects, ...prepared.work.dependentRoads]))
    if (releaseSmartEndTargets(prepared.project, feature)) {
      if (feature.extensions?.smartRoad?.enabled) reflowSmartRoadMembers(prepared.project, feature);
      changed = true;
    }
  return changed;
}

export function applyGeographicSelection(prepared, transform, { finalize = true } = {}) {
  const positions = prepared.points.map(({ x, y }) => transform({ x, y }));
  for (const [index, { target }] of prepared.points.entries()) Object.assign(target, positions[index]);
  if (finalize) releaseSelectionTargets(prepared);
}
