import { deriveSmartProject } from './derived-project.js';
import { clearUnusedNodes } from '../../editor/geometry/rings.js';

export function materializeRoad(project, feature, addFeature) {
  const scene = deriveSmartProject(project);
  const junctions = (scene.smartJunctions || []).filter((j) => j.owners.some((f) => f.id === feature.id));
  const junctionIds = new Set(junctions.map((j) => j.id));
  const children = scene.features.filter((f) => {
    const part = f.extensions?.smartPart;
    return part && (part.parent === feature.id || junctionIds.has(part.junction));
  });
  const mapping = new Map(),
    result = [];
  for (const child of children) {
    const part = child.extensions.smartPart;
    const extensions = { ...child.extensions };
    delete extensions.smartPart;
    delete extensions.smartRoad;
    delete extensions.smartRoadSections;
    if (part.role.startsWith('junction-')) extensions.roadSurface = part.role;
    const regions = scene.smartClipRegions?.get(child.id) || scene.smartClipRegions?.get(part.parent);
    if (!part.junction && regions) extensions.roadCuts = structuredClone(regions);
    const { id, nodes, holes, ...properties } = child;
    const copied = addFeature(
      project,
      child.category,
      nodes.map((node) => scene.nodes[node]),
      { ...properties, extensions, holes: [], spans: [] },
    );
    const nodeMap = new Map(nodes.map((id, index) => [id, copied.nodes[index]]));
    copied.spans = (child.spans || []).map((span) => ({
      ...span,
      id: crypto.randomUUID(),
      from: nodeMap.get(span.from),
      to: nodeMap.get(span.to),
    }));
    mapping.set(id, copied.id);
    result.push(copied);
  }
  // A junction is shared by its parents. Freeze its footprint on the surviving
  // parent as well, so materializing just one road preserves the visible map.
  for (const junction of junctions)
    for (const owner of junction.owners) {
      if (owner.id === feature.id) continue;
      const regions = scene.smartClipRegions?.get(owner.id);
      if (regions) owner.extensions.roadCuts = structuredClone(regions);
    }
  const sourceByDerived = new Map(scene.features.map((f) => [f.id, f.extensions?.smartPart?.parent || f.id]));
  const live = new Set(project.features.map((f) => f.id));
  live.delete(feature.id);
  const resolve = (id) => mapping.get(id) || sourceByDerived.get(id) || id;
  const relationships = new Map();
  for (const r of scene.extensions.lineOverlaps || []) {
    const above = resolve(r.above),
      below = resolve(r.below);
    if (above === below || !live.has(above) || !live.has(below)) continue;
    relationships.set(above + '|' + below, { ...r, above, below });
  }
  project.extensions.lineOverlaps = [...relationships.values()];
  if (project.extensions.smartJunctions) for (const id of junctionIds) delete project.extensions.smartJunctions[id];
  project.features = project.features.filter((f) => f.id !== feature.id);
  clearUnusedNodes(project);
  return result;
}
