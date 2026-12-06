import { spatialIndex } from './spatial-index.js';

export function nearestPath(project, point, revision, eligible = () => true) {
  return spatialIndex(project, project.features, revision).nearest(point, eligible);
}
