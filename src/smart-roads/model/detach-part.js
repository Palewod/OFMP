import { captureBandBaseline, bindSourceNodeIds } from './manual-sections.js';
import { addFeature } from '../../editor/model/model.js';
import { smartMemberPart } from './smart-member.js';

// Local overlap rendering cuts a displayed line into short paint fragments so
// that one crossing can have its own fill order.  Those fragments are only a
// renderer implementation detail: selecting one must never promote that
// short fragment to a saved path while suppressing the full source band.
//
// `beforeLocalCrossings` holds the exact whole physical path that was present
// immediately before that display-only pass.  Resolve the fragment back to
// that path by ID, rather than attempting to stitch points after the fact;
// stitching would be unsafe around a roundabout approach where neighbouring
// paths may intentionally belong to different directions.
export function canonicalRuntimePart(scene, child) {
  if (!child?.id || !child.id.includes(':crossing:')) return child;
  const originalId = child.id.slice(0, child.id.indexOf(':crossing:'));
  return scene?.beforeLocalCrossings?.features?.find((feature) => feature.id === originalId) || child;
}

export function detachRoadPart(project, scene, child, context = null) {
  const sourceChild = canonicalRuntimePart(scene, child);
  const part = sourceChild?.extensions?.smartPart;
  const parent = part && (context?.lookup?.(part.parent) || project.features.find((f) => f.id === part.parent));
  if (!parent || !part.band || sourceChild.id === parent.id) return null;
  // Clicking an already materialised member must select that saved path, not
  // materialise it again. This was the main source of coincident duplicate
  // carriageways after several select/edit cycles.
  const saved = context?.lookup?.(sourceChild.id) || project.features.find((feature) => feature.id === sourceChild.id);
  if (part.materialized && saved) return saved;
  const existing = (context?.children || project.features).find((feature) => {
    const candidate = smartMemberPart(feature);
    return (
      candidate?.materialized &&
      candidate.parent === part.parent &&
      candidate.band === part.band &&
      Math.abs((candidate.sourceFrom ?? 0) - (part.sourceFrom ?? 0)) < 1e-8 &&
      Math.abs((candidate.sourceTo ?? 1) - (part.sourceTo ?? 1)) < 1e-8
    );
  });
  if (existing) return existing;
  // Materialise the rendered carriageway as a real path, but retain its
  // smart-road membership. From this point on the regular path editor owns
  // its nodes, style and structure; the runtime merely reads this member and
  // leaves its original source interval empty. Ctrl+X/Ctrl+V is the explicit
  // operation that removes this membership.
  const extensions = {
    smartPart: {
      ...part,
      parent: parent.id,
      category: sourceChild.category,
      materialized: true,
      baseline: captureBandBaseline(scene, sourceChild),
      inherits: {
        category: true,
        width: true,
        color: true,
        structure: true,
        level: true,
        direction: true,
      },
    },
  };
  const copy = addFeature(
    project,
    sourceChild.category,
    sourceChild.nodes.map((id) => scene.nodes[id]),
    {
      geometry: sourceChild.geometry,
      style: structuredClone(sourceChild.style),
      properties: structuredClone(sourceChild.properties),
      name: sourceChild.name,
      structure: sourceChild.structure,
      level: sourceChild.level,
      extensions,
      spans: [],
    },
  );
  if (copy.extensions.smartPart.baseline)
    copy.extensions.smartPart.baseline.forEach((q, i) => {
      q.nodeId = copy.nodes[i];
    });
  bindSourceNodeIds(project, parent, copy.extensions.smartPart, copy.extensions.smartPart.baseline);
  const mapping = new Map(sourceChild.nodes.map((id, i) => [id, copy.nodes[i]]));
  copy.spans = (sourceChild.spans || []).map((span) => ({
    ...span,
    id: crypto.randomUUID(),
    from: mapping.get(span.from),
    to: mapping.get(span.to),
  }));
  return copy;
}

// Junction geometry is produced from the same path model as a carriageway.
// Once the mapper selects a generated ring, entry, or channelized turn for
// direct editing, materialise only that item as a normal path while retaining
// its junction membership. The generator suppresses only this one item;
// unrelated junction paths remain independent.
export function detachJunctionPath(project, scene, child) {
  const sourceChild = canonicalRuntimePart(scene, child);
  const part = sourceChild?.extensions?.smartPart;
  if (!part?.junction || !part.item || !sourceChild?.nodes?.length) return null;
  const saved = project.features.find((feature) => feature.id === sourceChild.id);
  if (part.materialized && saved) return saved;
  const existing = project.features.find((feature) => {
    const candidate = smartMemberPart(feature);
    return candidate?.materialized && candidate.junction === part.junction && candidate.item === part.item;
  });
  if (existing) return existing;
  const parent = project.features.find((feature) => feature.id === part.parent);
  if (!parent) return null;
  const records = { ...(project.extensions?.smartJunctions || {}) };
  const options = { ...(records[part.junction] || {}) };
  const removed = new Set(options.removedConnectors || []);
  removed.add(part.item);
  records[part.junction] = { ...options, removedConnectors: [...removed] };

  const extensions = {
    smartPart: {
      ...part,
      parent: parent.id,
      category: sourceChild.category,
      materialized: true,
      baseline: captureBandBaseline(scene, sourceChild),
      inherits: {
        category: true,
        width: true,
        color: true,
        structure: true,
        level: true,
        direction: true,
      },
    },
  };
  const copy = addFeature(
    project,
    sourceChild.category,
    sourceChild.nodes.map((id) => scene.nodes[id]).filter(Boolean),
    {
      geometry: sourceChild.geometry,
      style: structuredClone(sourceChild.style),
      properties: structuredClone(sourceChild.properties),
      name: sourceChild.name,
      structure: sourceChild.structure,
      level: sourceChild.level,
      tags: structuredClone(sourceChild.tags),
      extensions,
      spans: [],
    },
  );
  const mapping = new Map(sourceChild.nodes.map((id, index) => [id, copy.nodes[index]]));
  copy.spans = (sourceChild.spans || [])
    .map((span) => ({ ...span, id: crypto.randomUUID(), from: mapping.get(span.from), to: mapping.get(span.to) }))
    .filter((span) => span.from && span.to && span.from !== span.to);
  project.extensions.smartJunctions = records;
  return copy;
}

export function markDetachedPartOverride(feature, ...fields) {
  const source = smartMemberPart(feature);
  if (!source) return false;
  source.inherits ??= {};
  for (const field of fields) source.inherits[field] = false;
  return true;
}

export function restoreDetachedPartInheritance(feature, ...fields) {
  const source = smartMemberPart(feature);
  if (!source) return false;
  source.inherits ??= {};
  for (const field of fields) source.inherits[field] = true;
  return true;
}
