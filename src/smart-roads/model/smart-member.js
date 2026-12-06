// A physical path created by a smart road remains a member of that road even
// after it is edited as a normal path.  `materialized` is deliberately stored
// on the path itself: it is not a renderer-only marker and must survive save,
// undo and ordinary node editing.  Older runtime-v3 files used
// `detachedFrom`; keep reading those records, but create no new ones.
import { removeFeature } from '../../editor/model/model.js';
import { bindSourceNodeIds } from './manual-sections.js';
import { nearestOnPoints } from '../../editor/geometry/line-math.js';
import {deriveSmartProject} from './derived-project.js';
import {detachRoadPart} from './detach-part.js';
export function persistentSmartPart(feature) {
  const part = feature?.extensions?.smartPart;
  return part?.runtime === 3 && part.materialized === true && typeof part.parent === 'string' ? part : null;
}

// One physical path may continue across several independently editable smart
// roads. Each binding owns an interval, not the entire joined path.
export function smartMemberParts(feature) {
  const first = smartMemberPart(feature);
  return [first, ...(feature?.extensions?.additionalSmartParts || [])].filter(Boolean);
}

function memberNodeRange(feature, part) {
  const positions = new Map();
  feature.nodes.forEach((id, i) => {
    if (!positions.has(id)) positions.set(id, []);
    positions.get(id).push(i);
  });
  let first = -1,
    last = -1;
  // Match occurrences in path order. indexOf alone assigns a closing node to
  // its first occurrence and can make a binding claim another source's half.
  for (const entry of part.baseline || []) {
    const at = positions.get(entry.nodeId)?.find((i) => i > last);
    if (at === undefined) continue;
    if (first < 0) first = at;
    last = at;
  }
  // Once the last matched occurrence is known, tighten the start backwards.
  // A following member may begin at a node also used at the start of an
  // earlier loop; that earlier occurrence does not belong to this member.
  let before = last + 1;
  for (const entry of [...(part.baseline || [])].reverse()) {
    const at = positions.get(entry.nodeId)?.findLast((i) => i < before);
    if(at===undefined)continue;
    first=at;before=at;
  }
  return first >= 0 ? [first, last] : [0, feature.nodes.length - 1];
}
export {memberNodeRange as smartMemberNodeRange};
export function smartMemberViews(feature) {
  const parts = smartMemberParts(feature);
  if (parts.length < 2) return [feature];
  return parts.map((part) => {
    const range = () => memberNodeRange(feature, part);
    const replace = (nodes) => {
      const [a, b] = range();
      feature.nodes.splice(a, b - a + 1, ...nodes);
    };
    return new Proxy(feature, {
      get(target, key) {
        if (key === '_smartMemberOwner') return feature;
        if (key === 'extensions') return { ...target.extensions, smartPart: part, additionalSmartParts: undefined };
        if (key !== 'nodes') return target[key];
        const [a, b] = range(),
          nodes = target.nodes.slice(a, b + 1);
        return new Proxy(nodes, {
          get(array, method) {
            if (!['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'sort'].includes(method))
              return Reflect.get(array, method);
            return (...args) => {
              const value = Array.prototype[method].apply(array, args);
              replace(array);
              return value;
            };
          },
        });
      },
      set(target, key, value) {
        if (key === 'nodes') replace(value);
        else target[key] = value;
        return true;
      },
    });
  });
}

// Called after the ordinary path merger has oriented and remapped both paths.
// Adjacent intervals of one source coalesce; unrelated sources stay separate.
export function joinSmartMemberBindings(feature, bindings) {
  const result = [];
  for (const part of bindings) {
    const previous = result.find(
      (p) =>
        p.parent === part.parent &&
        p.band === part.band &&
        p.role === part.role &&
        !!p.sourceReversed === !!part.sourceReversed &&
        Math.max(p.sourceFrom ?? 0, part.sourceFrom ?? 0) <= Math.min(p.sourceTo ?? 1, part.sourceTo ?? 1) + 1e-7,
    );
    if (!previous) {
      result.push(part);
      continue;
    }
    const from = Math.min(previous.sourceFrom ?? 0, part.sourceFrom ?? 0),
      to = Math.max(previous.sourceTo ?? 1, part.sourceTo ?? 1);
    const seen = new Map();
    previous.baseline = [previous, part]
      .flatMap((p) =>
        (p.baseline || []).map((entry) => {
          const global =
            (p.sourceFrom ?? 0) +
            (p.sourceReversed ? 1 - entry.fraction : entry.fraction) * ((p.sourceTo ?? 1) - (p.sourceFrom ?? 0));
          const forward = (global - from) / Math.max(1e-9, to - from);
          return { ...entry, fraction: p.sourceReversed ? 1 - forward : forward };
        }),
      )
      .filter((e) => {
        const fractions=seen.get(e.nodeId)||[];
        if(fractions.some(value=>Math.abs(value-e.fraction)<1e-7))return false;
        fractions.push(e.fraction);seen.set(e.nodeId,fractions);return true;
      })
      .sort((a, b) => a.fraction - b.fraction);
    previous.sourceFrom = from;
    previous.sourceTo = to;
  }
  if (!result.length) {
    if (feature.extensions) {
      delete feature.extensions.smartPart;
      delete feature.extensions.additionalSmartParts;
    }
    return;
  }
  feature.extensions ??= {};
  feature.extensions.smartPart = result[0];
  if (result.length > 1) feature.extensions.additionalSmartParts = result.slice(1);
  else delete feature.extensions.additionalSmartParts;
}

// Splitting a saved member partitions its existing source coverage. Both
// pieces remain members; neither owns a cloned full-length baseline. Use the
// inherited station at the cut (not the edited path's relative arc length).
export function splitSmartMember(project, original, left, right, nodeId) {
  const parts = smartMemberParts(original);
  if (parts.length < 2) return splitSingleSmartMember(project, original, left, right, nodeId);
  const cutIndex = original.nodes.indexOf(nodeId),
    loParts = [],
    hiParts = [];
  for (const part of parts) {
    const [first, last] = memberNodeRange(original, part);
    if (cutIndex <= first) {
      hiParts.push(structuredClone(part));
      continue;
    }
    if (cutIndex >= last) {
      loParts.push(structuredClone(part));
      continue;
    }
    const source = { ...original, extensions: { smartPart: part } },
      a = { ...left, extensions: { smartPart: structuredClone(part) } },
      b = { ...right, extensions: { smartPart: structuredClone(part) } };
    splitSingleSmartMember(project, source, a, b, nodeId);
    loParts.push(a.extensions.smartPart);
    hiParts.push(b.extensions.smartPart);
  }
  joinSmartMemberBindings(left, loParts);
  joinSmartMemberBindings(right, hiParts);
}
function splitSingleSmartMember(project, original, left, right, nodeId) {
  const part = persistentSmartPart(original);
  if (!part?.baseline?.length) return;
  const baseline = part.baseline;
  const entry = baseline.find((item) => item.nodeId === nodeId);
  const projected = entry ? null : nearestOnPoints(baseline, project.nodes[nodeId]);
  const local =
    entry?.fraction ??
    (projected &&
      baseline[projected.index].fraction +
        (baseline[projected.index + 1].fraction - baseline[projected.index].fraction) * projected.t);
  if (!Number.isFinite(local)) return;
  const from = Number(part.sourceFrom ?? 0),
    to = Number(part.sourceTo ?? 1);
  const cut = from + (part.sourceReversed ? 1 - local : local) * (to - from);
  for (const [feature, lo, hi] of [
    [left, 0, local],
    [right, local, 1],
  ]) {
    const saved = feature.extensions.smartPart;
    saved.sourceFrom = part.sourceReversed ? (feature === left ? cut : from) : feature === left ? from : cut;
    saved.sourceTo = part.sourceReversed ? (feature === left ? to : cut) : feature === left ? cut : to;
    saved.baseline = baseline
      .filter((item) => item.fraction >= lo - 1e-8 && item.fraction <= hi + 1e-8)
      .map((item) => ({ ...item, fraction: (item.fraction - lo) / Math.max(1e-9, hi - lo) }));
    if (!saved.baseline.some((item) => item.nodeId === nodeId)) {
      // Record the inherited position, not the hand-edited coordinate. A cut
      // is topology only and cannot erase the local geometry override.
      const point = projected || project.nodes[nodeId];
      saved.baseline.push({ x: point.x, y: point.y, nodeId, fraction: feature === left ? 1 : 0 });
      saved.baseline.sort((a, b) => a.fraction - b.fraction);
    }
  }
}

export function legacyDetachedPart(feature) {
  const part = feature?.extensions?.detachedFrom;
  if (!part || (part.runtime !== 3 && part.version !== 3) || !part.road || !part.band) return null;
  return {
    parent: part.road,
    band: part.band,
    role: part.role,
    offset: part.offset || 0,
    sourceFrom: part.sourceFrom ?? 0,
    sourceTo: part.sourceTo ?? 1,
    sourceReversed: !!part.sourceReversed,
    splitDirection: part.splitDirection || 0,
    baseline: part.baseline,
    inherits: part.inherits,
    legacy: true,
  };
}

// This is the one relationship lookup used by editing, syncing and the
// runtime. It makes old saved paths readable without letting old detached
// semantics leak into new operations.
export function smartMemberPart(feature) {
  return persistentSmartPart(feature) || legacyDetachedPart(feature);
}

export function isPersistentSmartMember(feature) {
  return !!persistentSmartPart(feature);
}

// The derived scene contains visual copies of a smart road's physical paths.
// They are useful snap targets for other roads, but must never attract the
// source road (or the very carriageway being edited) back onto itself.
export function isOwnSmartSnapPath(candidate, source, excludeNode = null) {
  if (!candidate || !source) return false;
  const candidatePart = candidate.extensions?.smartPart;
  // The design centreline must not snap into one of its own generated
  // carriageways. A physical member, however, is edited as an ordinary path
  // and may snap to another node/remote segment on itself.
  if (source.extensions?.smartRoad?.enabled) return candidatePart?.parent === source.id;
  return false;
}

// Deleting or cutting a materialised member is a real path deletion. Record
// that one source interval on its parent so the runtime does not silently
// regenerate the path on the next click. Re-enabling that component is an
// explicit smart-road operation, not an accidental repaint side effect.
export function suppressSmartMember(project, feature) {
  return smartMemberParts(feature)
    .map((part) => suppressMemberBinding(project, part))
    .some(Boolean);
}
function suppressMemberBinding(project, part) {
  if (!part?.parent || !part.band) return false;
  const parent = project.features?.find((candidate) => candidate.id === part.parent);
  if (!parent) return false;
  parent.extensions ??= {};
  const record = {
    band: part.band,
    from: Number(part.sourceFrom ?? 0),
    to: Number(part.sourceTo ?? 1),
  };
  if (!Number.isFinite(record.from) || !Number.isFinite(record.to) || record.to <= record.from) return false;
  const records = (parent.extensions.smartRoadRemovedMembers ??= []);
  if (
    !records.some(
      (item) =>
        item.band === record.band && Math.abs(item.from - record.from) < 1e-8 && Math.abs(item.to - record.to) < 1e-8,
    )
  )
    records.push(record);
  return true;
}

// Removing one physical carriageway ends the smart-road relationship. The
// remaining paths are kept exactly as drawn, but become ordinary paths. This
// avoids leaving an invisible centreline that can regenerate the deleted path.
export function releaseSmartRoadForDeletedMember(project, feature) {
  if(feature?.extensions?.smartRoad?.enabled) {
    const family={...project,features:project.features.filter(f=>f===feature||smartMemberParts(f).some(part=>part.parent===feature.id))};
    const scene=deriveSmartProject(family),saved=new Set(project.features.map(f=>f.id));
    for(const child of scene.features)
      if(child.extensions?.smartPart?.parent===feature.id&&!saved.has(child.id))detachRoadPart(project,scene,child);
    return true;
  }
  return smartMemberParts(feature)
    .map((part) => releaseMemberBinding(project, part))
    .some(Boolean);
}

// Deleted centres in older files left their memberships behind. Release only
// links to absent/disabled sources; a missing baseline vertex can be a deliberate
// local edit and is not grounds to regenerate or discard a physical path.
export function repairOrphanSmartBindings(project) {
  const sources=new Set(project.features.filter(f=>f.geometry==='line'&&f.extensions?.smartRoad?.enabled).map(f=>f.id));
  const repaired=[];
  for(const f of project.features) {
    const parts=smartMemberParts(f),remaining=parts.filter(part=>sources.has(part.parent)&&part.parent!==f.id);
    if(remaining.length===parts.length)continue;
    const removed=parts.filter(part=>!remaining.includes(part));
    joinSmartMemberBindings(f,remaining);
    if(removed.some(part=>part.parent===f.extensions?.detachedFrom?.road))delete f.extensions.detachedFrom;
    repaired.push({feature:f.id,parents:removed.map(part=>part.parent)});
  }
  return repaired;
}
function releaseMemberBinding(project, part) {
  const parentId = part?.parent;
  if (!parentId) return false;
  const parent = project.features.find((item) => item.id === parentId);
  if (!parent) return false;
  if (part.role === 'side') {
    const side = part.band?.endsWith('Left') ? 'left' : 'right';
    const from = Number(part.sourceFrom ?? 0),
      to = Number(part.sourceTo ?? 1);
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
      parent.extensions.smartRoadSections ??= [];
      parent.extensions.smartRoadSections.push({ id: crypto.randomUUID(), side, enabled: false, from, to });
    }
    return true;
  }
  for (const sibling of project.features) {
    if (!smartMemberParts(sibling).some((p) => p.parent === parentId)) continue;
    joinSmartMemberBindings(
      sibling,
      smartMemberParts(sibling).filter((p) => p.parent !== parentId),
    );
    delete sibling.extensions.detachedFrom;
  }
  removeFeature(project, parentId);
  return true;
}

// A path edit never reflows sibling paths. Only endpoint nodes that still
// match the inherited baseline have a corresponding source node to remove.
export function removeCorrespondingSourceEndNodes(project, feature, removedIds, children = null, source = null) {
  const part = persistentSmartPart(feature);
  if (part?.role === 'side') return;
  if (!part?.baseline?.length) return;
  const parent = source || project.features.find((item) => item.id === part.parent);
  if (!parent?.extensions?.smartRoad?.enabled || parent.nodes.length < 3) return;
  // Old files have no source IDs. Bind every sibling while the complete
  // centreline is still present, before either direction deletes an end.
  for (const child of children || project.features) {
    const sibling = persistentSmartPart(child);
    if (sibling?.parent === parent.id && sibling.baseline)
      bindSourceNodeIds(project, parent, sibling, sibling.baseline);
  }
  const baseline = new Map(part.baseline.map((entry) => [entry.nodeId, entry]));
  const inherited = new Map();
  for (const entry of part.baseline)
    if (entry.sourceNodeId) {
      const relation = entry.sourceLinkId || entry.sourceNodeId;
      if (!inherited.has(relation)) inherited.set(relation, []);
      inherited.get(relation).push(entry.nodeId);
    }
  const removed = new Set(removedIds);
  const candidates = new Set();
  for (const fromStart of [true, false]) {
    const ordered = fromStart ? feature.nodes : [...feature.nodes].reverse();
    for (const id of ordered) {
      if (!removed.has(id)) break;
      const entry = baseline.get(id);
      if (!entry) break;
      const relation = entry.sourceLinkId || entry.sourceNodeId;
      if (
        entry.sourceNodeId &&
        parent.nodes.filter((id) => id === entry.sourceNodeId).length === 1 &&
        inherited.get(relation)?.every((other) => removed.has(other))
      )
        candidates.add(entry.sourceNodeId);
    }
  }
  const drop = new Set([...candidates].filter((id) => parent.nodes.includes(id)));
  if (parent.nodes.length - drop.size < 2) return;
  parent.nodes = parent.nodes.filter((id) => !drop.has(id));
  parent.spans = (parent.spans || []).filter((span) => !drop.has(span.from) && !drop.has(span.to));
  // Shared source nodes and SVG references are owned by other objects. Leave
  // their coordinates in the node pool; the normal compactor can reclaim them.
}
