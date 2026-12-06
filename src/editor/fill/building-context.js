import { boundaryProject } from './parcels.js';
import { polygon, clip, area, close } from './geometry.js';
import {snapshotFeaturesNear} from './snapshot-index.js';
// Point/line placement only needs its neighbourhood. No global face graph is
// built for these tools, and new houses cannot invalidate road topology.
export function buildingContext(snapshot, options, point, line = null, requestedArea = null) {
  const pts = line || [point],
    buildingArea = options.buildingMode === 'single' ? requestedArea : options.houseArea,
    padding = Math.max(80, Math.sqrt(buildingArea || 100) * 3),
    minX = Math.max(0, Math.min(...pts.map((p) => p.x)) - padding),
    maxX = Math.min(snapshot.extent.width, Math.max(...pts.map((p) => p.x)) + padding),
    minY = Math.max(0, Math.min(...pts.map((p) => p.y)) - padding),
    maxY = Math.min(snapshot.extent.height, Math.max(...pts.map((p) => p.y)) + padding),
    window = polygon([
      [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ],
    ]);
  const features = snapshotFeaturesNear(snapshot,{minX,minY,maxX,maxY}),
    network = boundaryProject({ ...snapshot, features }, options, 'building'),
    islands = features.filter((f) => f.role === 'island').map((f) => polygon(f.rings)),
    water = features
      .filter((f) => f.role === 'water')
      .flatMap((f) => {
        const shape = polygon(f.rings),
          cuts = islands.filter((p) => area([p]) < area([shape]));
        return cuts.length ? clip.difference(shape, ...cuts) : [shape];
      }),
    excludedLand = options.excludeLand ? features.filter(f=>f.role==='land').map(f=>polygon(f.rings)) : [],
    dry = water.length ? clip.difference([window], water) : [window],
    available = excludedLand.length ? clip.difference(dry,...excludedLand) : dry,
    obstacles = features.filter((f) => f.role === 'building').map((f) => polygon(f.rings));
  return { available, roads: network.roads, obstacles, windowBounds: { minX, minY, maxX, maxY } };
}
