import { junctionPoints } from '../geometry/junction-points.js';
import { nearestOnPoints } from '../geometry/line-math.js';
import { roadOverlapRegions, regionPoint } from '../geometry/road-overlap-regions.js';
import { isRoad } from './catalog.js';

export function crossingLocations(project, a, b) {
  const roads = [a, b].sort((a, b) => a.id.localeCompare(b.id));
  const paths = roads.map((road) => road.nodes.map((id) => project.nodes[id]));
  // Roads meet wherever their filled surfaces have one connected overlap
  // component. Proximity never joins components: the two crossings of a
  // narrow U-shaped road therefore remain two independent intersections even
  // when their bounding boxes and estimated paint windows are very close.
  const points = roads.every((road) => isRoad(road.category))
    ? roadOverlapRegions(project, roads[0], roads[1]).map(regionPoint)
    : junctionPoints(project, roads);
  return points
    .map((q) => {
      const first = nearestOnPoints(paths[0], q);
      const second = nearestOnPoints(paths[1], q);
      // Store the actual segment node IDs rather than only the ordinal of a
      // crossing. Moving the path can change the left-to-right order of two
      // crossings, but it does not move a decision to another pair of path
      // segments. `order` remains as a compatibility fallback for old files.
      const segmentKey = (road, index) => `${road.nodes[index]}:${road.nodes[index + 1]}`;
      return {
        x: q.x,
        y: q.y,
        station: first.distance,
        key: `${segmentKey(roads[0], first.index)}|${segmentKey(roads[1], second.index)}`,
      };
    })
    .sort((a, b) => a.station - b.station)
    .map((q, order) => ({ ...q, order }));
}
export function nearestCrossing(project, a, b, pointer) {
  const points = crossingLocations(project, a, b);
  if (!points.length) return null;
  if (!pointer) return points[0];
  return points.reduce((best, q) =>
    Math.hypot(q.x - pointer.x, q.y - pointer.y) < Math.hypot(best.x - pointer.x, best.y - pointer.y) ? q : best,
  );
}
