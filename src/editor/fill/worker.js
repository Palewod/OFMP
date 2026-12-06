import { regionalIndex } from './regional-index.js';
import { nativeGeometryStats } from '../../geometry-native/index.mjs';
import {
  generateSingleBuilding,
  generateBuildingsAlongLine,
  generateBuildingsInArea,
} from '../../building/src/individual-buildings.mjs';
import { buildingContext } from './building-context.js';
import { sourceProfile } from '../../building/src/source-buildings.mjs';
import { loadRuntimePack } from '../../building/src/runtime-pack.mjs';
import {
  preparePack,
  placeTemplate,
  placeEdgeTemplate,
  createSeededRandom,
  refreshTemplateCandidates,
} from '../../building/src/ofmp-generator.mjs';
import { parcelAt, landParcelAt, parcelIndex, faceContains, roadsNear } from './parcels.js';
import { differenceInCells } from './physical-rooms.js';
import { snapshotFeaturesNear, ringsBounds } from './snapshot-index.js';
import { localCityEdge } from './city-edge-index.js';
import { fillOptions } from './options.js';
import { polygon, contains, area, clip, simpleGeometry, points } from './geometry.js';
import { postMatchBuildings } from './post-match.js';
import { buildingTarget } from './targets.js';
import { simplifyLandRings } from './land-simplification.js';
import { repairLandContacts } from './land-normalization.js';
import { majorRoads } from './options.js';
import { expandedSourceExclusions } from '../../building/src/source-identities.mjs';
import { generationTarget, previewGenerationTarget, interiorPoint } from './generation-target.js';
import { generationIdentity, placementIdentity, unseenChoices } from './generation-identity.js';
import { scatterFacilities, seededRandom, SCATTER_TYPES } from '../scatter/generator.js';
import { builtUpArea } from '../scatter/built-up.js';
let snapshotSignature = '',
  snapshot = null,
  revision = null,
  index = null,
  currentPack = null,
  packStyle = '';
const regionCache = new Map();
const graphCache = new Map(),
  selections = new Map();
