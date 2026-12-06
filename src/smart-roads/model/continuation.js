import { rememberEndTarget, alignSavedMemberEnds, activeEndTarget } from '../geometry/end-target.js';
import { uid } from '../../editor/model/model.js';
import { extendPath } from '../../editor/geometry/bridges.js';
import { continueSmartRoadMembers } from './member-reflow.js';
import {smartMemberParts} from './smart-member.js';

// One continuation transaction is shared by the committed edit and the
// transient preview. Keeping endpoint creation, path extension and smart
// member reflow in one function prevents the preview from drifting away from
// the geometry that a click will actually save.
export function appendContinuation(project, feature, points, atStart = false) {
  if (!feature || !Array.isArray(points) || points.length < 2) return feature;
  const oldNodeIds=new Set(project.features.filter(f=>f.id===feature.id||smartMemberParts(f).some(p=>p.parent===feature.id)).flatMap(f=>f.nodes));
  const previousSource = feature.extensions?.smartRoad?.enabled
    ? feature.nodes
        .map((id) => project.nodes[id])
        .filter(Boolean)
        .map((point, index) => ({ x: point.x, y: point.y, id: feature.nodes[index] }))
    : null;
  // An endpoint attachment stops being an endpoint constraint when drawing
  // continues through it. Retain its geometry long enough to distinguish
  // automatically aligned member ends from genuine manual edits.
  const continuedTarget = previousSource
    ? activeEndTarget(feature, atStart ? 'start' : 'end', previousSource, project)
    : null;
  rememberEndTarget(feature,null,atStart);
  const ids = points.slice(1).map((point) => {
    // The design line owns its coordinates. A physical snap target must not
    // become a design node, or a later reflow moves an unrelated road.
    const own = previousSource?.find(q => q.id === point.id);
    const id = previousSource
      ? own && own.x === point.x && own.y === point.y ? own.id : uid()
      : point.id || uid();
    project.nodes[id] = { x: point.x, y: point.y };
    return id;
  });
  extendPath(feature, ids, atStart);
  if (previousSource) continueSmartRoadMembers(project, feature, previousSource, atStart, continuedTarget);
  rememberEndTarget(feature,points.at(-1),atStart);
  alignSavedMemberEnds(project,feature,atStart,oldNodeIds);
  return feature;
}
