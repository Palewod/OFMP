import { clip, polygon, points, contains, area } from './geometry.js';
import { roadsNear, hasExistingBuildings, buildingFreeChoices } from './parcels.js';

// Empty ranges retain their ordinary shape. Narrow-part removal is reserved
// for filling the remaining space around existing buildings.
export function buildingTarget(index, rings, point = null, all = false) {
  index.targetRegions ??= new Map();
  let prepared = index.targetRegions.get(rings);
  if (!prepared) {
    let geometry = [polygon(rings)];
    const occupied = hasExistingBuildings(index, geometry);
    if (index.wet.length) geometry = clip.difference(geometry, index.wet);
    if (index.groups.length) geometry = clip.difference(geometry, index.groups);
    if (index.existing.length) geometry = clip.difference(geometry,...index.existing);
    prepared = {
      occupied,
      geometry,
    };
    index.targetRegions.set(rings, prepared);
    while (index.targetRegions.size > 32) index.targetRegions.delete(index.targetRegions.keys().next().value);
  }
  const candidates = points(prepared.geometry);
  const ordered = candidates.sort((a, b) => area([polygon(b)]) - area([polygon(a)])),
    logical = all ? ordered : [point ? ordered.find((poly) => contains(poly, point)) : ordered[0]].filter(Boolean),
    choices = buildingFreeChoices(index, logical.map(polygon), prepared.occupied),
    output = (
      all ? choices : point ? choices.filter((g) => points(g).some((p) => contains(p, point))) : choices.slice(0, 1)
    ).flat(),
    parts = points(output).filter((r) => area([polygon(r)]) >= 9),
    selected = parts.flat();
  return parts.length
    ? {
        rings: selected,
        geometry: parts.map(polygon),
        parts,
        area: area(output),
        roads: roadsNear(index, selected),
      }
    : null;
}