let selectionSerial = 0;
let scatterPreview = null;
function scatterRequestKey(message) {
  const {
    revision,
    rings,
    scatterParts,
    scatterPartsByCategory,
    point,
    scatterRange,
    scatterCategories,
    scatterContext,
    scatterExistingByCategory,
    scatterCoverageByCategory,
  } = message;
  const seed = message.seed || message.options?.seed || revision;
  const parcelOptions = rings || scatterParts || scatterRange === 'built' ? null : message.options;
  return JSON.stringify([
    revision,
    seed,
    rings,
    scatterParts,
    scatterPartsByCategory,
    rings || scatterParts ? null : point,
    scatterRange,
    scatterCategories,
    scatterContext,
    scatterExistingByCategory,
    scatterCoverageByCategory,
    message.scatterDensity ?? 1,
    parcelOptions,
  ]);
}
function retainSelection(message, key, value) {
  const token = String(++selectionSerial);
  selections.set(token, {
    revision: message.revision,
    key,
    point: { ...message.point },
    ...value,
  });
  while (selections.size > 16) selections.delete(selections.keys().next().value);
  return token;
}
function readableError(message) {
  if (message.startsWith('No road found within')) return '附近没有可用于生成城市边缘建筑的道路';
  if (message.includes('too little length') || message.includes('too short to form'))
    return '附近的道路区段过短，请选择更长的一段道路';
  if (message.includes('farther inland') || message.includes('too far inland'))
    return '该位置离道路过远，请靠近道路或增加城市边缘进深';
  if (message.includes('cannot form a safe city-edge patch')) return '该处道路弯曲过大，请换一处位置或减小城市边缘进深';
  if (message.includes('No intact source-block fragment')) return '所选风格无法匹配该段道路，请增加城市边缘长度或进深';
  if (message.includes('No legal complete-source composition'))
    return '所选风格无法匹配这个范围，请扩大范围或切换建筑风格';
  return message;
}
const preparedPacks = new WeakSet();
function prepared(pack, individual) {
  if (!individual && !preparedPacks.has(pack)) {
    preparePack(pack);
    preparedPacks.add(pack);
  }
  return pack;
}
async function pack(style, { individual = false } = {}) {
  if (currentPack && packStyle === style) return prepared(currentPack, individual);
  const url = new URL(`../../building/runtime-data/${style}/templates-v1.json.gz`, import.meta.url);
  const decoded = await loadRuntimePack(url);
  currentPack = decoded;
  packStyle = style;
  return prepared(currentPack, individual);
}
function singleFromSources(templates, settings, used = []) {
  const excluded = expandedSourceExclusions(templates, used),
    one =
      generateSingleBuilding(templates, {
        ...settings,
        excludeTemplateIndexes: excluded,
      }) ||
      (excluded.length
        ? generateSingleBuilding(templates, {
            ...settings,
            excludeTemplateIndexes: [],
          })
        : null);
  return one
    ? {
        ...one,
        ...(used.length ? { sourceReuse: excluded.includes(one.source.template) } : {}),
      }
    : null;
}
function correctPlacement(made, geometry, roads, obstacles, options, fitOptions = {}) {
  const fixed = postMatchBuildings(made.buildings, geometry, roads, obstacles, options, fitOptions);
  if (!fixed.buildings.length) throw Error('该范围内没有足够空间放置建筑');
  return {
    ...made,
    buildings: fixed.buildings,
    source: fixed.indices.map((i) => ({
      ...made.source[i],
      clearanceRelaxed: fixed.adjustments.some((a) => a.index === i && a.relaxedRoadClearance),
    })),
    adjustments: fixed.adjustments,
    deleted: fixed.deleted.length,
  };
}
async function executeFillOnce(message, { loadPack = pack, onPlan = null, onStage = undefined } = {}) {
  if (message.snapshot) {
    const signature = JSON.stringify(message.snapshot);
    if (signature !== snapshotSignature) {
      snapshotSignature = signature;
      index = null;
      regionCache.clear();
      selections.clear();
    }
    snapshot = message.snapshot;
    revision = message.revision;
  }
  if (!snapshot || message.revision !== revision) throw Error('地图状态已变化，请重试');
  const options = fillOptions(message.options),
    mode = message.mode || 'land',
    ignoredLand = options.excludeLand
      ? snapshot.features.filter((f) => f.role === 'land' && contains(f.rings, message.point)).map((f) => f.id)
      : [],
    operationSnapshot = ignoredLand.length
      ? {
          ...snapshot,
          features: snapshot.features.filter((f) => !ignoredLand.includes(f.id)),
        }
      : snapshot,
    key =
      mode +
      ':' +
      ignoredLand.join(',') +
      ':' +
      JSON.stringify(
        Object.fromEntries(
          [
            'ignoreLowRoads',
            'ignoreTunnels',
            'excludeLand',
            'excludeBuildings',
            'administrative',
            'setback',
            'randomness',
            'buildingGap',
            'buildingClearance',
            'roadClearance',
            'pathClearance',
            'alleyClearance',
            'buildingFit',
            'minWidth',
            'minArea',
            'simplify',
            'seed',
          ].map((k) => [k, k === 'seed' && mode === 'building' ? null : options[k]]),
        ),
      );
  const selectionKey = mode + ':' + JSON.stringify(options),
    candidate = message.selectionPlan || selections.get(message.selectionToken),
    samePoint =
      candidate && Math.hypot(candidate.point.x - message.point.x, candidate.point.y - message.point.y) < 1e-7,
    inSelection = candidate?.result?.rings && contains(candidate.result.rings, message.point),
    inPlan =
      candidate?.plan?.target?.parts?.some((rings) => contains(rings, message.point)) ||
      (candidate?.plan?.target?.rings && contains(candidate.plan.target.rings, message.point)),
    selection =
      candidate?.revision === message.revision && candidate.key === selectionKey && (samePoint || inSelection || inPlan)
        ? candidate
        : null;
  if (mode === 'land' && !message.previewOnly && selection?.result)
    return { ...selection.result, selectionPoint: selection.point };
  const seed =
    message.seed ||
    options.seed ||
    (message.previewOnly ? '' : globalThis.crypto?.randomUUID?.() || String(Math.random()));
  if (mode === 'building' && ['single', 'line'].includes(options.buildingMode)) {
    if (options.buildingMode === 'line' && !message.line) return null;
    if (message.previewOnly)
      return options.buildingMode === 'single' ? { point: message.point, rings: [], area: 0, kind: 'single' } : null;
    const context = buildingContext(
        operationSnapshot,
        options,
        message.point,
        message.line,
        message.requestedBuildingSize?.target,
      ),
      templates = await loadPack(options.style, { individual: true }),
      random = createSeededRandom(seed),
      settings = {
        ...context,
        random,
        roadClearance: options.roadClearance,
        pathClearance: options.pathClearance,
        houseGap: options.houseGap,
        buildingGap: options.buildingMode === 'single' ? options.singleBuildingGap : options.houseGap,
        averageArea:
          options.buildingMode === 'single' ? message.requestedBuildingSize?.target || null : options.houseArea,
        ...(message.requestedBuildingSize
          ? {
              areaBounds: {
                min: message.requestedBuildingSize.direction > 0 ? message.requestedBuildingSize.previous * 1.01 : 0,
                max:
                  message.requestedBuildingSize.direction < 0
                    ? message.requestedBuildingSize.previous * 0.99
                    : Infinity,
              },
            }
          : {}),
        fitGap: options.fitGap,
        sizeRandomness: options.sizeRandomness,
        similarity: options.houseSimilarity,
        sizeSimilarity: options.houseSizeSimilarity,
        houseOrientation: options.houseOrientation,
        excludeFootprints: message.previousBuildingFootprint ? [message.previousBuildingFootprint] : [],
      };
    let made;
    if (options.buildingMode === 'line') made = generateBuildingsAlongLine(templates, message.line, settings);
    else {
      const seenSources = (message.avoidGenerationKeys || []).flatMap((key) => {
        const match = /^single:(\d+):(\d+)$/.exec(key);
        return match ? [{ template: Number(match[1]), building: Number(match[2]) }] : [];
      });
      if (message.previousBuildingSource) seenSources.push(message.previousBuildingSource);
      const one = generateSingleBuilding(templates, {
        ...settings,
        point: message.point,
        preferUnseenSources: seenSources,
      });
      made = {
        buildings: one ? [one.ring] : [],
        source: one ? [one.source] : [],
      };
    }
    if (!made.buildings.length) throw Error('该位置没有足够空间放置建筑');
    made = correctPlacement(made, context.available, context.roads, context.obstacles, options, {
      preserveDirection: true,
      minimumBuildingArea:
        message.requestedBuildingSize?.direction > 0 ? message.requestedBuildingSize.previous * 1.01 : 0,
    });
    return {
      ...made,
      rings: made.buildings,
      area: made.buildings.reduce((sum, ring) => sum + area([polygon([ring])]), 0),
      seed,
      style: options.style,
      kind: options.buildingMode,
      edge: false,
      adjustments: made.adjustments,
      deleted: made.deleted,
    };
  }
  if (mode === 'building' && options.buildingMode === 'draw' && !message.rings) return null;
  let queryRings = message.rings || selection?.plan?.target?.rings;
  if (mode === 'building' && options.buildingMode === 'land' && !queryRings)
    queryRings = snapshot.features
      .filter((f) => f.role === 'land' && contains(f.rings, message.point))
      .sort((a, b) => area([polygon(a.rings)]) - area([polygon(b.rings)]))[0]?.rings;
  if (mode === 'building' && options.buildingMode === 'land' && !queryRings) return null;
  const earlySeed =
    selection?.targetSeed ||
    message.targetSeed ||
    options.seed ||
    `${revision}:${Math.round(message.point.x)}:${Math.round(message.point.y)}`;
  let earlyEdge = null;
  if (mode === 'building' && selection?.index) {
    index = selection.index;
    index.options = options;
    earlyEdge = { index, target: selection.target, plan: selection.plan };
  } else if (mode === 'building' && queryRings) {
    const box = ringsBounds(queryRings),
      padding = Math.max(
        20,
        options.buildingGap + options.buildingClearance,
        options.roadClearance,
        options.pathClearance,
      );
    const boundedKey = key + ':explicit:' + JSON.stringify(box);
    index = regionCache.get(boundedKey);
    if (!index) {
      index = parcelIndex(
        {
          ...operationSnapshot,
          features: snapshotFeaturesNear(operationSnapshot, box, padding),
        },
        options,
        mode,
        onStage,
        null,
        { physicalOnly: true },
      );
      regionCache.set(boundedKey, index);
      while (regionCache.size > 8) regionCache.delete(regionCache.keys().next().value);
    }
    index.options = options;
  } else
    index = regionalIndex(operationSnapshot, options, mode, message.point, {
      rings: queryRings,
      cache: regionCache,
      cacheKey: key,
      graphCache,
      onStage,
      tryBuildingEdge:
        mode === 'building' && options.buildingMode === 'block' && !selection?.plan
          ? (current) => {
              earlyEdge = localCityEdge(operationSnapshot, options, message.point, earlySeed, {
                preparedIndex: current,
                onStage,
                recoverRooms: true,
              });
              if (!earlyEdge && current.cityEdgeUnavailable) {
                const global = parcelIndex(operationSnapshot, options, mode, onStage, graphCache, {
                    deferExclusions: true,
                  }),
                  face = global.faces
                    .filter((f) => faceContains(f, message.point))
                    .sort((a, b) => a.centerlineAreaM2 - b.centerlineAreaM2)[0];
                if (!face) {
                  earlyEdge = { index: current, target: null, plan: null };
                } else {
                  const local = parcelIndex(
                    {
                      ...operationSnapshot,
                      features: snapshotFeaturesNear(
                        operationSnapshot,
                        ringsBounds([face.ring]),
                        options.buildingGap + options.buildingClearance + 20,
                      ),
                    },
                    options,
                    mode,
                    onStage,
                    null,
                    { physicalOnly: true },
                  );
                  local.faces = [face];
                  earlyEdge = {
                    index: local,
                    target: parcelAt(local, message.point),
                    plan: null,
                  };
                }
                onStage?.('complete-topology-once');
              }
              return !!earlyEdge;
            }
          : null,
    });
  if (earlyEdge) index = earlyEdge.index;
  let target,
    inputRings = message.rings;
  if (selection?.plan?.target) {
    target = selection.plan.target;
  } else if (message.rings) {
    target = buildingTarget(index, message.rings, null, true);
  } else if (mode === 'building' && options.buildingMode === 'land') {
    const f = snapshot.features
      .filter((f) => f.role === 'land' && contains(f.rings, message.point))
      .sort((a, b) => area([polygon(a.rings)]) - area([polygon(b.rings)]))[0];
    if (f) {
      inputRings = f.rings;
      target = buildingTarget(index, f.rings, message.point);
    } else return null;
  } else
    target = earlyEdge
      ? earlyEdge.target
      : mode === 'land'
        ? landParcelAt(index, message.point)
        : parcelAt(index, message.point);
  if (mode === 'land') {
    onStage?.('land-region');
    if (selection?.result && !message.previewOnly) return { ...selection.result, selectionPoint: selection.point };
    if (!target) return null;
    index.landOutlines ??= new WeakMap();
    let result = index.landOutlines.get(target.rings);
    if (!result || (!contains(result.rings, message.point) && contains(target.rings, message.point))) {
      const fitted = simplifyLandRings(target.rings, options.simplify, target.geometry, {
        buildings: index.groups,
        roads: roadsNear(index, target.rings).filter(
          (r) => !options.ignoreLowRoads || !['road', 'path'].includes(r.role) || majorRoads.has(r.category),
        ),
        minWidth: options.minWidth,
        buildingFit: options.buildingFit,
        followBuildingFrontages: !!target.face?.contextualOpenRegion,
        setback: options.setback,
        point: interiorPoint(target, message.point),
        onStage,
      });
      // `target.geometry` is already the physical free-room geometry. Keep
      // that obstacle topology as the simplifier's available envelope rather
      // than subtracting building masks a second time after the fact: the
      // latter turns legitimate narrow rooms into artificial slits and makes
      // the final result differ from the geometry that was previewed.
      const cleanedGeometry = clip.intersection(simpleGeometry([polygon(fitted)]), target.geometry);
      // Narrow passage classification is performed while building the parcel
      // topology. Do not run a second tail cleanup on the simplified output:
      // it can erase a valid frontage slit that survived the same topology
      // decision used by the preview.
      const clean = points(repairLandContacts(cleanedGeometry)).filter(
        (rings) => area([polygon(rings)]) >= Math.max(0.0001, options.minArea),
      );
      const rings =
        clean.find((r) => contains(r, message.point)) ||
        clean.sort((a, b) => area([polygon(b)]) - area([polygon(a)]))[0];
      if (!rings) return null;
      result = { rings, area: area([polygon(rings)]) };
      index.landOutlines.set(target.rings, result);
    }
    onStage?.('land-outline');
    return message.previewOnly
      ? {
          ...result,
          selectionToken: retainSelection(message, selectionKey, { result }),
          selectionPoint: message.point,
        }
      : result;
  }
  const targetSeed =
    selection?.targetSeed ||
    message.targetSeed ||
    options.seed ||
    `${revision}:${Math.round(message.point.x)}:${Math.round(message.point.y)}`;
  if (!target && !message.previewOnly && mode === 'building') {
    const context = buildingContext(operationSnapshot, options, message.point);
    if (inputRings) context.available = clip.intersection(context.available, [polygon(inputRings)]);
    const templates = await loadPack(options.style),
      one = singleFromSources(
        templates,
        {
          ...context,
          point: message.point,
          random: createSeededRandom(seed),
          roadClearance: options.roadClearance,
          pathClearance: options.pathClearance,
          buildingGap: options.houseGap,
        },
        message.usedTemplateIndexes,
      );
    if (one) {
      const made = correctPlacement(
        { buildings: [one.ring], source: [one.source] },
        context.available,
        context.roads,
        context.obstacles,
        options,
      );
      return {
        ...made,
        ...(typeof one.sourceReuse === 'boolean' ? { sourceReuse: one.sourceReuse } : {}),
        rings: context.available.flat().map((r) => r.map(([x, y]) => ({ x, y }))),
        area: area(context.available),
        seed,
        style: options.style,
        kind: 'single',
        edge: false,
      };
    }
  }
  if (!target && options.buildingMode !== 'block') return null;
  if (!target && index.faces.some((face) => contains([face.ring], message.point)))
    throw Error('该位置被水域、建筑群或过窄区域占用');
  if (message.previewOnly) {
    const plan = earlyEdge?.plan || previewGenerationTarget(index, target, message.point, targetSeed);
    return plan
      ? {
          rings: plan.target.rings,
          parts: plan.target.parts,
          area: plan.target.area,
          edge: plan.edge,
          kind: plan.kind,
          targetSeed,
          selectionToken: retainSelection(message, selectionKey, {
            plan,
            targetSeed,
            index,
            target,
          }),
          selectionPoint: message.point,
          selectionPlan: { revision: message.revision, key: selectionKey, point: message.point, plan, targetSeed },
        }
      : null;
  }
  onStage?.('templates-loading');
  const templates = await loadPack(options.style);
  onStage?.('templates-ready');
  const previousWholeSources = (message.avoidGenerationKeys || []).flatMap((key) => {
      const match = /^whole:(\d+)$/.exec(key);
      return match ? [Number(match[1])] : [];
    }),
    recentTemplates = expandedSourceExclusions(templates, [
      ...(message.avoidTemplateIndexes || []),
      ...previousWholeSources,
    ]),
    excludedTemplates = expandedSourceExclusions(templates, [
      ...(message.usedTemplateIndexes || []),
      ...recentTemplates,
    ]),
    excludedSet = new Set(excludedTemplates),
    novelty = (source) =>
      message.usedTemplateIndexes?.length ? { sourceReuse: source.some((s) => excludedSet.has(s.template)) } : {},
    plan = generationTarget(
      index,
      target,
      message.point,
      templates,
      targetSeed,
      selection?.plan || earlyEdge?.plan,
      excludedTemplates,
      seed,
      recentTemplates,
    );
  if (!plan) throw Error('该位置没有足够宽的建筑生成区域');
  onStage?.('templates-matched');
  target = plan.target;
  onPlan?.({
    rings: target.rings,
    parts: target.parts,
    area: target.area,
    edge: plan.edge,
    kind: plan.kind,
    targetSeed,
  });
  const random = createSeededRandom(seed);
  let placed;
  if (plan.layoutChoices) {
    const seen = new Set(message.avoidGenerationKeys || []),
      layouts = plan.layoutChoices.filter((p) => !seen.has(generationIdentity(p, options.buildingMode)));
    if (!layouts.length) throw Error('OFMP_REPEAT_GENERATION');
    const layout = correctPlacement(
      layouts[Math.floor(random() * layouts.length)],
      target.geometry,
      target.roads,
      index.groups,
      options,
    );
    return {
      ...layout,
      ...novelty(layout.source),
      rings: target.rings,
      area: target.area,
      seed,
      style: options.style,
      kind: plan.kind,
      edge: plan.edge,
      targetSeed,
      selectionPoint: selection?.point || message.point,
      adjustments: layout.adjustments,
      deleted: layout.deleted,
    };
  }
  if (plan.individual) {
    let made;
    const settings = {
      available: target.geometry,
      point: message.point,
      random,
      roads: target.roads,
      obstacles: index.groups,
      roadClearance: options.roadClearance,
      pathClearance: options.pathClearance,
      buildingGap: options.houseGap,
      houseGap: options.houseGap,
      sizeRandomness: options.sizeRandomness,
      excludeTemplateIndexes: excludedTemplates,
    };
    let frontierLine;
    if (plan.frontage) {
      const sign = plan.frontage.normalSign,
        distance = plan.frontage.road.widthM / 2 + options.roadClearance + Math.sqrt(options.houseArea) * 0.65,
        line = plan.frontage.frontage.map((s) => ({
          x: s.point.x - s.tangent.y * sign * distance,
          y: s.point.y + s.tangent.x * sign * distance,
        }));
      made = generateBuildingsAlongLine(templates, line, {
        ...settings,
        averageArea: options.houseArea,
        houseOrientation: 'source',
        adaptToSpace: false,
      });
      frontierLine = line;
    } else made = generateBuildingsInArea(templates, settings);
    if (!made.buildings.length && excludedTemplates.length) {
      const unrestricted = { ...settings, excludeTemplateIndexes: [] };
      made = frontierLine
        ? generateBuildingsAlongLine(templates, frontierLine, {
            ...unrestricted,
            averageArea: options.houseArea,
            houseOrientation: 'source',
            adaptToSpace: false,
          })
        : generateBuildingsInArea(templates, unrestricted);
    }
    if (!made.buildings.length) {
      const one = singleFromSources(templates, settings, message.usedTemplateIndexes);
      if (one) made = { buildings: [one.ring], source: [one.source] };
    }
    if (!made.buildings.length) throw Error('该位置没有足够空间放置建筑');
    made = correctPlacement(made, target.geometry, target.roads, index.groups, options, {
      preserveDirection: !!frontierLine,
    });
    return {
      ...made,
      ...novelty(made.source),
      strategy: 'individual-fallback',
      rings: target.rings,
      area: target.area,
      seed,
      style: options.style,
      kind: plan.kind,
      edge: plan.edge,
      targetSeed,
      selectionPoint: selection?.point || message.point,
      adjustments: made.adjustments,
      deleted: made.deleted,
    };
  }
  if (plan.frontage)
    placed = placeEdgeTemplate(templates, plan.frontage, {
      random,
      candidates: plan.edgeChoices,
    });
  else {
    if (!target) throw Error(options.buildingMode === 'land' ? '请点击一个用地面' : '该位置没有可生成建筑的区域');
    const parts = target.parts || [target.rings],
      seen = new Set(message.avoidGenerationKeys || []);
    for (const id of expandedSourceExclusions(templates, previousWholeSources)) seen.add(`whole:${id}`);
    const placements = parts.map((rings, i) => {
      let candidates = plan.choices[i].choices;
      if (parts.length === 1 && seen.size) {
        candidates = unseenChoices(candidates, seen);
        if (!candidates.legal.length && !candidates.composites.length)
          candidates = unseenChoices(
            refreshTemplateCandidates(templates, rings[0], plan.choices[i].choices, {
              roads: plan.choices[i].roads,
              random,
              excludeTemplateIndexes: excludedTemplates,
              exhaustive: true,
            }),
            seen,
          );
        if (!candidates.legal.length && !candidates.composites.length) throw Error('OFMP_REPEAT_GENERATION');
      }
      return placeTemplate(templates, rings[0], {
        roads: plan.choices[i].roads,
        random,
        candidates,
        allowSplit: true,
      });
    });
    placed =
      placements.length === 1
        ? placements[0]
        : {
            buildings: placements.flatMap((p) => p.buildings),
            sourceTemplateIndexes: placements.flatMap((p) =>
              p.buildings.map((_, i) => p.sourceTemplateIndexes?.[i] ?? p.index),
            ),
            sourceBuildingIndices: placements.flatMap((p) =>
              p.buildings.map((_, i) => p.sourceBuildingIndices?.[i] ?? i),
            ),
            generationKey: 'parts:' + placements.map((p, i) => `${i}:${placementIdentity(p)}`).join('|'),
          };
  }
  const corrected = postMatchBuildings(placed.buildings, target.geometry, target.roads, index.groups, options, {
    preserveLayout: !!plan.frontage,
  });
  if (!corrected.buildings.length) {
    const one = singleFromSources(
      templates,
      {
        point: message.point,
        available: target.geometry,
        roads: target.roads,
        obstacles: index.groups,
        roadClearance: options.roadClearance,
        pathClearance: options.pathClearance,
        buildingGap: options.houseGap,
        random,
      },
      message.usedTemplateIndexes,
    );
    if (one) {
      const made = correctPlacement(
        { buildings: [one.ring], source: [one.source] },
        target.geometry,
        target.roads,
        index.groups,
        options,
      );
      return {
        ...made,
        ...(typeof one.sourceReuse === 'boolean' ? { sourceReuse: one.sourceReuse } : {}),
        rings: target.rings,
        area: target.area,
        seed,
        style: options.style,
        kind: 'single',
        edge: plan.edge,
        targetSeed,
        selectionPoint: selection?.point || message.point,
      };
    }
    throw Error('该范围内没有足够空间放置建筑');
  }
  const source = corrected.indices.map((i) => {
    const template = placed.sourceTemplateIndexes?.[i] ?? placed.index,
      building = placed.sourceBuildingIndices?.[i] ?? i;
    return {
      template,
      building,
      tags: structuredClone(
        templates.templates[template]?.buildings[building]?.tags ||
          placed.template?.buildings[i]?.tags || { building: 'yes' },
      ),
      clearanceRelaxed: corrected.adjustments.some((a) => a.index === i && a.relaxedRoadClearance),
    };
  });
  return {
    rings: target.rings,
    area: target.area,
    buildings: corrected.buildings,
    generationKey: placed.generationKey || placementIdentity(placed),
    strategy: 'full-source',
    ...(message.diagnostics
      ? {
          subdivision: (placed.compositeParts || []).map((part) => ({
            template: part.templateIndex,
            ring: part.targetRing,
          })),
        }
      : {}),
    seed,
    style: options.style,
    source,
    ...novelty(source),
    adjustments: corrected.adjustments,
    deleted: corrected.deleted.length,
    edge: plan.edge,
    kind: plan.kind,
    targetSeed,
    selectionPoint: selection?.point || message.point,
  };
}
async function scatterFeatureId(seed, category, index, point) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify([seed, category, index, point.x, point.y])),
    ),
  ).slice(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export async function executeFill(message, hooks = {}) {
  if (message.type === 'prepare') {
    if (message.snapshot) {
      snapshot = message.snapshot;
      revision = message.revision;
      snapshotSignature = JSON.stringify(snapshot);
      index = null;
      regionCache.clear();
      selections.clear();
    }
    const templates = await (hooks.loadPack || pack)(message.options.style);
    preparePack(templates, { eager: true });
    // Source descriptors are immutable. Warm them while the user chooses a
    // region, rather than rediscovering every source house on the first click.
    sourceProfile(templates);
    return { ready: true };
  }
  if (message.reuseSnapshotFrom) {
    if (!snapshot || revision !== message.reuseSnapshotFrom) throw Error('地图状态已变化，请重试');
    revision = message.revision;
    selections.clear();
    message = { ...message, reuseSnapshotFrom: undefined };
  }
  if (message.mode === 'scatter') {
    if (message.scatterCategories) {
      if (message.snapshot) {
        snapshot = message.snapshot;
        revision = message.revision;
        index = null;
        regionCache.clear();
        graphCache.clear();
        selections.clear();
        snapshotSignature = '';
      }
      if (!snapshot || revision !== message.revision) throw Error('地图状态已变化，请重试');
      const batchSeed = message.seed || message.options?.seed || message.revision,
        landmarks = new Set(['mall', 'department_store', 'bank']),
        categories = [...new Set(message.scatterCategories)]
          .filter((id) => SCATTER_TYPES.includes(id))
          .sort((a, b) => Number(landmarks.has(b)) - Number(landmarks.has(a))),
        results = [],
        generated = [],
        occupied = [...(message.scatterContext || [])],
        initialParts = message.scatterParts || (message.rings ? [message.rings] : null),
        explicitArea = initialParts ? area(initialParts.map(polygon)) : undefined,
        originalSnapshot = message.snapshot || snapshot;
      const requestKey = scatterRequestKey(message);
      const cached =
        scatterPreview?.snapshot === originalSnapshot && scatterPreview.key === requestKey
          ? scatterPreview.result
          : null;
      if (cached) {
        if (message.previewOnly) return { ...cached, coverages: undefined };
        scatterPreview = null;
        return cached;
      }
      scatterPreview = null;
      try {
        for (let i = 0; i < categories.length; i++) {
          const category = categories[i],
            result = await executeFill(
              {
                ...message,
                snapshot: undefined,
                scatterCategories: undefined,
                scatterGeometrySnapshot: originalSnapshot,
                facilityCategory: category,
                scatterCoverage: message.scatterCoverageByCategory?.[category] || [],
                scatterExisting: message.scatterExistingByCategory?.[category] || [],
                scatterContext: occupied,
                scatterExplicitArea: message.scatterPartsByCategory ? undefined : explicitArea,
                seed: batchSeed + ':' + category,
                ...(message.scatterPartsByCategory
                  ? { scatterParts: message.scatterPartsByCategory[category] || [] }
                  : {}),
              },
              hooks,
            );
          if (!result) continue;
          results.push({ category, result });
          for (let n = 0; n < result.scatter.length; n++) {
            const point = {
              ...result.scatter[n],
              category,
              ...(landmarks.has(category)
                ? { featureId: await scatterFeatureId(batchSeed, category, n, result.scatter[n]) }
                : {}),
              scatterMetadata: {
                profileVersion: result.diagnostics.profileVersion,
                occurrenceVersion: result.diagnostics.occurrenceVersion,
                roadPriorityVersion: result.diagnostics.roadPriorityVersion,
                ...(result.diagnostics.placements?.[n] || {}),
              },
            };
            generated.push(point);
            occupied.push({ category, point, ...point.scatterMetadata });
          }
          if (landmarks.has(category) && result.scatter.length)
            snapshot = {
              ...originalSnapshot,
              facilities: [
                ...(originalSnapshot.facilities || []),
                ...generated
                  .filter((p) => landmarks.has(p.category))
                  .map((p) => ({ id: p.featureId, category: p.category, point: { x: p.x, y: p.y } })),
              ],
            };
        }
        if (!results.length) return null;
        const partsByIdentity = new Set(results.flatMap(({ result }) => result.parts || []));
        const uniqueParts = [...new Map([...partsByIdentity].map((part) => [JSON.stringify(part), part])).values()],
          combined =
            uniqueParts.length > 1 ? points(simpleGeometry(clip.union(...uniqueParts.map(polygon)))) : uniqueParts;
        const result = {
          kind: 'scatter',
          seed: batchSeed,
          scatter: generated,
          rings: combined[0] || [],
          parts: combined,
          area: area(combined.map(polygon)),
          complete: results.every(({ result }) => result.complete),
          coverages: results
            .map(({ category, result }) => ({ category, parts: result.parts || [] }))
            .filter((entry) => entry.parts.length),
          diagnostics: {
            model: 'all-facilities',
            profileVersion: 1,
            generated: generated.length,
            byCategory: Object.fromEntries(results.map(({ category, result }) => [category, result.diagnostics])),
          },
        };
        if (message.previewOnly) {
          scatterPreview = { snapshot: originalSnapshot, key: requestKey, result };
          return { ...result, coverages: undefined };
        }
        scatterPreview = null;
        return result;
      } finally {
        snapshot = originalSnapshot;
      }
    }
    let result;
    if (message.rings || message.scatterParts || message.scatterRange === 'built') {
      if (message.snapshot) {
        snapshot = message.snapshot;
        revision = message.revision;
        index = null;
        regionCache.clear();
        graphCache.clear();
        selections.clear();
        snapshotSignature = '';
      }
      if (!snapshot || revision !== message.revision) throw Error('地图状态已变化，请重试');
      if (message.scatterRange === 'built' && !message.scatterParts)
        result = builtUpArea(message.scatterGeometrySnapshot || snapshot, message.point, message.scatterCoverage || []);
      else {
        const parts = message.scatterParts || [message.rings];
        result = {
          rings: parts[0] || [],
          parts,
          area:
            !message.scatterPartsByCategory && message.scatterExplicitArea !== undefined
              ? message.scatterExplicitArea
              : area(parts.map(polygon)),
          seed: message.seed,
        };
      }
    } else
      result = await executeFill(
        {
          ...message,
          mode: 'land',
          options: {
            ...message.options,
            excludeBuildings: false,
            excludeLand: false,
            setback: 0,
            randomness: 0,
          },
        },
        hooks,
      );
    if (!result) return null;
    if (result.complete)
      return {
        ...result,
        kind: 'scatter',
        scatter: [],
        seed: message.seed,
        diagnostics: {
          model: 'built-up-covered',
          profileVersion: 1,
          generated: 0,
        },
      };
    const scatter = scatterFacilities({
      snapshot,
      rings: result.rings,
      parts: result.parts,
      category: message.facilityCategory,
      existing: message.scatterExisting || [],
      layoutSeed: message.revision.split(':')[0],
      occupied: message.scatterContext || [],
      seed:
        message.seed ||
        message.options?.seed ||
        `${message.revision.split(':').slice(0, 2).join(':')}:${message.facilityCategory}:${seededRandom(JSON.stringify(result.parts || [result.rings]))().toString(36)}`,
      density: message.scatterDensity ?? 1,
    });
    return {
      ...result,
      kind: 'scatter',
      seed: scatter.seed,
      scatter: scatter.points,
      diagnostics: scatter.diagnostics,
    };
  }
  if (message.mode === 'building' && message.options?.buildingMode === 'single') {
    const result = await executeFillOnce(message, hooks);
    return result?.buildings ? { ...result, generationKey: generationIdentity(result, 'single') } : result;
  }
  const seen = new Set(message.avoidGenerationKeys || []),
    reroll = message.mode === 'building' && !message.previewOnly && seen.size > 0;
  for (let attempt = 0; attempt < (reroll ? 16 : 1); attempt++) {
    const request = attempt
      ? {
          ...message,
          snapshot: undefined,
          selectionToken: null,
          seed: (message.seed || 'reroll') + ':unseen:' + attempt,
        }
      : message;
    let result;
    try {
      result = await executeFillOnce(request, hooks);
    } catch (error) {
      if (reroll && error.message === 'OFMP_REPEAT_GENERATION') continue;
      throw error;
    }
    if (!result?.buildings) return result;
    const key = generationIdentity(result, message.options?.buildingMode);
    if (!seen.has(key)) return { ...result, generationKey: key };
  }
  throw Error('当前范围暂时没有找到新的切分与模板组合，原结果已保留');
}
// Requests execute serially so one decoded pack and one indexed map are reused.
// The client keeps at most one outstanding hover request and the latest cursor.
let tail = Promise.resolve();
if (typeof self !== 'undefined')
  self.onmessage = ({ data }) => {
    tail = tail.then(async () => {
      try {
        const start = performance.now(),
          stages = data.profile ? [] : null;
        const result = await executeFill(data, {
          onPlan: (plan) => self.postMessage({ id: data.id, plan }),
          onStage: stages ? (stage) => stages.push({ stage, ms: performance.now() - start }) : undefined,
        });
        self.postMessage({
          id: data.id,
          result,
          ...(stages
            ? {
                timings: {
                  mode: data.mode,
                  preview: !!data.previewOnly,
                  worker: performance.now() - start,
                  stages,
                  geometry: { ...nativeGeometryStats },
                },
              }
            : {}),
        });
      } catch (error) {
        self.postMessage({
          id: data.id,
          error: readableError(error.message),
          stack: error.stack,
        });
      }
    });
  };
