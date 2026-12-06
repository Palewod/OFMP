// Intersect the infinite final member segment with the finite target path.
// Target coordinates are captured at drawing time, so previews need only the
// active family rather than a clone of the surrounding project.
export function endpointIntersection(a, b, target) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  if (dx * dx + dy * dy < 1e-16) return null;
  let best = null;
  for (let i = 1; i < (target?.length || 0); i++) {
    const c = target[i - 1],
      d = target[i],
      sx = d.x - c.x,
      sy = d.y - c.y,
      den = dx * sy - dy * sx;
    if (Math.abs(den) <= 1e-10 * Math.hypot(dx, dy) * Math.hypot(sx, sy)) continue;
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
    const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / den;
    if (u < -1e-8 || u > 1 + 1e-8) continue;
    const q = { x: a.x + t * dx, y: a.y + t * dy },
      distance = Math.hypot(q.x - b.x, q.y - b.y);
    if (!best || distance < best.distance) best = { ...q, distance };
  }
  return best && { x: best.x, y: best.y };
}

export function snapTargetPath(scene, point) {
  // The target belongs to the derived point B. The design point A was already
  // solved from B, so extending every band to this path would undo that snap.
  if (point?.kind === 'smart-offset') return null;
  if (point?.targetPath) return point.targetPath;
  if (!point?.targetId) return null;
  const target = scene.features.find((f) => f.id === point.targetId);
  if (target?.geometry !== 'line') return null;
  return target.nodes
    .map((id) => scene.nodes[id])
    .filter(Boolean)
    .map((q) => ({ x: q.x, y: q.y }));
}

let bindingRevision = 0;
const dependentIndexes = new WeakMap();
function pathSignature(path) {
  const kept = [];
  for (const q of path || []) {
    if (kept.length && Math.hypot(q.x - kept.at(-1).x, q.y - kept.at(-1).y) < 1e-7) continue;
    while (kept.length > 1) {
      const a = kept.at(-2),
        b = kept.at(-1),
        dx = q.x - a.x,
        dy = q.y - a.y;
      if (
        Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) > 1e-6 * Math.max(1, Math.hypot(dx, dy)) ||
        (b.x - a.x) * (q.x - b.x) + (b.y - a.y) * (q.y - b.y) < 0
      )
        break;
      kept.pop();
    }
    kept.push(q);
  }
  const keys = kept.map((q) => `${Math.round(q.x * 1e5)},${Math.round(q.y * 1e5)}`);
  return [keys.join(';'), keys.reverse().join(';')].sort()[0];
}
export function incomingEndTargetRoads(project, ids) {
  let cached = dependentIndexes.get(project);
  if (
    !cached ||
    cached.features !== project.features ||
    cached.length !== project.features.length ||
    cached.revision !== bindingRevision
  ) {
    const parents = project.features.filter((f) => f.extensions?.smartEndTargets),
      legacy = parents.flatMap((f) => Object.values(f.extensions.smartEndTargets)).some((target) => !target.targetId);
    const paths = legacy
      ? new Map(
          project.features
            .filter((f) => f.geometry === 'line')
            .map((f) => [pathSignature(f.nodes.map((id) => project.nodes[id]).filter(Boolean)), f.id]),
        )
      : null;
    const index = new Map();
    for (const parent of parents)
      for (const target of Object.values(parent.extensions.smartEndTargets)) {
        // Recover references in older saves from a complete equal path, allowing
        // collinear intersection nodes added since the target was captured.
        if (!target.targetId && paths) {
          const id = paths.get(pathSignature(target.path));
          if (id && id !== parent.id) target.targetId = id;
        }
        if (!target.targetId) continue;
        if (!index.has(target.targetId)) index.set(target.targetId, new Set());
        index.get(target.targetId).add(parent);
      }
    cached = { features: project.features, length: project.features.length, revision: bindingRevision, index };
    dependentIndexes.set(project, cached);
  }
  return [...new Set([...ids].flatMap((id) => [...(cached.index.get(id) || [])]))];
}

