import { matchSourceLayout } from '../../building/src/source-layout.mjs';
import { buildingEnvironment } from '../../building/src/individual-buildings.mjs';
import {
  placeTemplate,
  refreshTemplateCandidates,
  placeEdgeTemplate,
  extractEdgeTarget,
  createSeededRandom,
  roadSegmentsInsideRing,
} from '../../building/src/ofmp-generator.mjs';
import { polygonCentroid } from '../../building/src/geometry.mjs';
import { clip, polygon, points, area, contains, regularize } from './geometry.js';
import { roadsNear, excludePhysicalRoads } from './parcels.js';
function preparedTarget(index, geometry, base = null) {
  const parts = points(geometry),
    rings = parts.flat();
  return parts.length
    ? { ...base, parts, rings, geometry, area: area(geometry), roads: roadsNear(index, rings) }
    : null;
}
export function interiorPoint(target, point) {
  if (target.geometry.some((p) => contains(points([p])[0], point))) return point;
  const all = target.rings.flat(),
    box = {
      minX: Math.min(...all.map((p) => p.x)),
      maxX: Math.max(...all.map((p) => p.x)),
      minY: Math.min(...all.map((p) => p.y)),
      maxY: Math.max(...all.map((p) => p.y)),
    },
    candidates = [];
  for (const poly of points(target.geometry)) candidates.push(polygonCentroid(poly[0]));
  for (let x = 1; x < 12; x++)
    for (let y = 1; y < 12; y++)
      candidates.push({
        x: box.minX + ((box.maxX - box.minX) * x) / 12,
        y: box.minY + ((box.maxY - box.minY) * y) / 12,
      });
  return (
    candidates
      .filter((q) => points(target.geometry).some((p) => contains(p, q)))
      .sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0] || point
  );
}
function choicesFor(index, target, pack, excludedTemplates = [], variationSeed = '', extendSearch = false) {
  index.generationChoices ??= new Map();
  const rings = target.parts || [target.rings],
    geometryKey = JSON.stringify(rings),
    slot = Math.floor(createSeededRandom(String(variationSeed))() * 16),
    key = geometryKey + ':' + slot,
    excluded = new Set(excludedTemplates),
    exclusionKey = `${extendSearch}:${excludedTemplates.join(',')}`;
  let cached = index.generationChoices.get(key);
  if (cached?.pack !== pack) cached = null;
  const build = (outer, roads, i, excludedIndexes = []) =>
    placeTemplate(pack, outer, {
      roads,
      random: createSeededRandom(geometryKey + ':layout:' + slot + ':' + i),
      candidatesOnly: true,
      // Subdivision order already varies with the run seed. For a normal
      // block one successful recipe supplies several complete source layouts;
      // further recipes add matching time without being needed for this click.
      // Failed recipes still search the remaining plans before any fallback.
      compositionPlans: area([polygon([outer])]) < 15000 ? 1 : 3,
      excludeTemplateIndexes: excludedIndexes,
    });
  if (!cached) {
    cached = {
      pack,
      parts: rings.map((part, i) => {
        const roads = roadsNear(index, part).flatMap((r) => roadSegmentsInsideRing(r, part[0]));
        return { roads, choices: build(part[0], roads, i), supplement: null };
      }),
    };
    index.generationChoices.set(key, cached);
  }
  // Source-independent prepared variants survive rerolls. Filtering the same
  // bank is deterministic; exhausted banks discover fresh sources before reuse.
  const choices = cached.parts.map((part, i) => {
    if (!excluded.size) return { roads: part.roads, choices: part.choices };
    const fresh = {
      ...part.choices,
      legal: part.choices.legal.filter((p) => !excluded.has(p.index)),
      composites: part.choices.composites.filter((p) => p.sourceTemplateIndexes.every((id) => !excluded.has(id))),
    };
    if (fresh.composites.length || (fresh.legal.length && !part.choices.composites.length))
      return { roads: part.roads, choices: fresh };
    if (part.supplement?.key !== exclusionKey)
      part.supplement = {
        key: exclusionKey,
        choices: refreshTemplateCandidates(pack, rings[i][0], part.choices, {
          roads: part.roads,
          excludeTemplateIndexes: excludedTemplates,
          exhaustive: extendSearch,
          random: createSeededRandom(key + ':sources:' + exclusionKey),
        }),
      };
    return { roads: part.roads, choices: part.supplement.choices };
  });
  index.generationChoices.delete(key);
  index.generationChoices.set(key, cached);
  while (index.generationChoices.size > 16) index.generationChoices.delete(index.generationChoices.keys().next().value);
  return choices.every((p) => p.choices.legal.length || p.choices.composites.length) ? choices : null;
}
function edgeTarget(index, target, point, targetSeed) {
  const anchor = target ? interiorPoint(target, point) : point;
  let frontage;
  const edgeOptions = {
      point: anchor,
      length: index.options.edgeLength,
      depth: index.options.edgeDepth,
      random: createSeededRandom(targetSeed),
      // Large identified blocks can be clicked well inside the block rather
      // than beside the frontage. The old fixed 200 m cutoff silently turned
      // those oversized regions into normal blocks. Keep a bounded search,
      // but include the configured edge depth/length and road width.
      maxRoadDistance: Math.max(
        200,
        Math.min(800, Number(index.options.edgeDepth || 0) + Number(index.options.edgeLength || 0) + 200),
      ),
    };
  try { frontage = extractEdgeTarget(index.network, edgeOptions); }
  catch {
    // A large selected block may only border a motorway. Prefer ordinary
    // frontages, but use that motorway as a final frontage cue rather than
    // silently downgrading an oversized region to a normal block.
    try {
      frontage = extractEdgeTarget(index.network, {
        ...edgeOptions,
        allowMotorway: true,
        // The point identifies the oversized block; it need not lie inside
        // the much shallower frontage patch.
        allowDistantPoint: true,
      });
    } catch { return null; }
  }
  let geometry = [polygon([frontage.ring])];
  if (target) geometry = clip.intersection(geometry, target.geometry);
  geometry = excludePhysicalRoads(index, geometry);
  if (index.groups.length) geometry = clip.difference(geometry, index.groups);
  if (index.wet.length) geometry = clip.difference(geometry, index.wet);
  geometry = regularize(geometry, { ...index.options, minWidth: Math.min(6, index.options.minWidth) });
  const parts = points(geometry),
    selected = parts.find((p) => contains(p, anchor)) ||
      (frontage && parts.sort((a, b) => area([polygon(b)]) - area([polygon(a)]))[0]);
  // Do not collect detached slivers, or reach around several existing houses
  // merely because they intersect the fringe envelope.
  if (!selected) return null;
  const candidate = preparedTarget(index, [polygon(selected)], target);
  return candidate ? { target: candidate, frontage, kind: 'city-edge', edge: true } : null;
}
export function previewGenerationTarget(index, target, point, targetSeed) {
  if (!target || target.edge || target.sourceArea > index.options.maxBlockArea || target.area > index.options.maxBlockArea) {
    const edge = edgeTarget(index, target, point, targetSeed);
    if (edge) return edge;
    if (!target) return null;
    // Failed fringe extraction cannot replace a real identified block with
    // an arbitrary fixed-size rectangle.
    return { target, edge: false, kind: 'block' };
  }
  return { target, edge: false, kind: 'block' };
}
export function generationTarget(
  index,
  target,
  point,
  pack,
  targetSeed,
  prepared = null,
  excludedTemplates = [],
  variationSeed = targetSeed,
  recentTemplates = [],
) {
  // Geometry is decided once, without consulting source-template fit. A failed
  // match may choose individual houses, never a smaller hidden target.
  const plan = prepared || previewGenerationTarget(index, target, point, targetSeed);
  if (!plan) return null;
  const retryLocal = recentTemplates.length && recentTemplates.length < excludedTemplates.length;
  if (plan.frontage) {
    const edgeOptions = {
      random: createSeededRandom(targetSeed),
      candidatesOnly: true,
      acceptBuilding: (ring) => area(clip.difference([polygon([ring])], plan.target.geometry)) < 0.003,
    };
    let edgeChoices = placeEdgeTemplate(pack, plan.frontage, {
      ...edgeOptions,
      excludeTemplateIndexes: excludedTemplates,
    });
    if (!edgeChoices.length && retryLocal)
      edgeChoices = placeEdgeTemplate(pack, plan.frontage, { ...edgeOptions, excludeTemplateIndexes: recentTemplates });
    if (!edgeChoices.length && excludedTemplates.length)
      edgeChoices = placeEdgeTemplate(pack, plan.frontage, edgeOptions);
    return { ...plan, edgeChoices, individual: !edgeChoices.length };
  }
  let choices = choicesFor(index, plan.target, pack, excludedTemplates, variationSeed, !!recentTemplates.length);
  if (!choices && retryLocal) choices = choicesFor(index, plan.target, pack, recentTemplates, variationSeed, true);
  // A real complete-source match keeps priority over any fallback. Exhausting
  // unused sources is not permission to replace a valid block with padding.
  if (!choices && excludedTemplates.length) choices = choicesFor(index, plan.target, pack, [], variationSeed);
  if (choices) return { ...plan, choices, individual: false };
  // Full-source and road-led composition are the primary path. Coherent
  // retained-source layouts are considered only after both have failed.
  index.sourceLayouts ??= new WeakMap();
  const identity = plan.target.cacheIdentity || plan.target.geometry;
  const clearanceKey = [index.options.roadClearance, index.options.pathClearance, excludedTemplates.join(','), recentTemplates.join(',')].join(
    ':',
  );
  let layouts = index.sourceLayouts.get(identity);
  if (!layouts || layouts.pack !== pack || layouts.clearanceKey !== clearanceKey) {
    const environment = buildingEnvironment({
      available: plan.target.geometry,
      point,
      roads: plan.target.roads,
      obstacles: index.groups,
      roadClearance: index.options.roadClearance,
      pathClearance: index.options.pathClearance,
      buildingGap: 0,
    });
    const layoutOptions = {
      available: plan.target.geometry,
      point,
      environment,
      random: createSeededRandom(targetSeed),
      candidatesOnly: true,
    };
    let made = matchSourceLayout(pack, { ...layoutOptions, excludeTemplateIndexes: excludedTemplates });
    if (!made?.length && retryLocal)
      made = matchSourceLayout(pack, { ...layoutOptions, excludeTemplateIndexes: recentTemplates });
    if (!made?.length && excludedTemplates.length) made = matchSourceLayout(pack, layoutOptions);
    layouts = { pack, made, clearanceKey };
    index.sourceLayouts.set(identity, layouts);
  }
  if (layouts.made?.length) return { ...plan, layoutChoices: layouts.made };
  return { ...plan, choices, individual: !choices };
}
