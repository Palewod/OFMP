import { BoundsIndex } from './bounds-index.js';
import { bounds } from '../geometry/line-math.js';
import {
  footprintRegions,
  regionContains,
  regionsOverlap,
  regionPath,
  regionPoint,
  roadFootprint,
} from '../geometry/road-overlap-regions.js';

const sourceId = (feature) => feature._sourceFeatureId || feature.id;
const pairKey = (a, b) => [a, b].sort().join('\u0000');
const footprintBounds = (geometry) => {
  const points = geometry.flat(2).map(([x, y]) => ({ x, y }));
  return points.length ? bounds(points) : null;
};

// Bridge/tunnel edge visibility is derived from exact connected overlap
// regions. No whole-road ordering, heuristic crossing window, or proximity
// grouping participates in this renderer.
export function structuredRoadOcclusion(
  project,
  roads,
  {
    width,
    scale = 1,
    bounds: canvas,
    escape = (value) => value,
    idPrefix = 'structured-edge-',
    maskLowerCasing = true,
    maskFlatCasing = true,
  },
) {
  const entries = roads
    .map((feature) => {
      const footprint = roadFootprint(project, feature, width(feature));
      return { feature, footprint, box: footprintBounds(footprint) };
    })
    .filter((entry) => entry.box);
  const index = new BoundsIndex(),
    hidden = new Map(),
    components = [],
    overlays = [];
  for (const entry of entries) index.insert(entry, entry.box);

  const relations = new Map(),
    relatedIds = new Set();
  for (const relation of project.extensions?.lineOverlaps || []) {
    if (!relation.crossing) continue;
    const key = pairKey(relation.above, relation.below);
    if (!relations.has(key)) relations.set(key, []);
    relations.get(key).push(relation);
    relatedIds.add(relation.above);
    relatedIds.add(relation.below);
  }
  const hide = (feature, region) => {
    if (!hidden.has(feature.id)) hidden.set(feature.id, []);
    hidden.get(feature.id).push(region);
  };
  const visited = new Set();
  for (const first of entries) {
    for (const second of index.query(first.box)) {
      if (first === second || sourceId(first.feature) === sourceId(second.feature)) continue;
      const key = pairKey(first.feature.id, second.feature.id);
      if (visited.has(key)) continue;
      visited.add(key);
      // Same-level bridge/tunnel roads need no polygon mask in their normal
      // state: painting every casing and then every fill is the exact edge
      // fusion rule. Geometry is needed only for a local user decision (or a
      // transitive decision among the same participating roads).
      if (
        !relatedIds.has(sourceId(first.feature)) &&
        !relatedIds.has(first.feature.id) &&
        !relatedIds.has(sourceId(second.feature)) &&
        !relatedIds.has(second.feature.id)
      )
        continue;
      for (const region of footprintRegions(first.footprint, second.footprint)) {
        const point = regionPoint(region),
          candidates = [
            ...(relations.get(pairKey(sourceId(first.feature), sourceId(second.feature))) || []),
            ...(relations.get(pairKey(first.feature.id, second.feature.id)) || []),
          ],
          relation = candidates.find((candidate) => regionContains(region, candidate.crossing));
        components.push({
          first: first.feature,
          second: second.feature,
          region,
          point,
          relation,
          box: footprintBounds([region]),
        });
      }
    }
  }

  // Resolve A>B>C only where all involved overlap regions cover the same
  // physical point. This preserves the upper edge in a triple overlap without
  // leaking the order to another crossing of the same paths.
  const componentIndex = new BoundsIndex();
  for (const component of components) componentIndex.insert(component, component.box);
  for (const component of components) {
    const graph = new Map();
    for (const other of componentIndex.query(component.box)) {
      const relation = other.relation;
      if (!relation || relation.flat) continue;
      // Relations participate in transitive ordering only where their exact
      // connected overlap areas share positive area. Centroid proximity is
      // insufficient: two nearby crossings can have centroids within one
      // road width while remaining separate intersections.
      if (!regionsOverlap(component.region, other.region)) continue;
      if (!graph.has(relation.above)) graph.set(relation.above, new Set());
      graph.get(relation.above).add(relation.below);
    }
    const reaches = (above, below) => {
      const open = [...(graph.get(above) || [])],
        seen = new Set();
      while (open.length) {
        const id = open.pop();
        if (id === below) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        open.push(...(graph.get(id) || []));
      }
      return false;
    };
    const firstId = sourceId(component.first),
      secondId = sourceId(component.second);
    let relation = component.relation;
    if (!relation && reaches(firstId, secondId)) relation = { above: firstId, below: secondId, inferred: true };
    if (!relation && reaches(secondId, firstId)) relation = { above: secondId, below: firstId, inferred: true };
    component.effectiveRelation = relation;
    if (relation && !relation.flat) {
      const lower =
        relation.below === firstId || relation.below === component.first.id ? component.first : component.second;
      const upper = lower === component.first ? component.second : component.first;
      if (maskLowerCasing) hide(lower, component.region);
      overlays.push({ feature: upper, region: component.region });
    } else if (relation?.flat && maskFlatCasing) {
      hide(component.first, component.region);
      hide(component.second, component.region);
    }
  }

  const ids = new Map(),
    definitions = [];
  for (const [featureId, regions] of hidden) {
    const id = idPrefix + ids.size;
    ids.set(featureId, id);
    definitions.push(
      `<mask id="${escape(id)}" maskUnits="userSpaceOnUse" x="${canvas.x}" y="${canvas.y}" width="${canvas.w}" height="${canvas.h}" style="mask-type:luminance"><rect x="${canvas.x}" y="${canvas.y}" width="${canvas.w}" height="${canvas.h}" fill="white"/>${regions.map((region) => `<path d="${regionPath(region)}" fill="black" stroke="black" stroke-width="${1.5 / scale}" fill-rule="evenodd"/>`).join('')}</mask>`,
    );
  }
  for (const [index, overlay] of overlays.entries()) {
    overlay.clipId = `${idPrefix}clip-${index}`;
    definitions.push(
      `<clipPath id="${escape(overlay.clipId)}" clipPathUnits="userSpaceOnUse"><path d="${regionPath(overlay.region)}" fill="black" stroke="black" stroke-width="${4 / scale}" stroke-linejoin="round" fill-rule="evenodd"/></clipPath>`,
    );
  }
  return {
    components,
    hidden,
    overlays,
    definitions: definitions.length ? `<defs>${definitions.join('')}</defs>` : '',
    wrap(feature, markup) {
      const id = ids.get(feature.id);
      return id ? `<g mask="url(#${escape(id)})">${markup}</g>` : markup;
    },
  };
}