export function rememberEndTarget(feature, point, atStart = false) {
  if (!feature.extensions?.smartRoad?.enabled) return;
  const key = atStart ? 'start' : 'end';
  bindingRevision++;
  const targets = (feature.extensions.smartEndTargets ??= {});
  delete targets[key];
  if (point?.targetPath?.length >= 2)
    targets[key] = {
      nodeId: feature.nodes[atStart ? 0 : feature.nodes.length - 1],
      path: structuredClone(point.targetPath),
      ...(point.targetId ? { targetId: point.targetId } : {}),
    };
}

const onPath = (point, path) =>
  !!point &&
  path?.slice(1).some((b, i) => {
    const a = path[i],
      dx = b.x - a.x,
      dy = b.y - a.y,
      length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
    return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) < 1e-5;
  });
function targetPath(project, target) {
  const feature = target?.targetId && project?.features.find((f) => f.id === target.targetId);
  return feature?.geometry === 'line' ? feature.nodes.map((id) => project.nodes[id]).filter(Boolean) : target?.path;
}
// Attachment is a geometric relation, not a permanent flag on a node ID.
// Rendering probes this same predicate without mutating the real project.
export function activeEndTarget(parent, key, source, project = null) {
  const index = key === 'start' ? 0 : parent.nodes.length - 1;
  const target = Object.values(parent.extensions?.smartEndTargets || {}).find(
    (target) => target.nodeId === parent.nodes[index],
  );
  const point = source?.[key === 'start' ? 0 : source.length - 1],
    path = targetPath(project, target);
  return target?.nodeId === parent.nodes[index] && onPath(point, path) ? { ...target, path } : null;
}
export function releaseSmartEndTargets(project, parent) {
  if (!parent.extensions?.smartEndTargets) return false;
  const source = parent.nodes.map((id) => project.nodes[id]);
  const previous = parent.extensions.smartEndTargets,
    next = {};
  for (const key of ['start', 'end']) {
    const target = activeEndTarget(parent, key, source, project);
    if (target) next[key] = Object.values(previous).find((record) => record.nodeId === target.nodeId);
  }
  const released = Object.keys(next).length < Object.keys(previous).length;
  parent.extensions.smartEndTargets = next;
  return released;
}

export function inheritSmartEndTargets(parent, records) {
  bindingRevision++;
  const next = {};
  for (const key of ['start', 'end']) {
    const id = parent.nodes[key === 'start' ? 0 : parent.nodes.length - 1],
      target = records.find((record) => record.nodeId === id);
    if (target) next[key] = structuredClone(target);
  }
  parent.extensions ??= {};
  parent.extensions.smartEndTargets = next;
}

export function alignGeneratedEnds(parent, points, from = 0, to = 1, source = null, project = null) {
  if (points.length < 2) return points;
  const result = points.map((q) => ({ ...q }));
  for (const [key, index, adjacent, touches] of [
    ['start', 0, 1, from < 1e-8],
    ['end', result.length - 1, result.length - 2, to > 1 - 1e-8],
  ]) {
    const target = source ? activeEndTarget(parent, key, source, project) : parent.extensions?.smartEndTargets?.[key];
    if (!touches || target?.nodeId !== parent.nodes[key === 'start' ? 0 : parent.nodes.length - 1]) continue;
    const q = endpointIntersection(result[adjacent], result[index], target.path);
    if (q) Object.assign(result[index], q);
  }
  return result;
}

export function alignSavedMemberEnds(project, parent, atStart, oldNodeIds) {
  const key = atStart ? 'start' : 'end',
    target = activeEndTarget(
      parent,
      key,
      parent.nodes.map((id) => project.nodes[id]),
      project,
    );
  if (!target) return;
  for (const child of project.features) {
    const part = child.extensions?.smartPart;
    if (part?.parent !== parent.id || child.geometry !== 'line' || child.nodes.length < 2) continue;
    const start = atStart !== !!part.sourceReversed,
      idx = start ? 0 : child.nodes.length - 1;
    const id = child.nodes[idx];
    if (oldNodeIds?.has(id)) continue; // Continuation never moves an existing node.
    const q = endpointIntersection(project.nodes[child.nodes[start ? 1 : idx - 1]], project.nodes[id], target.path);
    if (!q) continue;
    Object.assign(project.nodes[id], q);
    const baseline = part.baseline?.find((entry) => entry.nodeId === id);
    if (baseline) Object.assign(baseline, q);
  }
}
