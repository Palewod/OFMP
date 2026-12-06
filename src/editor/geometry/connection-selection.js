import { deriveSmartProject } from '../../smart-roads/model/derived-project.js';
import { detachRoadPart } from '../../smart-roads/model/detach-part.js';

// Expand a design source into its actual displayed paths. Previewing a
// connection must not materialise members or alter the source geometry.
export function connectionSelection(project, ids, scene = deriveSmartProject(project)) {
  const chosen = new Set(ids), roots = new Set(project.features
    .filter(f => chosen.has(f.id) && f.extensions?.smartRoad?.enabled).map(f => f.id));
  const features = scene.features.filter(f => f.geometry === 'line' &&
    !f.extensions?.smartRoad?.enabled && (chosen.has(f.id) || roots.has(f.extensions?.smartPart?.parent)));
  return { scene, features };
}

// Apply to real paths in the same undo transaction as the connection. Reuse
// ordinary member materialisation, including its source correspondence and
// bridge/tunnel span mapping; no separate smart-road joining implementation.
export function materializeConnectionSelection(project, selection) {
  const saved = new Map(project.features.map(f => [f.id, f]));
  return selection.features.map(f => saved.get(f.id) ||
    detachRoadPart(project, selection.scene, f)).filter(Boolean);
}
