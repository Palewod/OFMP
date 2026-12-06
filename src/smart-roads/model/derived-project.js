// Public smart-road scene boundary.
//
// Persisted project data contains only ordinary paths, smart-road profiles,
// local section records, and explicit locally edited path ranges. The runtime
// module derives every displayed carriageway and junction from that data. No
// caller may use the retired generator for an active project.
import { deriveRuntimeRoadScene, setRuntimeJunctionPreview, setRuntimeRoadPreview } from '../runtime/scene.js';

export function deriveSmartProject(project, revision) {
  return deriveRuntimeRoadScene(project, revision);
}

export function setSmartPreview(project, extensions) {
  setRuntimeJunctionPreview(project, extensions);
}

export function setRoadPreview(project, id, profile) {
  setRuntimeRoadPreview(project, id, profile);
}

// Converting an entire intelligent road to ordinary objects intentionally
// uses the current runtime scene, so the visible paths the user sees become
// the saved paths without re-enabling any retired automatic template.
export { materializeRoad } from './materialize.js';
