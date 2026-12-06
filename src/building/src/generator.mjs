import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { gzipSync, gunzipSync } from "node:zlib";
import { encodeBlockPack } from "./binary-pack.mjs";
import {
  bounds, cleanRing, distance, pointInRing, polygonArea, polygonCentroid,
  polygonContainsRing, project, registerRings, segmentBoxIntersection, segmentTransform, segmentsIntersect,
  selfIntersects, signedArea, unproject,
} from "./geometry.mjs";
import { classifyBuilding, classifierVersion, traditionalCommercialEvidence } from "./global-style-classifier.mjs";
import { MAJOR_BOUNDARY_STYLES, MAJOR_ROAD_BOUNDARY_STYLES } from "./style-boundaries.mjs";
import { isEuropeanBlockSizeEligible } from "./europe-style-filter.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const sourceDir = path.join(root, "process/source");
const catalogDir = path.join(root, "process/catalog");
const baseAreas = JSON.parse(await fs.readFile(path.join(catalogDir, "areas.json"), "utf8"));
const growthAreas = JSON.parse(await fs.readFile(path.join(catalogDir, "growth-areas.json"), "utf8"));
const partialAreaIndexPath = path.join(sourceDir, "partial-area-index.json");
let partialAreas = [];
try { partialAreas = JSON.parse(await fs.readFile(partialAreaIndexPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const areas = [...baseAreas, ...growthAreas, ...partialAreas];
const styleArg = process.argv.find((arg) => arg.startsWith("--style="));
const styleFamily = styleArg?.slice("--style=".length) || "japan";
const styleFamilies = {
  // Japanese detached-house parcels are compact and closely packed. Keep the
  // perturbation small enough that source footprints do not collide after the
  // boundary transform; the variation still comes from selecting among the
  // many real source blocks.
  // Keep the emitted set source-faithful.  Variation comes from selecting
  // among many real blocks and applying tiny transforms; a matched source
  // building is not randomly deleted just to make the result look sparser.
  japan: { id: "jp-detached-house", density: 1, positionJitterMeters: 0.04, rotationJitterDegrees: 0.35, scaleJitter: 0.006, laneSideClearanceMeters: 0.48, sourceCoverageRetention: 0.3, sourceCountRetention: 0.55, coverageSelectionFloor: 0.3 },
  // Retain larger traditional urban fabric; small detached-house and row-villa
  // neighborhoods belong to other residential styles.
  europe: { id: "european-residential", density: 0.94, positionJitterMeters: 0.36, rotationJitterDegrees: 2.0, scaleJitter: 0.028, laneSideClearanceMeters: 0.6, sourceCoverageRetention: 0.66, sourceCountRetention: 0.68, matchCountQuantile: 0.72, matchCountWeight: 0.24, directMatchBias: 1.15, blockAreaMax: 120_000, blockDensityMin: 0.02, blockDensityMax: 1.20, maximumBuildingArea: 30_000, maximumBuildingLength: 240 },
  "north-america": { id: "north-american-residential", density: 1, positionJitterMeters: 0.38, rotationJitterDegrees: 1.8, scaleJitter: 0.032, laneSideClearanceMeters: 0.7, sourceCoverageRetention: 0.66, sourceCountRetention: 0.75, matchCountQuantile: 0.60, matchCountWeight: 0.20, directMatchBias: 1.15 },
  china: { id: "chinese-residential", density: 0.94, positionJitterMeters: 0.32, rotationJitterDegrees: 1.7, scaleJitter: 0.027, laneSideClearanceMeters: 0.55, sourceCoverageRetention: 0.78, sourceCountRetention: 0.9, boundaryRoadPolicy: "tertiary-and-above-only" },
  // Employment parcels are often represented by one large shed, but a
  // large face should not repeatedly select the one-building tail when
  // several similarly shaped multi-building source blocks exist.  Raising
  // the count quantile/weight changes only source selection; every emitted
  // footprint still comes from the selected OSM block.
  "global-office": { id: "global-office", density: 0.95, positionJitterMeters: 0.16, rotationJitterDegrees: 0.9, scaleJitter: 0.014, laneSideClearanceMeters: 0.85, sourceCoverageRetention: 0.94, sourceCountRetention: 0.94, matchCountQuantile: 0.86, matchCountWeight: 0.42, boundaryRoadPolicy: "tertiary-and-above-only", compositeProbability: 0.20, stitchFallbackProbability: 0, directMatchBias: 1.35, blockAreaMin: 400, blockAreaMax: 300_000, blockDensityMin: 0.004, blockDensityMax: 1.20, sourceCoverageMin: 0.004, minimumBuildingsPerFace: 1 },
  // Traditional downtown retail blocks are dense, compact, and usually have
  // less stitching than residential styles. Residential upper floors may
  // remain in a source block, but the retail footprint must dominate.
  "global-commercial": { id: "global-commercial", density: 0.97, positionJitterMeters: 0.14, rotationJitterDegrees: 0.8, scaleJitter: 0.012, laneSideClearanceMeters: 0.8, sourceCoverageRetention: 0.97, sourceCountRetention: 0.96, matchCountQuantile: 0.88, matchCountWeight: 0.50, boundaryRoadPolicy: "all", compositeProbability: 0.10, stitchFallbackProbability: 0, directMatchBias: 1.55, blockAreaMin: 300, blockAreaMax: 220_000, blockDensityMin: 0.12, blockDensityMax: 1.20, sourceCoverageMin: 0.08, minimumBuildingsPerFace: 2 },
  "global-industrial": { id: "global-industrial", density: 0.95, positionJitterMeters: 0.20, rotationJitterDegrees: 0.8, scaleJitter: 0.016, laneSideClearanceMeters: 0.8, sourceCoverageRetention: 0.94, sourceCountRetention: 0.94, matchCountQuantile: 0.84, matchCountWeight: 0.44, boundaryRoadPolicy: "tertiary-and-above-only", compositeProbability: 0.16, stitchFallbackProbability: 0, directMatchBias: 1.45, blockAreaMin: 800, blockAreaMax: 400_000, blockDensityMin: 0.003, blockDensityMax: 1.15, sourceCoverageMin: 0.002, minimumBuildingsPerFace: 1 },
  // Dense city and inner-suburb residential mix: apartments, terraces and
  // small multi-family footprints. Local streets remain valid boundaries so
  // this family captures urban blocks instead of only collector-road faces.
  "global-mixed-residential": { id: "global-mixed-residential", density: 0.95, positionJitterMeters: 0.22, rotationJitterDegrees: 1.2, scaleJitter: 0.020, laneSideClearanceMeters: 0.75, sourceCoverageRetention: 0.72, sourceCountRetention: 0.76, matchCountQuantile: 0.82, matchCountWeight: 0.32, compositeProbability: 0.22, stitchFallbackProbability: 0.20, directMatchBias: 1.40, blockAreaMin: 500, blockAreaMax: 180_000, blockDensityMin: 0.08, blockDensityMax: 1.45, sourceCoverageMin: 0.01, minimumBuildingsPerFace: 2 },
};
// When the whole source face must grow to fit a larger target, allow a small
// additional footprint-only increase to recover coverage. addIfValid still
// rejects any variant that crosses the target, an existing building, or a
// mapped road. Combined source-to-target scaling never exceeds 1.25×.
const maxSourceFootprintExpansion = 1.08;
if (!styleFamilies[styleFamily]) throw new Error(`Unknown --style=${styleFamily}; expected one of ${Object.keys(styleFamilies).join(", ")}`);
// Chinese residential compounds are usually bounded by collector roads while
// their mapped internal lanes are access geometry. Keep those lanes in the
// OSM context layer, but do not use them to split blocks or place generated
// frontage buildings.
const chinaMajorHighways = new Set([
  "tertiary", "tertiary_link", "secondary", "secondary_link",
  "primary", "primary_link", "trunk", "trunk_link", "motorway", "motorway_link",
]);
const commercialBoundaryHighways = new Set([
  ...chinaMajorHighways,
  "unclassified", "street", "residential", "living_street", "service", "pedestrian",
  "track", "footway", "cycleway", "path", "road",
]);
const majorBoundaryStyle = MAJOR_BOUNDARY_STYLES.has(styleFamily);
const majorRoadBoundaryStyle = MAJOR_ROAD_BOUNDARY_STYLES.has(styleFamily);
const mixedResidentialStyle = styleFamily === "global-mixed-residential";
// China shares the major-road boundary graph with office and industrial
// styles, but it must not use their land-use tag purity gate. Chinese OSM
// building tags are often generic (building=yes) or describe mixed compounds;
// applying the employment-land classifier here incorrectly discarded most
// otherwise valid high-quality Chinese faces. China is retained by geometry,
// coverage density, and the source face integrity checks below.
const stylePurityFamily = ["global-office", "global-commercial", "global-industrial"].includes(styleFamily) || mixedResidentialStyle;
const lowStitchStyle = ["global-office", "global-commercial", "global-industrial"].includes(styleFamily);
const strictEmploymentStyle = ["global-office", "global-industrial"].includes(styleFamily);
const blockAreaMin = styleFamilies[styleFamily].blockAreaMin ?? (styleFamily === "china" ? 300 : 160);
const blockAreaMax = styleFamilies[styleFamily].blockAreaMax ?? (styleFamily === "china" ? 250_000 : 18_000);
// Chinese OSM coverage is uneven. Use footprint coverage as the one source
// retention metric so a complete single-building parcel and a multi-building
// compound are judged on the same basis, rather than on building count.
const blockDensityMin = styleFamilies[styleFamily].blockDensityMin ?? (styleFamily === "china" ? 0.02 : 0.04);
const sourceCoverageMin = styleFamilies[styleFamily].sourceCoverageMin ?? 0;
const stylePurityThresholds = stylePurityFamily ? {
  classifierVersion,
  typedBuildingRatio: styleFamily === "global-mixed-residential" ? 0.35 : styleFamily === "global-office" ? 0.25 : styleFamily === "global-commercial" ? 0.22 : 0.30,
  typedCoverage: styleFamily === "global-mixed-residential" ? 0.06 : styleFamily === "global-office" ? 0.05 : styleFamily === "global-commercial" ? 0.08 : 0.025,
  residentialCoverageMax: styleFamily === "global-mixed-residential" ? 0.90 : styleFamily === "global-commercial" ? 0.35 : 0.30,
} : null;
function isChinaMajorRoad(element) {
  const tags = element?.tags ?? element ?? {};
  return majorRoadBoundaryStyle && chinaMajorHighways.has(tags.highway) && !["yes", "true"].includes(tags.area);
}
const sourceEntries = new Set(await fs.readdir(sourceDir));
function hasCompletePartSet(area) {
  const expected = Math.ceil((area.bbox[2] - area.bbox[0]) / 0.004 - 1e-8)
    * Math.ceil((area.bbox[3] - area.bbox[1]) / 0.005 - 1e-8);
  for (let index = 1; index <= expected; index += 1) {
    if (!sourceEntries.has(`${area.id}.part-${String(index).padStart(2, "0")}.json.gz`)) return false;
  }
  return true;
}
const activeAreas = areas.filter((area) => area.enabled !== false && area.styleFamily === styleFamily
  && (sourceEntries.has(`${area.id}.json.gz`) || hasCompletePartSet(area)));
const partialParents = new Set(partialAreas.map((area) => area.sourceParentId).filter(Boolean));
const missingGrowthAreas = growthAreas.filter((area) => area.styleFamily === styleFamily && !sourceEntries.has(`${area.id}.json.gz`) && !partialParents.has(area.id));
if (missingGrowthAreas.length) console.warn(`${styleFamily}: skipping ${missingGrowthAreas.length} growth areas without a complete extract; rerun download-growth-areas.ps1 to continue.`);
const partialActive = partialAreas.filter((area) => area.styleFamily === styleFamily && sourceEntries.has(`${area.id}.json.gz`));
if (partialActive.length) console.warn(`${styleFamily}: using ${partialActive.length} cached partial-coverage tiles from ${new Set(partialActive.map((area) => area.sourceParentId)).size} incomplete source areas.`);
if (!activeAreas.length) throw new Error(`No active areas configured for style family ${styleFamily}`);
function eligibleTemplate(block) {
  if (styleFamily === "europe" && !isEuropeanBlockSizeEligible(block.buildings, block)) return false;
  // Office and industrial footprints can legitimately cover most of a major
  // road block (and overlapping podium/tower polygons can push the summed
  // footprint ratio above 1). Do not apply the residential density ceiling to
  // those two families. China uses the major-road boundary graph too, but its
  // source quality gate remains strict: an over-100% summed footprint ratio is
  // treated as overlap or bad face assignment and is rejected.
  if (stylePurityFamily) {
    const sourceDensityCeiling = lowStitchStyle ? 0.90 : (styleFamilies[styleFamily].blockDensityMax ?? 0.92);
    if (!Number.isFinite(block.density) || block.density < blockDensityMin
      || block.density > sourceDensityCeiling
      || block.area < blockAreaMin || block.area > blockAreaMax
      || !Array.isArray(block.buildings) || block.buildings.length < (styleFamilies[styleFamily].minimumBuildingsPerFace ?? 1)) return false;
    // A major-road face is still a style template, so do not let a few tagged
    // warehouses pull an otherwise residential face into the global office or
    // industrial library.  Generic building=yes is allowed only when the
    // source window itself has strong employment-land evidence (many OSM
    // warehouses and office towers are mapped without a building subtype).
    let typedArea = 0; let residentialArea = 0; let allArea = 0; let typedCount = 0;
    for (const building of block.buildings) {
      const classification = classifyBuilding(building.tags, styleFamily);
      allArea += building.area;
      if (classification.typed) { typedArea += building.area; typedCount += 1; }
      if (classification.residential) residentialArea += building.area;
    }
    // Employment-land templates must not carry explicitly residential
    // footprints into a generated office or industrial block.  A block may
    // still contain generic `building=yes` footprints because OSM often omits
    // the subtype on sheds and podiums, but a mapped apartment/house/terrace
    // is a positive residential signal and is excluded at the template gate.
    // Office and industrial packs must be free of explicitly residential
    // footprints. Traditional commercial streets may contain apartments above
    // shops, so they are governed by the residential coverage threshold below
    // instead of being rejected wholesale.
    if (strictEmploymentStyle && block.buildings.some((building) => classifyBuilding(building.tags, styleFamily).residential)) return false;
    const typedFootprintRatio = typedArea / Math.max(1, allArea);
    const residentialFootprintRatio = residentialArea / Math.max(1, allArea);
    if (majorBoundaryStyle && residentialFootprintRatio > 0.45) return false;
    if (styleFamily === "global-commercial"
      && !traditionalCommercialEvidence(block.buildings, (building) => polygonArea(building.ring), block.area).accepted) return false;
    const metrics = block.styleMetrics ?? {};
    return Number(metrics.typedBuildingRatio) >= stylePurityThresholds.typedBuildingRatio
      && Number(metrics.typedCoverage) >= stylePurityThresholds.typedCoverage
      && Number(metrics.residentialCoverage) <= stylePurityThresholds.residentialCoverageMax;
  }
  const basic = block.density >= blockDensityMin && block.density <= (styleFamilies[styleFamily].blockDensityMax ?? 0.92)
    && block.area >= blockAreaMin && block.area <= blockAreaMax;
  if (!basic || styleFamily !== "north-america") return basic;
  const landPerBuilding = block.area / Math.max(1, block.buildings.length);
  return block.density <= 0.35 && block.buildings.length >= 4 && landPerBuilding >= 250;
}
const outputDir = path.join(root, "data", styleFamily);
const processOutputDir = path.join(root, "process/qa/build", styleFamily);
const previewDir = path.join(root, "process/qa");
const seedArg = process.argv.find((arg) => arg.startsWith("--seed="));
// An explicit seed is still the reproducibility switch used by dataset builds
// and regression tests.  Interactive generation normally omits it; use a
// fresh nonce in that case so two calls against the same OFMP target cannot
// silently emit the same template/placement sequence.
const explicitSeed = seedArg?.slice("--seed=".length);
const hasExplicitSeed = seedArg !== undefined;
const seedText = hasExplicitSeed ? explicitSeed : `run-${randomUUID()}`;
const densityArg = process.argv.find((arg) => arg.startsWith("--density="));
const density = densityArg ? Number(densityArg.slice("--density=".length)) : styleFamilies[styleFamily].density;
if (!Number.isFinite(density) || density < 0 || density > 1) throw new Error("--density must be between 0 and 1");
const style = { ...styleFamilies[styleFamily], density, family: styleFamily };

await fs.mkdir(outputDir, { recursive: true });
await fs.mkdir(processOutputDir, { recursive: true });
await fs.mkdir(previewDir, { recursive: true });

function rngFor(text) {
  let state = 2166136261;
  for (const character of text) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

const rand = rngFor(seedText);
const round10 = (number) => Math.round(number * 10);
const quantizeRing = (ring) => ring.map((point) => [round10(point.x), round10(point.y)]);
function canonicalQuantizedRing(ring, anchorX = 0, anchorY = 0) {
  const points = quantizeRing(ring).map(([x, y]) => [x - anchorX, y - anchorY]);
  if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
  if (points.length < 3) return JSON.stringify(points);
  let best = null;
  for (const sequence of [points, [...points].reverse()]) {
    for (let start = 0; start < sequence.length; start += 1) {
      const candidate = sequence.slice(start).concat(sequence.slice(0, start))
        .map(([x, y]) => `${x},${y}`).join(";");
      if (best === null || candidate < best) best = candidate;
    }
  }
  return best;
}
function templateGeometrySignature(block) {
  const [anchorX = 0, anchorY = 0] = quantizeRing(block.ring)[0] ?? [];
  const buildingShapes = block.buildings.map((building) => canonicalQuantizedRing(building.ring, anchorX, anchorY)).sort();
  return `${canonicalQuantizedRing(block.ring, anchorX, anchorY)}#${buildingShapes.join("|")}`;
}
const dequantizeRing = (ring) => ring.map(([x, y]) => ({ x: x / 10, y: y / 10 }));
const bboxToBox = (bbox, origin) => {
  const [south, west, north, east] = bbox;
  const corners = [project(west, south, origin), project(east, south, origin), project(east, north, origin), project(west, north, origin)];
  return bounds(corners);
};

async function readExtract(area) {
  const entries = await fs.readdir(sourceDir);
  const partNames = entries.filter((name) => name.startsWith(`${area.id}.part-`) && name.endsWith(".json.gz")).sort();
  if (partNames.length) {
    const expectedParts = Math.ceil((area.bbox[2] - area.bbox[0]) / 0.004 - 1e-8) * Math.ceil((area.bbox[3] - area.bbox[1]) / 0.005 - 1e-8);
    if (partNames.length < expectedParts) throw new Error(`${area.id}: incomplete tiled extract (${partNames.length}/${expectedParts} parts); refusing a partial training or holdout area`);
    const extracts = await Promise.all(partNames.map(async (name) => JSON.parse(gunzipSync(await fs.readFile(path.join(sourceDir, name))).toString("utf8"))));
    const elements = new Map();
    for (const extract of extracts) for (const element of extract.elements ?? []) elements.set(`${element.type}/${element.id}`, element);
    return { ...extracts[0], elements: [...elements.values()], sourceTimestamps: [...new Set(extracts.map((extract) => extract.osm3s?.timestamp_osm_base).filter(Boolean))], sourceParts: partNames };
  }
  const gzPath = path.join(sourceDir, `${area.id}.json.gz`);
  const rawPath = path.join(sourceDir, `${area.id}.json`);
  try {
    return JSON.parse(gunzipSync(await fs.readFile(gzPath)).toString("utf8"));
  } catch {
    return JSON.parse(await fs.readFile(rawPath, "utf8"));
  }
}

function localWay(element, frame) {
  if (!element.geometry?.length) return [];
  return element.geometry.map((point) => project(point.lon, point.lat, frame.origin));
}

function footprintStats(ring) {
  const box = bounds(ring);
  const width = box.maxX - box.minX;
  const height = box.maxY - box.minY;
  return { area: polygonArea(ring), width: Math.min(width, height), length: Math.max(width, height), aspect: Math.max(width, height) / Math.max(0.01, Math.min(width, height)) };
}

function cleanBuildingways(elements, frame) {
  const accepted = [];
  const rejected = {};
  const reject = (why) => { rejected[why] = (rejected[why] ?? 0) + 1; };
  // Commercial and industrial footprints can be warehouses, podiums, or
  // office towers whose mapped area is far above a detached-house parcel.
  // Keep those real shapes; the residential limits would silently discard
  // the very buildings these two families are meant to model.
  const maximumBuildingArea = stylePurityFamily ? 100_000 : (styleFamily === "europe" ? styleFamilies.europe.maximumBuildingArea : 5_000);
  const maximumBuildingLength = stylePurityFamily ? 420 : (styleFamily === "europe" ? styleFamilies.europe.maximumBuildingLength : 120);
  for (const element of elements) {
    if (!element.tags?.building) continue;
    if (!element.geometry || element.geometry.length < 4 || !element.nodes || element.nodes[0] !== element.nodes.at(-1)) { reject("not_closed_polygon"); continue; }
    const raw = localWay(element, frame);
    const ring = cleanRing(raw, 0.015);
    if (ring.length < 4 || selfIntersects(ring)) { reject("invalid_ring"); continue; }
    const metrics = footprintStats(ring);
    if (metrics.area < 2 || metrics.area > maximumBuildingArea) { reject("area_outside_style_limit"); continue; }
    if (metrics.width < 1 || metrics.length < 2 || metrics.length > maximumBuildingLength || metrics.aspect > 30) { reject("footprint_dimensions"); continue; }
    accepted.push({
      osmId: element.id,
      tags: element.tags,
      ring,
      centroid: polygonCentroid(ring),
      ...metrics,
    });
  }
  return { accepted, rejected };
}

function sourceStyleEvidence(elements, frame) {
  if (!stylePurityFamily) return {};
  const sourceArea = Math.max(1, (frame.box.maxX - frame.box.minX) * (frame.box.maxY - frame.box.minY));
  let typedArea = 0; let residentialArea = 0; let allArea = 0; let typedCount = 0; let residentialCount = 0; let contextCount = 0; let contextArea = 0;
  for (const element of elements) {
    const tags = element.tags ?? {};
    const classification = classifyBuilding(tags, styleFamily);
    if (classification.context) contextCount += 1;
    if (tags.building && element.geometry?.length >= 4) {
      const ring = localWay(element, frame);
      const area = polygonArea(ring);
      allArea += area;
      if (classification.typed) { typedArea += area; typedCount += 1; }
      if (classification.residential) { residentialArea += area; residentialCount += 1; }
    } else if (classification.context && element.geometry?.length >= 4) {
      contextArea += polygonArea(localWay(element, frame));
    }
  }
  return { typedCount, residentialCount, typedFootprintRatio: typedArea / Math.max(1, allArea), residentialFootprintRatio: residentialArea / Math.max(1, allArea), contextCount, contextAreaRatio: contextArea / sourceArea };
}

function styleContextRings(elements, frame) {
  return elements.filter((element) => {
    const tags = element.tags ?? {};
    if (tags.building || !element.geometry?.length || element.nodes?.[0] !== element.nodes?.at(-1)) return false;
    if (styleFamily === "global-office") return Boolean(tags.office)
      || tags.commercial === "office"
      || (tags.landuse === "commercial" && (Number(tags["building:levels"]) >= 8 || Number.parseFloat(tags.height) >= 28));
    if (styleFamily === "global-commercial") return ["commercial", "retail"].includes(tags.landuse)
      || Boolean(tags.shop) || tags.amenity === "marketplace";
    if (styleFamily === "global-mixed-residential") return ["residential", "apartments"].includes(tags.landuse);
    return ["industrial", "quarry", "extraction"].includes(tags.landuse)
      || Boolean(tags.industrial) || ["works", "storage_tank", "silo", "depot"].includes(tags.man_made)
      || Boolean(tags.craft) || Boolean(tags.power);
  }).map((element) => localWay(element, frame)).filter((ring) => ring.length >= 4);
}

function styleMetricsForBuildings(buildings, contextRings, blockArea) {
  let typedCount = 0; let typedArea = 0; let contextualCount = 0; let contextualArea = 0; let residentialArea = 0;
  for (const building of buildings) {
    const classification = classifyBuilding(building.tags, styleFamily);
    const inContext = contextRings.some((ring) => pointInRing(building.centroid, ring)
      || building.ring.some((point) => pointInRing(point, ring))
      || polygonsOverlap(building.ring, ring));
    if (classification.residential) residentialArea += building.area;
    if (classification.typed) { typedCount += 1; typedArea += building.area; }
    else if (inContext && !classification.residential) { contextualCount += 1; contextualArea += building.area; }
  }
  const totalArea = buildings.reduce((sum, building) => sum + building.area, 0);
  return {
    explicitTypedCount: typedCount,
    contextualTypedCount: contextualCount,
    typedBuildingCount: typedCount + contextualCount,
    typedBuildingRatio: (typedCount + contextualCount) / Math.max(1, buildings.length),
    typedCoverage: (typedArea + contextualArea) / Math.max(1, blockArea),
    typedFootprintRatio: (typedArea + contextualArea) / Math.max(1, totalArea),
    residentialCoverage: residentialArea / Math.max(1, blockArea),
    residentialFootprintRatio: residentialArea / Math.max(1, totalArea),
  };
}

function roadWay(element, options = {}) {
  const tags = element.tags ?? {};
  if (majorRoadBoundaryStyle && !options.includeLocalRoads) return isChinaMajorRoad(element);
  const highway = tags.highway;
  if (styleFamily === "global-commercial") {
    if (!commercialBoundaryHighways.has(highway) || ["yes", "true"].includes(tags.area)) return false;
    return highway !== "service" || !["driveway", "drive-through", "emergency_access"].includes(tags.service);
  }
  const mainRoad = new Set(["primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link", "residential", "living_street", "unclassified", "road", "pedestrian"]);
  if (mainRoad.has(highway)) return !["yes", "true"].includes(tags.area);
  // All-road styles keep service lanes and parking aisles in the planar block
  // graph. Private driveways, drive-throughs and emergency-access traces are
  // too local to define a separate block face. Major-road-only styles return
  // earlier and use only tertiary-and-above roads.
  if (highway === "service") return !["driveway", "drive-through", "emergency_access"].includes(tags.service);
  return false;
}

function usableBoundaryWay(element, options = {}) {
  const tags = element.tags ?? {};
  if (roadWay(element, options)) return true;
  if (tags.railway && new Set(["rail", "light_rail", "tram", "subway", "narrow_gauge"]).has(tags.railway)) {
    return !tags.abandoned && !tags.construction;
  }
  if (tags.waterway && new Set(["river", "canal", "stream"]).has(tags.waterway)) return true;
  if ((tags.natural === "water" || tags.landuse === "reservoir" || tags.landuse === "basin" || tags.waterway === "riverbank") && element.nodes?.[0] === element.nodes?.at(-1)) return true;
  return false;
}

function clipBoundaryGraph(elements, frame, options = {}) {
  const nodePoints = new Map();
  const adjacency = new Map();
  const edgeKeys = new Set();
  let segments = [];
  let wayCount = 0;
  let segmentCount = 0;
  const pointKey = (point) => `p:${Math.round(point.x * 20)}:${Math.round(point.y * 20)}`;
  const addEdge = (aKey, a, bKey, b) => {
    if (aKey === bKey || distance(a, b) < 1.6) return;
    const key = aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    nodePoints.set(aKey, a);
    nodePoints.set(bKey, b);
    if (!adjacency.has(aKey)) adjacency.set(aKey, new Set());
    if (!adjacency.has(bKey)) adjacency.set(bKey, new Set());
    adjacency.get(aKey).add(bKey);
    adjacency.get(bKey).add(aKey);
    segmentCount += 1;
  };
  for (const element of elements) {
    if (!usableBoundaryWay(element, options) || !element.geometry || !element.nodes || element.geometry.length !== element.nodes.length) continue;
    const coordinates = localWay(element, frame);
    let used = false;
    for (let i = 0; i < coordinates.length - 1; i += 1) {
      const clipped = segmentBoxIntersection(coordinates[i], coordinates[i + 1], frame.box);
      if (!clipped || distance(clipped.start, clipped.end) < 1.6) continue;
      segments.push({
        wayId: element.id,
        tags: element.tags ?? {},
        start: clipped.start,
        end: clipped.end,
        cuts: [
          { t: 0, point: clipped.start, key: pointKey(clipped.start) },
          { t: 1, point: clipped.end, key: pointKey(clipped.end) },
        ],
      });
      used = true;
    }
    if (used) wayCount += 1;
  }

  // A divided arterial is commonly mapped as two parallel ways with the same
  // name/ref. Treating both carriageways as independent polygon edges creates
  // narrow sliver faces and consumes the face walk before it reaches the real
  // block boundary. Collapse only same-named/ref, nearly parallel, overlapping
  // major-road segments; unnamed roads and different corridors remain intact.
  let collapsedParallelRoadSegments = 0;
  if (majorBoundaryStyle && segments.length > 1) {
    const corridorGroups = new Map();
    for (const segment of segments) {
      if (!segment.tags?.highway) continue;
      const label = segment.tags.name ?? segment.tags.ref;
      if (!label) continue;
      const key = `${segment.tags.highway}|${label}`;
      const group = corridorGroups.get(key) ?? [];
      group.push(segment);
      corridorGroups.set(key, group);
    }
    const removed = new Set();
    const directionDifference = (first, second) => {
      const firstAngle = Math.atan2(first.end.y - first.start.y, first.end.x - first.start.x);
      const secondAngle = Math.atan2(second.end.y - second.start.y, second.end.x - second.start.x);
      let difference = Math.abs(firstAngle - secondAngle) % Math.PI;
      if (difference > Math.PI / 2) difference = Math.PI - difference;
      return difference;
    };
    const projectedOverlap = (first, second) => {
      const dx = first.end.x - first.start.x;
      const dy = first.end.y - first.start.y;
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) return 0;
      const ux = dx / length;
      const uy = dy / length;
      const projectAlong = (point) => point.x * ux + point.y * uy;
      const firstMin = Math.min(projectAlong(first.start), projectAlong(first.end));
      const firstMax = Math.max(projectAlong(first.start), projectAlong(first.end));
      const secondMin = Math.min(projectAlong(second.start), projectAlong(second.end));
      const secondMax = Math.max(projectAlong(second.start), projectAlong(second.end));
      return Math.max(0, Math.min(firstMax, secondMax) - Math.max(firstMin, secondMin)) / Math.max(1, Math.min(firstMax - firstMin, secondMax - secondMin));
    };
    for (const group of corridorGroups.values()) {
      for (let firstIndex = 0; firstIndex < group.length; firstIndex += 1) {
        const first = group[firstIndex];
        if (removed.has(first)) continue;
        for (let secondIndex = firstIndex + 1; secondIndex < group.length; secondIndex += 1) {
          const second = group[secondIndex];
          if (removed.has(second) || directionDifference(first, second) > Math.PI / 15) continue;
          const exactDuplicate = Math.min(
            pointSegmentDistance(second.start, first.start, first.end),
            pointSegmentDistance(second.end, first.start, first.end),
            pointSegmentDistance(first.start, second.start, second.end),
            pointSegmentDistance(first.end, second.start, second.end),
          ) < 2;
          const oneWayPair = [first.tags.oneway, second.tags.oneway]
            .every((value) => ["yes", "true", "1", "-1"].includes(String(value)));
          if (!exactDuplicate && !oneWayPair) continue;
          const separation = Math.min(
            pointSegmentDistance(second.start, first.start, first.end),
            pointSegmentDistance(second.end, first.start, first.end),
            pointSegmentDistance(first.start, second.start, second.end),
            pointSegmentDistance(first.end, second.start, second.end),
          );
          if (separation > 14 || projectedOverlap(first, second) < 0.55) continue;
          const firstLength = distance(first.start, first.end);
          const secondLength = distance(second.start, second.end);
          removed.add(secondLength <= firstLength ? second : first);
          collapsedParallelRoadSegments += 1;
          if (removed.has(first)) break;
        }
      }
    }
    if (removed.size) segments = segments.filter((segment) => !removed.has(segment));
  }

  // OSM ways sometimes cross geometrically without sharing a node ID. Split such
  // intersections before polygonizing, while leaving grade-separated crossings apart.
  const cellSize = 24;
  const grid = new Map();
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const minX = Math.floor(Math.min(segment.start.x, segment.end.x) / cellSize);
    const maxX = Math.floor(Math.max(segment.start.x, segment.end.x) / cellSize);
    const minY = Math.floor(Math.min(segment.start.y, segment.end.y) / cellSize);
    const maxY = Math.floor(Math.max(segment.start.y, segment.end.y) / cellSize);
    for (let x = minX; x <= maxX; x += 1) for (let y = minY; y <= maxY; y += 1) {
      const key = `${x}:${y}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(index);
    }
  }
  const testedPairs = new Set();
  for (const indexes of grid.values()) {
    for (let i = 0; i < indexes.length; i += 1) for (let j = i + 1; j < indexes.length; j += 1) {
      const firstIndex = Math.min(indexes[i], indexes[j]);
      const secondIndex = Math.max(indexes[i], indexes[j]);
      const pairKey = `${firstIndex}:${secondIndex}`;
      if (testedPairs.has(pairKey)) continue;
      testedPairs.add(pairKey);
      const first = segments[firstIndex];
      const second = segments[secondIndex];
      if (first.wayId === second.wayId) continue;
      const gradeSeparated = (segment) => {
        const tags = segment.tags;
        return (tags.bridge && tags.bridge !== "no") || (tags.tunnel && tags.tunnel !== "no") || tags.layer && Number(tags.layer) !== 0;
      };
      if (gradeSeparated(first) || gradeSeparated(second)) continue;
      const t = intersectionFraction(first.start, first.end, second.start, second.end);
      if (t === null) continue;
      const u = intersectionFraction(second.start, second.end, first.start, first.end);
      if (u === null) continue;
      const point = { x: first.start.x + (first.end.x - first.start.x) * t, y: first.start.y + (first.end.y - first.start.y) * t };
      const key = pointKey(point);
      first.cuts.push({ t, point, key });
      second.cuts.push({ t: u, point, key });
    }
  }
  for (const segment of segments) {
    segment.cuts.sort((a, b) => a.t - b.t);
    const cuts = segment.cuts.filter((cut, index) => index === 0 || cut.t - segment.cuts[index - 1].t > 1e-7);
    for (let index = 0; index < cuts.length - 1; index += 1) {
      addEdge(cuts[index].key, cuts[index].point, cuts[index + 1].key, cuts[index + 1].point);
    }
  }
  const ordered = new Map();
  for (const [node, neighbors] of adjacency) {
    ordered.set(node, [...neighbors].sort((a, b) => {
      const p = nodePoints.get(node);
      const pa = nodePoints.get(a);
      const pb = nodePoints.get(b);
      return Math.atan2(pa.y - p.y, pa.x - p.x) - Math.atan2(pb.y - p.y, pb.x - p.x);
    }));
  }
  return { adjacency: ordered, nodePoints, wayCount, segmentCount, nodedIntersections: testedPairs.size, collapsedParallelRoadSegments };
}

function extractFaces(graph, frame) {
  const used = new Set();
  const faces = [];
  const maxFaceArea = stylePurityFamily ? blockAreaMax : 24_000;
  const maxFaceLength = majorBoundaryStyle ? 900 : mixedResidentialStyle ? 500 : 190;
  const dirKey = (a, b) => `${a}\0${b}`;
  for (const [startA, neighbors] of graph.adjacency) {
    for (const startB of neighbors) {
      if (used.has(dirKey(startA, startB))) continue;
      const ring = [];
      let a = startA;
      let b = startB;
      let closed = false;
      for (let step = 0; step < 20_000; step += 1) {
        const key = dirKey(a, b);
        if (used.has(key)) break;
        used.add(key);
        ring.push(graph.nodePoints.get(a));
        const outgoing = graph.adjacency.get(b) ?? [];
        const reverseIndex = outgoing.indexOf(a);
        if (reverseIndex < 0 || !outgoing.length) break;
        const next = outgoing[(reverseIndex - 1 + outgoing.length) % outgoing.length];
        a = b;
        b = next;
        if (a === startA && b === startB) { closed = true; break; }
      }
      if (!closed || ring.length < 4) continue;
      ring.push({ ...ring[0] });
      const cleaned = cleanRing(ring, 0.08);
      const area = signedArea(cleaned);
      if (area <= 80 || Math.abs(area) > maxFaceArea || selfIntersects(cleaned)) continue;
      const box = bounds(cleaned);
      const width = box.maxX - box.minX;
      const height = box.maxY - box.minY;
      const smallest = Math.min(width, height);
      const largest = Math.max(width, height);
      if (smallest < 7 || largest > maxFaceLength) continue;
      if (box.minX - frame.box.minX < 0.8 || box.minY - frame.box.minY < 0.8 || frame.box.maxX - box.maxX < 0.8 || frame.box.maxY - box.maxY < 0.8) continue;
      faces.push({ ring: cleaned, area, centroid: polygonCentroid(cleaned), bounds: box });
    }
  }
  return faces;
}

function stableHash(text) {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16);
}

function polygonsOverlap(a, b) {
  const aBox = bounds(a);
  const bBox = bounds(b);
  if (aBox.maxX <= bBox.minX || bBox.maxX <= aBox.minX || aBox.maxY <= bBox.minY || bBox.maxY <= aBox.minY) return false;
  for (let i = 0; i < a.length - 1; i += 1) {
    for (let j = 0; j < b.length - 1; j += 1) {
      if (segmentsIntersect(a[i], a[i + 1], b[j], b[j + 1])) return true;
    }
  }
  return pointInRing(a[0], b) || pointInRing(b[0], a);
}

function closestPointOnSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  return { x: start.x + dx * fraction, y: start.y + dy * fraction };
}

function pointSegmentDistance(point, start, end) {
  return distance(point, closestPointOnSegment(point, start, end));
}

function pointToRingDistance(point, ring) {
  let nearest = Infinity;
  for (let index = 0; index < ring.length - 1; index += 1) nearest = Math.min(nearest, pointSegmentDistance(point, ring[index], ring[index + 1]));
  return nearest;
}

// Polygon centroids can fall outside a deeply concave target face. Interior
// recovery needs an anchor that is actually usable for a source sub-face, so
// choose the centroid when it is inside and otherwise take the best point from
// a small deterministic grid. This only changes the placement anchor; source
// building rings remain untouched apart from the existing bounded transform.
function interiorAnchorPoint(ring) {
  const centroid = polygonCentroid(ring);
  const box = bounds(ring);
  if (pointInRing(centroid, ring)) return centroid;
  let best = null;
  const steps = 40;
  for (let yIndex = 0; yIndex <= steps; yIndex += 1) {
    const y = box.minY + (box.maxY - box.minY) * yIndex / steps;
    for (let xIndex = 0; xIndex <= steps; xIndex += 1) {
      const x = box.minX + (box.maxX - box.minX) * xIndex / steps;
      const point = { x, y };
      if (!pointInRing(point, ring)) continue;
      const depth = pointToRingDistance(point, ring);
      if (!best || depth > best.depth) best = { point, depth };
    }
  }
  return best?.point ?? centroid;
}

function mappedTemplateRing(template, target, scale, angle) {
  const sourceCenter = template.centroid;
  const targetCenter = target.centroid;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return template.ring.map((point) => {
    const x = (point.x - sourceCenter.x) * scale;
    const y = (point.y - sourceCenter.y) * scale;
    return {
      x: targetCenter.x + x * cosine - y * sine,
      y: targetCenter.y + x * sine + y * cosine,
    };
  });
}

function boundaryFitMetrics(mappedRing, targetRing, targetArea) {
  const vertices = mappedRing.slice(0, -1);
  if (!vertices.length) return { outsideRatio: 1, outsideDistance: 1, penalty: 1 };
  // pointInRing intentionally treats a point exactly on the boundary as
  // outside. That made a geometrically identical source/target ring fail the
  // outside-vertex gate whenever their vertices coincided. Count only points
  // that are both outside and measurably separated from the target boundary.
  // The tolerance covers decimetre quantization and projection round trips;
  // final building containment remains a separate, strict placement check.
  const boundaryTolerance = 0.20;
  const outside = vertices.filter((point) => !pointInRing(point, targetRing)
    && pointToRingDistance(point, targetRing) > boundaryTolerance);
  const outsideDistance = outside.length
    ? outside.reduce((sum, point) => sum + pointToRingDistance(point, targetRing), 0) / outside.length
    : 0;
  const normalizedDistance = outsideDistance / Math.max(1, Math.sqrt(targetArea));
  const outsideRatio = outside.length / vertices.length;
  return {
    outsideRatio,
    outsideDistance,
    penalty: outsideRatio * 0.75 + Math.min(1, normalizedDistance) * 0.25,
  };
}

function sampleClosedRing(ring, count = 72) {
  const lengths = [];
  let perimeter = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const length = distance(ring[index], ring[index + 1]);
    lengths.push(length);
    perimeter += length;
  }
  if (perimeter < 0.01) return [];
  const samples = [];
  for (let sampleIndex = 0; sampleIndex < count; sampleIndex += 1) {
    let along = perimeter * sampleIndex / count;
    let edgeIndex = 0;
    while (edgeIndex < lengths.length - 1 && along > lengths[edgeIndex]) {
      along -= lengths[edgeIndex];
      edgeIndex += 1;
    }
    const ratio = lengths[edgeIndex] < 1e-8 ? 0 : along / lengths[edgeIndex];
    samples.push({
      x: ring[edgeIndex].x + (ring[edgeIndex + 1].x - ring[edgeIndex].x) * ratio,
      y: ring[edgeIndex].y + (ring[edgeIndex + 1].y - ring[edgeIndex].y) * ratio,
    });
  }
  return samples;
}

function symmetricBoundaryFitMetrics(mappedRing, targetRing, targetArea) {
  const sourceSamples = sampleClosedRing(mappedRing);
  const targetSamples = sampleClosedRing(targetRing);
  if (!sourceSamples.length || !targetSamples.length) return { sourceP90: Infinity, targetP90: Infinity, p90: Infinity, penalty: Infinity };
  const nearestDistances = (samples, otherRing) => samples.map((point) => pointToRingDistance(point, otherRing)).sort((a, b) => a - b);
  const percentile = (values, fraction) => values[Math.min(values.length - 1, Math.floor((values.length - 1) * fraction))] ?? Infinity;
  const sourceDistances = nearestDistances(sourceSamples, targetRing);
  const targetDistances = nearestDistances(targetSamples, mappedRing);
  const scale = Math.max(1, Math.sqrt(targetArea));
  const sourceP90 = percentile(sourceDistances, 0.90) / scale;
  const targetP90 = percentile(targetDistances, 0.90) / scale;
  const sourceMedian = percentile(sourceDistances, 0.50) / scale;
  const targetMedian = percentile(targetDistances, 0.50) / scale;
  // Both directions matter: source-to-target catches protruding edges, and
  // target-to-source catches missing notches or omitted target boundary runs.
  // The 90th percentile prevents one short bad edge from disappearing inside
  // a low whole-ring RMS while remaining robust to a single mapped corner.
  return {
    sourceP90,
    targetP90,
    p90: Math.max(sourceP90, targetP90),
    median: (sourceMedian + targetMedian) / 2,
    penalty: Math.max(sourceP90, targetP90) * 0.82 + (sourceMedian + targetMedian) * 0.09,
  };
}

function layoutFitMetrics(template, target, scale, angle) {
  const sourceCenter = template.centroid;
  const targetCenter = target.centroid;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const sourceBuildings = template.buildings.length > 90 ? template.buildings.slice(0, 90) : template.buildings;
  const rings = sourceBuildings.map((building) => building.ring.map((point) => {
    const x = (point.x - sourceCenter.x) * scale;
    const y = (point.y - sourceCenter.y) * scale;
    return {
      x: targetCenter.x + x * cosine - y * sine,
      y: targetCenter.y + x * sine + y * cosine,
    };
  }));
  if (!rings.length) return { outsideCentroidRatio: 0, overlapRatio: 0, penalty: 0 };
  const outsideCentroidRatio = rings.filter((ring) => !pointInRing(polygonCentroid(ring), target.ring)).length / rings.length;
  const vertexCount = rings.reduce((sum, ring) => sum + Math.max(0, ring.length - 1), 0);
  const outsideVertexCount = rings.reduce((sum, ring) => sum + ring.slice(0, -1).filter((point) => !pointInRing(point, target.ring)).length, 0);
  const outsideVertexRatio = outsideVertexCount / Math.max(1, vertexCount);
  // A source outline can register closely while individual source buildings
  // still fall across a target boundary or an internal road. addIfValid()
  // rejects those footprints completely, so the outline-only metrics above
  // can overestimate how much of the source block will survive. Measure the
  // same whole-footprint conditions used by placement and use them during
  // matching. This prevents a sparse, clipped direct match from winning over
  // a source block whose buildings actually fit the target face.
  const outsideBuildingRatio = rings.filter((ring) => !ring.every((point) => pointInRing(point, target.ring))).length / rings.length;
  const clearanceLines = (target.clearanceLines ?? []).filter((line) => line.collisionEligible !== false);
  const collisionLines = clearanceLines.filter((line) => line.collisionEligible !== false);
  const roadConflictRatio = collisionLines.length
    ? rings.filter((ring) => collisionLines.some((line) => polylineToPolygonDistance(line.points, ring) <= 0.05)).length / rings.length
    : 0;
  let overlapPairs = 0;
  for (let first = 0; first < rings.length; first += 1) {
    const firstBox = bounds(rings[first]);
    for (let second = first + 1; second < rings.length; second += 1) {
      const secondBox = bounds(rings[second]);
      if (firstBox.maxX <= secondBox.minX || secondBox.maxX <= firstBox.minX || firstBox.maxY <= secondBox.minY || secondBox.maxY <= firstBox.minY) continue;
      if (polygonsOverlap(rings[first], rings[second])) overlapPairs += 1;
    }
  }
  const overlapRatio = overlapPairs / Math.max(1, rings.length);
  return {
    outsideCentroidRatio,
    overlapRatio,
    outsideVertexRatio,
    outsideBuildingRatio,
    roadConflictRatio,
    penalty: Math.min(1, outsideVertexRatio * 0.30 + outsideCentroidRatio * 0.18 + outsideBuildingRatio * 0.27 + roadConflictRatio * 0.15 + Math.min(1, overlapRatio) * 0.10),
  };
}

function fitSpecialFootprintInside(ring, targetRing) {
  if (!ring?.length || ring.every((point) => pointInRing(point, targetRing))) return ring;
  const center = polygonCentroid(ring);
  if (!pointInRing(center, targetRing)) return null;
  // Preserve the source building's center and shape. A short bounded shrink
  // is enough to recover small edge-registration errors; sweeping it toward
  // the target centroid moved buildings across the block and produced dozens
  // of needless candidates per footprint.
  for (const factor of [0.98, 0.95, 0.92]) {
    const scaled = ring.map((point) => ({ x: center.x + (point.x - center.x) * factor, y: center.y + (point.y - center.y) * factor }));
    if (polygonContainsRing(targetRing, scaled)) return scaled;
  }
  return null;
}

// When a close block registration leaves a source footprint just across a
// target edge, a bounded translation can recover the same source building
// without clipping its polygon. This is intentionally small: if the source
// footprint needs a larger move, it is rejected rather than fabricated.
function translateFootprintInside(ring, targetRing, options = {}) {
  if (!ring?.length || ring.every((point) => pointInRing(point, targetRing))) return ring;
  const center = polygonCentroid(ring);
  const targetCenter = polygonCentroid(targetRing);
  let dx = targetCenter.x - center.x;
  let dy = targetCenter.y - center.y;
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  dx /= length;
  dy /= length;
  const maxShift = options.maxBoundaryShiftMeters ?? 6;
  const shifts = options.boundaryShiftMeters ?? [0.5, 1, 2, 3, 4, 6, 8];
  const factors = options.boundaryTranslationScaleFactors ?? [1, 0.98, 0.95, 0.92];
  for (const factor of factors) {
    const scaled = ring.map((point) => ({ x: center.x + (point.x - center.x) * factor, y: center.y + (point.y - center.y) * factor }));
    for (const shift of shifts) {
      if (shift > maxShift) continue;
      const candidate = scaled.map((point) => ({ x: point.x + dx * shift, y: point.y + dy * shift }));
      if (polygonContainsRing(targetRing, candidate)) return candidate;
    }
  }
  return null;
}

function polylineToPolygonDistance(line, polygon) {
  if (line.some((point) => pointInRing(point, polygon))) return 0;
  let nearest = Infinity;
  for (let lineIndex = 0; lineIndex < line.length - 1; lineIndex += 1) {
    for (let ringIndex = 0; ringIndex < polygon.length - 1; ringIndex += 1) {
      const a = line[lineIndex];
      const b = line[lineIndex + 1];
      const c = polygon[ringIndex];
      const d = polygon[ringIndex + 1];
      if (segmentsIntersect(a, b, c, d)) return 0;
      nearest = Math.min(nearest, pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d), pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
    }
  }
  return nearest;
}

function roadConflictVariants(polygon, targetRing, clearanceLines, options = {}) {
  if (!options.fitRoadConflicts || !clearanceLines?.length) return [];
  // A cul-de-sac is a layout signature and, when necessary, a decomposition
  // seam. It is never a reason to scale an authentic source footprint down.
  // Other mapped roads may still use the bounded road-conflict recovery.
  const conflicts = clearanceLines.filter((line) => !line.deadEnd && polylineToPolygonDistance(line.points, polygon) < line.radius);
  if (!conflicts.length) return [];
  const center = polygonCentroid(polygon);
  let awayX = 0;
  let awayY = 0;
  for (const line of conflicts) {
    // Find the nearest local point on a long or bent street to this footprint
    // instead of steering away from the street's overall vertex average.
    let nearestPoint = null;
    let nearestTangent = null;
    let nearestGap = Infinity;
    for (let index = 0; index < line.points.length - 1; index += 1) {
      const start = line.points[index];
      const end = line.points[index + 1];
      const projected = closestPointOnSegment(center, start, end);
      const gap = distance(center, projected);
      if (gap >= nearestGap) continue;
      nearestGap = gap;
      nearestPoint = projected;
      const segmentLength = distance(start, end) || 1;
      nearestTangent = { x: (end.x - start.x) / segmentLength, y: (end.y - start.y) / segmentLength };
    }
    if (!nearestPoint) continue;
    let dx = center.x - nearestPoint.x;
    let dy = center.y - nearestPoint.y;
    let length = Math.hypot(dx, dy);
    if (length < 1e-5 && nearestTangent) {
      dx = -nearestTangent.y;
      dy = nearestTangent.x;
      const targetCenter = polygonCentroid(targetRing);
      if (dx * (center.x - targetCenter.x) + dy * (center.y - targetCenter.y) < 0) {
        dx *= -1;
        dy *= -1;
      }
      length = Math.hypot(dx, dy);
    }
    if (length < 1e-5) continue;
    const weight = Math.max(0.25, line.radius);
    awayX += (dx / length) * weight;
    awayY += (dy / length) * weight;
  }
  let awayLength = Math.hypot(awayX, awayY);
  if (awayLength < 1e-5) {
    const targetCenter = polygonCentroid(targetRing);
    awayX = center.x - targetCenter.x;
    awayY = center.y - targetCenter.y;
    awayLength = Math.hypot(awayX, awayY);
  }
  if (awayLength < 1e-5) return [];
  awayX /= awayLength;
  awayY /= awayLength;
  const scaleFactors = options.roadConflictScaleFactors ?? [0.98, 0.95, 0.92];
  const shifts = options.roadConflictShiftMeters ?? [0.8, 1.6, 2.6, 3.8];
  const variants = [];
  for (const factor of scaleFactors) {
    const scaled = polygon.map((point) => ({ x: center.x + (point.x - center.x) * factor, y: center.y + (point.y - center.y) * factor }));
    for (const shift of shifts) {
      const candidate = scaled.map((point) => ({ x: point.x + awayX * shift, y: point.y + awayY * shift }));
      if (!polygonContainsRing(targetRing, candidate)) continue;
      if (clearanceLines.some((line) => polylineToPolygonDistance(line.points, candidate) < line.radius)) continue;
      variants.push(candidate);
    }
  }
  return variants;
}

function overlapVariants(polygon, candidates, options = {}) {
  if (options.fitOverlaps === false || !candidates?.length) return [];
  const overlapping = candidates.filter((existing) => polygonsOverlap(existing.ring, polygon));
  if (!overlapping.length) return [];
  const center = polygonCentroid(polygon);
  // A close boundary registration can make two otherwise valid source
  // footprints touch after rotation. Prefer a small translation away from
  // the already placed source footprints, then use a modest proportional
  // shrink as a last resort. This keeps the original footprint topology and
  // avoids silently dropping an entire source building from a dense block.
  let pushX = 0;
  let pushY = 0;
  for (const existing of overlapping) {
    const other = polygonCentroid(existing.ring);
    const dx = center.x - other.x;
    const dy = center.y - other.y;
    const length = Math.hypot(dx, dy) || 1;
    pushX += dx / length;
    pushY += dy / length;
  }
  const pushLength = Math.hypot(pushX, pushY);
  if (pushLength < 1e-5) {
    const targetCenter = options.targetCenter ?? center;
    pushX = center.x - targetCenter.x;
    pushY = center.y - targetCenter.y;
  }
  const normalized = Math.hypot(pushX, pushY) || 1;
  pushX /= normalized;
  pushY /= normalized;
  const factors = options.overlapScaleFactors ?? [1, 0.99, 0.97, 0.95, 0.92];
  const shifts = options.overlapShiftMeters ?? [0.35, 0.7, 1.2, 2, 3];
  const variants = [];
  for (const factor of factors) {
    const scaled = polygon.map((point) => ({
      x: center.x + (point.x - center.x) * factor,
      y: center.y + (point.y - center.y) * factor,
    }));
    for (const shift of shifts) variants.push(scaled.map((point) => ({ x: point.x + pushX * shift, y: point.y + pushY * shift })));
  }
  return variants;
}

function nearestRingPair(firstRing, secondRing) {
  let nearest = { distance: Infinity, first: null, second: null };
  for (let firstIndex = 0; firstIndex < firstRing.length - 1; firstIndex += 1) {
    const a = firstRing[firstIndex];
    const b = firstRing[firstIndex + 1];
    for (let secondIndex = 0; secondIndex < secondRing.length - 1; secondIndex += 1) {
      const c = secondRing[secondIndex];
      const d = secondRing[secondIndex + 1];
      if (segmentsIntersect(a, b, c, d)) return { distance: 0, first: a, second: a };
      for (const point of [a, b]) {
        const projected = closestPointOnSegment(point, c, d);
        const gap = distance(point, projected);
        if (gap < nearest.distance) nearest = { distance: gap, first: point, second: projected };
      }
      for (const point of [c, d]) {
        const projected = closestPointOnSegment(point, a, b);
        const gap = distance(point, projected);
        if (gap < nearest.distance) nearest = { distance: gap, first: projected, second: point };
      }
    }
  }
  return nearest;
}

function nearestAlignedRingPair(firstRing, secondRing, minimumAlignment = Math.cos(25 * Math.PI / 180)) {
  let nearest = { distance: Infinity, first: null, second: null };
  for (let firstIndex = 0; firstIndex < firstRing.length - 1; firstIndex += 1) {
    const a = firstRing[firstIndex];
    const b = firstRing[firstIndex + 1];
    const firstLength = distance(a, b);
    if (firstLength < 1.2) continue;
    const firstUnit = { x: (b.x - a.x) / firstLength, y: (b.y - a.y) / firstLength };
    for (let secondIndex = 0; secondIndex < secondRing.length - 1; secondIndex += 1) {
      const c = secondRing[secondIndex];
      const d = secondRing[secondIndex + 1];
      const secondLength = distance(c, d);
      if (secondLength < 1.2) continue;
      const secondUnit = { x: (d.x - c.x) / secondLength, y: (d.y - c.y) / secondLength };
      if (Math.abs(firstUnit.x * secondUnit.x + firstUnit.y * secondUnit.y) < minimumAlignment) continue;
      if (segmentsIntersect(a, b, c, d)) return { distance: 0, first: a, second: a };
      for (const point of [a, b]) {
        const projected = closestPointOnSegment(point, c, d);
        const gap = distance(point, projected);
        if (gap < nearest.distance) nearest = { distance: gap, first: point, second: projected };
      }
      for (const point of [c, d]) {
        const projected = closestPointOnSegment(point, a, b);
        const gap = distance(point, projected);
        if (gap < nearest.distance) nearest = { distance: gap, first: projected, second: point };
      }
    }
  }
  return nearest;
}

function findInteriorDeadEndWays(elements, frame, blockRing) {
  const ways = elements.filter((element) => element.type === "way" && element.tags?.highway && element.nodes?.length >= 2 && element.geometry?.length === element.nodes.length);
  const nodeWayCount = new Map();
  for (const way of ways) for (const nodeId of new Set(way.nodes)) nodeWayCount.set(nodeId, (nodeWayCount.get(nodeId) ?? 0) + 1);
  const mainRoads = new Set(["residential", "living_street", "unclassified", "tertiary", "tertiary_link", "road"]);
  return ways.filter((way) => {
    if (way.nodes[0] === way.nodes.at(-1)) return false;
    if (way.tags.highway === "service" && !["alley", "driveway"].includes(way.tags.service)) return false;
    if (way.tags.highway !== "service" && !mainRoads.has(way.tags.highway)) return false;
    const line = localWay(way, frame);
    if (line.slice(1).reduce((sum, point, index) => sum + distance(line[index], point), 0) < 8) return false;
    return [0, way.nodes.length - 1].some((index) => {
      if (nodeWayCount.get(way.nodes[index]) !== 1) return false;
      const point = project(way.geometry[index].lon, way.geometry[index].lat, frame.origin);
      return pointInRing(point, blockRing) && pointToRingDistance(point, blockRing) > 3;
    });
  });
}

// Keep a compact source signature for cul-de-sacs. The full road graph is not
// part of a distributable building template, but these lines are the one
// internal feature that can change which complete source face is plausible.
// They are stored only as relative geometry and a dead-end bit; no road names
// or geographic coordinates are carried into the pack.
function sourceDeadEndLines(elements, frame, blockRing) {
  const ways = findInteriorDeadEndWays(elements, frame, blockRing);
  const lines = [];
  for (const way of ways) {
    const projected = localWay(way, frame);
    const clipped = clipPolylineInsideRing(projected, blockRing);
    for (const piece of clipped) {
      if (piece.points.length >= 2) lines.push({ wayId: way.id, points: piece.points, deadEnd: true });
    }
  }
  return lines;
}

function findRelevantAlleyWays(elements, frame, blockRing) {
  const alleys = [];
  for (const way of elements) {
    if (way.type !== "way" || way.tags?.highway !== "service" || way.tags?.service !== "alley" || !way.geometry || way.geometry.length < 2) continue;
    const line = localWay(way, frame);
    let length = 0;
    for (let index = 0; index < line.length - 1; index += 1) {
      const start = line[index];
      const end = line[index + 1];
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      if (pointInRing(midpoint, blockRing) || pointToRingDistance(midpoint, blockRing) <= 1.8) length += distance(start, end);
    }
    if (length >= 5) alleys.push({ id: way.id, length });
  }
  return alleys.sort((a, b) => b.length - a.length);
}

function intersectionFraction(a, b, c, d) {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-9) return null;
  const qx = c.x - a.x;
  const qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / denominator;
  const u = (qx * ry - qy * rx) / denominator;
  return t >= -1e-8 && t <= 1 + 1e-8 && u >= -1e-8 && u <= 1 + 1e-8 ? Math.max(0, Math.min(1, t)) : null;
}

function clipPolylineInsideRing(line, ring) {
  const pieces = [];
  for (let index = 0; index < line.length - 1; index += 1) {
    const a = line[index];
    const b = line[index + 1];
    const cuts = [0, 1];
    for (let edge = 0; edge < ring.length - 1; edge += 1) {
      const fraction = intersectionFraction(a, b, ring[edge], ring[edge + 1]);
      if (fraction !== null) cuts.push(fraction);
    }
    cuts.sort((x, y) => x - y);
    const uniqueCuts = cuts.filter((fraction, i) => i === 0 || fraction - cuts[i - 1] > 1e-7);
    for (let cut = 0; cut < uniqueCuts.length - 1; cut += 1) {
      const t0 = uniqueCuts[cut];
      const t1 = uniqueCuts[cut + 1];
      if (t1 - t0 < 1e-7) continue;
      const pointAt = (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      const start = pointAt(t0);
      const end = pointAt(t1);
      const middle = pointAt((t0 + t1) / 2);
      if (pointInRing(middle, ring) && distance(start, end) >= 0.35) pieces.push({ points: [start, end], segmentIndex: index, t0, t1 });
    }
  }
  return pieces;
}

function mappedRoadWidth(tags) {
  const explicit = Number.parseFloat(String(tags.width ?? "").replace(/[^0-9.]/g, ""));
  if (Number.isFinite(explicit) && explicit >= 0.8 && explicit <= 30) return explicit;
  const highway = tags.highway;
  if (["footway", "path", "cycleway"].includes(highway)) return 1.8;
  if (highway === "pedestrian") return 3.0;
  if (highway === "service") return tags.service === "alley" ? 2.6 : tags.service === "parking_aisle" ? 3.4 : 3.0;
  if (["residential", "living_street", "unclassified", "road"].includes(highway)) return 5.2;
  if (["tertiary", "tertiary_link"].includes(highway)) return 6.0;
  return 7.0;
}

function roadCollisionEligible(tags = {}) {
  const highway = tags.highway;
  const service = tags.service;
  // A mapped line on another level, in a tunnel, or under a covered structure
  // may legitimately pass below a source building. It is still rendered as
  // context, but it must not reject an otherwise valid above-ground footprint.
  const layer = Number.parseFloat(String(tags.layer ?? "0"));
  if ((Number.isFinite(layer) && layer !== 0) || ["yes", "true"].includes(String(tags.tunnel)) || ["yes", "true"].includes(String(tags.covered))) return false;
  // For Japan, Europe and North America every above-ground mapped pedestrian
  // way, cycleway, step, service lane and parking aisle is a real clearance
  // corridor. China, office and industrial styles intentionally use only
  // tertiary-and-above roads to polygonize block boundaries.
  if (["japan", "europe", "north-america"].includes(styleFamily)) return true;
  if (highway === "service" && service === "driveway") return false;
  return true;
}

function findInternalRoadClearances(elements, frame, blockRing) {
  // Major-road-only is a *block boundary* policy.  It must not disable
  // collision checks against mapped lanes inside the block: office and
  // industrial footprints still have to stay out of service roads, paths,
  // alleys, and other lower-class ways that happen to cross the face.
  const lines = [];
  const wayIds = new Set();
  const nodeWayCount = new Map();
  for (const way of elements) {
    if (way.type !== "way" || !way.tags?.highway || !way.nodes?.length) continue;
    for (const nodeId of new Set(way.nodes)) nodeWayCount.set(nodeId, (nodeWayCount.get(nodeId) ?? 0) + 1);
  }
  const localStreets = new Set(["residential", "living_street", "unclassified", "road", "tertiary", "tertiary_link"]);
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (!tags.highway || ["construction", "proposed", "razed"].includes(tags.highway) || tags.area === "yes") continue;
    // Major-road-only families use tertiary and above as their block graph.
    // Do not let a mapped local/service road that happens to run along the
    // polygon edge reject an otherwise valid source footprint in those styles.
    if (majorRoadBoundaryStyle && !isChinaMajorRoad(element)) continue;
    if (!element.geometry || element.geometry.length < 2) continue;
    // Keep internal roads as collision lines for every style.  Only
    // residential families may use them to infer a frontage setback; the
    // global office/industrial families retain their major-road boundary
    // rule without treating every lane as a block edge.
    const frontageEligible = !majorRoadBoundaryStyle
      && (localStreets.has(tags.highway) || (tags.highway === "service" && tags.service === "alley"));
    const projected = localWay(element, frame);
    const clipped = clipPolylineInsideRing(projected, blockRing).filter((line) => {
      const midpoint = { x: (line.points[0].x + line.points[1].x) / 2, y: (line.points[0].y + line.points[1].y) / 2 };
      // A major-road centerline can sit immediately inside the polygonized
      // face because the face is derived from the same road graph.  Keep that
      // segment as a clearance line even when it is closer than the generic
      // 0.7 m interior-road noise threshold; otherwise a source footprint can
      // cross the road at the edge of an office/industrial face.
      return pointInRing(midpoint, blockRing)
        && (tags.highway === "service" && tags.service === "alley"
          || majorBoundaryStyle
          || pointToRingDistance(midpoint, blockRing) > 0.7);
    });
    if (!clipped.length) continue;
    const centerlineRadius = mappedRoadWidth(tags) / 2 + Math.min(style.laneSideClearanceMeters, 0.25);
    for (const piece of clipped) {
      const hasNodeIds = Array.isArray(element.nodes) && element.nodes.length === element.geometry.length;
      const startNodeId = hasNodeIds && piece.t0 <= 1e-7 ? element.nodes[piece.segmentIndex] : null;
      const endNodeId = hasNodeIds && piece.t1 >= 1 - 1e-7 ? element.nodes[piece.segmentIndex + 1] : null;
      const endpointClearance = (nodeId, isWayEnd, clippedAtBoundary, segmentIndex) => {
        if (clippedAtBoundary) return 2.5;
        if (nodeId === null) return 0;
        const degree = nodeWayCount.get(nodeId) ?? 0;
        if (degree >= 2) return 4;
        if (isWayEnd) return 5;
        if (segmentIndex > 0 && segmentIndex < projected.length - 1) {
          const before = projected[segmentIndex - 1];
          const vertex = projected[segmentIndex];
          const after = projected[segmentIndex + 1];
          const incomingLength = distance(before, vertex);
          const outgoingLength = distance(vertex, after);
          if (incomingLength > 0.1 && outgoingLength > 0.1) {
            const dot = ((before.x - vertex.x) * (after.x - vertex.x) + (before.y - vertex.y) * (after.y - vertex.y)) / (incomingLength * outgoingLength);
            const turnDegrees = 180 - Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
            if (turnDegrees >= 28) return 2.5;
          }
        }
        return 0;
      };
      lines.push({
        points: piece.points,
        radius: centerlineRadius,
        wayId: element.id,
        highway: tags.highway,
        service: tags.service ?? null,
        collisionEligible: roadCollisionEligible(tags),
        frontageEligible,
        startClearanceMeters: endpointClearance(startNodeId, piece.segmentIndex === 0, piece.t0 > 1e-7, piece.segmentIndex),
        endClearanceMeters: endpointClearance(endNodeId, piece.segmentIndex === element.geometry.length - 2, piece.t1 < 1 - 1e-7, piece.segmentIndex + 1),
      });
    }
    wayIds.add(element.id);
  }
  return { lines, wayIds: [...wayIds] };
}

function findBoundaryRoadClearances(elements, frame, blockRing) {
  const lines = [];
  const boundaryEdges = blockEdges(blockRing, 3);
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (!tags.highway || ["construction", "proposed", "razed"].includes(tags.highway) || tags.area === "yes") continue;
    // The major-road rule controls which ways create polygonized block
    // boundaries.  Placement still needs to see a lower-class way that runs
    // along the edge, otherwise a source-faithful warehouse can sit on top
    // of a mapped service road or footway.
    if (!element.geometry || element.geometry.length < 2) continue;
    const projected = localWay(element, frame);
    for (let index = 0; index < projected.length - 1; index += 1) {
      const roadStart = projected[index];
      const roadEnd = projected[index + 1];
      const roadLength = distance(roadStart, roadEnd);
      if (roadLength < 2) continue;
      const roadUnit = { x: (roadEnd.x - roadStart.x) / roadLength, y: (roadEnd.y - roadStart.y) / roadLength };
      const midpoint = { x: (roadStart.x + roadEnd.x) / 2, y: (roadStart.y + roadEnd.y) / 2 };
      let best = null;
      for (const edge of boundaryEdges) {
        const alignment = Math.abs(roadUnit.x * (edge.end.x - edge.start.x) / edge.length + roadUnit.y * (edge.end.y - edge.start.y) / edge.length);
        if (alignment < Math.cos(22 * Math.PI / 180) || pointSegmentDistance(midpoint, edge.start, edge.end) > 1.5) continue;
        const startProjection = (roadStart.x - edge.start.x) * (edge.end.x - edge.start.x) / edge.length + (roadStart.y - edge.start.y) * (edge.end.y - edge.start.y) / edge.length;
        const endProjection = (roadEnd.x - edge.start.x) * (edge.end.x - edge.start.x) / edge.length + (roadEnd.y - edge.start.y) * (edge.end.y - edge.start.y) / edge.length;
        const lower = Math.max(0, Math.min(startProjection, endProjection));
        const upper = Math.min(edge.length, Math.max(startProjection, endProjection));
        if (upper - lower < 2 || (best && pointSegmentDistance(midpoint, edge.start, edge.end) >= best.distance)) continue;
        const unit = { x: (edge.end.x - edge.start.x) / edge.length, y: (edge.end.y - edge.start.y) / edge.length };
        best = { distance: pointSegmentDistance(midpoint, edge.start, edge.end), start: { x: edge.start.x + unit.x * lower, y: edge.start.y + unit.y * lower }, end: { x: edge.start.x + unit.x * upper, y: edge.start.y + unit.y * upper } };
      }
      if (!best) continue;
      const centerlineRadius = mappedRoadWidth(tags) / 2 + Math.min(style.laneSideClearanceMeters, 0.25);
      lines.push({
        points: [best.start, best.end],
        radius: centerlineRadius,
        wayId: element.id,
        highway: tags.highway,
        service: tags.service ?? null,
        boundary: true,
        collisionEligible: roadCollisionEligible(tags),
        frontageEligible: !majorRoadBoundaryStyle && (tags.highway === "residential" || tags.highway === "living_street" || tags.highway === "unclassified" || tags.highway === "road" || tags.highway === "tertiary" || tags.highway === "tertiary_link" || (tags.highway === "service" && tags.service === "alley")),
      });
    }
  }
  return lines;
}

function findMajorRoadInteriorClearances(elements, frame, blockRing) {
  if (!majorRoadBoundaryStyle) return [];
  const lines = [];
  const ringEdges = blockEdges(blockRing, 0.25);
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (!isChinaMajorRoad(element) || !element.geometry || element.geometry.length < 2) continue;
    const projected = localWay(element, frame);
    for (let index = 0; index < projected.length - 1; index += 1) {
      const start = projected[index];
      const end = projected[index + 1];
      if (distance(start, end) < 1.5) continue;
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      // The polygonized face can put a major-road centerline just inside its
      // edge. The ordinary clipped-line path intentionally drops segments
      // within a small edge tolerance, so keep an explicit segment whenever
      // its midpoint or endpoint is in the face. Boundary-aligned segments
      // are already supplied by findBoundaryRoadClearances.
      if (!pointInRing(midpoint, blockRing)
        && !pointInRing(start, blockRing)
        && !pointInRing(end, blockRing)) continue;
      lines.push({
        points: [start, end],
        radius: mappedRoadWidth(tags) / 2 + Math.min(style.laneSideClearanceMeters, 0.25),
        wayId: element.id,
        highway: tags.highway,
        service: tags.service ?? null,
        boundary: false,
        collisionEligible: roadCollisionEligible(tags),
        frontageEligible: false,
        startClearanceMeters: 0,
        endClearanceMeters: 0,
      });
    }
  }
  return lines;
}

function selectReviewTargets(blocks, elements, frame, limit = 7, minimumBuildings = 4) {
  // Review targets are blank faces supplied by the user, so a polygonized
  // sliver at a junction is not a useful test block even when it contains a
  // mapped building. Keep the source library untouched, but screen the test
  // set for a real, walkable block face before measuring the generator.
  const reviewable = (block) => {
    if (!Array.isArray(block.ring) || block.ring.length < 5) return false;
    const box = bounds(block.ring);
    const width = box.maxX - box.minX;
    const height = box.maxY - box.minY;
    if (Math.min(width, height) < 12) return false;
    const rectangleArea = Math.max(1, width * height);
    const rectangularity = block.area / rectangleArea;
    if (rectangularity < 0.10) return false;
    const perimeter = block.ring.slice(0, -1).reduce((sum, point, index, points) => sum + distance(point, points[(index + 1) % points.length]), 0);
    if (perimeter / Math.sqrt(Math.max(1, block.area)) > 16) return false;
    return true;
  };
  // Employment and mixed-residential QA targets must pass the same
  // source-evidence gate as train templates. Otherwise residential or generic
  // blocks from a downloaded holdout area distort both the metric comparison
  // and the blind visual review.
  const candidates = blocks.filter((block) => block.buildings.length >= minimumBuildings
    && block.area >= blockAreaMin && block.area <= blockAreaMax
    && (!stylePurityFamily || eligibleTemplate(block))
    && reviewable(block)).map((block) => {
    const box = bounds(block.ring);
    const width = box.maxX - box.minX;
    const height = box.maxY - box.minY;
    const rectangleArea = Math.max(1, width * height);
    const roadData = findInternalRoadClearances(elements, frame, block.ring);
    const boundaryRoadData = findBoundaryRoadClearances(elements, frame, block.ring);
    return {
      block,
      area: block.area,
      aspect: Math.max(width, height) / Math.max(0.01, Math.min(width, height)),
      rectangularity: Math.min(1, block.area / rectangleArea),
      deadEnds: findInteriorDeadEndWays(elements, frame, block.ring),
      alleys: findRelevantAlleyWays(elements, frame, block.ring),
      internalRoadData: roadData,
      boundaryRoadData,
    };
  });
  // The review generator is meant to measure a single block face. Faces with
  // a dense internal road graph are usually neighbourhood fragments or an
  // extraction seam, rather than a block a user would fill from its outer
  // roads. Keep those cases out of residential QA; the source catalogue is
  // unchanged and real cul-de-sac/alley cases remain eligible when their
  // internal network is small.
  const reviewRoadLimit = majorBoundaryStyle
    ? Infinity
    : styleFamily === "global-mixed-residential" ? 1 : styleFamily === "europe" ? 8 : styleFamily === "north-america" ? 12 : styleFamily === "japan" ? 2 : Infinity;
  // A polygon can pass the ordinary face checks while actually being the
  // narrow strip between parallel carriageways or service lanes. Treat this
  // as a road gap when it is very narrow and highly elongated. Use the
  // metric face area/aspect values instead of normalized ring coordinates:
  // normalization can distort the apparent width of a narrow face.
  // These faces are useful source evidence but are not valid blank blocks for
  // an A/B test of building generation.
  const isRoadGap = (item) => {
    const span = Math.sqrt(item.area / Math.max(0.01, item.aspect));
    const smallSparseStrip = span < 24
      && item.aspect > 4
      && (item.boundaryRoadData?.length ?? 0) >= 4
      && (item.internalRoadData?.lines?.length ?? 0) === 0;
    return smallSparseStrip;
  };
  const reviewCandidates = candidates.filter((item) => (item.internalRoadData?.lines?.length ?? 0) <= reviewRoadLimit && !isRoadGap(item));
  const reviewPool = reviewCandidates;
  const selected = [];
  const addBest = (reviewCase, pool, score) => {
    const choice = pool.filter((item) => !selected.some((selectedItem) => selectedItem.block.id === item.block.id)).sort(score)[0];
    if (!choice) return;
    choice.block.reviewCase = reviewCase;
    choice.block.reviewShape = { aspect: Number(choice.aspect.toFixed(3)), rectangularity: Number(choice.rectangularity.toFixed(3)) };
    choice.block.reviewDeadEndWays = choice.deadEnds;
    choice.block.reviewAlleyWays = choice.alleys;
    selected.push(choice);
  };
  const descendingArea = (a, b) => b.area - a.area;
  const ascendingArea = (a, b) => a.area - b.area;
  addBest("cul-de-sac", reviewPool.filter((item) => item.deadEnds.length), (a, b) => b.deadEnds.length - a.deadEnds.length || b.block.buildings.length - a.block.buildings.length);
  addBest("alley", reviewPool.filter((item) => item.alleys.length), (a, b) => b.alleys[0].length - a.alleys[0].length || b.block.buildings.length - a.block.buildings.length);
  addBest("large-1", reviewPool, descendingArea);
  addBest("large-2", reviewPool, descendingArea);
  addBest("small-1", reviewPool, ascendingArea);
  addBest("small-2", reviewPool, ascendingArea);
  addBest("slender", reviewPool.filter((item) => item.aspect >= 1.65), (a, b) => b.aspect - a.aspect || b.area - a.area);
  addBest("irregular", reviewPool.filter((item) => item.aspect < 3.2), (a, b) => ((1 - b.rectangularity) + (b.block.ring.length * 0.004)) - ((1 - a.rectangularity) + (a.block.ring.length * 0.004)));
  for (const item of reviewPool.filter((candidate) => !selected.some((selectedItem) => selectedItem.block.id === candidate.block.id)).sort((a, b) => stableHash(`review-target|${styleFamily}|${a.block.id}`).localeCompare(stableHash(`review-target|${styleFamily}|${b.block.id}`)))) {
    if (selected.length >= limit) break;
    item.block.reviewCase = `variety-${selected.length + 1}`;
    item.block.reviewShape = { aspect: Number(item.aspect.toFixed(3)), rectangularity: Number(item.rectangularity.toFixed(3)) };
    item.block.reviewDeadEndWays = item.deadEnds;
    item.block.reviewAlleyWays = item.alleys;
    selected.push(item);
  }
  for (const item of selected) {
    const clearance = item.internalRoadData ?? findInternalRoadClearances(elements, frame, item.block.ring);
    const boundaryClearance = findBoundaryRoadClearances(elements, frame, item.block.ring);
    const majorInteriorClearance = findMajorRoadInteriorClearances(elements, frame, item.block.ring);
    item.block.deadEndLines = sourceDeadEndLines(elements, frame, item.block.ring);
    const deadEndIds = new Set(item.deadEnds.map((way) => way.id));
    item.block.internalRoadLines = clearance.lines.map((line) => ({ ...line, deadEnd: deadEndIds.has(line.wayId) }));
    item.block.boundaryRoadLines = boundaryClearance;
    item.block.majorInteriorRoadLines = majorInteriorClearance;
    item.block.clearanceLines = [...clearance.lines, ...boundaryClearance, ...majorInteriorClearance];
    item.block.interiorRoadWayIds = clearance.wayIds;
  }
  return selected.slice(0, limit).map((item) => item.block);
}

function setbackFit(polygon, targetRing, profile, random) {
  if (!profile?.minimum || !profile?.maximum) return { ring: polygon, moved: 0 };
  const nearest = nearestAlignedRingPair(polygon, targetRing);
  if (!nearest.first || !nearest.second || nearest.distance > profile.maximum + 12) return { ring: polygon, moved: 0 };
  const desired = Math.max(profile.minimum, Math.min(profile.maximum, nearest.distance));
  const signedMove = desired - nearest.distance;
  if (Math.abs(signedMove) < 0.05) return { ring: polygon, moved: 0 };
  const move = Math.sign(signedMove) * Math.min(2.5, Math.abs(signedMove) * 0.72) + (random() - 0.5) * 0.08;
  let dx = nearest.first.x - nearest.second.x;
  let dy = nearest.first.y - nearest.second.y;
  if (Math.hypot(dx, dy) < 1e-5) {
    const center = polygonCentroid(polygon);
    const boundaryCenter = polygonCentroid(targetRing);
    dx = center.x - boundaryCenter.x;
    dy = center.y - boundaryCenter.y;
  }
  const length = Math.hypot(dx, dy) || 1;
  const offset = { x: dx / length * move, y: dy / length * move };
  return { ring: polygon.map((point) => ({ x: point.x + offset.x, y: point.y + offset.y })), moved: move };
}

const placementQA = { attempts: 0, accepted: 0, invalid: 0, outsideBlock: 0, roadClearance: 0, overlaps: 0, blockSetbackAdjusted: 0, roadSetbackAdjusted: 0 };
const internalRoadQA = { eligibleSegments: 0, eligibleByType: {}, excludedClearanceSegments: 0, excludedByType: {}, chunks: 0, matchedChunks: 0, matchedByType: {}, feasibleChunks: 0, noFeasiblePatternSides: 0, patternCandidatesEvaluated: 0, candidateAttempts: 0, acceptedBuildings: 0, acceptedByType: {}, unmatchedChunks: 0, unmatchedByType: {}, deadEndChunksSkipped: 0, junctionChunksSkipped: 0, turnOrBoundaryChunksSkipped: 0, endpointClearanceRejected: 0, placementRejects: {} };

function candidateHasRoadFacingEdge(polygon, line) {
  const minimumAlignment = Math.cos(25 * Math.PI / 180);
  for (let polygonIndex = 0; polygonIndex < polygon.length - 1; polygonIndex += 1) {
    const a = polygon[polygonIndex];
    const b = polygon[polygonIndex + 1];
    const polygonLength = distance(a, b);
    if (polygonLength < 2.5) continue;
    const polygonUnit = { x: (b.x - a.x) / polygonLength, y: (b.y - a.y) / polygonLength };
    for (let lineIndex = 0; lineIndex < line.points.length - 1; lineIndex += 1) {
      const c = line.points[lineIndex];
      const d = line.points[lineIndex + 1];
      const lineLength = distance(c, d);
      if (lineLength < 2.5) continue;
      const lineUnit = { x: (d.x - c.x) / lineLength, y: (d.y - c.y) / lineLength };
      if (Math.abs(polygonUnit.x * lineUnit.x + polygonUnit.y * lineUnit.y) < minimumAlignment) continue;
      const projectionC = (c.x - a.x) * polygonUnit.x + (c.y - a.y) * polygonUnit.y;
      const projectionD = (d.x - a.x) * polygonUnit.x + (d.y - a.y) * polygonUnit.y;
      const overlap = Math.min(polygonLength, Math.max(projectionC, projectionD)) - Math.max(0, Math.min(projectionC, projectionD));
      if (overlap >= Math.min(2.5, polygonLength * 0.25)) return true;
    }
  }
  return false;
}

function roadSetbackFit(polygon, clearanceLines, properties, profiles, random) {
  if (!profiles || !clearanceLines?.length) return { ring: polygon, moved: 0 };
  const type = String(properties.tags?.building ?? "yes");
  const supportedFamilies = new Set(["local-street", "service-lane", "pedestrian-lane"]);
  const eligible = clearanceLines.filter((line) => supportedFamilies.has(frontageRoadFamily(line.highway)) && line.service !== "driveway" && candidateHasRoadFacingEdge(polygon, line));
  let nearest = null;
  for (const line of eligible) {
    const pair = nearestRingPair(polygon, line.points);
    if (!pair.first || pair.distance > 24) continue;
    const family = frontageRoadFamily(line.highway);
    const profile = profiles.byType.get(`${family}|${type}`) ?? profiles.byFamily.get(family) ?? profiles.fallback;
    if (!profile?.minimum || !profile?.maximum) continue;
    if (!nearest || pair.distance < nearest.pair.distance) nearest = { pair, profile, radius: line.radius };
  }
  if (!nearest) return { ring: polygon, moved: 0 };
  const minimum = Math.max(nearest.profile.minimum, nearest.radius + 0.15);
  const maximum = Math.max(minimum, nearest.profile.maximum);
  const gap = nearest.pair.distance;
  if (gap > maximum + 3 || (gap >= minimum && gap <= maximum)) return { ring: polygon, moved: 0 };
  const desired = Math.max(minimum, Math.min(maximum, (nearest.profile.median ?? (minimum + maximum) / 2) * (0.94 + random() * 0.12)));
  const signedMove = desired - gap;
  const maxMove = signedMove > 0 ? 4 : 2.25;
  const move = Math.sign(signedMove) * Math.min(maxMove, Math.abs(signedMove) * (signedMove > 0 ? 0.82 : 0.7));
  if (Math.abs(move) < 0.08) return { ring: polygon, moved: 0 };
  let dx = nearest.pair.first.x - nearest.pair.second.x;
  let dy = nearest.pair.first.y - nearest.pair.second.y;
  if (Math.hypot(dx, dy) < 1e-5) {
    const center = polygonCentroid(polygon);
    const lineCenter = nearest.pair.second;
    dx = center.x - lineCenter.x;
    dy = center.y - lineCenter.y;
  }
  const length = Math.hypot(dx, dy) || 1;
  const offset = { x: dx / length * move, y: dy / length * move };
  return { ring: polygon.map((point) => ({ x: point.x + offset.x, y: point.y + offset.y })), moved: move };
}

function addIfValid(targetRing, candidates, polygon, properties, clearanceLines = [], setbackProfile = null, roadSetbackProfiles = null, random = Math.random, options = {}) {
  placementQA.attempts += 1;
  if (polygon.length < 4 || selfIntersects(polygon)) { placementQA.invalid += 1; return false; }
  const effectiveClearanceLines = clearanceLines.filter((line) => line.collisionEligible !== false);
  const fitted = options.sourceFaithful
    ? { ring: polygon, moved: 0 }
    : setbackFit(polygon, targetRing, setbackProfile, random);
  const roadFitted = options.sourceFaithful
    ? { ring: fitted.ring, moved: 0 }
    : roadSetbackFit(fitted.ring, effectiveClearanceLines, properties, roadSetbackProfiles, random);
  const visited = new Set();
  const tryRings = (rings) => {
    for (const candidateRing of rings) {
      if (!candidateRing || visited.has(candidateRing)) continue;
      visited.add(candidateRing);
    if (!polygonContainsRing(targetRing, candidateRing)) { placementQA.outsideBlock += 1; continue; }
    if (options.minimumFinalInteriorDepth > 0
      && pointToRingDistance(polygonCentroid(candidateRing), targetRing) < options.minimumFinalInteriorDepth) continue;
    // During the source-balance retry, the unmodified source footprint is
    // allowed to keep its mapped road relationship when it is still wholly
    // inside the target. OSM source blocks can contain buildings closer to a
    // road than the family-wide synthetic setback profile; rejecting those
    // authentic footprints is what created the systematic coverage deficit.
    // Source-faithful footprints may keep their shape and tags, but they
    // never bypass the road collision test.  OSM sometimes maps a footway or
    // service lane through an old building outline; reproducing that overlap
    // would make the generated layer visibly inconsistent with its context.
    const intersectsMappedRoad = effectiveClearanceLines.some((line) => polylineToPolygonDistance(line.points, candidateRing) <= 0.05);
    const violatesSyntheticSetback = effectiveClearanceLines.some((line) => polylineToPolygonDistance(line.points, candidateRing) < line.radius);
    // A complete source block already records the local relationship between
    // footprints and roads. Preserve a genuine near-road source placement as
    // long as the footprint does not intersect the mapped road itself. The
    // normal setback gate remains active for stitched or sampled buildings.
    if (intersectsMappedRoad || (violatesSyntheticSetback && !options.sourceFaithful)) { placementQA.roadClearance += 1; continue; }
    if (!options.allowSourceOverlap && candidates.some((existing) => polygonsOverlap(existing.ring, candidateRing))) { placementQA.overlaps += 1; continue; }
    if (fitted.moved && candidateRing === fitted.ring) placementQA.blockSetbackAdjusted += 1;
    if (roadFitted.moved && candidateRing === roadFitted.ring) placementQA.roadSetbackAdjusted += 1;
    candidates.push({ ring: candidateRing, properties: { ...properties, frontageShiftMeters: fitted.moved && candidateRing === fitted.ring ? Number(fitted.moved.toFixed(2)) : 0, roadSetbackShiftMeters: roadFitted.moved && candidateRing === roadFitted.ring ? Number(roadFitted.moved.toFixed(2)) : 0 } });
    placementQA.accepted += 1;
    return true;
    }
    return false;
  };
  // Placement variants are generated only after the previous, cheaper tier
  // fails. Most source footprints pass unchanged, so eagerly materializing
  // every boundary, road, and overlap alternative wasted substantial time on
  // large source blocks.
  const baseRings = options.preferSourceRing
    ? [polygon, roadFitted.ring, fitted.ring]
    : [roadFitted.ring, fitted.ring, polygon];
  if (tryRings(baseRings)) return true;
  if (options.fitBoundaryConflicts) {
    // Preserve the authentic footprint whenever a small whole-building move
    // can recover it. Shrinking is the last boundary recovery step, and is
    // never used as an internal cul-de-sac workaround.
    const boundaryRings = options.fitBoundaryTranslations
      ? [translateFootprintInside(polygon, targetRing, options), translateFootprintInside(fitted.ring, targetRing, options), fitSpecialFootprintInside(polygon, targetRing), fitSpecialFootprintInside(fitted.ring, targetRing)]
      : [fitSpecialFootprintInside(polygon, targetRing), fitSpecialFootprintInside(fitted.ring, targetRing)];
    if (tryRings(boundaryRings)) return true;
  }
  if (tryRings([
    ...roadConflictVariants(roadFitted.ring, targetRing, effectiveClearanceLines, options),
    ...roadConflictVariants(fitted.ring, targetRing, effectiveClearanceLines, options),
  ])) return true;
  if (tryRings([
    ...(options.fitOverlaps === false ? [] : overlapVariants(roadFitted.ring, candidates, options)),
    ...(options.fitOverlaps === false ? [] : overlapVariants(fitted.ring, candidates, options)),
    ...(options.fitOverlaps === false ? [] : overlapVariants(polygon, candidates, options)),
  ])) return true;
  return false;
}

function enforceCandidateIntegrity(candidates) {
  const accepted = [];
  let missingSource = 0;
  let overlapping = 0;
  for (const candidate of candidates ?? []) {
    if (!candidate?.properties?.templateOsmId) {
      missingSource += 1;
      continue;
    }
    if (accepted.some((existing) => polygonsOverlap(existing.ring, candidate.ring))) {
      overlapping += 1;
      continue;
    }
    accepted.push(candidate);
  }
  return { candidates: accepted, missingSource, overlapping };
}

function blockEdges(ring, minimum = 6) {
  const edges = [];
  for (let i = 0; i < ring.length - 1; i += 1) {
    const start = ring[i];
    const end = ring[i + 1];
    const length = distance(start, end);
    if (length >= minimum) edges.push({ start, end, length, index: i });
  }
  return edges;
}

function boundaryEdgeSignature(ring, edgeIndex) {
  const points = ring.slice(0, -1);
  const count = points.length;
  if (count < 3) return { prevLength: null, nextLength: null, turnIn: null, turnOut: null };
  const index = ((edgeIndex % count) + count) % count;
  const previousStart = points[(index - 1 + count) % count];
  const start = points[index];
  const end = points[(index + 1) % count];
  const nextEnd = points[(index + 2) % count];
  const previous = { x: start.x - previousStart.x, y: start.y - previousStart.y };
  const current = { x: end.x - start.x, y: end.y - start.y };
  const next = { x: nextEnd.x - end.x, y: nextEnd.y - end.y };
  const turn = (a, b) => Math.atan2(Math.abs(a.x * b.y - a.y * b.x), a.x * b.x + a.y * b.y);
  return {
    prevLength: Math.hypot(previous.x, previous.y),
    nextLength: Math.hypot(next.x, next.y),
    turnIn: turn(previous, current),
    turnOut: turn(current, next),
  };
}

function mergedBoundarySegments(ring, minimumLength = 6, turnThreshold = 0.22, maximumLength = 90) {
  const points = ring.slice(0, -1);
  if (points.length < 3) return [];
  const raw = points.map((start, index) => {
    const end = points[(index + 1) % points.length];
    return { start, end, length: distance(start, end), index };
  });
  const turnAt = (index) => {
    const previous = raw[(index - 1 + raw.length) % raw.length];
    const current = raw[index];
    const a = { x: previous.end.x - previous.start.x, y: previous.end.y - previous.start.y };
    const b = { x: current.end.x - current.start.x, y: current.end.y - current.start.y };
    return Math.atan2(Math.abs(a.x * b.y - a.y * b.x), a.x * b.x + a.y * b.y);
  };
  const startIndex = raw.reduce((best, edge, index) => turnAt(index) > turnAt(best) ? index : best, 0);
  const ordered = raw.slice(startIndex).concat(raw.slice(0, startIndex));
  const merged = [];
  let current = null;
  for (let index = 0; index < ordered.length; index += 1) {
    const edge = ordered[index];
    if (!current) current = { start: edge.start, end: edge.end, length: edge.length, index: merged.length };
    else {
      const previousVector = { x: current.end.x - current.start.x, y: current.end.y - current.start.y };
      const nextVector = { x: edge.end.x - edge.start.x, y: edge.end.y - edge.start.y };
      const turn = Math.atan2(Math.abs(previousVector.x * nextVector.y - previousVector.y * nextVector.x), previousVector.x * nextVector.x + previousVector.y * nextVector.y);
      if (turn <= turnThreshold && current.length + edge.length <= maximumLength) {
        current.end = edge.end;
        current.length += edge.length;
      } else {
        if (current.length >= minimumLength) merged.push(current);
        current = { start: edge.start, end: edge.end, length: edge.length, index: merged.length };
      }
    }
  }
  if (current && current.length >= minimumLength) merged.push(current);
  if (merged.length < 2) return blockEdges(ring, minimumLength);
  return merged.map((segment, index) => {
    const previous = merged[(index - 1 + merged.length) % merged.length];
    const next = merged[(index + 1) % merged.length];
    const previousVector = { x: segment.start.x - previous.start.x, y: segment.start.y - previous.start.y };
    const currentVector = { x: segment.end.x - segment.start.x, y: segment.end.y - segment.start.y };
    const nextVector = { x: next.end.x - segment.end.x, y: next.end.y - segment.end.y };
    const turn = (a, b) => Math.atan2(Math.abs(a.x * b.y - a.y * b.x), a.x * b.x + a.y * b.y);
    return { ...segment, index, prevLength: previous.length, nextLength: next.length, turnIn: turn(previousVector, currentVector), turnOut: turn(currentVector, nextVector) };
  });
}

function scoreBoundaryFrontage(targetEdge, targetSignature, frontage, allowActiveRunStretch = false) {
  if (!frontage?.length || frontage.length < 6 || targetEdge.length < 4.5) return Infinity;
  const ratio = frontage.length / targetEdge.length;
  // A frontage fragment is copied only when its source run is genuinely close
  // to the target run. The final transform still maps the endpoints exactly,
  // but this window prevents a short frontage from standing in for a much
  // longer or shorter boundary section.
  // A source piece is a puzzle tile: its matched boundary run must be close
  // enough that the cut is visually believable.  The previous 0.58..1.65
  // active-run window let a short source edge stand in for a much longer
  // target edge and created the visibly wrong mosaics seen in diagnostics.
  // Interior buildings may still be clipped by the normal containment gate;
  // only the shared edge is kept strict here.
  const minimumRatio = allowActiveRunStretch ? 0.78 : 0.80;
  const maximumRatio = allowActiveRunStretch ? 1.28 : 1.25;
  if (ratio < minimumRatio || ratio > maximumRatio) return Infinity;
  const lengthPenalty = Math.abs(Math.log(ratio));
  const neighborPenalty = (frontage.prevLength && targetSignature.prevLength ? Math.abs(Math.log((frontage.prevLength + 4) / (targetSignature.prevLength + 4))) : 0)
    + (frontage.nextLength && targetSignature.nextLength ? Math.abs(Math.log((frontage.nextLength + 4) / (targetSignature.nextLength + 4))) : 0);
  const turnPenalty = (frontage.turnIn !== null && targetSignature.turnIn !== null ? Math.abs(frontage.turnIn - targetSignature.turnIn) / Math.PI : 0)
    + (frontage.turnOut !== null && targetSignature.turnOut !== null ? Math.abs(frontage.turnOut - targetSignature.turnOut) / Math.PI : 0);
  return lengthPenalty * 1.45 + neighborPenalty * 0.42 + turnPenalty * 0.95;
}

function transformSourceFace(frontage, targetA, targetB, targetRing) {
  const template = frontage.template;
  const sourceA = frontage.start;
  const sourceB = frontage.end;
  // Boundary rings are walked with consistent winding, so winding gives a
  // reliable interior-side test even when a concave block's centroid falls
  // outside the polygon.
  const reverseTarget = signedArea(template.ring) * signedArea(targetRing) < 0;
  const mappedA = reverseTarget ? targetB : targetA;
  const mappedB = reverseTarget ? targetA : targetB;
  const sourceLength = Math.max(0.01, distance(sourceA, sourceB));
  const scale = distance(mappedA, mappedB) / sourceLength;
  return { template, sourceA, sourceB, mappedA, mappedB, scale };
}

function mapWithFaceTransform(point, transform) {
  return segmentTransform(point, transform.sourceA, transform.sourceB, transform.mappedA, transform.mappedB);
}

function transformedFrontagePenalty(frontage, targetA, targetB, transform) {
  const mappedStart = mapWithFaceTransform(frontage.start, transform);
  const mappedEnd = mapWithFaceTransform(frontage.end, transform);
  const direct = distance(mappedStart, targetA) + distance(mappedEnd, targetB);
  const reversed = distance(mappedStart, targetB) + distance(mappedEnd, targetA);
  const endpointError = Math.min(direct, reversed) / Math.max(1, distance(targetA, targetB));
  return endpointError;
}

function sourceFaceUnionCoverage(targetRing, mappedRings) {
  if (!mappedRings.length) return 0;
  const targetArea = Math.max(1, polygonArea(targetRing));
  const targetBox = bounds(targetRing);
  const step = Math.max(7, Math.min(20, Math.sqrt(targetArea / 400)));
  let samples = 0;
  let covered = 0;
  for (let y = targetBox.minY + step / 2; y < targetBox.maxY; y += step) {
    for (let x = targetBox.minX + step / 2; x < targetBox.maxX; x += step) {
      const point = { x, y };
      if (!pointInRing(point, targetRing)) continue;
      samples += 1;
      if (mappedRings.some((ring) => pointInRing(point, ring))) covered += 1;
    }
  }
  return covered / Math.max(1, samples);
}

function sourceFaceGeometryPenalty(frontage, transform, targetRing, expectedFaceArea, occupiedFaceRings = []) {
  const mappedRing = frontage.template.ring.map((point) => mapWithFaceTransform(point, transform));
  const mappedArea = Math.max(1, frontage.template.area * transform.scale * transform.scale);
  let boundarySamples = 0;
  let boundaryOutside = 0;
  for (let index = 0; index < mappedRing.length - 1; index += 1) {
    const start = mappedRing[index];
    const end = mappedRing[index + 1];
    const steps = Math.max(1, Math.ceil(distance(start, end) / 5));
    for (let step = 0; step <= steps; step += 1) {
      const fraction = step / steps;
      const point = { x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction };
      boundarySamples += 1;
      if (!pointInRing(point, targetRing) && pointToRingDistance(point, targetRing) > 0.20) boundaryOutside += 1;
    }
  }
  const boundaryOutsideRatio = boundaryOutside / Math.max(1, boundarySamples);
  const box = bounds(mappedRing);
  // Estimate source-face coverage with a bounded grid. This examines only the
  // source and target polygons; buildings are intentionally absent from the
  // boundary-puzzle score.
  const gridStep = Math.max(3.5, Math.min(14, Math.sqrt(mappedArea / 360)));
  let samples = 0;
  let insideTarget = 0;
  let insideOccupied = 0;
  for (let y = box.minY + gridStep / 2; y < box.maxY; y += gridStep) {
    for (let x = box.minX + gridStep / 2; x < box.maxX; x += gridStep) {
      const point = { x, y };
      if (!pointInRing(point, mappedRing)) continue;
      samples += 1;
      if (!pointInRing(point, targetRing)) continue;
      insideTarget += 1;
      if (occupiedFaceRings.some((ring) => pointInRing(point, ring))) insideOccupied += 1;
    }
  }
  const targetRatio = insideTarget / Math.max(1, samples);
  const overlapRatio = insideOccupied / Math.max(1, insideTarget);
  const newlyCoveredArea = mappedArea * targetRatio * Math.max(0, 1 - overlapRatio);
  const areaMismatch = Math.min(2, Math.abs(Math.log(Math.max(1, newlyCoveredArea) / Math.max(1, expectedFaceArea))));
  const unionCoverage = sourceFaceUnionCoverage(targetRing, [...occupiedFaceRings, mappedRing]);
  // Prefer source faces that lie inside the target and tile still-uncovered
  // space. This remains a source-face-only score; no building placement is
  // inspected until the boundary puzzle has been committed.
  return {
    // A composite piece is the whole source block under one rigid transform.
    // If most of that face falls outside the target, the later building pass
    // discards authentic footprints. Prefer pieces that lie inside and tile
    // the target face before considering profile similarity.
    penalty: (1 - targetRatio) * 0.45 + boundaryOutsideRatio * 0.9 + overlapRatio * 0.85 + areaMismatch * 0.12 + (1 - unionCoverage) * 0.35,
    targetRatio,
    boundaryOutsideRatio,
    overlapRatio,
    areaMismatch,
    unionCoverage,
  };
}

function quickSourceFacePenalty(frontage, targetA, targetB, targetRing, expectedFaceArea, occupiedFaceRings = []) {
  const transform = transformSourceFace(frontage, targetA, targetB, targetRing);
  const sourceRing = frontage.template.ring;
  const points = [frontage.template.centroid];
  for (let index = 0; index < sourceRing.length - 1; index += 1) {
    points.push(sourceRing[index]);
    points.push({ x: (sourceRing[index].x + sourceRing[index + 1].x) / 2, y: (sourceRing[index].y + sourceRing[index + 1].y) / 2 });
  }
  const stride = Math.max(1, Math.ceil(points.length / 4));
  let insideTarget = 0;
  let insideOccupied = 0;
  let samples = 0;
  for (let index = 0; index < points.length; index += stride) {
    const point = mapWithFaceTransform(points[index], transform);
    samples += 1;
    if (!pointInRing(point, targetRing)) continue;
    insideTarget += 1;
    if (occupiedFaceRings.some((ring) => pointInRing(point, ring))) insideOccupied += 1;
  }
  const targetRatio = insideTarget / Math.max(1, samples);
  const overlapRatio = insideOccupied / Math.max(1, insideTarget);
  const mappedArea = Math.max(1, frontage.template.area * transform.scale * transform.scale);
  const newlyCoveredArea = mappedArea * targetRatio * Math.max(0, 1 - overlapRatio);
  const areaMismatch = Math.min(2, Math.abs(Math.log(Math.max(1, newlyCoveredArea) / Math.max(1, expectedFaceArea))));
  return {
    penalty: (1 - targetRatio) * 0.25 + overlapRatio * 0.85 + areaMismatch * 0.08,
    targetRatio,
    overlapRatio,
    areaMismatch,
  };
}

function createBuildingSpatialIndex(buildings, cellSize = 80) {
  const cells = new Map();
  const key = (x, y) => `${Math.floor(x / cellSize)}:${Math.floor(y / cellSize)}`;
  for (const building of buildings) {
    const cellKey = key(building.centroid.x, building.centroid.y);
    if (!cells.has(cellKey)) cells.set(cellKey, []);
    cells.get(cellKey).push(building);
  }
  return {
    inBox(minX, minY, maxX, maxY) {
      const found = [];
      for (let x = Math.floor(minX / cellSize); x <= Math.floor(maxX / cellSize); x += 1) {
        for (let y = Math.floor(minY / cellSize); y <= Math.floor(maxY / cellSize); y += 1) {
          found.push(...(cells.get(`${x}:${y}`) ?? []));
        }
      }
      return found;
    },
  };
}

function buildTemplateFrontages(templates) {
  const frontages = [];
  for (const template of templates) {
    const ring = template.ring;
    for (const edge of blockEdges(ring, 7)) {
      const sourceSignature = boundaryEdgeSignature(ring, edge.index);
      // Store each original source boundary once. Candidate windows are cut
      // dynamically for the current target edge during generation; the
      // catalog no longer repeats the same edge at dozens of fixed offsets.
      // Building locations are intentionally absent from this boundary index.
      frontages.push({
        template,
        start: edge.start,
        end: edge.end,
        length: edge.length,
        edgeIndex: edge.index,
        sourceStartDistance: 0,
        sourceEndDistance: edge.length,
        sourceWindow: false,
        prevLength: sourceSignature.prevLength,
        nextLength: sourceSignature.nextLength,
        turnIn: sourceSignature.turnIn,
        turnOut: sourceSignature.turnOut,
        buildings: [],
      });
    }
  }
  return frontages;
}

function buildFrontageLengthIndex(frontages, binSize = 4) {
  const buckets = new Map();
  const bucketsByTemplate = new Map();
  const bucketsByArea = new Map();
  for (const frontage of frontages) {
    const bin = Math.max(0, Math.floor(frontage.length / binSize));
    const bucket = buckets.get(bin) ?? [];
    bucket.push(frontage);
    buckets.set(bin, bucket);
    const templateBuckets = bucketsByTemplate.get(frontage.template.id) ?? new Map();
    const templateBucket = templateBuckets.get(bin) ?? [];
    templateBucket.push(frontage);
    templateBuckets.set(bin, templateBucket);
    bucketsByTemplate.set(frontage.template.id, templateBuckets);
    const areaBin = Math.floor(Math.log(Math.max(1, frontage.template.area)) * 4);
    const areaBuckets = bucketsByArea.get(areaBin) ?? new Map();
    const areaBucket = areaBuckets.get(bin) ?? [];
    areaBucket.push(frontage);
    areaBuckets.set(bin, areaBucket);
    bucketsByArea.set(areaBin, areaBuckets);
  }
  const bins = [...buckets.keys()];
  return { buckets, bucketsByTemplate, bucketsByArea, binSize, minBin: bins.length ? Math.min(...bins) : 0, maxBin: bins.length ? Math.max(...bins) : 0 };
}

function frontagesNearLength(index, remaining, minimum = 6, activeTemplateId = null, allowActiveStretch = false, targetArea = null, maxSourceParts = 1) {
  if (!index?.buckets?.size) return [];
  // A source block can continue across several adjacent target runs under one
  // rigid transform. Allow shorter genuine source edges to tile a long target
  // side; the edge-shape and transform-continuity checks still decide whether
  // each piece is a real match.
  const minLength = Math.max(minimum, remaining * (allowActiveStretch ? 0.78 : 0.80));
  const maxLength = remaining * (allowActiveStretch ? 1.28 : 1.25);
  const firstBin = Math.max(index.minBin, Math.floor(minLength / index.binSize));
  // Longer edges cannot be used whole and the dynamic-window pass rejects
  // anything above 2.5x the target run. Stop the indexed scan at that bound
  // instead of walking every larger global bin for each target segment.
  const lastBin = Math.min(index.maxBin, Math.ceil(remaining * 2.5 / index.binSize));
  let sourceBucketMaps;
  if (activeTemplateId) {
    sourceBucketMaps = [index.bucketsByTemplate?.get(activeTemplateId)].filter(Boolean);
  } else if (Number.isFinite(targetArea) && targetArea > 0 && index.bucketsByArea?.size) {
    // Whole source faces far smaller or larger than the target rarely make a
    // coherent puzzle tile. Use target area and the allowed part count as a
    // cheap face-scale index before evaluating line signatures.
    const expectedPieceArea = targetArea / Math.max(1, maxSourceParts);
    const minimumSourceArea = Math.max(36, expectedPieceArea * 0.6);
    const maximumSourceArea = Math.max(minimumSourceArea * 1.4, expectedPieceArea * 1.8);
    const firstAreaBin = Math.floor(Math.log(minimumSourceArea) * 4);
    const lastAreaBin = Math.ceil(Math.log(maximumSourceArea) * 4);
    sourceBucketMaps = [];
    for (let areaBin = firstAreaBin; areaBin <= lastAreaBin; areaBin += 1) {
      const areaBuckets = index.bucketsByArea.get(areaBin);
      if (areaBuckets) sourceBucketMaps.push(areaBuckets);
    }
  } else {
    sourceBucketMaps = [index.buckets];
  }
  const sourceEdges = [];
  for (const buckets of sourceBucketMaps) {
    for (let bin = firstBin; bin <= lastBin; bin += 1) sourceEdges.push(...(buckets.get(bin) ?? []));
  }
  // Keep an honest fallback when the face-scale bucket is too sparse for a
  // useful edge match; the full indexed catalog remains available then.
  const sourceCandidates = !activeTemplateId && sourceEdges.length < 64
    ? (() => {
      const all = [];
      for (let bin = firstBin; bin <= lastBin; bin += 1) all.push(...(index.buckets.get(bin) ?? []));
      return all;
    })()
    : sourceEdges;
  const candidates = [];
  for (const frontage of sourceCandidates) {
    // Whole source edges are scaled only within the allowed tolerance. Do not
    // turn a cropped edge segment into a proxy for the complete source block.
    if (frontage.length <= maxLength + 1e-6) candidates.push(frontage);
  }
  return candidates;
}

function scaleRingAroundCentroid(ring, factor) {
  if (!ring?.length || Math.abs(factor - 1) < 1e-6) return ring;
  const center = polygonCentroid(ring);
  return ring.map((point) => ({
    x: center.x + (point.x - center.x) * factor,
    y: center.y + (point.y - center.y) * factor,
  }));
}

function candidateFootprintExpansionScales(maximum) {
  if (!Number.isFinite(maximum) || maximum <= 1.005) return [];
  return [...new Set([maximum, 1.06, 1.04, 1.02]
    .filter((factor) => factor > 1.005 && factor <= maximum + 1e-6)
    .map((factor) => Number(factor.toFixed(4))))]
    .sort((a, b) => b - a);
}

function overlapsAnyMappedBuilding(ring, peerRings, excludedKeys) {
  const ringBounds = bounds(ring);
  const excluded = new Set(Array.isArray(excludedKeys) ? excludedKeys : [excludedKeys]);
  for (const peer of peerRings) {
    if (excluded.has(peer.key)) continue;
    if (ringBounds.maxX <= peer.bounds.minX || peer.bounds.maxX <= ringBounds.minX
      || ringBounds.maxY <= peer.bounds.minY || peer.bounds.maxY <= ringBounds.minY) continue;
    if (polygonsOverlap(ring, peer.ring)) return true;
  }
  return false;
}

function buildRoadFrontages(trainingAreas) {
  const frontages = [];
  const allowedHighways = majorRoadBoundaryStyle
    ? chinaMajorHighways
    : styleFamily === "global-commercial"
      ? commercialBoundaryHighways
      : new Set(["residential", "living_street", "unclassified", "tertiary", "tertiary_link", "pedestrian", "service"]);
  for (const { area, frame, extract, buildings } of trainingAreas) {
    const buildingIndex = createBuildingSpatialIndex(buildings, 40);
    for (const element of extract.elements) {
      const tags = element.tags ?? {};
      if (!allowedHighways.has(tags.highway) || !element.geometry || element.geometry.length < 2) continue;
      if (tags.highway === "service" && ["driveway", "drive-through", "parking_aisle", "emergency_access"].includes(tags.service)) continue;
      const line = localWay(element, frame);
      for (let index = 0; index < line.length - 1; index += 1) {
        const originalStart = line[index];
        const originalEnd = line[index + 1];
        const originalLength = distance(originalStart, originalEnd);
        if (originalLength < 7) continue;
        const chunkCount = Math.max(1, Math.ceil(originalLength / 30));
        for (let chunk = 0; chunk < chunkCount; chunk += 1) {
          const t0 = chunk / chunkCount;
          const t1 = (chunk + 1) / chunkCount;
          const pointAt = (t) => ({ x: originalStart.x + (originalEnd.x - originalStart.x) * t, y: originalStart.y + (originalEnd.y - originalStart.y) * t });
          let start = pointAt(t0);
          let end = pointAt(t1);
          const length = distance(start, end);
          if (length < 7) continue;
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const lengthSquared = dx * dx + dy * dy;
          const nearbyBuildings = buildingIndex.inBox(Math.min(start.x, end.x) - 19, Math.min(start.y, end.y) - 19, Math.max(start.x, end.x) + 19, Math.max(start.y, end.y) + 19);
          for (const side of [1, -1]) {
            const rowBuildings = nearbyBuildings.filter((building) => {
              const along = ((building.centroid.x - start.x) * dx + (building.centroid.y - start.y) * dy) / lengthSquared;
              const signed = (dx * (building.centroid.y - start.y) - dy * (building.centroid.x - start.x)) / length;
              return along >= 0.015 && along <= 0.985 && signed * side >= 0.45 && signed * side <= 18;
            });
            if (!rowBuildings.length) continue;
            if (side < 0) [start, end] = [end, start];
            frontages.push({ template: { areaId: area.id, city: area.city, morphologyGroup: area.morphologyGroup ?? null }, start, end, length, buildings: rowBuildings, source: "osm-road-frontage", roadWayId: element.id, highway: tags.highway, service: tags.service ?? null });
            if (side < 0) [start, end] = [end, start];
          }
        }
      }
    }
  }
  return frontages;
}

function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function buildSetbackProfiles(templates) {
  const distancesByType = new Map();
  const distancesByCity = new Map();
  const distancesByCityType = new Map();
  const allDistances = [];
  for (const template of templates) {
    for (const building of template.buildings) {
      const nearest = nearestAlignedRingPair(building.ring, template.ring).distance;
      if (!Number.isFinite(nearest) || nearest > 22) continue;
      allDistances.push(nearest);
      const type = String(building.tags.building ?? "yes");
      if (!distancesByType.has(type)) distancesByType.set(type, []);
      distancesByType.get(type).push(nearest);
      const city = String(template.city ?? "");
      if (city) {
        if (!distancesByCity.has(city)) distancesByCity.set(city, []);
        if (!distancesByCityType.has(`${city}|${type}`)) distancesByCityType.set(`${city}|${type}`, []);
        distancesByCity.get(city).push(nearest);
        distancesByCityType.get(`${city}|${type}`).push(nearest);
      }
    }
  }
  const makeProfile = (values) => ({ minimum: Math.max(0.7, quantile(values, 0.2) ?? 0.75), maximum: Math.min(15, quantile(values, 0.8) ?? 10), sampleCount: values.length, median: quantile(values, 0.5) });
  return {
    fallback: makeProfile(allDistances),
    byType: new Map([...distancesByType].filter(([, values]) => values.length >= 24).map(([type, values]) => [type, makeProfile(values)])),
    byCity: new Map([...distancesByCity].filter(([, values]) => values.length >= 120).map(([city, values]) => [city, makeProfile(values)])),
    byCityType: new Map([...distancesByCityType].filter(([, values]) => values.length >= 80).map(([key, values]) => [key, makeProfile(values)])),
  };
}

function buildRoadSetbackProfiles(frontages) {
  const byType = new Map();
  const byFamily = new Map();
  const allDistances = [];
  for (const frontage of frontages) {
    const family = frontageRoadFamily(frontage.highway);
    for (const building of frontage.buildings) {
      const gap = polylineToPolygonDistance([frontage.start, frontage.end], building.ring);
      if (!Number.isFinite(gap) || gap < 0.5 || gap > 22) continue;
      const type = String(building.tags.building ?? "yes");
      const typeKey = `${family}|${type}`;
      if (!byType.has(typeKey)) byType.set(typeKey, []);
      if (!byFamily.has(family)) byFamily.set(family, []);
      byType.get(typeKey).push(gap);
      byFamily.get(family).push(gap);
      allDistances.push(gap);
    }
  }
  const makeProfile = (values) => ({ minimum: Math.max(1.1, quantile(values, 0.2) ?? 2), maximum: Math.min(18, quantile(values, 0.8) ?? 11), sampleCount: values.length, median: quantile(values, 0.5) });
  const typed = new Map([...byType].filter(([, values]) => values.length >= 18).map(([key, values]) => [key, makeProfile(values)]));
  const families = new Map([...byFamily].filter(([, values]) => values.length >= 24).map(([key, values]) => [key, makeProfile(values)]));
  return { fallback: allDistances.length >= 30 ? makeProfile(allDistances) : null, byType: typed, byFamily: families };
}

function profileForCandidate(candidate, profiles, city = null) {
  const type = String(candidate.properties.tags.building ?? "yes");
  const cityKey = city ? String(city) : "";
  return (cityKey && profiles.byCityType.get(`${cityKey}|${type}`))
    ?? (cityKey && profiles.byCity.get(cityKey))
    ?? profiles.byType.get(type)
    ?? profiles.fallback;
}

function principalAxis(ring) {
  const points = ring.slice(0, -1);
  const center = polygonCentroid(ring);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const point of points) {
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  return 0.5 * Math.atan2(2 * xy, xx - yy);
}

function makeCandidateProperties(home, styleId) {
  return {
    tags: { ...home.tags },
    templateOsmId: home.osmId,
    generatorStyle: styleId,
  };
}

function shapeMetrics(ring) {
  const box = bounds(ring);
  const width = Math.max(0.01, box.maxX - box.minX);
  const height = Math.max(0.01, box.maxY - box.minY);
  return { area: polygonArea(ring), aspect: Math.max(width, height) / Math.min(width, height), rectangularity: polygonArea(ring) / (width * height) };
}

function deadEndFitMetrics(template, target, scale, angle) {
  const targetLines = target.deadEndLines ?? [];
  const sourceLines = template.internalRoads ?? [];
  if (!targetLines.length) return { penalty: 0, matched: 0, targetCount: 0, sourceCount: sourceLines.length };
  if (!sourceLines.length) return { penalty: 1, matched: 0, targetCount: targetLines.length, sourceCount: 0 };
  const sourceCenter = template.centroid ?? polygonCentroid(template.ring);
  const targetCenter = target.centroid ?? polygonCentroid(target.ring);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const transform = (point) => {
    const x = (point.x - sourceCenter.x) * scale;
    const y = (point.y - sourceCenter.y) * scale;
    return { x: targetCenter.x + x * cosine - y * sine, y: targetCenter.y + x * sine + y * cosine };
  };
  const targetSpan = Math.max(1, Math.sqrt(target.area ?? polygonArea(target.ring)));
  const lineInfo = (line, mapped = false) => {
    const points = (line.points ?? []).map(mapped ? transform : (point) => point);
    const start = points[0];
    const end = points.at(-1);
    const length = distance(start, end);
    return { start, end, length, midpoint: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
  };
  const source = sourceLines.map((line) => lineInfo(line, true)).filter((line) => line.length > 0.5);
  const targetInfo = targetLines.map((line) => lineInfo(line)).filter((line) => line.length > 0.5);
  const used = new Set();
  let total = 0;
  let matched = 0;
  for (const sourceLine of source) {
    let best = Infinity;
    let bestIndex = -1;
    for (let index = 0; index < targetInfo.length; index += 1) {
      if (used.has(index)) continue;
      const targetLine = targetInfo[index];
      const midpointGap = distance(sourceLine.midpoint, targetLine.midpoint) / targetSpan;
      const sourceUnit = { x: (sourceLine.end.x - sourceLine.start.x) / sourceLine.length, y: (sourceLine.end.y - sourceLine.start.y) / sourceLine.length };
      const targetUnit = { x: (targetLine.end.x - targetLine.start.x) / targetLine.length, y: (targetLine.end.y - targetLine.start.y) / targetLine.length };
      const angleGap = 1 - Math.abs(sourceUnit.x * targetUnit.x + sourceUnit.y * targetUnit.y);
      const lengthGap = Math.min(1, Math.abs(Math.log((sourceLine.length + 1) / (targetLine.length + 1))));
      const score = Math.min(1, midpointGap * 1.8 + angleGap * 0.45 + lengthGap * 0.35);
      if (score < best) { best = score; bestIndex = index; }
    }
    if (bestIndex >= 0) { used.add(bestIndex); total += best; matched += best < 0.35 ? 1 : 0; }
    else total += 0.65;
  }
  total += Math.max(0, targetInfo.length - used.size) * 0.65;
  return {
    penalty: Math.max(0, Math.min(1, total / Math.max(1, Math.max(source.length, targetInfo.length)))),
    matched,
    targetCount: targetInfo.length,
    sourceCount: source.length,
  };
}

function dotWithNormal(point, normal) {
  return point.x * normal.x + point.y * normal.y;
}

// Clip a simple target polygon by one side of an infinite line.  The cuts are
// intentionally made in empty projection gaps between building footprints, so
// a face boundary normally runs through a real open yard or lane rather than
// through a building.
function buildTemplateShapeIndex(templates) {
  const buckets = new Map();
  const keyFor = (metrics) => `${Math.round(Math.log(Math.max(1, metrics.area)) * 6)}:${Math.round(Math.log(Math.max(1, metrics.aspect)) * 8)}:${Math.round(metrics.rectangularity * 8)}`;
  for (const template of templates) {
    const bucketKey = keyFor(shapeMetrics(template.ring));
    const bucket = buckets.get(bucketKey) ?? [];
    bucket.push(template);
    buckets.set(bucketKey, bucket);
  }
  return { buckets, keyFor };
}

function templatesNearShape(index, metrics) {
  if (!index?.buckets?.size) return [];
  const areaKey = Math.round(Math.log(Math.max(1, metrics.area)) * 6);
  const aspectKey = Math.round(Math.log(Math.max(1, metrics.aspect)) * 8);
  const rectangularityKey = Math.round(metrics.rectangularity * 8);
  const found = [];
  const seen = new Set();
  for (let areaDelta = -2; areaDelta <= 2; areaDelta += 1) {
    for (let aspectDelta = -2; aspectDelta <= 2; aspectDelta += 1) {
      for (let rectangularityDelta = -1; rectangularityDelta <= 1; rectangularityDelta += 1) {
        const bucket = index.buckets.get(`${areaKey + areaDelta}:${aspectKey + aspectDelta}:${rectangularityKey + rectangularityDelta}`) ?? [];
        for (const template of bucket) if (!seen.has(template.id)) { seen.add(template.id); found.push(template); }
      }
    }
  }
  return found;
}

function matchTemplate(target, templates, options = {}) {
  const targetArea = polygonArea(target.ring);
  const targetMetrics = shapeMetrics(target.ring);
  const random = options.random ?? rngFor(`${seedText}|match|${target.id}`);
  const forbiddenTemplateIds = options.forbiddenTemplateIds ?? new Set();
  const indexedCandidates = options.shapeIndex ? templatesNearShape(options.shapeIndex, targetMetrics) : templates;
  const candidatePool = (["global-office", "global-commercial", "global-industrial"].includes(styleFamily)) && indexedCandidates.length < 64
    ? templates
    : (indexedCandidates.length ? indexedCandidates : templates);
  const makeEligible = (pool) => pool.map((template) => ({ template, scale: Math.sqrt(targetArea / template.area) }))
    .filter((candidate) => candidate.scale >= 0.75 && candidate.scale <= 1.25)
    .filter((candidate) => !forbiddenTemplateIds.has(candidate.template.id));
  let eligible = makeEligible(candidatePool);
  // A sparse index bucket should not suppress a genuinely close full-block
  // match. Recheck the complete template catalog only when the cheap indexed
  // pass produced no usable candidate; composite matching never uses this
  // fallback to enumerate composite shapes.
  if (!eligible.length && candidatePool !== templates) eligible = makeEligible(templates);
  if (!eligible.length) return null;
  const sameGroup = eligible.filter((candidate) => target.morphologyGroup && candidate.template.morphologyGroup === target.morphologyGroup);
  const peerPool = sameGroup.length >= 3 ? sameGroup : eligible;
  const peers = peerPool.map((candidate) => {
    const metrics = shapeMetrics(candidate.template.ring);
    const shapeGap = Math.abs(Math.log(metrics.area / targetMetrics.area)) * 0.5 + Math.abs(Math.log(metrics.aspect / targetMetrics.aspect)) + Math.abs(metrics.rectangularity - targetMetrics.rectangularity) * 0.9;
    const medianFootprintArea = quantile(candidate.template.buildings.map((building) => building.area), 0.5) ?? 1;
    return { ...candidate, shapeGap, medianFootprintArea };
  }).sort((a, b) => a.shapeGap - b.shapeGap).slice(0, Math.min(21, peerPool.length));
  // Special-area morphology has a deliberately wide footprint-count range:
  // office cores often contain several medium buildings in a block, while
  // industrial parcels frequently contain one or two large sheds. The median
  // of the nearest shapes systematically turned both cases into the wrong
  // middle-of-the-road layout, so use style-specific peer quantiles.
  const countQuantile = styleFamilies[styleFamily].matchCountQuantile
    ?? (styleFamily === "global-office" ? 0.65 : styleFamily === "global-commercial" ? 0.82 : styleFamily === "global-industrial" ? 0.30 : 0.5);
  const coverageQuantile = styleFamily === "global-office" ? 0.70 : styleFamily === "global-commercial" ? 0.86 : styleFamily === "global-industrial" ? 0.70 : styleFamily === "china" ? 0.78 : styleFamily === "global-mixed-residential" ? 0.82 : 0.5;
  const peerExpectedCount = quantile(peers.map((peer) => peer.template.buildings.length), countQuantile) ?? peers[0].template.buildings.length;
  // A local shape neighborhood can contain only a few sparse blocks. Use the
  // catalogue's count-per-area profile as a floor so large targets do not
  // inherit a one-building expectation merely because the nearest 21 faces
  // happen to be sparse. This changes source selection only; it never creates
  // buildings or influences boundary registration.
  const catalogueCountDensity = quantile(templates.map((template) => template.buildings.length / Math.max(1, template.area)), 0.65) ?? 0;
  const expectedCount = Math.max(peerExpectedCount, targetArea * catalogueCountDensity);
  const peerBuildingArea = quantile(peers.map((peer) => peer.medianFootprintArea), 0.5) ?? 80;
  // Large special-area parcels are usually occupied by fewer, larger
  // footprints than a residential-style median would suggest. A weak
  // area-scaled prior keeps a 6,000 m² industrial face from selecting a
  // 13-small-shed template when similarly shaped large-footprint templates
  // exist, while still allowing dense office parcels to use many buildings.
  const areaScaledBuildingPrior = styleFamily === "global-office"
    ? targetArea * 0.08
    : styleFamily === "global-commercial"
      ? targetArea * 0.26
    : styleFamily === "global-industrial"
      ? targetArea * (targetArea >= 5_000 ? 0.22 : 0.16)
      : 0;
  const expectedBuildingArea = areaScaledBuildingPrior > 0
    ? Math.max(peerBuildingArea, areaScaledBuildingPrior)
    : peerBuildingArea;
  const peerCoverage = quantile(peers.map((peer) => peer.template.density), coverageQuantile) ?? 0.3;
  const catalogueCoverage = quantile(templates.map((template) => template.density), 0.65) ?? 0.3;
  const selectionExpectedCount = expectedCount / Math.max(0.55, style.sourceCountRetention ?? 1);
  // A large Chinese major-road compound with a very sparse peer is usually a
  // coverage omission in OSM. Use a modest geometry-only prior to prefer the
  // denser authentic peers already present in the pack. Small single-building
  // parcels retain their observed low-density range.
  const chinaCoverageFloor = styleFamily === "china"
    ? (targetMetrics.area >= 60_000 ? 0.30 : targetMetrics.area >= 12_000 ? 0.20 : 0.12)
    : 0;
  const expectedCoverage = Math.max(peerCoverage, catalogueCoverage, chinaCoverageFloor);
  const selectionExpectedCoverage = expectedCoverage / Math.max(style.coverageSelectionFloor ?? 0.55, style.sourceCoverageRetention ?? 1);
  const scored = [];
  for (const candidate of eligible) {
    const registration = registerRings(candidate.template.ring, target.ring, candidate.scale);
    // Japanese residential parcels are often recorded with narrow irregular
    // access lanes folded into the boundary. Keep the normal tight gate for
    // other families, while allowing a small additional registration window
    // so an otherwise authentic full source block can be clipped to that
    // lane geometry instead of producing no buildings at all.
    const registrationLimit = options.relaxedBoundary
      ? (majorBoundaryStyle ? 0.20 : 0.22)
      : (styleFamily === "japan" ? 0.135 : styleFamily === "china" ? 0.16 : 0.115);
    if (registration.rms > registrationLimit) continue;
    // Registration RMS is calculated from evenly sampled boundary points. A
    // template can still have one protruding corner outside the target after
    // that average looks good, which later rejects many authentic buildings.
    // Score this containment fit while choosing the source block so a close
    // boundary match wins over a merely similar average outline.
    const mappedRing = mappedTemplateRing(candidate.template, target, candidate.scale, registration.angle);
    const boundaryFit = boundaryFitMetrics(mappedRing, target.ring, targetArea);
    const symmetricBoundaryFit = symmetricBoundaryFitMetrics(mappedRing, target.ring, targetArea);
    const deadEndFit = deadEndFitMetrics(candidate.template, target, candidate.scale, registration.angle);
    // Do not call a template a complete-block match when a large fraction of
    // its transformed vertices sits outside the target. Such a match can have
    // a low average RMS while still rejecting most source buildings later.
    // A complete-block match must really occupy the same face. The previous
    // 0.48 penalty / 0.44+ outside-vertex cases allowed a long narrow source
    // parcel to pass for a broad irregular target, which visibly replaced the
    // target arrangement with an unrelated row of source houses. Allow only
    // a small corner discrepancy; larger differences must use boundary
    // composition or a face split instead.
    // A complete-block match must really occupy the same face. The previous
    // 0.48 penalty / 0.44+ outside-vertex cases allowed a long narrow source
    // parcel to pass for a broad irregular target, which visibly replaced the
    // target arrangement with an unrelated row of source houses. Allow only
    // a small corner discrepancy; larger differences must use boundary
    // composition or a face split instead.
    // Permit a small corner/registration discrepancy, but reject source
    // faces whose majority of vertices or boundary length sits elsewhere.
    // These are deliberately looser than the old unconditional bypass while
    // still preventing a nested or half-overlapping ring from claiming a
    // whole-block match.
    // Major-road office/industrial faces are often long and regular.  A
    // source ring with a third of its vertices outside the target is not a
    // complete face match, even when its mean registration RMS is small;
    // accepting it would copy a sparse one-building parcel into a much denser
    // target.  Push those borderline cases into the composite route, whose
    // pieces are still selected by their boundary curves only.
    const boundaryOutsideRatioLimit = options.relaxedBoundary
      ? (majorBoundaryStyle ? 0.62 : 0.68)
      : (majorBoundaryStyle ? 0.36 : styleFamily === "japan" ? 0.55 : 0.50);
    const boundaryPenaltyLimit = options.relaxedBoundary
      ? (majorBoundaryStyle ? 0.62 : 0.72)
      : (majorBoundaryStyle ? 0.36 : styleFamily === "japan" ? 0.58 : 0.55);
    // A whole-block match is the strongest claim the generator makes.  Keep
    // its two-sided boundary deviation tight; a source rectangle that merely
    // shares one long edge must fall through to the puzzle compositor.
    const symmetricBoundaryLimit = options.relaxedBoundary
      ? (majorBoundaryStyle ? 0.16 : 0.18)
      : (majorBoundaryStyle ? 0.095 : 0.075);
    if (symmetricBoundaryFit.p90 > symmetricBoundaryLimit) continue;
    // Vertex containment is intentionally a secondary gate. A source ring
    // can sit a few decimetres outside a target corner after registration
    // even when both boundary curves coincide; the actual buildings still go
    // through the hard containment check. Let the symmetric curve metric make
    // that distinction instead of rejecting a good puzzle tile on one vertex.
    // A close average distance cannot excuse a source ring whose vertices
    // mostly lie outside the target. Keep the whole-boundary claim honest:
    // outside ratio and boundary penalty are hard gates; building placement
    // is still deferred to the later source-footprint pass.
    if (boundaryFit.outsideRatio > boundaryOutsideRatioLimit || boundaryFit.penalty > boundaryPenaltyLimit) continue;
    // Boundary matching is deliberately independent from building
    // placement.  A source block can be the correct global face even when a
    // few source footprints need the later house-level shrink/translation or
    // one-to-one replacement pass.  Do not demote a good boundary match to a
    // frontage fragment because a building does not fit yet.
    const countPenalty = Math.abs(Math.log((candidate.template.buildings.length + 0.5) / (selectionExpectedCount + 0.5)));
    const footprintArea = quantile(candidate.template.buildings.map((building) => building.area), 0.5) ?? 1;
    const buildingSizePenalty = Math.abs(Math.log((footprintArea + 1) / (expectedBuildingArea + 1)));
    const coveragePenalty = Math.abs(Math.log((candidate.template.density + 0.01) / (selectionExpectedCoverage + 0.01)));
    const groupPenalty = target.morphologyGroup && candidate.template.morphologyGroup !== target.morphologyGroup && sameGroup.length >= 3 ? 0.025 : 0;
    const industrialUnderfilledCountPenalty = styleFamily === "global-industrial" && targetArea >= 1_800 && candidate.template.buildings.length < 2 ? 0.10 : 0;
    const sourceInterior = majorBoundaryStyle && targetArea >= 2_500
      ? sourceInteriorCoverageDiagnostics(candidate.template)
      : null;
    // Interior/building arrangement is evaluated only after a boundary
    // source has been selected. It must not disqualify a geometrically close
    // face during the boundary matching layer.
    const sourceInteriorPenalty = 0;
    const coverageWeight = styleFamily === "global-mixed-residential"
      ? 0.80
      : styleFamily === "global-office" ? 0.45
      : styleFamily === "global-commercial" ? 0.58
      : (majorBoundaryStyle || styleFamily === "japan" || styleFamily === "europe" || styleFamily === "north-america") ? 0.24 : 0.11;
    const countWeight = styleFamilies[styleFamily].matchCountWeight ?? 0.14;
    const deadEndWeight = target.deadEndLines?.length ? 0.46 : 0;
    const score = registration.rms + boundaryFit.penalty * 0.12 + symmetricBoundaryFit.penalty * 0.62 + countPenalty * countWeight + buildingSizePenalty * 0.035 + coveragePenalty * coverageWeight + deadEndFit.penalty * deadEndWeight + groupPenalty + industrialUnderfilledCountPenalty + sourceInteriorPenalty;
    scored.push({ ...candidate, registration, expectedCount, expectedBuildingArea, expectedCoverage, countPenalty, buildingSizePenalty, boundaryFit, symmetricBoundaryFit, deadEndFit, sourceInterior, sourceInteriorPenalty, score });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => a.score - b.score);
  const bestScore = scored[0].score;
  // Keep the boundary registration tight, but sample among several near-best
  // real blocks. A soft score window makes a new seed choose a different
  // authentic arrangement without accepting a visibly wrong block shape.
  const broadNear = scored.filter((candidate, index) => index < 18 && candidate.score <= bestScore + 0.045);
  const constrainedNear = broadNear.filter((candidate) => candidate.countPenalty <= 0.82 && candidate.buildingSizePenalty <= 0.95 && candidate.coveragePenalty <= 1.15 && candidate.boundaryFit.outsideRatio <= (majorBoundaryStyle ? 0.28 : styleFamily === "japan" ? 0.24 : 0.20) && candidate.boundaryFit.penalty <= (majorBoundaryStyle ? 0.32 : styleFamily === "japan" ? 0.30 : 0.24));
  const near = constrainedNear.length ? constrainedNear : broadNear.slice(0, Math.min(6, broadNear.length));
  const weighted = near.map((candidate) => ({ candidate, weight: Math.exp(-(candidate.score - bestScore) * 46) }));
  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
  let cursor = random() * totalWeight;
  for (const item of weighted) {
    cursor -= item.weight;
    if (cursor <= 0) {
      const selected = item.candidate;
      // Layout QA belongs to the placement layer. Evaluate it once, after
      // the whole-face boundary match has been selected, so house position,
      // road conflicts, and overlap cannot distort boundary matching or turn
      // every candidate comparison into an O(buildings²) geometry pass.
      const layoutFit = layoutFitMetrics(selected.template, target, selected.scale, selected.registration.angle);
      return { ...selected, layoutFit, matchRank: near.indexOf(selected), matchPoolSize: near.length, matchCandidates: near };
    }
  }
  const selected = near[0];
  const layoutFit = layoutFitMetrics(selected.template, target, selected.scale, selected.registration.angle);
  return { ...selected, layoutFit, matchRank: 0, matchPoolSize: near.length, matchCandidates: near };
}

function expectedCoverageForTarget(target, templates) {
  const targetMetrics = shapeMetrics(target.ring);
  const sameGroup = templates.filter((template) => target.morphologyGroup && template.morphologyGroup === target.morphologyGroup);
  const pool = sameGroup.length >= 3 ? sameGroup : templates;
  const peers = pool.map((template) => {
    const metrics = shapeMetrics(template.ring);
    const shapeGap = Math.abs(Math.log(metrics.area / targetMetrics.area)) * 0.5 + Math.abs(Math.log(metrics.aspect / targetMetrics.aspect)) + Math.abs(metrics.rectangularity - targetMetrics.rectangularity) * 0.9;
    return { template, shapeGap };
  }).sort((a, b) => a.shapeGap - b.shapeGap).slice(0, Math.min(21, pool.length));
  const quantileLevel = styleFamily === "global-mixed-residential"
    ? 0.78
    : ["global-office", "global-commercial", "global-industrial"].includes(styleFamily)
      ? 0.70
      : 0.5;
  const localCoverage = quantile(peers.map((peer) => peer.template.density), quantileLevel) ?? 0.3;
  const catalogueCoverage = quantile(templates.map((template) => template.density), 0.65) ?? 0.3;
  return Math.max(localCoverage, catalogueCoverage);
}

function expectedBuildingCountForTarget(target, templates) {
  if (!templates.length) return 0;
  const targetMetrics = shapeMetrics(target.ring);
  const sameGroup = templates.filter((template) => target.morphologyGroup && template.morphologyGroup === target.morphologyGroup);
  const pool = sameGroup.length >= 3 ? sameGroup : templates;
  const peers = pool.map((template) => {
    const metrics = shapeMetrics(template.ring);
    const shapeGap = Math.abs(Math.log(metrics.area / targetMetrics.area)) * 0.5 + Math.abs(Math.log(metrics.aspect / targetMetrics.aspect)) + Math.abs(metrics.rectangularity - targetMetrics.rectangularity) * 0.9;
    return { template, shapeGap };
  }).sort((a, b) => a.shapeGap - b.shapeGap).slice(0, Math.min(21, pool.length));
  const localCount = quantile(peers.map((peer) => peer.template.buildings.length), 0.5) ?? 0;
  const catalogueCountDensity = quantile(templates.map((template) => template.buildings.length / Math.max(1, template.area)), 0.65) ?? 0;
  return Math.max(localCount, target.area * catalogueCountDensity);
}

function expectedFootprintAreaForTarget(target, templates) {
  if (!templates.length) return 80;
  const targetMetrics = shapeMetrics(target.ring);
  const sameGroup = templates.filter((template) => target.morphologyGroup && template.morphologyGroup === target.morphologyGroup);
  const pool = sameGroup.length >= 3 ? sameGroup : templates;
  const peers = pool.map((template) => {
    const metrics = shapeMetrics(template.ring);
    const shapeGap = Math.abs(Math.log(metrics.area / targetMetrics.area)) * 0.5 + Math.abs(Math.log(metrics.aspect / targetMetrics.aspect)) + Math.abs(metrics.rectangularity - targetMetrics.rectangularity) * 0.9;
    return { template, shapeGap, medianFootprintArea: quantile(template.buildings.map((building) => building.area), 0.5) ?? 80 };
  }).sort((a, b) => a.shapeGap - b.shapeGap).slice(0, Math.min(21, pool.length));
  return quantile(peers.map((peer) => peer.medianFootprintArea), 0.5) ?? 80;
}

function generateByTemplate(target, match, setbackProfiles, roadSetbackProfiles, placementTarget = target, candidates = [], regionRing = null, generatorStyle = "matched-block", minBoundaryClearance = 0, maxCandidates = Infinity, minimumInteriorDepth = 0, options = {}) {
  const sourceCenter = match.template.centroid;
  const targetCenter = options.anchorPoint
    ?? (options.useInteriorAnchor ? interiorAnchorPoint(target.ring) : target.centroid);
  const scale = match.scale;
  const angle = match.registration.angle;
  const random = rngFor(`${seedText}|${target.id}|${match.template.id}`);
  const countFit = Math.max(0.78, Math.min(1.18, match.expectedCount / Math.max(1, match.template.buildings.length)));
  // A selected source block is already an authentic local arrangement. The
  // old lower bound of 0.65 deleted too many source buildings before the
  // placement checks ran, which created a systematic count/coverage deficit.
  // Keep almost all source buildings and let geometry/collision checks do the
  // actual filtering. A balance pass can raise this to 1.0 without importing
  // buildings from another source block.
  // Once a source face has been selected, retain its complete footprint set.
  // Density is a property of the source catalogue, not a deletion lottery:
  // dropping source buildings here is the direct cause of low count and
  // coverage even when the face registration itself is accurate.
  const keepProbability = options.keepProbability ?? (options.sourceFaithful ? 1 : Math.max(0.88, Math.min(1, style.density * (countFit >= 1 ? 1 : 0.98))));
  const skipSourceIds = options.skipSourceIds ?? new Set();
  // Every emitted footprint must come from the selected source template (or
  // one of the explicitly selected composite source templates). Do not swap
  // in a donor from an unrelated block during ordinary generation.
  const jitterFactor = options.jitterFactor ?? 1;
  // If the selected source face is smaller than the target, allow a bounded
  // footprint-only growth after the whole face has been scaled. The same
  // collision and containment checks still apply; houses that do not fit keep
  // their unexpanded source size or use the existing same-source replacement.
  const specialFootprintScale = scale > 1.02
    ? Math.min(maxSourceFootprintExpansion, Math.max(1, 1.25 / scale))
    : 1;
  // A complete source block is indivisible on the normal route.  If one
  // source footprint cannot survive the target boundary or collides with a
  // sibling after the uniform block transform, allow a one-to-one
  // replacement from the same source block.  The replacement keeps the
  // failed footprint's target position and uses only a smaller real source
  // ring; it is never a synthetic fill and never imports a donor from a
  // different block.
  const usedSourceIds = new Set(candidates.map((candidate) => candidate.properties?.templateOsmId).filter(Boolean));
  const mapHomeRing = (home, localScaleJitter = 1, localAngleJitter = 0, offsetX = 0, offsetY = 0, footprintExpansion = specialFootprintScale) => {
    const center = polygonCentroid(home.ring);
    const cosine = Math.cos(angle + localAngleJitter);
    const sine = Math.sin(angle + localAngleJitter);
    const footprintScale = scale * footprintExpansion * localScaleJitter;
    return home.ring.map((point) => {
      const x = point.x - center.x;
      const y = point.y - center.y;
      const rotated = { x: footprintScale * (x * cosine - y * sine), y: footprintScale * (x * sine + y * cosine) };
      return {
        x: targetCenter.x + (center.x - sourceCenter.x) * scale * Math.cos(angle) - (center.y - sourceCenter.y) * scale * Math.sin(angle) + rotated.x + offsetX,
        y: targetCenter.y + (center.x - sourceCenter.x) * scale * Math.sin(angle) + (center.y - sourceCenter.y) * scale * Math.cos(angle) + rotated.y + offsetY,
      };
    });
  };
  const sourceLayoutRings = match.template.buildings.map((home) => {
    const ring = mapHomeRing(home, 1, 0, 0, 0, 1);
    return { key: home.osmId, ring, bounds: bounds(ring) };
  });
  const tryPlaceSourceRing = (home, ring, sourceProperties, markUsed = true) => {
    const placed = addIfValid(
      placementTarget.ring,
      candidates,
      ring,
      sourceProperties,
      placementTarget.clearanceLines,
      profileForCandidate({ properties: sourceProperties }, setbackProfiles, placementTarget.city ?? target.city),
      roadSetbackProfiles,
      random,
      options,
    );
    if (placed && markUsed) usedSourceIds.add(home.osmId);
    return placed;
  };
  for (const originalHome of match.template.buildings) {
    if (candidates.length >= maxCandidates) break;
    if (skipSourceIds.has(originalHome.osmId) || usedSourceIds.has(originalHome.osmId)) continue;
    if (random() > keepProbability) continue;
    const home = originalHome;
    const center = polygonCentroid(home.ring);
    const scaleJitter = 1 + (random() * 2 - 1) * style.scaleJitter * jitterFactor;
    const angleJitter = (random() * 2 - 1) * style.rotationJitterDegrees * Math.PI / 180 * jitterFactor;
    const offsetX = (random() * 2 - 1) * style.positionJitterMeters * jitterFactor;
    const offsetY = (random() * 2 - 1) * style.positionJitterMeters * jitterFactor;
    const sourceSizedRing = mapHomeRing(home, scaleJitter, angleJitter, offsetX, offsetY, 1);
    const fittedSourceSizedRing = ["global-office", "global-commercial", "global-industrial"].includes(styleFamily) && options.fitSpecialFootprints !== false
      ? fitSpecialFootprintInside(sourceSizedRing, placementTarget.ring)
      : sourceSizedRing;
    if (!fittedSourceSizedRing) continue;
    if (options.minimumSourceInteriorDepth > 0
      && pointToRingDistance(polygonCentroid(fittedSourceSizedRing), placementTarget.ring) < options.minimumSourceInteriorDepth) continue;
    const houseCentroid = polygonCentroid(fittedSourceSizedRing);
    if (regionRing && !pointInRing(houseCentroid, regionRing)) continue;
    if (minBoundaryClearance > 0 && pointToRingDistance(houseCentroid, placementTarget.ring) < minBoundaryClearance) continue;
    if (minimumInteriorDepth > 0 && pointToRingDistance(houseCentroid, placementTarget.ring) < minimumInteriorDepth) continue;
    const properties = makeCandidateProperties(home, generatorStyle);
    let placed = false;
    for (const expansion of candidateFootprintExpansionScales(specialFootprintScale)) {
      const expandedRing = mapHomeRing(home, scaleJitter, angleJitter, offsetX, offsetY, expansion);
      if (overlapsAnyMappedBuilding(expandedRing, sourceLayoutRings, home.osmId)) continue;
      const fittedExpandedRing = ["global-office", "global-commercial", "global-industrial"].includes(styleFamily) && options.fitSpecialFootprints !== false
        ? fitSpecialFootprintInside(expandedRing, placementTarget.ring)
        : expandedRing;
      if (fittedExpandedRing && tryPlaceSourceRing(home, fittedExpandedRing, properties)) {
        placed = true;
        break;
      }
    }
    if (placed) continue;
    // If every bounded enlargement either conflicts with a mapped neighbor,
    // the target boundary or a road, retain the exact unexpanded source ring.
    if (tryPlaceSourceRing(home, fittedSourceSizedRing, properties)) continue;
    const houseRing = sourceSizedRing;
    if (!options.allowSourceReplacement || !options.sourceFaithful) continue;

    // Preserve one source building for one source building.  The alternate
    // ring is aligned to the failed source building's mapped centroid, then
    // tried at bounded shrink factors so the local arrangement changes as
    // little as possible while resolving a genuine overlap or edge conflict.
    const failedCenter = polygonCentroid(houseRing);
    const replacements = [home, ...match.template.buildings
      .filter((candidate) => !skipSourceIds.has(candidate.osmId)
        && !usedSourceIds.has(candidate.osmId)
        && candidate.osmId !== home.osmId
        && candidate.area < home.area * 0.98)
      .sort((a, b) => Math.abs(a.area - home.area * 0.97) - Math.abs(b.area - home.area * 0.97))];
    let replaced = false;
    for (const replacement of replacements) {
      if (replaced) break;
      const baseReplacement = mapHomeRing(replacement, 1, 0, 0, 0, 1);
      const replacementCenter = polygonCentroid(baseReplacement);
      const alignX = failedCenter.x - replacementCenter.x;
      const alignY = failedCenter.y - replacementCenter.y;
      for (const factor of [1, 0.98, 0.95, 0.92]) {
        const replacementRing = baseReplacement.map((point) => ({
          x: failedCenter.x + (point.x + alignX - failedCenter.x) * factor,
          y: failedCenter.y + (point.y + alignY - failedCenter.y) * factor,
        }));
        if (overlapsAnyMappedBuilding(replacementRing, sourceLayoutRings, [home.osmId, replacement.osmId])) continue;
        const replacementProperties = makeCandidateProperties(replacement, generatorStyle);
        replacementProperties.sourceReplacementFor = home.osmId;
        // Reusing the failed source ring keeps the one-to-one source mapping.
        // A different same-block ring is allowed as a replacement, but it
        // must remain available for its own original position later in this
        // loop so the complete source count is preserved.
        if (tryPlaceSourceRing(replacement, replacementRing, replacementProperties, replacement.osmId === home.osmId)) {
          replaced = true;
          break;
        }
      }
    }
  }
  return candidates;
}

// A validation face may be a little different from the source block even
// when their outlines register closely.  This baseline counts only the
// source footprints that can be mapped into the target face without clipping,
// mapped-road intersection, or mutual overlap.  It is used for QA only; the
// generator still places buildings through addIfValid(), which may apply the
// same bounded fit and source-preserving collision checks.
function feasibleDirectSourceMetrics(target, match) {
  if (!target?.ring || !match?.template?.buildings?.length) return { count: 0, area: 0 };
  const sourceCenter = match.template.centroid;
  const targetCenter = target.centroid;
  const scale = match.scale;
  const angle = match.registration.angle;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const mapped = match.template.buildings.map((building) => {
    const center = polygonCentroid(building.ring);
    return building.ring.map((point) => {
      const x = (point.x - center.x) * scale;
      const y = (point.y - center.y) * scale;
      return {
        x: targetCenter.x + (center.x - sourceCenter.x) * scale * cosine - (center.y - sourceCenter.y) * scale * sine + x * cosine - y * sine,
        y: targetCenter.y + (center.x - sourceCenter.x) * scale * sine + (center.y - sourceCenter.y) * scale * cosine + x * sine + y * cosine,
      };
    });
  });
  const collisionLines = (target.clearanceLines ?? []).filter((line) => line.collisionEligible !== false);
  const accepted = [];
  let area = 0;
  for (const ring of mapped) {
    if (!polygonContainsRing(target.ring, ring)) continue;
    if (collisionLines.some((line) => polylineToPolygonDistance(line.points, ring) <= 0.05)) continue;
    if (accepted.some((existing) => polygonsOverlap(existing, ring))) continue;
    accepted.push(ring);
    area += polygonArea(ring);
  }
  return { count: accepted.length, area };
}

function balanceDirectSourceBuildings(target, match, candidates, setbackProfiles, roadSetbackProfiles, expectedCount, expectedCoverage, placementOptions = {}) {
  if (!match?.template?.buildings?.length || !candidates) return 0;
  const currentArea = candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
  const expectedArea = Math.max(20, target.area * Math.max(0.02, expectedCoverage ?? 0));
  const sourceCount = match.template.buildings.length;
  const desiredCount = styleFamily === "japan"
    ? sourceCount
    : Math.min(sourceCount, Math.max(candidates.length, Math.ceil(Math.max(1, expectedCount) * 0.9)));
  const needsCount = candidates.length < desiredCount;
  // Run the source-only second pass only when the accepted source footprint
  // is substantially below the selected block's expected area. This keeps
  // source balancing as a narrow retry rather than the primary generator
  // route; only unused buildings from the same source template can be added.
  const needsCoverage = currentArea < expectedArea * (styleFamily === "japan" || styleFamily === "china" ? 0.82 : 0.62);
  if (!needsCount && !needsCoverage) return 0;
  const before = candidates.length;
  const existingSourceIds = new Set(candidates.map((candidate) => candidate.properties?.templateOsmId).filter(Boolean));
  generateByTemplate(
    target,
    match,
    setbackProfiles,
    roadSetbackProfiles,
    target,
    candidates,
    null,
    "source-balance",
    0,
    Math.max(desiredCount, candidates.length),
    0,
    {
      ...placementOptions,
      keepProbability: 1,
      // The balancing pass is source-faithful: retain the selected source
      // geometry exactly so that coverage/count differences measure the
      // placement constraints rather than an avoidable jitter displacement.
      jitterFactor: 0,
      skipSourceIds: existingSourceIds,
      sourceFaithful: true,
    },
  );
  return candidates.length - before;
}

function sourcePartBudgetForTarget(target, routeHints = {}) {
  const targetEdges = mergedBoundarySegments(target.ring, 7);
  const edgeMedianLength = quantile(targetEdges.map((edge) => edge.length), 0.5) ?? 1;
  const edgeAnomalyScore = (edge) => {
    const lengthOutlier = Math.abs(Math.log((edge.length + 4) / (edgeMedianLength + 4)));
    const turnContrast = ((edge.turnIn ?? 0) + (edge.turnOut ?? 0)) / Math.PI;
    const neighborContrast = (edge.prevLength && edge.nextLength)
      ? Math.abs(Math.log((edge.prevLength + 4) / (edge.nextLength + 4)))
      : 0;
    return lengthOutlier * 1.2 + turnContrast * 0.9 + neighborContrast * 0.55;
  };
  const anomalyScores = targetEdges.map((edge) => edgeAnomalyScore(edge));
  const maxAnomaly = Math.max(...anomalyScores, 0);
  const turnDensity = targetEdges.filter((edge) => ((edge.turnIn ?? 0) + (edge.turnOut ?? 0)) > Math.PI * 0.18).length / Math.max(1, targetEdges.length);
  const shapeMetricsForParts = shapeMetrics(target.ring);
  const complexityScore = (targetEdges.length >= 18 ? 2 : targetEdges.length >= 9 ? 1 : 0)
    + (maxAnomaly >= 4.5 ? 1 : 0)
    + (turnDensity >= 0.50 ? 1 : 0)
    + (shapeMetricsForParts.rectangularity < 0.65 ? 1 : 0);
  const manyCloseWholeMatches = (routeHints.directMatchPoolSize ?? 0) >= 7 && (routeHints.directQuality ?? 0) >= 0.42;
  const needsInteriorRepair = Boolean(routeHints.needsInteriorRepair) && target.area >= 2_500;
  // If a complete-block route was considered but declined, a large face may
  // still need a second authentic source face to recover coverage. Keep the
  // one-source preference for a route that actually selected the whole block;
  // composition gets a bounded two-part budget when it is the active route.
  const declinedWholeBlock = routeHints.directRouteSelected === false && target.area >= 8_000;
  // If there is no usable complete-block match, a simple outline still needs
  // a second source face available for the interior.  The previous branch
  // returned maxParts=1 for low-complexity no-match parcels, which made
  // employment blocks fall back to an empty result or a perimeter fragment.
  // Keep one source block for genuinely close/simple matches, but allow two
  // source faces when the direct route is absent; complex outlines can still
  // reach three through the existing complexity score.
  const noDirectMatch = (routeHints.directQuality ?? 0) <= 0.001;
  // A cul-de-sac is an internal partition hint, not a reason to shrink the
  // source houses. If the continuous route probability selected separation,
  // reserve at least two authentic source faces so the lane can be used as a
  // seam between them. This branch is driven by probability, not a hard
  // geometry threshold.
  const culDeSacSplit = Boolean(routeHints.deadEndSplitSelected && target.deadEndLines?.length);
  const maxParts = needsInteriorRepair
    ? Math.max(2, complexityScore >= 3 ? 3 : 2)
    : culDeSacSplit
      ? Math.max(2, complexityScore >= 3 ? 3 : 2)
    : (manyCloseWholeMatches && !declinedWholeBlock) || ((routeHints.directQuality ?? 0) >= 0.72 && !declinedWholeBlock)
      ? 1
      : noDirectMatch
        ? Math.max(2, complexityScore >= 3 ? 3 : 2)
        : declinedWholeBlock
          ? Math.max(2, complexityScore >= 3 ? 3 : 2)
        : complexityScore >= 3
          ? 3
          : complexityScore >= 1.5
            ? 2
            : 1;
  return { maxParts, complexityScore: Number(complexityScore.toFixed(3)), maxAnomaly, turnDensity, needsInteriorRepair };
}

function interiorCoverageDiagnostics(target, candidates) {
  const targetBox = bounds(target.ring);
  const minimumSpan = Math.max(1, Math.min(targetBox.maxX - targetBox.minX, targetBox.maxY - targetBox.minY));
  // A boundary frontage is expected to sit a few metres from the road. For a
  // large target, buildings must also reach a genuinely interior band. The
  // threshold scales with the narrow dimension so a slender block is not
  // penalized as if it were a square compound.
  const interiorDepthThreshold = Math.max(10, Math.min(56, minimumSpan * (target.area >= 12_000 ? 0.19 : 0.14)));
  const depths = candidates.map((candidate) => ({ candidate, depth: pointToRingDistance(polygonCentroid(candidate.ring), target.ring) }));
  const interior = depths.filter(({ depth }) => depth >= interiorDepthThreshold);
  const totalArea = candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
  const interiorArea = interior.reduce((sum, item) => sum + polygonArea(item.candidate.ring), 0);
  // Keep the gate for genuinely large compounds, but do not reject small
  // street blocks merely because every authentic source footprint sits near
  // its edge. The previous 2,500 m²/one-interior-building rule turned valid
  // four-to-six-building European parcels into empty outputs.
  const minimumInteriorCount = target.area >= 12_000 ? 3 : target.area >= 8_000 ? 2 : 0;
  const requiredInteriorAreaRatio = target.area >= 12_000 ? 0.15 : target.area >= 8_000 ? 0.10 : 0;
  const valid = minimumInteriorCount === 0
    || (interior.length >= minimumInteriorCount && interiorArea / Math.max(1, totalArea) >= requiredInteriorAreaRatio);
  return {
    valid,
    threshold: Number(interiorDepthThreshold.toFixed(3)),
    interiorCount: interior.length,
    interiorAreaRatio: Number((interiorArea / Math.max(1, totalArea)).toFixed(4)),
    maxDepth: Number(Math.max(0, ...depths.map((item) => item.depth)).toFixed(3)),
  };
}

// A source block with only a perimeter row cannot repair a large target that
// has lost its interior during fitting. Evaluate the source arrangement in its
// own coordinate system before accepting it as a direct large-block match.
// This remains source-only: it never reads the target's original buildings.
function sourceInteriorCoverageDiagnostics(template) {
  if (!template?.ring || !Array.isArray(template.buildings) || !template.buildings.length) {
    return { valid: false, interiorCount: 0, interiorAreaRatio: 0, threshold: Infinity, maxDepth: 0 };
  }
  const strict = interiorCoverageDiagnostics({
    ring: template.ring,
    area: template.area ?? polygonArea(template.ring),
    centroid: template.centroid ?? polygonCentroid(template.ring),
  }, template.buildings);
  if (strict.valid) return strict;
  // Employment parcels often contain one large central shed or office slab.
  // The generic residential gate asks for several interior footprints and
  // would incorrectly reject that authentic sparse arrangement. Accept one
  // genuinely interior, substantial source footprint while still rejecting a
  // pure perimeter row.
  const sourceArea = template.area ?? polygonArea(template.ring);
  const sourceBounds = bounds(template.ring);
  const sourceSpan = Math.max(1, Math.min(sourceBounds.maxX - sourceBounds.minX, sourceBounds.maxY - sourceBounds.minY));
  const relaxedThreshold = sourceArea >= 8_000
    ? Math.max(10, Math.min(56, sourceSpan * 0.10))
    : strict.threshold;
  const interiorBuildings = template.buildings.filter((building) => pointToRingDistance(polygonCentroid(building.ring), template.ring) >= relaxedThreshold);
  const interiorArea = interiorBuildings.reduce((sum, building) => sum + polygonArea(building.ring), 0);
  const largestInteriorArea = Math.max(0, ...interiorBuildings.map((building) => polygonArea(building.ring)));
  const relaxedAreaRatio = sourceArea >= 8_000
    ? (styleFamily === "global-industrial" ? 0.0015 : 0.02)
    : 0.08;
  const relaxedValid = interiorBuildings.length >= 1
    && interiorArea / Math.max(1, sourceArea) >= relaxedAreaRatio
    && (largestInteriorArea / Math.max(1, sourceArea) >= (sourceArea >= 8_000 ? (styleFamily === "global-industrial" ? 0.002 : 0.03) : 0.12) || interiorBuildings.length >= 2);
  return { ...strict, valid: relaxedValid, relaxed: relaxedValid };
}

// The strict interior gate is calibrated for residential parcels, where a
// large block normally contains several separate buildings.  Office and
// industrial parcels are often represented by one or two large slabs or
// sheds.  Keep the strict diagnostic for reporting, but use this style-aware
// acceptance check when deciding whether a source-faithful recovery can be
// emitted.  A single central slab is acceptable; a perimeter-only row is not.
function interiorCoverageAcceptable(target, candidates) {
  const strict = interiorCoverageDiagnostics(target, candidates);
  if (strict.valid || target.area < 2_500 || !majorBoundaryStyle) return strict.valid;
  const sourceArea = Math.max(1, target.area);
  const targetBounds = bounds(target.ring);
  const targetSpan = Math.max(1, Math.min(targetBounds.maxX - targetBounds.minX, targetBounds.maxY - targetBounds.minY));
  const relaxedThreshold = target.area >= 8_000
    ? Math.max(10, Math.min(56, targetSpan * 0.10))
    : strict.threshold;
  const interiorCandidates = candidates.filter((candidate) => pointToRingDistance(polygonCentroid(candidate.ring), target.ring) >= relaxedThreshold);
  const interiorArea = interiorCandidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
  const largestInteriorArea = Math.max(0, ...interiorCandidates.map((candidate) => polygonArea(candidate.ring)));
  const relaxedAreaRatio = sourceArea >= 8_000
    ? (styleFamily === "global-industrial" ? 0.0015 : 0.02)
    : 0.08;
  return interiorCandidates.length >= 1
    && interiorArea / sourceArea >= relaxedAreaRatio
    && (largestInteriorArea / sourceArea >= (sourceArea >= 8_000 ? (styleFamily === "global-industrial" ? 0.002 : 0.03) : 0.12) || interiorCandidates.length >= 2);
}

// A deeply concave employment face can have no geometrically safe center
// after the outside roads are respected. In that narrow case, keep the small
// source-faithful set that actually fits instead of returning an empty block;
// the low rectangularity and low coverage limits prevent this from becoming a
// general perimeter-row fallback.
function irregularSparseEmploymentAcceptable(target, candidates) {
  if (!majorBoundaryStyle || !candidates?.length || target.area < 2_500) return false;
  const metrics = shapeMetrics(target.ring);
  const targetBounds = bounds(target.ring);
  const targetSpan = Math.max(1, Math.min(targetBounds.maxX - targetBounds.minX, targetBounds.maxY - targetBounds.minY));
  // A concave employment face may genuinely contain only one or two source
  // buildings, but they still need to occupy the face rather than form a
  // road-side necklace. Use a shallower, shape-scaled depth than the normal
  // residential gate so narrow faces remain eligible while a zero-interior
  // perimeter result is rejected.
  const minimumInteriorDepth = Math.max(8, Math.min(28, targetSpan * 0.05));
  const maxDepth = Math.max(0, ...candidates.map((candidate) => pointToRingDistance(polygonCentroid(candidate.ring), target.ring)));
  const area = candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
  return metrics.rectangularity < 0.18
    && maxDepth >= minimumInteriorDepth
    && area / Math.max(1, target.area) <= 0.18;
}

// A source-faithful recovery can be the only viable route for a narrow or
// heavily concave face. Allow one or two real footprints when they are clearly
// inside the face and remain a modest share of its area. This is deliberately
// separate from the employment exception so ordinary residential composites
// still need a supporting arrangement instead of a lone center building.
function sparseInteriorSourceAcceptable(target, candidates) {
  if (!candidates?.length || target.area < 2_500) return false;
  const targetBounds = bounds(target.ring);
  const targetSpan = Math.max(1, Math.min(targetBounds.maxX - targetBounds.minX, targetBounds.maxY - targetBounds.minY));
  const minimumInteriorDepth = Math.max(8, Math.min(28, targetSpan * 0.05));
  const maxDepth = Math.max(0, ...candidates.map((candidate) => pointToRingDistance(polygonCentroid(candidate.ring), target.ring)));
  const area = candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
  return maxDepth >= minimumInteriorDepth && area / Math.max(1, target.area) <= 0.35;
}

// A residential source face can legitimately contribute one interior house
// while the remaining source-faithful footprints sit along its streets. Keep
// that arrangement when there is a substantial supporting set; otherwise a
// lone center house would hide an underfilled composite.
function anchoredCompositeAcceptable(target, candidates) {
  if (!candidates?.length || target.area < 2_500) return false;
  const strict = interiorCoverageDiagnostics(target, candidates);
  return !strict.valid && strict.interiorCount >= 1 && candidates.length >= 3;
}

function generateByComposite(target, templates, setbackProfiles, roadSetbackProfiles, boundaryFrontages, expectedCount, expectedCoverage, placementTarget = target, frontageIndex = null, routeHints = {}) {
  const random = rngFor(`${seedText}|boundary-composite|${target.id}`);
  const candidates = [];
  const templateIds = [];
  const fragments = [];
  const usedFrontages = new Map();
  const usedSourceEdges = new Set();
  // A source block may contribute to one continuous target boundary run only.
  // A run can span adjacent target edges, which keeps coverage high while
  // keeping each source face in one contiguous place. Once the run ends, the
  // source block is retired and cannot reappear on a distant side.
  const retiredTemplateIds = new Set();
  const occupiedFaceRings = [];
  // Boundary matching records the uniform edge transform for each committed
  // source piece.  After the edge puzzle is fixed, the same transform is
  // reused for the complete source block so its interior arrangement gets a
  // chance to survive the separate house-level placement pass.
  const compositeTransforms = [];
  let frontageEvaluations = 0;
  let maxCandidateFrontages = 0;
  // A composite is a set of source faces. Do not cap it by a target-side
  // expected count: that silently truncates authentic source buildings and
  // makes both density metrics low. Containment and overlap checks remain the
  // only limits on what survives the mapping.
  const targetEdges = mergedBoundarySegments(target.ring, 7);
  if (targetEdges.length < 2) return { candidates, templateIds, fragments, rms: null, parts: 0 };
  const sourceFrontages = boundaryFrontages;
  if (!sourceFrontages.length) return { candidates, templateIds, fragments, rms: null, parts: 0 };
  const edgeMedianLength = quantile(targetEdges.map((edge) => edge.length), 0.5) ?? 1;
  const edgeAnomalyScore = (edge) => {
    const lengthOutlier = Math.abs(Math.log((edge.length + 4) / (edgeMedianLength + 4)));
    const turnContrast = ((edge.turnIn ?? 0) + (edge.turnOut ?? 0)) / Math.PI;
    const neighborContrast = (edge.prevLength && edge.nextLength)
      ? Math.abs(Math.log((edge.prevLength + 4) / (edge.nextLength + 4)))
      : 0;
    return lengthOutlier * 1.2 + turnContrast * 0.9 + neighborContrast * 0.55;
  };
  // Tiny chamfers often have the highest local anomaly score but make poor
  // anchors for a whole source face. Start from an unusual, representative
  // run at least near the median edge length so the first selected template
  // has room to continue as one rigid face.
  const anchorPool = targetEdges.map((edge, index) => ({ edge, index }))
    .filter(({ edge }) => edge.length >= edgeMedianLength * 0.8);
  const anchorCandidates = anchorPool.length ? anchorPool : targetEdges.map((edge, index) => ({ edge, index }));
  const anchorIndex = anchorCandidates.slice(1).reduce((best, item) => {
      const score = edgeAnomalyScore(item.edge) + Math.max(0, Math.log((item.edge.length + 4) / (edgeMedianLength + 4))) * 0.55;
      const bestScore = edgeAnomalyScore(best.edge) + Math.max(0, Math.log((best.edge.length + 4) / (edgeMedianLength + 4))) * 0.55;
      return score > bestScore ? item : best;
    }, anchorCandidates[0]).index;
  // Select one spatially separated target frontage per source face. Walking
  // the polygon in perimeter order spent all source pieces on adjacent edges,
  // so their mapped faces overlapped in the same corner. Farthest-first
  // ordering distributes the few allowed source blocks across the target.
  const edgeCenter = (edge) => ({ x: (edge.start.x + edge.end.x) / 2, y: (edge.start.y + edge.end.y) / 2 });
  const orderedEdges = [targetEdges[anchorIndex]];
  const remainingEdges = targetEdges.filter((_, index) => index !== anchorIndex);
  while (remainingEdges.length) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < remainingEdges.length; index += 1) {
      const edge = remainingEdges[index];
      const center = edgeCenter(edge);
      const separation = Math.min(...orderedEdges.map((placed) => distance(center, edgeCenter(placed))));
      const representativeLength = Math.min(1, edge.length / Math.max(1, edgeMedianLength));
      const score = separation * (0.65 + representativeLength * 0.35) + edgeAnomalyScore(edge) * edgeMedianLength * 0.08;
      if (score > bestScore) { bestScore = score; bestIndex = index; }
    }
    orderedEdges.push(remainingEdges.splice(bestIndex, 1)[0]);
  }
  const partBudget = sourcePartBudgetForTarget(target, routeHints);
  const geometryComplexity = partBudget.complexityScore;
  const maxSourceParts = Math.min(3, Math.max(partBudget.maxParts, routeHints.maxSourcePartsOverride ?? 0));
  // Every source block in a composite must earn its place by matching a
  // target boundary run. Keep the complete part budget in that puzzle stage;
  // do not reserve a slot for an unanchored block placed later in the center.
  const boundaryPartLimit = maxSourceParts;
  const boundarySearchStartedAt = performance.now();
  let activeRunIndex = -1;
  let activeTemplateId = null;
  let activeTemplateTransform = null;
  let anchor = null;
  // Boundary-piece selection is geometry-only.  The chosen source blocks are
  // transformed and their buildings are placed in the post-puzzle pass below.
  for (const [edgeOrder, edge] of orderedEdges.entries()) {
    // Keep searching enough separated target runs to complete a source block's
    // rigid outline. The old six-edge cap routinely stopped after one edge per
    // source part, leaving most of the target perimeter unmatched even when
    // later runs continued the very same transform.
    if (edgeOrder >= Math.max(6, boundaryPartLimit * 2)) break;
    // Do not partition the target edge into fixed strips before matching. At
    // each cursor position, source frontage lengths propose the next cut;
    // the best proposal is selected by boundary similarity, then the cursor
    // advances by that source-sized fragment. The target endpoints are still
    // the authoritative geometry for the final transform.
    let offset = 0;
    let segmentIndex = 0;
    const rejectedSourcePieces = new Set();
    const runIndex = edgeOrder;
    if (runIndex !== activeRunIndex) {
      if (activeTemplateId) retiredTemplateIds.add(activeTemplateId);
      activeRunIndex = runIndex;
      activeTemplateId = null;
      activeTemplateTransform = null;
    }
    while (offset < edge.length - 0.01 && segmentIndex < 64) {
      const remaining = edge.length - offset;
      const targetA = {
        x: edge.start.x + (edge.end.x - edge.start.x) * offset / edge.length,
        y: edge.start.y + (edge.end.y - edge.start.y) * offset / edge.length,
      };
      const fullSignature = edge;
      const signature = {
        ...fullSignature,
        turnIn: segmentIndex === 0 ? fullSignature.turnIn : null,
        turnOut: null,
        prevLength: segmentIndex === 0 ? fullSignature.prevLength : null,
        nextLength: null,
      };
      let indexedFrontages = frontageIndex
        ? frontagesNearLength(frontageIndex, remaining, 6, activeTemplateId, Boolean(activeTemplateId), target.area, maxSourceParts)
        : sourceFrontages;
      const candidateFrontages = indexedFrontages;
      const canOpenNewSource = !activeTemplateId && templateIds.length < boundaryPartLimit;
      const freshFrontages = candidateFrontages.filter((frontage) => activeTemplateId
        ? frontage.template.id === activeTemplateId
        : (canOpenNewSource && !retiredTemplateIds.has(frontage.template.id)));
      // The length index covers the full legal ratio interval. If its bucket
      // contains only retired templates, scanning the entire pack cannot find
      // a better legal-length candidate and needlessly turns each edge into a
      // full-library pass.
      let availableFrontages = freshFrontages.length
        ? freshFrontages
        : indexedFrontages.filter((frontage) => activeTemplateId
          ? frontage.template.id === activeTemplateId
          : (canOpenNewSource && !retiredTemplateIds.has(frontage.template.id)));
      // One source edge may contribute to one target boundary segment.  This
      // prevents repeated geometry while keeping this stage independent from
      // the number or fit of houses attached to that source edge.
      const hasUnusedBoundary = (frontage) => !usedSourceEdges.has(`${frontage.template.id}:${frontage.edgeIndex}`);
      availableFrontages = availableFrontages.filter(hasUnusedBoundary);
      if (!availableFrontages.length && activeTemplateId) {
        retiredTemplateIds.add(activeTemplateId);
        activeTemplateId = null;
        activeTemplateTransform = null;
        indexedFrontages = frontageIndex
          ? frontagesNearLength(frontageIndex, remaining, 6, null, false, target.area, maxSourceParts)
          : sourceFrontages;
        availableFrontages = indexedFrontages.filter((frontage) => templateIds.length < boundaryPartLimit && !retiredTemplateIds.has(frontage.template.id) && hasUnusedBoundary(frontage));
      }
      if (availableFrontages.length && activeTemplateId && activeTemplateTransform) {
        const hasRigidContinuation = availableFrontages.some((frontage) => {
          const length = Math.min(remaining, frontage.length);
          if (length < 4.5) return false;
          const nextPoint = {
            x: edge.start.x + (edge.end.x - edge.start.x) * (offset + length) / edge.length,
            y: edge.start.y + (edge.end.y - edge.start.y) * (offset + length) / edge.length,
          };
          const segment = { ...edge, start: targetA, end: nextPoint, length };
          if (!Number.isFinite(scoreBoundaryFrontage(segment, signature, frontage, true))) return false;
          return transformedFrontagePenalty(frontage, targetA, nextPoint, activeTemplateTransform) <= 0.16;
        });
        if (!hasRigidContinuation) {
          // End this source face's run cleanly, then let another full source
          // block anchor the next target segment under its own single rigid
          // transform.
          retiredTemplateIds.add(activeTemplateId);
          activeTemplateId = null;
          activeTemplateTransform = null;
          indexedFrontages = frontageIndex
            ? frontagesNearLength(frontageIndex, remaining, 6, null, false, target.area, maxSourceParts)
            : sourceFrontages;
          availableFrontages = indexedFrontages.filter((frontage) => templateIds.length < boundaryPartLimit && !retiredTemplateIds.has(frontage.template.id) && hasUnusedBoundary(frontage));
        }
      }
      frontageEvaluations += availableFrontages.length;
      maxCandidateFrontages = Math.max(maxCandidateFrontages, availableFrontages.length);
      // Boundary scores often tie at zero for many real OSM runs. A cheap
      // source-face sample ranks those ties before the more accurate bounded
      // grid is applied to this short list.
      const retainBest = (heap, candidate, limit = 384) => {
        const worse = (a, b) => a.score > b.score || (a.score === b.score && a.tieBreak > b.tieBreak);
        if (heap.length < limit) {
          heap.push(candidate);
          let index = heap.length - 1;
          while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (!worse(heap[index], heap[parent])) break;
            [heap[parent], heap[index]] = [heap[index], heap[parent]];
            index = parent;
          }
          return;
        }
        if (!worse(heap[0], candidate)) return;
        heap[0] = candidate;
        let index = 0;
        while (true) {
          const left = index * 2 + 1;
          const right = left + 1;
          let largest = index;
          if (left < heap.length && worse(heap[left], heap[largest])) largest = left;
          if (right < heap.length && worse(heap[right], heap[largest])) largest = right;
          if (largest === index) break;
          [heap[index], heap[largest]] = [heap[largest], heap[index]];
          index = largest;
        }
      };
      const bestPool = [];
      const bestSameGroupPool = [];
      let finitePoolCount = 0;
      let sameGroupCount = 0;
      let boundaryEligibleCount = 0;
      for (const frontage of availableFrontages) {
        const sourcePieceKey = `${frontage.template.id}:${frontage.edgeIndex}:${frontage.sourceStartDistance ?? 0}:${frontage.sourceEndDistance ?? frontage.length}`;
        if (rejectedSourcePieces.has(sourcePieceKey)) continue;
          const frontageKey = `${frontage.template.id}:${frontage.edgeIndex}`;
          const reusePenalty = (usedFrontages.get(frontageKey) ?? 0) * 0.015;
          const targetLength = Math.min(remaining, frontage.length);
          const targetB = {
            x: edge.start.x + (edge.end.x - edge.start.x) * (offset + targetLength) / edge.length,
            y: edge.start.y + (edge.end.y - edge.start.y) * (offset + targetLength) / edge.length,
          };
          const segmentEdge = { ...edge, start: targetA, end: targetB, length: targetLength };
          const closesEdge = remaining - targetLength <= 0.01;
          const candidateSignature = closesEdge
            ? { ...signature, turnOut: fullSignature.turnOut, nextLength: fullSignature.nextLength }
            : signature;
          const boundaryScore = scoreBoundaryFrontage(segmentEdge, candidateSignature, frontage, Boolean(activeTemplateId));
          if (!Number.isFinite(boundaryScore)) continue;
          boundaryEligibleCount += 1;
          const faceTransform = activeTemplateId && activeTemplateTransform
            ? activeTemplateTransform
            : transformSourceFace(frontage, targetA, targetB, target.ring);
          const continuationPenalty = activeTemplateId && activeTemplateTransform
            ? transformedFrontagePenalty(frontage, targetA, targetB, activeTemplateTransform)
            : 0;
          // One source block is one rigid puzzle piece. Later edges from the
          // same block must already line up under its first transform; each
          // edge cannot independently re-anchor the block.
          if (continuationPenalty > 0.16) continue;
          // Prefer consuming more of the still-unmatched target run, but do
          // not impose a fixed strip width. The source frontage length remains
          // the candidate that determines the next cut.
          const sizePreference = (remaining - targetLength) / Math.max(remaining, 1) * 0.15;
          // Thousands of source edges can have the same straight-line score.
          // Rank those ties by the area of the whole rigid source face after
          // this endpoint transform. This cheap face-size cue helps the short
          // list contain source faces that can tile a reasonable share of the
          // target; detailed face overlap still runs only on that short list.
          const estimatedSourceFaceArea = frontage.template.area * Math.pow(targetLength / Math.max(1, frontage.length), 2);
          const expectedFaceArea = target.area / Math.max(1, boundaryPartLimit);
          const faceAreaHintPenalty = Math.min(1.5, Math.abs(Math.log(Math.max(1, estimatedSourceFaceArea) / Math.max(1, expectedFaceArea)))) * 0.12;
          // Do not inspect source buildings while matching the boundary
          // segment.  The source face is selected from its edge geometry;
          // house-level containment, collision, and small replacements run
          // only after the puzzle piece has been committed.
          const fitPenalty = 0;
          // Mixed-residential sources have a broad density range.  Use density
          // only as a small tie-break among similarly matching boundary runs;
          // it cannot rescue a geometrically poor edge, but it avoids choosing
          // a very sparse source when an equally shaped denser block exists.
          const densityTieBreak = styleFamily === "global-mixed-residential"
            ? -Math.min(0.16, Math.max(0, frontage.template.density ?? 0) * 0.24)
            : 0;
          const baseScore = boundaryScore + sizePreference + reusePenalty + faceAreaHintPenalty + fitPenalty * 0.42 + densityTieBreak + continuationPenalty * 0.35;
        const candidate = { frontage, boundaryScore, score: baseScore, baseScore, tieBreak: random(), targetLength, fitPenalty, faceAreaHintPenalty, transform: faceTransform, continuationPenalty };
        if (!Number.isFinite(candidate.score)) continue;
        finitePoolCount += 1;
        retainBest(bestPool, candidate);
        if (!activeTemplateId && target.morphologyGroup && frontage.template.morphologyGroup === target.morphologyGroup) {
          sameGroupCount += 1;
          retainBest(bestSameGroupPool, candidate);
        }
      }
      if (!finitePoolCount) {
        const targetB = { x: edge.end.x, y: edge.end.y };
        fragments.push({ edgeIndex: edge.index, segmentIndex, targetStart: targetA, targetEnd: targetB, targetLength: Number(remaining.toFixed(3)), sourceLength: null, ratio: null, candidateFrontages: availableFrontages.length, boundaryEligibleCount, matched: false, accepted: 0 });
        break;
      }
      const candidateShortlist = (!activeTemplateId && sameGroupCount >= 6 ? bestSameGroupPool : bestPool);
      for (const proposal of candidateShortlist) {
        const candidateTargetB = {
          x: edge.start.x + (edge.end.x - edge.start.x) * (offset + proposal.targetLength) / edge.length,
          y: edge.start.y + (edge.end.y - edge.start.y) * (offset + proposal.targetLength) / edge.length,
        };
        proposal.quickFaceFit = activeTemplateId
          ? { penalty: 0, targetRatio: 1, overlapRatio: 0, areaMismatch: 0 }
          : quickSourceFacePenalty(proposal.frontage, targetA, candidateTargetB, target.ring, target.area / Math.max(1, boundaryPartLimit), occupiedFaceRings);
        proposal.score = proposal.baseScore + proposal.quickFaceFit.penalty * 0.18;
      }
      candidateShortlist.sort((a, b) => a.score - b.score || a.tieBreak - b.tieBreak);
      const near = candidateShortlist.slice(0, 48);
      const coarseCompatible = near.filter((proposal) => activeTemplateId
        || (proposal.quickFaceFit.targetRatio >= 0.62
          && proposal.quickFaceFit.overlapRatio <= 0.45
          && proposal.quickFaceFit.areaMismatch <= 1.45));
      for (const proposal of coarseCompatible) {
        const candidateTargetB = {
          x: edge.start.x + (edge.end.x - edge.start.x) * (offset + proposal.targetLength) / edge.length,
          y: edge.start.y + (edge.end.y - edge.start.y) * (offset + proposal.targetLength) / edge.length,
        };
        const expectedFaceArea = target.area / Math.max(1, boundaryPartLimit);
        proposal.transform = activeTemplateId && activeTemplateTransform
          ? activeTemplateTransform
          : transformSourceFace(proposal.frontage, targetA, candidateTargetB, target.ring);
        proposal.continuationPenalty = activeTemplateId && activeTemplateTransform
          ? transformedFrontagePenalty(proposal.frontage, targetA, candidateTargetB, activeTemplateTransform)
          : 0;
        proposal.faceFit = activeTemplateId
          ? { penalty: 0, targetRatio: 1, overlapRatio: 0, areaMismatch: 0 }
          : sourceFaceGeometryPenalty(proposal.frontage, proposal.transform, target.ring, expectedFaceArea, occupiedFaceRings);
        proposal.faceGeometryPenalty = proposal.faceFit.penalty;
        const sourceCoverage = Math.max(0.015, proposal.frontage.template.density ?? expectedCoverage);
        const sourceBuildingDensity = proposal.frontage.template.buildings.length / Math.max(1, proposal.frontage.template.area);
        const expectedBuildingDensity = expectedCount / Math.max(1, target.area);
        proposal.geometryScore = proposal.baseScore + proposal.faceGeometryPenalty + proposal.continuationPenalty * 0.35;
        proposal.profilePenalty = Math.min(1.5, Math.abs(Math.log(sourceCoverage / Math.max(0.015, expectedCoverage)))) * 0.08
          + Math.min(1.5, Math.abs(Math.log(Math.max(1e-5, sourceBuildingDensity) / Math.max(1e-5, expectedBuildingDensity)))) * 0.08;
        proposal.score = proposal.geometryScore + proposal.profilePenalty;
      }
      near.sort((a, b) => a.score - b.score || a.tieBreak - b.tieBreak);
      const faceCompatible = near.filter((proposal) => activeTemplateId
        || (proposal.faceFit?.targetRatio >= 0.97
          && proposal.faceFit?.boundaryOutsideRatio <= 0.02
          && proposal.faceFit?.overlapRatio <= 0.18
          && proposal.faceFit?.areaMismatch <= 1.0));
      const bestGeometryScore = Math.min(...faceCompatible.map((proposal) => proposal.geometryScore ?? Infinity));
      const geometryNear = faceCompatible.filter((proposal) => (proposal.geometryScore ?? Infinity) <= bestGeometryScore + 0.02);
      const bestProfileScore = Math.min(...geometryNear.map((proposal) => proposal.profilePenalty ?? 0));
      const qualityNear = geometryNear.filter((proposal) => (proposal.profilePenalty ?? 0) <= bestProfileScore + 0.025);
      // Try near-best source pieces in a randomized order, but commit only a
      // complete piece. The shortlist keeps the boundary fit tight while
      // allowing modest variation among geometrically compatible source faces.
      const rotation = qualityNear.length ? Math.floor(random() * qualityNear.length) : 0;
      let selected = null;
      let accepted = 0;
      let targetLength = 0;
      let targetB = null;
      for (let attempt = 0; attempt < qualityNear.length; attempt += 1) {
        const proposal = qualityNear[(attempt + rotation) % qualityNear.length];
        const pieceKey = `${proposal.frontage.template.id}:${proposal.frontage.edgeIndex}:${proposal.frontage.sourceStartDistance ?? 0}:${proposal.frontage.sourceEndDistance ?? proposal.frontage.length}`;
        const candidateTargetLength = proposal.targetLength;
        const candidateTargetB = {
          x: edge.start.x + (edge.end.x - edge.start.x) * (offset + candidateTargetLength) / edge.length,
          y: edge.start.y + (edge.end.y - edge.start.y) * (offset + candidateTargetLength) / edge.length,
        };
      // Commit the best boundary proposal without checking whether any house
      // can fit.  Placement and replacement are strictly post-puzzle work.
      selected = proposal;
      accepted = 0;
      targetLength = candidateTargetLength;
      targetB = candidateTargetB;
      usedFrontages.set(pieceKey, (usedFrontages.get(pieceKey) ?? 0) + 1);
      usedSourceEdges.add(`${proposal.frontage.template.id}:${proposal.frontage.edgeIndex}`);
      break;
      }
      if (!selected) {
        const targetB = { x: edge.end.x, y: edge.end.y };
        fragments.push({ edgeIndex: edge.index, segmentIndex, targetStart: targetA, targetEnd: targetB, targetLength: Number(remaining.toFixed(3)), sourceLength: null, sourceTemplateCandidates: availableFrontages.length, boundaryEligibleCount, matched: false, accepted: 0 });
        break;
      }
      if (!anchor) anchor = { edgeIndex: edge.index, segmentIndex, templateId: selected.frontage.template.id, score: Number(selected.boundaryScore.toFixed(4)), anomalyScore: Number(edgeAnomalyScore(edge).toFixed(4)) };
      if (!activeTemplateId) {
        activeTemplateId = selected.frontage.template.id;
        activeTemplateTransform = selected.transform;
      }
      if (!templateIds.includes(selected.frontage.template.id)) templateIds.push(selected.frontage.template.id);
      fragments.push({ edgeIndex: edge.index, segmentIndex, runIndex, targetStart: targetA, targetEnd: targetB, targetLength: Number(targetLength.toFixed(3)), sourceLength: Number(selected.frontage.length.toFixed(3)), sourceOriginalLength: Number((selected.frontage.sourceOriginalLength ?? selected.frontage.length).toFixed(3)), sourcePieceScale: Number((selected.transform?.scale ?? 1).toFixed(5)), ratio: Number((selected.frontage.length / targetLength).toFixed(4)), templateId: selected.frontage.template.id, frontageEdgeIndex: selected.frontage.edgeIndex, sourceStartDistance: selected.frontage.sourceStartDistance ?? 0, sourceEndDistance: selected.frontage.sourceEndDistance ?? selected.frontage.length, sourceWindow: Boolean(selected.frontage.sourceWindow), score: Number(selected.boundaryScore.toFixed(4)), face_area_hint_penalty: Number((selected.faceAreaHintPenalty ?? 0).toFixed(4)), face_geometry_penalty: Number((selected.faceGeometryPenalty ?? 0).toFixed(4)), face_inside_ratio: Number((selected.faceFit?.targetRatio ?? 0).toFixed(4)), face_boundary_outside_ratio: Number((selected.faceFit?.boundaryOutsideRatio ?? 0).toFixed(4)), face_overlap_ratio: Number((selected.faceFit?.overlapRatio ?? 0).toFixed(4)), face_area_mismatch: Number((selected.faceFit?.areaMismatch ?? 0).toFixed(4)), face_union_coverage: Number((selected.faceFit?.unionCoverage ?? 0).toFixed(4)), source_profile_penalty: Number((selected.profilePenalty ?? 0).toFixed(4)), candidateFrontages: availableFrontages.length, boundaryEligibleCount, matched: true, accepted });
      // Keep one immutable transform per source face. Boundary continuity and
      // later building placement now refer to the same puzzle piece.
      const transformKey = selected.frontage.template.id;
      if (!compositeTransforms.some((transform) => transform.key === transformKey)) {
        const committedTransform = {
          ...activeTemplateTransform,
          key: transformKey,
          template: selected.frontage.template,
          edgeIndex: edge.index,
          segmentIndex,
          boundaryScore: selected.boundaryScore,
        };
        compositeTransforms.push(committedTransform);
        occupiedFaceRings.push(selected.frontage.template.ring.map((point) => mapWithFaceTransform(point, committedTransform)));
      }
      offset += targetLength;
      segmentIndex += 1;
    }
    if (templateIds.length >= boundaryPartLimit) break;
  }
  if (activeTemplateId) retiredTemplateIds.add(activeTemplateId);
  const boundaryMatchMs = performance.now() - boundarySearchStartedAt;
  const totalTargetLength = targetEdges.reduce((sum, edge) => sum + edge.length, 0);
  const matchedBoundaryLength = fragments.filter((fragment) => fragment.matched).reduce((sum, fragment) => sum + fragment.targetLength, 0);
  const boundaryMatchRatio = matchedBoundaryLength / Math.max(1, totalTargetLength);
  const boundaryRetryDepth = routeHints.boundaryRetryDepth ?? 0;
  // A failed one or two-piece puzzle is evidence that this outline needs one
  // more real source face. Retry the geometry-only boundary puzzle with the
  // next part budget before testing any houses; placement never influences
  // which puzzle branch wins. Stop at three source blocks for even the hardest
  // outlines.
  if (boundaryMatchRatio < 0.62 && maxSourceParts < 3 && boundaryRetryDepth < 2) {
    return generateByComposite(
      target,
      templates,
      setbackProfiles,
      roadSetbackProfiles,
      boundaryFrontages,
      expectedCount,
      expectedCoverage,
      placementTarget,
      frontageIndex,
      { ...routeHints, maxSourcePartsOverride: maxSourceParts + 1, boundaryRetryDepth: boundaryRetryDepth + 1 },
    );
  }
  const postPlacementStartedAt = performance.now();
  // The edge puzzle is complete. Now, and only now, try the full building
  // arrangement of each selected source block with the same uniform edge
  // transform. A frontage window is therefore an anchor for a real source
  // block, not a permission to emit only a perimeter row. Any footprint that
  // cannot survive the target face is handled by addIfValid's bounded
  // shrink/translation/replacement rules and does not alter the already
  // matched boundary.
  const acceptedSourceIds = new Set(candidates.map((candidate) => candidate.properties?.templateOsmId).filter(Boolean));
  const acceptedSourceKeys = new Set();
  let compositeSourceLayoutRings = [];
  const placedSourceKey = (template, home) => `${template.id}:${home.osmId}`;
  const markSourceCandidate = (template, home) => {
    acceptedSourceIds.add(home.osmId);
    acceptedSourceKeys.add(placedSourceKey(template, home));
  };
  const placeCompositeHome = (template, home, mapHome, generatorStyle = "complete-source-block-composite", extraProperties = {}) => {
    const key = placedSourceKey(template, home);
    if (acceptedSourceKeys.has(key)) return false;
    const sourcePieceScale = extraProperties.sourcePieceScale ?? 1;
    const mappedSourceFaceArea = template.area * sourcePieceScale * sourcePieceScale;
    const sourceToTargetAreaScale = Math.sqrt(target.area / Math.max(1, mappedSourceFaceArea));
    const requestedFootprintExpansion = sourceToTargetAreaScale > 1.02
      ? Math.min(maxSourceFootprintExpansion, Math.max(1, 1.25 / sourceToTargetAreaScale))
      : 1;
    const sourceSizedRing = home.ring.map(mapHome);
    const sourceProperties = makeCandidateProperties(home, generatorStyle);
    sourceProperties.boundaryFragment = { ...(sourceProperties.boundaryFragment ?? {}), ...extraProperties, templateId: template.id, sourceOsmId: home.osmId };
    const placeRing = (ring, properties) => {
      const before = candidates.length;
      addIfValid(
        placementTarget.ring,
        candidates,
        ring,
        properties,
        placementTarget.clearanceLines,
        profileForCandidate({ properties }, setbackProfiles, placementTarget.city ?? target.city),
        roadSetbackProfiles,
        random,
        {
          sourceFaithful: true,
          fitSpecialFootprints: true,
          fitBoundaryConflicts: true,
          fitBoundaryTranslations: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily),
          maxBoundaryShiftMeters: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily) ? 1.5 : styleFamily === "japan" ? 8 : styleFamily === "china" ? 6 : 4,
          fitRoadConflicts: true,
          fitOverlaps: false,
          roadConflictScaleFactors: [1, 0.99, 0.97, 0.95, 0.92],
          roadConflictShiftMeters: [0.4, 0.8, 1.2, 1.5],
        },
      );
      return candidates.length > before;
    };
    // Try the largest bounded growth first, then smaller increments. This
    // finds the largest scale that clears mapped peers, roads and the target
    // face without rejecting a usable modest increase just because the
    // maximum increase was too large.
    let originalRing = sourceSizedRing;
    for (const expansion of candidateFootprintExpansionScales(requestedFootprintExpansion)) {
      const expandedRing = scaleRingAroundCentroid(sourceSizedRing, expansion);
      if (overlapsAnyMappedBuilding(expandedRing, compositeSourceLayoutRings, placedSourceKey(template, home))) continue;
      originalRing = expandedRing;
      if (placeRing(expandedRing, sourceProperties)) {
        markSourceCandidate(template, home);
        return true;
      }
    }
    if (placeRing(sourceSizedRing, sourceProperties)) {
      markSourceCandidate(template, home);
      return true;
    }
    // If that source footprint cannot survive the target face, preserve the
    // source block's local count with a smaller real footprint from the same
    // template, aligned to the failed house position. No synthetic polygon is
    // introduced and the replacement remains one-to-one.
    const failedCenter = polygonCentroid(originalRing);
    const alternatives = template.buildings
      .filter((candidate) => candidate.osmId !== home.osmId
        && !acceptedSourceKeys.has(placedSourceKey(template, candidate))
        && candidate.area < home.area * 0.98)
      .sort((a, b) => Math.abs(a.area - home.area * 0.97) - Math.abs(b.area - home.area * 0.97))
      .slice(0, 6);
    for (const replacement of alternatives) {
      const sourceSizedReplacementRing = replacement.ring.map(mapHome);
      const replacementRings = [
        ...candidateFootprintExpansionScales(requestedFootprintExpansion)
          .map((expansion) => scaleRingAroundCentroid(sourceSizedReplacementRing, expansion)),
        sourceSizedReplacementRing,
      ];
      const replacementProperties = makeCandidateProperties(replacement, generatorStyle);
      replacementProperties.sourceReplacementFor = home.osmId;
      replacementProperties.boundaryFragment = { ...(replacementProperties.boundaryFragment ?? {}), ...extraProperties, templateId: template.id, sourceOsmId: replacement.osmId };
      for (const replacementRing of replacementRings) {
        const replacementCenter = polygonCentroid(replacementRing);
        const dx = failedCenter.x - replacementCenter.x;
        const dy = failedCenter.y - replacementCenter.y;
        const aligned = replacementRing.map((point) => ({ x: point.x + dx, y: point.y + dy }));
        if (overlapsAnyMappedBuilding(aligned, compositeSourceLayoutRings, [placedSourceKey(template, home), placedSourceKey(template, replacement)])) continue;
        if (placeRing(aligned, replacementProperties)) {
          // The failed source position has now been represented by a
          // one-to-one replacement. Retire the original key so later source
          // placements cannot emit both the replacement and failed footprint.
          acceptedSourceKeys.add(placedSourceKey(template, home));
          markSourceCandidate(template, replacement);
          return true;
        }
      }
    }
    return false;
  };
  const bestTransformByTemplate = new Map();
  for (const transform of compositeTransforms) {
    const current = bestTransformByTemplate.get(transform.template.id);
    if (!current || transform.boundaryScore < current.boundaryScore) bestTransformByTemplate.set(transform.template.id, transform);
  }
  for (const transform of bestTransformByTemplate.values()) {
    const mapPoint = (point) => segmentTransform(point, transform.sourceA, transform.sourceB, transform.mappedA, transform.mappedB);
    for (const home of transform.template.buildings) {
      const ring = home.ring.map(mapPoint);
      compositeSourceLayoutRings.push({ key: placedSourceKey(transform.template, home), ring, bounds: bounds(ring) });
    }
  }
  for (const transform of bestTransformByTemplate.values()) {
    const mapPoint = (point) => segmentTransform(point, transform.sourceA, transform.sourceB, transform.mappedA, transform.mappedB);
    for (const home of transform.template.buildings) {
      if (acceptedSourceKeys.has(placedSourceKey(transform.template, home))) continue;
      placeCompositeHome(transform.template, home, mapPoint, "complete-source-block-composite", {
        sourceWholeBlock: true,
        sourceEdgeIndex: transform.edgeIndex,
        sourcePiece: false,
        sourcePieceScale: transform.scale,
        boundaryScore: Number(transform.boundaryScore.toFixed(4)),
      });
    }
  }
  // A stitched source face is only the portion of a real source block that
  // maps into this target. Keep the QA baseline at the same face level: a
  // source building whose mapped footprint is wholly outside the target was
  // never part of the matched source face and must not make generated
  // coverage look artificially low.
  const compositeSourceBaseline = { count: 0, area: 0 };
  for (const sourceRing of compositeSourceLayoutRings) {
    const center = polygonCentroid(sourceRing.ring);
    if (!pointInRing(center, target.ring) && !polygonsOverlap(sourceRing.ring, target.ring)) continue;
    compositeSourceBaseline.count += 1;
    compositeSourceBaseline.area += polygonArea(sourceRing.ring);
  }
  const interiorCoverage = interiorCoverageDiagnostics(target, candidates);
  const rms = fragments.length ? Number((fragments.reduce((sum, fragment) => sum + fragment.score, 0) / fragments.length).toFixed(4)) : null;
  return { candidates, templateIds, fragments, rms, parts: templateIds.length, maxParts: maxSourceParts, complexityScore: Number(geometryComplexity.toFixed(3)), anchor, interiorCoverage, targetFaceCoverage: Number(sourceFaceUnionCoverage(target.ring, occupiedFaceRings).toFixed(4)), compositeSourceBaseline, boundaryMatchMs: Number(boundaryMatchMs.toFixed(2)), postPlacementMs: Number((performance.now() - postPlacementStartedAt).toFixed(2)), frontageEvaluations, maxCandidateFrontages, boundaryMatchRatio: Number(boundaryMatchRatio.toFixed(4)), boundaryRetryDepth };
}

function frontageRoadFamily(highway) {
  if (["residential", "living_street", "unclassified", "road", "tertiary", "tertiary_link"].includes(highway)) return "local-street";
  if (highway === "service") return "service-lane";
  if (highway === "pedestrian") return "pedestrian-lane";
  return highway;
}

function randomId(areaId, targetId, index) {
  return `gen-${stableHash(`${seedText}:${areaId}:${targetId}:${index}`)}`;
}

function respectsRoadEndpointClearance(ring, line, reverse = false) {
  const start = reverse ? line.points.at(-1) : line.points[0];
  const end = reverse ? line.points[0] : line.points.at(-1);
  const length = distance(start, end);
  if (length < 1e-6) return false;
  const unit = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
  const projections = ring.map((point) => (point.x - start.x) * unit.x + (point.y - start.y) * unit.y);
  const startClearance = reverse ? line.endClearanceMeters : line.startClearanceMeters;
  const endClearance = reverse ? line.startClearanceMeters : line.endClearanceMeters;
  return Math.min(...projections) >= (startClearance ?? 0) - 0.05
    && Math.max(...projections) <= length - (endClearance ?? 0) + 0.05;
}

function osmWayToFeature(area, element, frame) {
  const tags = { ...element.tags };
  const coords = element.geometry.map((point) => [point.lon, point.lat]);
  const closed = element.nodes?.[0] === element.nodes?.at(-1);
  const building = Boolean(tags.building);
  return {
    type: "Feature",
    id: `osm-way-${element.id}`,
    geometry: { type: closed ? "Polygon" : "LineString", coordinates: closed ? [coords] : coords },
    properties: { ...tags, _feature_id: `osm-way-${element.id}`, _osm_id: element.id, _provenance: "osm", _area_id: area.id, _role: area.role, _feature_kind: building ? "building" : "context" },
  };
}

function generatedFeature(area, target, candidate, index, origin) {
  return {
    type: "Feature",
    id: randomId(area.id, target.id, index),
    geometry: { type: "Polygon", coordinates: [candidate.ring.map((point) => unproject(point, origin))] },
    properties: {
      ...candidate.properties.tags,
      _feature_id: randomId(area.id, target.id, index),
      _provenance: "procedural",
      _area_id: area.id,
      _target_block_id: target.id,
      _generation_seed: seedText,
      _generator: candidate.properties.generatorStyle,
      _template_osm_id: candidate.properties.templateOsmId,
      _boundary_fragment: candidate.properties.boundaryFragment ?? null,
      _feature_kind: "building",
    },
  };
}

const allProcessed = [];
const trainingRoadFrontagePools = new Map();
const trainingRoadFrontageSeen = new Map();
let sourceTrainingBuildingCount = 0;

function keepTrainingRoadFrontage(frontage) {
  if (styleFamily === "europe" && !isEuropeanBlockSizeEligible(frontage.buildings, frontage.template ?? frontage)) return;
  const key = `${frontage.highway ?? ""}|${frontage.service ?? ""}`;
  const pool = trainingRoadFrontagePools.get(key) ?? [];
  const seen = (trainingRoadFrontageSeen.get(key) ?? 0) + 1;
  trainingRoadFrontageSeen.set(key, seen);
  const limit = frontage.service === "alley" ? 8_000 : frontage.highway === "residential" ? 6_000 : 2_000;
  if (pool.length < limit) pool.push(frontage);
  else {
    const slot = Math.floor(rngFor(`${seedText}|frontage|${key}|${seen}`)() * seen);
    if (slot < limit) pool[slot] = frontage;
  }
  trainingRoadFrontagePools.set(key, pool);
}

const report = {
  version: 1,
  generatedAt: new Date().toISOString(),
  seed: seedText,
  styleFamily,
  style,
  attribution: "© OpenStreetMap contributors",
  license: "ODbL-1.0",
  licenseUrl: "https://www.openstreetmap.org/copyright",
  areas: [],
  cleanup: {},
  stylePurity: stylePurityThresholds,
};

for (const area of activeAreas) {
  const extract = await readExtract(area);
  const frame = { origin: { lat: (area.bbox[0] + area.bbox[2]) / 2, lon: (area.bbox[1] + area.bbox[3]) / 2 } };
  frame.box = bboxToBox(area.bbox, frame.origin);
  const { accepted: buildings, rejected } = cleanBuildingways(extract.elements, frame);
  const styleEvidence = sourceStyleEvidence(extract.elements, frame);
  const contextRings = styleContextRings(extract.elements, frame);
  const graph = clipBoundaryGraph(extract.elements, frame);
  const rawFaces = extractFaces(graph, frame);
  const sourceArea = Math.max(1, (frame.box.maxX - frame.box.minX) * (frame.box.maxY - frame.box.minY));
  const sourceFootprintArea = buildings.reduce((sum, building) => sum + building.area, 0);
  const sourceCoverage = sourceFootprintArea / sourceArea;
  const buildingIndex = createBuildingSpatialIndex(buildings, 100);
  const assigned = [];
  const assignFace = (face, sourceBoundaryPolicy = majorRoadBoundaryStyle ? "major-road" : "all-roads") => {
    const minX = Math.min(...face.ring.map((point) => point.x));
    const minY = Math.min(...face.ring.map((point) => point.y));
    const maxX = Math.max(...face.ring.map((point) => point.x));
    const maxY = Math.max(...face.ring.map((point) => point.y));
    const nearbyBuildings = buildingIndex.inBox(minX, minY, maxX, maxY);
    // Large office and industrial footprints can straddle a mapped road edge
    // by a few metres. A centroid-only assignment would discard those real
    // buildings even though their footprint belongs to the face. Keep a
    // building when its centroid or any footprint portion lies in the face.
    const faceBuildings = nearbyBuildings.filter((building) => pointInRing(building.centroid, face.ring)
      || building.ring.some((point) => pointInRing(point, face.ring))
      || polygonsOverlap(building.ring, face.ring));
    if (faceBuildings.length < (styleFamilies[styleFamily].minimumBuildingsPerFace ?? (majorBoundaryStyle ? 1 : 3))) return false;
    const faceDeadEndLines = sourceDeadEndLines(extract.elements, frame, face.ring);
    const id = `${area.id}-${stableHash(face.ring.map((point) => `${Math.round(point.x)}:${Math.round(point.y)}`).join("|"))}`;
    assigned.push({
      id,
      areaId: area.id,
      city: area.city,
      morphologyGroup: area.morphologyGroup ?? null,
      role: area.role,
      area: face.area,
      ring: face.ring,
      centroid: face.centroid,
      buildings: faceBuildings,
      density: faceBuildings.reduce((sum, building) => sum + building.area, 0) / face.area,
      styleEvidence,
      styleMetrics: styleMetricsForBuildings(faceBuildings, contextRings, face.area),
      osmBlockIds: faceBuildings.map((building) => building.osmId),
      // This is deliberately a signature, not a source road layer. It lets
      // matching prefer a complete source face with the same cul-de-sac
      // position while keeping the distributable building pack compact.
      internalRoads: faceDeadEndLines,
      source: "osm",
      sourceBoundaryPolicy,
    });
    return true;
  };
  for (const face of rawFaces) assignFace(face);
  // Some office/industrial extracts contain only a few mapped tertiary
  // roads, so the major-road graph can produce a closed face that
  // contains no footprint at all. Use local roads only to recover a source
  // template in that area; the generation and placement graph still uses the
  // major-road graph above, and the fallback is recorded in the report.
  let fallbackFaces = [];
  if (majorRoadBoundaryStyle && assigned.length === 0) {
    const localGraph = clipBoundaryGraph(extract.elements, frame, { includeLocalRoads: true });
    fallbackFaces = extractFaces(localGraph, frame);
    for (const face of fallbackFaces) assignFace(face, "local-road-recovery");
  }
  const effectiveFaces = rawFaces.length + fallbackFaces.length;
  const sourceQualityGate = !stylePurityFamily || area.role !== "train"
    || (sourceCoverage >= sourceCoverageMin && effectiveFaces >= 1);
  const eligibleBlocks = area.role === "train"
    ? (sourceQualityGate ? assigned.filter(eligibleTemplate) : [])
    : assigned;
  if (area.role === "train") {
    if (sourceQualityGate) {
      sourceTrainingBuildingCount += buildings.length;
      for (const frontage of buildRoadFrontages([{ area, frame, extract, buildings }])) keepTrainingRoadFrontage(frontage);
    }
    allProcessed.push({ area, frame, blocks: eligibleBlocks });
  } else {
    allProcessed.push({ area, frame, extract, buildings, graph, rawFaces, blocks: eligibleBlocks });
  }
  const buildingTypes = buildings.reduce((counts, building) => {
    const type = String(building.tags.building);
    counts[type] = (counts[type] ?? 0) + 1;
    return counts;
  }, {});
  const faceRange = (faces) => faces.length ? { min: Number(Math.min(...faces.map((face) => face.area)).toFixed(1)), max: Number(Math.max(...faces.map((face) => face.area)).toFixed(1)) } : null;
  report.cleanup[area.id] = { sourceWays: extract.elements.length, roadsAndBoundaries: graph.wayCount, graphSegments: graph.segmentCount, collapsedParallelRoadSegments: graph.collapsedParallelRoadSegments ?? 0, polygonizedFaces: rawFaces.length, polygonizedFaceAreaRange: faceRange(rawFaces), fallbackLocalRoadFaces: fallbackFaces.length, fallbackFaceAreaRange: faceRange(fallbackFaces), retainedBlocks: assigned.length, retainedBlockAreaRange: assigned.length ? { min: Number(Math.min(...assigned.map((block) => block.area)).toFixed(1)), max: Number(Math.max(...assigned.map((block) => block.area)).toFixed(1)) } : null, retainedBlockDensityRange: assigned.length ? { min: Number(Math.min(...assigned.map((block) => block.density)).toFixed(5)), max: Number(Math.max(...assigned.map((block) => block.density)).toFixed(5)) } : null, eligibleBlocks: eligibleBlocks.length, retainedBuildings: buildings.length, buildingTypes, rejectedBuildings: rejected, sourceBuildingCoverage: Number(sourceCoverage.toFixed(6)), sourceQualityGate: stylePurityFamily && area.role === "train" ? { passed: sourceQualityGate, minimumCoverage: sourceCoverageMin, sourceCoverage: Number(sourceCoverage.toFixed(6)), minimumFaces: 1, fallbackLocalRoadFaces: fallbackFaces.length } : null, osmTimestamps: extract.sourceTimestamps ?? [extract.osm3s.timestamp_osm_base], sourceParts: extract.sourceParts ?? null, coverageMode: area.coverageMode ?? (area.sourceParentId ? "partial-tile" : "complete"), sourceParentId: area.sourceParentId ?? null };
  report.areas.push({ id: area.id, styleFamily, morphologyGroup: area.morphologyGroup ?? null, city: area.city, district: area.district, role: area.role, boundingBox: area.bbox, buildings: buildings.length, blocks: assigned.length, eligibleTemplates: eligibleBlocks.length, sourceBuildingCoverage: Number(sourceCoverage.toFixed(6)), sourceQualityGate: stylePurityFamily && area.role === "train" ? sourceQualityGate : null, coverageMode: area.coverageMode ?? (area.sourceParentId ? "partial-tile" : "complete"), sourceParentId: area.sourceParentId ?? null });
}

const allTrainingBlocks = allProcessed.filter(({ area }) => area.role === "train")
  .flatMap(({ area, blocks }) => blocks.map((block) => ({ ...block, areaId: area.id, morphologyGroup: area.morphologyGroup ?? null, city: area.city })));
// Derived training windows can overlap validation/test extracts from the same
// OSM download. Exclude any complete source block that shares a building way
// ID with a held-out area so blind QA cannot accidentally compare a real block
// against a copy of itself from an adjacent training window.
const heldOutBuildingOsmIds = new Set(allProcessed
  .filter(({ area }) => area.role !== "train")
  .flatMap(({ buildings = [] }) => buildings.map((building) => String(building.osmId))));
const leakedTrainingBlocks = allTrainingBlocks.filter((block) => block.buildings.some((building) => heldOutBuildingOsmIds.has(String(building.osmId))));
const trainingBlocks = allTrainingBlocks.filter((block) => !block.buildings.some((building) => heldOutBuildingOsmIds.has(String(building.osmId))));
report.templateHoldoutLeakageAudit = {
  heldOutBuildingWays: heldOutBuildingOsmIds.size,
  excludedTrainingBlocks: leakedTrainingBlocks.length,
  excludedTrainingBuildings: leakedTrainingBlocks.reduce((sum, block) => sum + block.buildings.length, 0),
  retainedTrainingBlocks: trainingBlocks.length,
};
const deduplicateEmploymentTemplates = ["global-office", "global-commercial"].includes(styleFamily);
const uniqueTrainingBlocks = [];
const seenTemplateGeometry = new Set();
let duplicateGeometryTemplatesRemoved = 0;
for (const block of trainingBlocks) {
  if (deduplicateEmploymentTemplates) {
    const signature = templateGeometrySignature(block);
    if (seenTemplateGeometry.has(signature)) {
      duplicateGeometryTemplatesRemoved += 1;
      continue;
    }
    seenTemplateGeometry.add(signature);
  }
  uniqueTrainingBlocks.push(block);
}
report.templateGeometryDeduplication = {
  enabled: deduplicateEmploymentTemplates,
  sourceTemplates: trainingBlocks.length,
  duplicateGeometryTemplatesRemoved,
  uniqueTemplates: uniqueTrainingBlocks.length,
  precisionMeters: 0.1,
};
report.templateHoldoutLeakageAudit.retainedUniqueTemplates = uniqueTrainingBlocks.length;
const templates = uniqueTrainingBlocks;
const trainedTemplateBuildingOsmIds = new Set(templates.flatMap((template) => template.buildings.map((building) => String(building.osmId))));
const templateShapeIndex = buildTemplateShapeIndex(templates);
const blockFrontages = buildTemplateFrontages(templates);
const blockFrontageLengthIndex = buildFrontageLengthIndex(blockFrontages);
const roadFrontages = [...trainingRoadFrontagePools.values()].flat();
const templateFrontages = [...blockFrontages, ...roadFrontages];
const setbackProfiles = buildSetbackProfiles(templates);
const roadSetbackProfiles = buildRoadSetbackProfiles(roadFrontages);
report.frontageSetbackModel = { fallback: setbackProfiles.fallback, byCity: Object.fromEntries(setbackProfiles.byCity), byCityAndBuildingType: Object.fromEntries(setbackProfiles.byCityType), byBuildingType: Object.fromEntries(setbackProfiles.byType) };
report.roadSetbackModel = { fallback: roadSetbackProfiles.fallback, byRoadFamily: Object.fromEntries(roadSetbackProfiles.byFamily), byRoadFamilyAndBuildingType: Object.fromEntries(roadSetbackProfiles.byType) };
if (templates.length < 12 && templateFrontages.length < 12) {
  const diagnostic = report.areas.filter((area) => area.role === "train").map((area) => ({ id: area.id, retainedBuildings: area.buildings, graphWays: report.cleanup[area.id].roadsAndBoundaries, graphSegments: report.cleanup[area.id].graphSegments, polygonizedFaces: report.cleanup[area.id].polygonizedFaces, assignedBlocks: area.blocks, eligibleTemplates: area.eligibleTemplates }));
  throw new Error(`${styleFamily}: only ${templates.length} complete block templates and ${templateFrontages.length} frontage samples; at least 12 total source patterns are required. ${JSON.stringify(diagnostic)}`);
}
const templatePack = {
  version: 1,
  style: style.id,
  styleFamily,
  unit: "0.1m integer local tangent plane",
  attribution: report.attribution,
  license: report.license,
  licenseUrl: report.licenseUrl,
  stylePurity: stylePurityThresholds,
  trainingAreas: report.areas.filter((area) => area.role === "train").map(({ id, city, district, morphologyGroup, boundingBox }) => ({ id, city, district, morphologyGroup, bbox: boundingBox })),
  templates: templates.map((block) => ({
    id: block.id,
    area_id: block.areaId,
    city: block.city,
    area_dm2: Math.round(block.area * 100),
    density: Number(block.density.toFixed(4)),
    morphology_group: block.morphologyGroup,
    source_evidence: block.styleEvidence ?? null,
    style_metrics: block.styleMetrics ?? null,
    ring_dm: quantizeRing(block.ring),
    internal_roads: (block.internalRoads ?? []).map((road) => ({
      dead_end: Boolean(road.deadEnd),
      points_dm: quantizeRing(road.points ?? []),
    })).filter((road) => road.points_dm.length >= 2),
    buildings: block.buildings.map((building) => ({ osm_id: building.osmId, area_dm2: Math.round(building.area * 100), tags: building.tags, ring_dm: quantizeRing(building.ring) })),
  })),
  // Runtime matching derives short source windows from the canonical source
  // edge index.  Store only those canonical edges in the distributable pack;
  // serializing every derived window would duplicate the same building rings
  // thousands of times and defeat the compact binary format.
  frontageSegments: templateFrontages.filter((frontage) => !frontage.sourceWindow).map((frontage) => ({ source: frontage.source ?? "block-boundary-frontage", area_id: frontage.template.areaId, city: frontage.template.city, highway: frontage.highway ?? null, service: frontage.service ?? null, road_way_id: frontage.roadWayId ?? null, length_dm: Math.round(frontage.length * 10), start_dm: quantizeRing([frontage.start])[0], end_dm: quantizeRing([frontage.end])[0], buildings: frontage.buildings.map((building) => ({ osm_id: building.osmId, area_dm2: Math.round(building.area * 100), tags: building.tags, ring_dm: quantizeRing(building.ring) })) })),
};

const generated = [];
const targetNotes = [];
let holdoutTargetBlocksExcludedForTrainingOverlap = 0;
for (const processed of allProcessed.filter(({ area }) => area.role !== "train")) {
  const { area, frame, blocks, buildings, extract } = processed;
  const replacedOsmBuildingIds = new Set();
  const overlappingHoldoutBlocks = blocks.filter((block) => block.buildings.some((building) => trainedTemplateBuildingOsmIds.has(String(building.osmId))));
  holdoutTargetBlocksExcludedForTrainingOverlap += overlappingHoldoutBlocks.length;
  const leakageFreeBlocks = blocks.filter((block) => !block.buildings.some((building) => trainedTemplateBuildingOsmIds.has(String(building.osmId))));
  const chosenTargets = selectReviewTargets(leakageFreeBlocks, extract.elements, frame, area.role === "test" ? 12 : 8, majorBoundaryStyle ? 1 : 4);
  for (const target of chosenTargets) {
    const targetGenerationStartedAt = performance.now();
    const placementAttemptsAtStart = placementQA.attempts;
    const placementCountersAtStart = { ...placementQA };
    target.morphologyGroup = area.morphologyGroup ?? null;
    // China, office, and industrial validation is defined by major-road faces.
    // Remove mapped internal lanes from the test placement graph before
    // matching so an access road inside a compound cannot reject an otherwise
    // valid source building. The source extracts and major boundary roads stay
    // unchanged; this only changes the validation target's clearance graph.
    if (majorBoundaryStyle) {
      // Keep an internal-road copy strictly as a hidden decomposition hint.
      // These lines are not emitted, do not define the block boundary, and do
      // not participate in building clearance. They only provide the real
      // gaps at which a source face may be split when a whole-block match has
      // no usable interior.
      target.hiddenInternalRoadLines = [...(target.internalRoadLines ?? [])];
      target.internalRoadLines = [];
      target.interiorRoadLines = [];
      target.interiorRoadWayIds = [];
      // Keep only mapped tertiary-and-above segments for placement. Local
      // compound lanes remain hidden decomposition hints, while a major road
      // that runs just inside the face still has to reject a crossing source
      // footprint.
      const majorInteriorLines = [
        ...(target.internalRoadLines ?? []).filter((line) => chinaMajorHighways.has(line.highway)),
        ...(target.majorInteriorRoadLines ?? []),
      ];
      target.clearanceLines = [...(target.boundaryRoadLines ?? []), ...majorInteriorLines];
    }
    const matchStartedAt = performance.now();
    let exact = matchTemplate(target, templates, { random: rngFor(`${seedText}|match|${target.id}`), shapeIndex: templateShapeIndex });
    const matchElapsedMs = performance.now() - matchStartedAt;
    const directFeasibleSource = exact ? feasibleDirectSourceMetrics(target, exact) : { count: 0, area: 0 };
    target.directFeasibleSourceBuildingCount = directFeasibleSource.count;
    target.directFeasibleSourceAreaM2 = directFeasibleSource.area;
    const expectedProfileStartedAt = performance.now();
    const expectedCoverage = exact?.expectedCoverage ?? expectedCoverageForTarget(target, templates);
    const expectedFootprintArea = exact?.expectedBuildingArea ?? expectedFootprintAreaForTarget(target, templates);
    const shapeExpectedCount = exact?.expectedCount ?? expectedBuildingCountForTarget(target, templates);
    const coverageExpectedCount = Math.floor(target.area * expectedCoverage / Math.max(20, expectedFootprintArea));
    const expectedCount = Math.max(shapeExpectedCount, coverageExpectedCount);
    const expectedProfileElapsedMs = performance.now() - expectedProfileStartedAt;
    const sourceInteriorCoverage = exact ? sourceInteriorCoverageDiagnostics(exact.template) : null;
    // Source interior/building placement is a post-match concern.  It must
    // not force a boundary candidate into the compositor before the selected
    // face has been transformed and its buildings have been tried.
    const needsInteriorRepair = false;
    // Boundary composition is selected from the target geometry, not from its
    // current building count. This keeps small one-building parcels eligible
    // for the same exact-edge matching path as larger blocks.
    const compositeEligible = mergedBoundarySegments(target.ring, 7).length >= 2;
    const directRms = exact?.registration?.rms ?? Infinity;
    const directQuality = exact ? Math.max(0, Math.min(1, (0.115 - directRms) / 0.08)) : 0;
    // A close complete-block match should usually win for simple European and
    // North-American parcels. Keep a non-zero tail for variation, but make
    // splitting and frontage composition the fallback rather than the default.
    const directCloseness = exact ? Math.max(0, Math.min(1, (0.17 - directRms) / 0.14)) : 0;
    const targetShape = shapeMetrics(target.ring);
    const simpleGeometryBoost = targetShape.rectangularity >= 0.48 && targetShape.aspect <= 3.2 ? 0.055 : 0;
    const scoreBoost = exact && exact.score <= 0.14 ? 0.075 : 0;
    const poolBoost = exact && exact.matchPoolSize >= 6 ? 0.09 : 0;
    // Decide whether a complete source face or a boundary puzzle should run
    // from boundary evidence alone. Count and coverage priors already help
    // choose the source template above; using them a second time here sent
    // good whole-face matches into the lossy composite path, where partial
    // face overlap then discarded authentic source buildings.
    // A one-footprint source can be geometrically close while still being a
    // poor whole-block representation of a larger office face.  Let the
    // boundary compositor try additional real source blocks in that case;
    // retain the direct block only for an exceptionally tight two-sided
    // boundary match where preserving the exact source arrangement matters
    // more than adding another piece.
    const sparseOfficeDirect = Boolean(["global-office", "global-commercial"].includes(styleFamily)
      && exact?.template?.buildings?.length === 1
      && target.area >= 2_500
      && (exact.countPenalty ?? 0) > 0.70
      && !((exact.symmetricBoundaryFit?.p90 ?? Infinity) <= 0.035
        && (exact.boundaryFit?.penalty ?? Infinity) <= 0.18));
    const directLayoutUsable = Boolean(exact
      // This is only a whole-boundary route gate. Building containment,
      // road clearance, and overlaps are resolved by the later placement
      // pass, after the source face has been selected.
      && (exact.boundaryFit?.penalty ?? 1) <= (["japan", "china"].includes(styleFamily) ? 0.43 : 0.52));
    const directLayoutFitMultiplier = exact ? 1 : 0;
    const directProbability = exact
      ? Math.min(0.995, (0.35 + 0.55 * Math.pow(directCloseness, 0.55) + simpleGeometryBoost + scoreBoost + poolBoost) * directLayoutFitMultiplier * (style.directMatchBias ?? 1))
      : 0;
    // A very sparse source block is a poor whole-block choice for a large
    // face even when its outline registers perfectly. Let the normal
    // boundary/interior composition path choose additional real source faces
    // instead of returning a single small building in a large parcel.
    const templateCoverageMedian = quantile(templates.map((template) => template.density), 0.5) ?? 0.3;
    const sparseSourceFloor = Math.max(0.12, templateCoverageMedian * 0.55);
    const sparseDirectSource = Boolean(exact
      && target.area >= 8_000
      && Number.isFinite(exact.template?.density)
      && exact.template.density < sparseSourceFloor);
    const directCandidateStrength = exact
      ? Math.max(0, Math.min(1,
        directCloseness * 0.54
        + directQuality * 0.30
        + Math.min(1, (exact.matchPoolSize ?? 0) / 8) * 0.16))
      : 0;
    // Cul-de-sac handling is intentionally continuous. The more near-matches
    // with the same lane signature exist, the more likely a complete source
    // block remains selected. When that support is sparse, separation gets a
    // smoothly increasing chance; no arbitrary "enough templates" cutoff is
    // used. Houses are never shrunk as a substitute for this decision.
    const deadEndTarget = (target.deadEndLines?.length ?? 0) > 0;
    const deadEndPool = exact?.matchCandidates ?? (exact ? [exact] : []);
    const deadEndSupport = deadEndTarget && deadEndPool.length
      ? deadEndPool.reduce((sum, candidate) => sum + Math.exp(-((candidate.deadEndFit?.penalty ?? 1) * 4.5)), 0) / deadEndPool.length
      : deadEndTarget ? 0 : 1;
    const deadEndSplitProbability = deadEndTarget
      ? Math.max(0.015, Math.min(0.94, (1 - deadEndSupport) * 0.82 + (1 - directQuality) * 0.08))
      : 0;
    const deadEndSplitSelected = deadEndTarget
      && rngFor(`${seedText}|dead-end-route|${target.id}`)() < deadEndSplitProbability;
    // A genuinely strong complete-block candidate should win without making
    // the result depend on a lucky route coin toss. Weak or sparse candidates
    // still leave room for the next branch.
    const strongWholeBoundary = Boolean(exact
      && (exact.symmetricBoundaryFit?.p90 ?? Infinity) <= 0.045
      && (exact.boundaryFit?.penalty ?? Infinity) <= 0.20
      && directRms <= 0.085);
    const preferDirect = Boolean(exact && directLayoutUsable && !deadEndSplitSelected && (!sparseOfficeDirect || strongWholeBoundary)
      // Once the whole boundary is a close match, keep that source block even
      // when its density prior is weak.  A few source footprints may be lost
      // to an unavoidable edge/overlap conflict, but switching to a boundary
      // mosaic would discard the much stronger global shape evidence.
      && (strongWholeBoundary || directCandidateStrength >= 0.58 || (directCandidateStrength >= 0.42 && directRms <= 0.075)
        || rngFor(`${seedText}|route|${target.id}`)() < directProbability));
    const partBudget = sourcePartBudgetForTarget(target, {
      directQuality,
      directMatchPoolSize: exact?.matchPoolSize ?? 0,
      needsInteriorRepair,
      directRouteSelected: preferDirect,
      deadEndSplitProbability,
      deadEndSplitSelected,
    });
    let composite = { candidates: [], templateIds: [], fragments: [], rms: null, parts: 0, maxParts: partBudget.maxParts, complexityScore: partBudget.complexityScore, interiorCoverage: null };
    const compositeMinimum = Math.max(majorBoundaryStyle ? 2 : 3, Math.ceil(expectedCount * 0.52));
    const compositeMinimumArea = target.area * Math.max(0.02, expectedCoverage) * 0.48;
    const directGenerationOptions = lowStitchStyle
      ? { jitterFactor: 0, keepProbability: 1, sourceFaithful: true, fitSpecialFootprints: true, scaleSpecialFootprints: true,
        allowSourceReplacement: true,
        fitBoundaryConflicts: true, fitBoundaryTranslations: false, maxBoundaryShiftMeters: 0,
        fitRoadConflicts: ["global-office", "global-commercial", "global-industrial"].includes(styleFamily),
        roadConflictScaleFactors: [0.98, 0.95, 0.92],
        roadConflictShiftMeters: [0] }
      : {
        sourceFaithful: true,
        allowSourceReplacement: true,
        // A source-faithful match retains the complete selected source block;
        // stochastic variety comes from the source pool and bounded transform.
        keepProbability: 1,
        jitterFactor: 0,
        fitBoundaryConflicts: styleFamily === "japan" || styleFamily === "europe" || styleFamily === "north-america" || styleFamily === "china" || styleFamily === "global-mixed-residential",
        // A close boundary registration can leave a source footprint a few
        // metres over a target corner.  Recover it with a bounded translation
        // for every residential family; this preserves the source polygon and
        // only moves the whole footprint inside the matched face.  The larger
        // allowance remains reserved for China, where major-road faces often
        // omit internal access lanes.
        fitBoundaryTranslations: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily),
        maxBoundaryShiftMeters: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily) ? 1.5 : styleFamily === "china" ? 6 : styleFamily === "japan" ? 8 : 3,
        fitRoadConflicts: styleFamily === "europe" || styleFamily === "north-america" || styleFamily === "china" || styleFamily === "global-mixed-residential",
        roadConflictScaleFactors: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily) ? [1, 0.99, 0.97, 0.95, 0.92]
          : styleFamily === "china" ? [0.99, 0.97, 0.94, 0.92]
          : [0.99, 0.97, 0.95, 0.92],
        roadConflictShiftMeters: ["europe", "north-america", "global-mixed-residential"].includes(styleFamily) ? [0.4, 0.8, 1.2, 1.5]
          : styleFamily === "china" ? [0.6, 1.2, 2.0, 3.5, 5.0]
          : [0.6, 1.2, 2.0, 3.0],
      };
    // Capacity QA uses the same source-only placement path with jitter
    // disabled.  It therefore includes the bounded scale, translation and
    // road-clearance variants that the real generator is allowed to use,
    // instead of treating an unmodified mapped polygon outside a corner as an
    // impossible source building.
    let exactCapacityCandidates = null;
    const reuseExactCapacityCandidates = () => exactCapacityCandidates?.map((candidate) => ({
      ...candidate,
      properties: { ...candidate.properties, generatorStyle: "matched-block" },
    })) ?? [];
    if (exact) {
      const capacityCandidates = [];
      const placementQaBeforeCapacity = { ...placementQA };
      generateByTemplate(target, exact, setbackProfiles, roadSetbackProfiles, target, capacityCandidates, null, "source-capacity-qa", 0, Infinity, 0, {
        ...directGenerationOptions,
        jitterFactor: 0,
        keepProbability: 1,
      });
      Object.assign(placementQA, placementQaBeforeCapacity);
      exactCapacityCandidates = capacityCandidates;
      target.directFeasibleSourceBuildingCount = capacityCandidates.length;
      target.directFeasibleSourceAreaM2 = capacityCandidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
    }
    let candidates;
    let method;
    const rejectInteriorCoverage = () => {
      candidates.length = 0;
      if (!method?.includes("+interior-coverage-rejected")) method = `${method ?? "unresolved"}+interior-coverage-rejected`;
    };
    if (preferDirect) {
      const directCandidates = reuseExactCapacityCandidates();
      // The selected source block is indivisible on the direct route. If a
      // placement check still rejected one of its buildings, discard the
      // whole direct attempt and let the complete source-piece compositor
      // choose another real piece rather than emitting a partial block.
      const directInteriorCoverage = interiorCoverageDiagnostics(target, directCandidates);
      const directArea = directCandidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
      const directCoverageOkay = target.area < 8_000
        || directArea / Math.max(1, target.area) >= Math.max(0.02, expectedCoverage * 0.68);
      // A complete-block match still has to contain a meaningful interior for
      // medium and large parcels. OSM can contain a source block with only a
      // perimeter row, and accepting it here would recreate the exact failure
      // that the composite guard is meant to prevent.
      // A whole source block is acceptable for a large major-road target only
      // when the source itself reaches its interior. Otherwise the same
      // perimeter-only arrangement would be copied into the target and the
      // later fallback could never recover the missing center.
      const boundaryStrongEnough = (exact?.symmetricBoundaryFit?.p90 ?? Infinity) <= 0.08
        && (exact?.registration?.rms ?? Infinity) <= 0.10;
      const directInteriorOkay = target.area < 2_500
        || (directCoverageOkay && interiorCoverageAcceptable(target, directCandidates))
        // The whole-boundary match takes precedence over the interior-band
        // heuristic. Keep the real source arrangement rather than exposing a
        // blank target simply because one source block is sparse.
        || (boundaryStrongEnough && directCandidates.length > 0);
      candidates = directInteriorOkay ? directCandidates : [];
      method = candidates.length ? "matched-block" : null;
    }
    // A large industrial face represented by only one small source footprint
    // is a visibly wrong underfill.  Give composite matching one recovery
    // attempt in that narrow case; ordinary industrial targets still keep the
    // low-stitch direct-block preference.
    const forceIndustrialUnderfillRecovery = false;
    if (forceIndustrialUnderfillRecovery) {
      candidates = [];
      method = null;
    }
    // For office and industrial parcels, a complete real block should win
    // whenever it is available. Composite assembly remains a recovery path,
    // but is sampled less often so a simple target does not become a mosaic.
    const difficultBoundary = partBudget.complexityScore >= 2
      || Boolean(exact && ((exact.boundaryFit?.penalty ?? 0) > 0.16 || (exact.symmetricBoundaryFit?.p90 ?? 0) > 0.055));
    // Composite source pieces are a fallback whose probability rises as the
    // complete-block evidence weakens. Ordinary, simple targets therefore
    // stay on the whole-block route; anomalous edges and cul-de-sacs get a
    // larger chance to try a real boundary piece.
    const compositeProbability = exact
      ? Math.max(0.025, Math.min(0.72,
        (difficultBoundary ? 0.46 : 0.12) * (0.35 + (1 - directCandidateStrength) * 0.95)))
      : 0.82;
    // If a low-stitch office/industrial target has no complete source block at
    // all, try boundary composition deterministically. It still uses only
    // real source footprints, and avoids returning an empty block merely
    // because a probabilistic recovery branch was not sampled.
    const selectCompositeRoute = forceIndustrialUnderfillRecovery || !exact || !candidates?.length
      || rngFor(`${seedText}|composite-route|${target.id}`)() < compositeProbability;
    let compositeGenerationMs = 0;
    if (!candidates?.length && compositeEligible && selectCompositeRoute) {
      const compositeStartedAt = performance.now();
      composite = generateByComposite(target, templates, setbackProfiles, roadSetbackProfiles, blockFrontages, expectedCount, expectedCoverage, target, blockFrontageLengthIndex, { directQuality, directMatchPoolSize: exact?.matchPoolSize ?? 0, needsInteriorRepair });
      compositeGenerationMs = performance.now() - compositeStartedAt;
    }
    // Recompute the interior guard from the immutable source-piece result.
    if (composite.candidates.length) {
      composite = { ...composite, interiorCoverage: interiorCoverageDiagnostics(target, composite.candidates) };
    }
    const compositeArea = composite.candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
    // Fragment acceptance is a post-puzzle placement diagnostic.  A matched
    // boundary run remains valid even when all of its houses later need a
    // bounded shrink/translation; the boundary layer itself never rejects it.
    const acceptedBoundaryFragments = composite.fragments.filter((fragment) => fragment.matched).length;
    // A boundary composite must reach the interior band for large parcels in
    // every style. Major-road styles are allowed to preserve a genuinely
    // sparse complete source block, but a stitched recovery must never turn a
    // large office or industrial parcel into a perimeter-only ring.
    const compositeInteriorOkay = target.area < 2_500
      || interiorCoverageAcceptable(target, composite.candidates)
      || irregularSparseEmploymentAcceptable(target, composite.candidates)
      || sparseInteriorSourceAcceptable(target, composite.candidates)
      || anchoredCompositeAcceptable(target, composite.candidates);
    const compositeMinimumCandidates = majorBoundaryStyle && target.area < 2_500 ? 1 : Math.max(2, majorBoundaryStyle ? 2 : 3);
    const compositeMinimumFragments = compositeMinimumCandidates === 1 ? 1 : 2;
    const smallFaceComposite = target.area < 8_000
      && composite.candidates.length >= 1
      && acceptedBoundaryFragments >= 1
      && composite.templateIds.length >= 1;
    const boundaryCompositeViable = smallFaceComposite || (composite.candidates.length >= compositeMinimumCandidates
      && acceptedBoundaryFragments >= compositeMinimumFragments
      && composite.templateIds.length >= 1
      && compositeArea >= compositeMinimumArea
      && compositeInteriorOkay);
    const sparseMajorComposite = majorBoundaryStyle
      && target.area >= 8_000
      && composite.candidates.length < 2
      && compositeArea < Math.max(20, target.area * Math.max(0.02, expectedCoverage) * 0.55);
    const centralSpecialBuildingViable = majorBoundaryStyle
      && composite.candidates.length >= 1
      && !sparseMajorComposite
      && compositeInteriorOkay;
    // A composite is a recovery route. If a complete real block is also
    // available and the composite retained substantially less footprint,
    // prefer that single source block. This is especially important for
    // compact Japanese parcels where clipping a boundary fragment can remove
    // an entire interior row even though the direct registration is valid.
    if (exact && composite.candidates.length) {
      const compositeCoverage = compositeArea / Math.max(1, target.area);
      const directAlternative = reuseExactCapacityCandidates();
      const directAlternativeArea = directAlternative.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
      const directAlternativeCoverage = interiorCoverageDiagnostics(target, directAlternative);
      const directAlternativeOkay = target.area < 2_500
        || interiorCoverageAcceptable(target, directAlternative);
      if (directAlternativeOkay && directAlternative.length && directAlternativeArea > compositeArea * (styleFamily === "japan" ? 1.08 : 1.18)
        && directAlternativeArea / Math.max(1, target.area) >= compositeCoverage + 0.015) {
        candidates = directAlternative;
        method = "matched-block";
      }
    }
    if (!candidates?.length && (boundaryCompositeViable || centralSpecialBuildingViable || (compositeInteriorOkay && composite.candidates.length >= compositeMinimum && compositeArea >= compositeMinimumArea))) {
      candidates = composite.candidates;
      if (!method) method = "composite-block";
    } else if (!candidates?.length) {
      // A failed boundary puzzle has no valid synthetic fallback.  A direct
      // source block may be retried only when it was not rejected as sparse;
      // otherwise the target remains unresolved for explicit review.
      // Once the boundary matcher has selected a close whole face, always
      // give its source buildings a placement attempt. Density/interior
      // heuristics may influence the compositor, but they must not turn a
      // valid boundary match into an empty result.
      const fallbackCandidates = exact ? reuseExactCapacityCandidates() : [];
      const fallbackInteriorCoverage = interiorCoverageDiagnostics(target, fallbackCandidates);
      candidates = target.area < 2_500
        || interiorCoverageAcceptable(target, fallbackCandidates)
        || sparseInteriorSourceAcceptable(target, fallbackCandidates)
        // Small and medium faces do not have a meaningful interior-band
        // requirement. If the boundary compositor found no complete source
        // piece, keep the fully placed source block instead of returning an
        // empty face. Every ring still comes from this source block and the
        // integrity pass below rejects any overlap.
        || (!composite.candidates.length
          && fallbackCandidates.length > 0
          && target.area < 8_000)
        || (exact && fallbackCandidates.length > 0
          && (exact.symmetricBoundaryFit?.p90 ?? Infinity) <= 0.08
          && (exact.registration?.rms ?? Infinity) <= 0.10)
        ? fallbackCandidates : [];
      method = exact && fallbackCandidates.length > 0
        ? "matched-block"
        : "no-boundary-frontage-fallback";
    }
    // Last-resort source recovery for an unresolved target. This branch is
    // intentionally stricter than the relaxed geometry matcher: it is only
    // reached after both the ordinary whole-face route and the boundary
    // puzzle failed, and it is accepted only when the same real source block
    // keeps at least 68% of its footprints and footprint area. A weak nearest
    // shape therefore remains unresolved instead of becoming a visibly false
    // sparse fill.
    if (!candidates.length && !exact && templates.length) {
      const relaxed = matchTemplate(target, templates, {
        random: rngFor(`${seedText}|unresolved-source-recovery|${target.id}`),
        shapeIndex: templateShapeIndex,
        relaxedBoundary: true,
      });
      if (relaxed) {
        const recovered = [];
        generateByTemplate(target, relaxed, setbackProfiles, roadSetbackProfiles, target, recovered, null, "relaxed-source-recovery", 0, Infinity, 0, {
          ...directGenerationOptions,
          jitterFactor: 0,
          keepProbability: 1,
          sourceFaithful: true,
        });
        const recoveredArea = recovered.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0);
        const sourceArea = relaxed.template.buildings.reduce((sum, building) => sum + building.area, 0) * relaxed.scale * relaxed.scale;
        const countRetention = recovered.length / Math.max(1, relaxed.template.buildings.length);
        const areaRetention = recoveredArea / Math.max(1, sourceArea);
        if (recovered.length > 0 && countRetention >= 0.68 && areaRetention >= 0.68) {
          candidates = recovered;
          exact = relaxed;
          method = "matched-block-relaxed-source";
          target.relaxedBoundaryMatch = true;
        }
      }
    }
    let sourceBalanceAdded = 0;
    // A direct match may have rejected authentic source buildings because of
    // the first jitter/clearance attempt. Retry only the unused buildings from
    // that same source block in their original order and shape. This fills
    // genuine gaps without borrowing a footprint from another block.
    const sourceBalanceRmsLimit = styleFamily === "japan" ? 0.14
      : styleFamily === "europe" ? 0.11
      : styleFamily === "china" ? 0.16
      : (["global-office", "global-commercial", "global-industrial"].includes(styleFamily)) ? 0.115
      : 0.08;
    const sourceBalanceBoundaryLimit = styleFamily === "japan" ? 0.60
      : styleFamily === "europe" ? 0.48
      : styleFamily === "china" ? 0.60
      : (["global-office", "global-commercial", "global-industrial"].includes(styleFamily)) ? 0.50
      : 0.42;
    const directSourceCoverage = exact
      ? exact.template.buildings.reduce((sum, building) => sum + building.area, 0) * exact.scale * exact.scale / Math.max(1, target.area)
      : 0;
    const sourceBalanceCoverageOkay = !exact
      || directSourceCoverage <= Math.max(0.02, (exact.expectedCoverage ?? expectedCoverage) * 1.18);
    if (exact && styleFamily !== "japan" && method?.startsWith("matched-block") && !method.includes("interior-coverage-rejected")
      && exact.registration.rms <= sourceBalanceRmsLimit && (exact.boundaryFit?.penalty ?? 1) <= sourceBalanceBoundaryLimit
      && sourceBalanceCoverageOkay) {
      sourceBalanceAdded = balanceDirectSourceBuildings(target, exact, candidates, setbackProfiles, roadSetbackProfiles, expectedCount, expectedCoverage, directGenerationOptions);
      if (sourceBalanceAdded) method += "+source-balance";
    }
    let finalInteriorCoverage = interiorCoverageDiagnostics(target, candidates);
    const closeWholeBoundaryResult = Boolean(exact && candidates.length > 0
      && (exact.symmetricBoundaryFit?.p90 ?? Infinity) <= 0.08
      && (exact.registration?.rms ?? Infinity) <= 0.10
      && !method?.startsWith("composite-block"));
    if (target.area >= 2_500 && !closeWholeBoundaryResult && !interiorCoverageAcceptable(target, candidates) && !irregularSparseEmploymentAcceptable(target, candidates) && !sparseInteriorSourceAcceptable(target, candidates) && !anchoredCompositeAcceptable(target, candidates)) {
      const compositeRecoveryOkay = composite.candidates.length
        && (interiorCoverageAcceptable(target, composite.candidates)
          || irregularSparseEmploymentAcceptable(target, composite.candidates)
          || sparseInteriorSourceAcceptable(target, composite.candidates)
          || anchoredCompositeAcceptable(target, composite.candidates));
      if (compositeRecoveryOkay) {
        candidates = composite.candidates;
        method = "composite-block";
      } else {
        // Never emit a perimeter-only result. If neither a complete match nor
        // a geometry-aligned composite can reach the interior band, leave this
        // target without generated buildings so it can be handled by the
        // caller's fallback policy instead of producing an obviously false ring.
        rejectInteriorCoverage();
      }
    }
    finalInteriorCoverage = interiorCoverageDiagnostics(target, candidates);
    if (target.area >= 2_500 && !closeWholeBoundaryResult && !interiorCoverageAcceptable(target, candidates) && !irregularSparseEmploymentAcceptable(target, candidates) && !sparseInteriorSourceAcceptable(target, candidates) && !anchoredCompositeAcceptable(target, candidates)) {
      const compositeRecoveryOkay = composite.candidates.length
        && (interiorCoverageAcceptable(target, composite.candidates)
          || irregularSparseEmploymentAcceptable(target, composite.candidates)
          || sparseInteriorSourceAcceptable(target, composite.candidates)
          || anchoredCompositeAcceptable(target, composite.candidates));
      if (compositeRecoveryOkay) {
        candidates = composite.candidates;
        method = "composite-block";
      } else {
        rejectInteriorCoverage();
      }
    }
    finalInteriorCoverage = {
      ...finalInteriorCoverage,
      styleValid: target.area < 2_500
        || closeWholeBoundaryResult
        || interiorCoverageAcceptable(target, candidates)
        || irregularSparseEmploymentAcceptable(target, candidates)
        || sparseInteriorSourceAcceptable(target, candidates)
        || anchoredCompositeAcceptable(target, candidates),
    };
    if (!candidates.length && !exact) method = "no-boundary-frontage-fallback";
    const integrity = enforceCandidateIntegrity(candidates);
    candidates = integrity.candidates;
    target.sourceIntegrity = {
      missingSourceBuildings: integrity.missingSource,
      overlappingBuildingsRemoved: integrity.overlapping,
      passed: integrity.missingSource === 0 && integrity.overlapping === 0,
    };
    target.generationMethod = method;
    const usedComposite = method?.startsWith("composite-block");
    const selectedTemplateIds = usedComposite && composite.templateIds.length
      ? composite.templateIds
      : (exact ? [exact.template.id] : []);
    target.templateId = usedComposite && selectedTemplateIds.length
      ? `composite:${selectedTemplateIds.join(",")}`
      : (exact?.template.id ?? selectedTemplateIds[0] ?? null);
    target.templateIds = selectedTemplateIds;
    target.matchRms = usedComposite ? composite.rms : (exact?.registration.rms ?? null);
    target.directMatchRms = Number.isFinite(directRms) ? Number(directRms.toFixed(5)) : null;
    target.directMatchScore = exact?.score === undefined ? null : Number(exact.score.toFixed(5));
    target.directBoundaryFitPenalty = exact?.boundaryFit?.penalty === undefined ? null : Number(exact.boundaryFit.penalty.toFixed(5));
    target.directBoundarySymmetricP90 = exact?.symmetricBoundaryFit?.p90 === undefined ? null : Number(exact.symmetricBoundaryFit.p90.toFixed(5));
    target.directBoundaryOutsideRatio = exact?.boundaryFit?.outsideRatio === undefined ? null : Number(exact.boundaryFit.outsideRatio.toFixed(5));
    target.directLayoutFitPenalty = exact?.layoutFit?.penalty === undefined ? null : Number(exact.layoutFit.penalty.toFixed(5));
    target.directLayoutOutsideCentroidRatio = exact?.layoutFit?.outsideCentroidRatio === undefined ? null : Number(exact.layoutFit.outsideCentroidRatio.toFixed(5));
    target.directLayoutOutsideVertexRatio = exact?.layoutFit?.outsideVertexRatio === undefined ? null : Number(exact.layoutFit.outsideVertexRatio.toFixed(5));
    target.directLayoutOverlapRatio = exact?.layoutFit?.overlapRatio === undefined ? null : Number(exact.layoutFit.overlapRatio.toFixed(5));
    target.directLayoutOutsideBuildingRatio = exact?.layoutFit?.outsideBuildingRatio === undefined ? null : Number(exact.layoutFit.outsideBuildingRatio.toFixed(5));
    target.directLayoutRoadConflictRatio = exact?.layoutFit?.roadConflictRatio === undefined ? null : Number(exact.layoutFit.roadConflictRatio.toFixed(5));
    target.directSourceBuildingCount = exact?.template?.buildings?.length ?? null;
    target.directRouteProbability = Number(directProbability.toFixed(4));
    target.directRouteSelected = preferDirect;
    target.deadEndSplitProbability = Number(deadEndSplitProbability.toFixed(4));
    target.deadEndSplitSelected = deadEndSplitSelected;
    target.boundaryAnchor = composite.anchor ?? null;
    target.interiorCoverage = finalInteriorCoverage;
    target.variantRank = exact?.matchRank ?? null;
    target.variantPoolSize = exact?.matchPoolSize ?? 0;
    target.source_balance_added = sourceBalanceAdded;
    target.generated = candidates;
    for (const [index, candidate] of candidates.entries()) generated.push(generatedFeature(area, target, candidate, index, frame.origin));
    if (candidates.length) for (const osmId of target.osmBlockIds) replacedOsmBuildingIds.add(osmId);
    const generatedEdgeGaps = candidates.map((candidate) => nearestAlignedRingPair(candidate.ring, target.ring).distance).filter((gap) => Number.isFinite(gap) && gap < 25);
    // QA-only reference data. This is written to the comparison report after
    // generation and is never passed into matching or placement decisions.
    const targetBuildings = Array.isArray(target.buildings) ? target.buildings : [];
    const osmEdgeGaps = targetBuildings.map((building) => nearestAlignedRingPair(building.ring, target.ring).distance).filter((gap) => Number.isFinite(gap) && gap < 25);
   targetNotes.push({ id: target.id, area_id: area.id, style_family: styleFamily, morphology_group: area.morphologyGroup ?? null, city: area.city, role: area.role, review_case: target.reviewCase, review_aspect: target.reviewShape.aspect, review_rectangularity: target.reviewShape.rectangularity, review_boundary_wgs84: target.ring.map((point) => { const coordinate = unproject(point, frame.origin); return [coordinate[0], coordinate[1]]; }), review_dead_end_way_ids: target.reviewDeadEndWays.map((way) => way.id), review_alley_way_ids: (target.reviewAlleyWays ?? []).map((way) => way.id), review_internal_road_way_ids: target.interiorRoadWayIds ?? [], internal_road_segments: (target.internalRoadLines ?? []).length, dead_end_signature_segments: (target.deadEndLines ?? []).length, boundary_road_segments: (target.boundaryRoadLines ?? []).length, block_area_m2: Math.round(target.area), osm_buildings: targetBuildings.length, osm_footprint_area_m2: Math.round(targetBuildings.reduce((sum, building) => sum + building.area, 0)), generated_buildings: candidates.length, generated_footprint_area_m2: Math.round(candidates.reduce((sum, candidate) => sum + polygonArea(candidate.ring), 0)), generation_ms: Number((performance.now() - targetGenerationStartedAt).toFixed(2)), match_ms: Number(matchElapsedMs.toFixed(2)), source_balance_added: target.source_balance_added ?? 0, source_integrity: target.sourceIntegrity ?? null, direct_feasible_source_buildings: target.directFeasibleSourceBuildingCount ?? 0, direct_feasible_source_area_m2: Math.round(target.directFeasibleSourceAreaM2 ?? 0), osm_edge_gap_median_m: osmEdgeGaps.length ? Number(quantile(osmEdgeGaps, 0.5).toFixed(2)) : null, generated_edge_gap_median_m: generatedEdgeGaps.length ? Number(quantile(generatedEdgeGaps, 0.5).toFixed(2)) : null, method, template_id: target.templateId, template_ids: target.templateIds ?? [], boundary_fragments: composite.fragments ?? [], boundary_match_score: composite.rms, boundary_anchor: target.boundaryAnchor, interior_coverage: finalInteriorCoverage, boundary_source_part_limit: composite.maxParts ?? null, boundary_complexity_score: composite.complexityScore ?? null, direct_match_scale: exact?.scale === undefined ? null : Number(exact.scale.toFixed(5)), direct_match_rms: target.directMatchRms, direct_match_score: target.directMatchScore, direct_boundary_fit_penalty: target.directBoundaryFitPenalty, direct_boundary_symmetric_p90: target.directBoundarySymmetricP90, direct_boundary_outside_ratio: target.directBoundaryOutsideRatio, direct_layout_fit_penalty: target.directLayoutFitPenalty, direct_layout_outside_centroid_ratio: target.directLayoutOutsideCentroidRatio, direct_layout_outside_vertex_ratio: target.directLayoutOutsideVertexRatio, direct_layout_outside_building_ratio: target.directLayoutOutsideBuildingRatio, direct_layout_road_conflict_ratio: target.directLayoutRoadConflictRatio, direct_layout_overlap_ratio: target.directLayoutOverlapRatio, direct_source_building_count: target.directSourceBuildingCount, direct_route_probability: target.directRouteProbability, direct_route_selected: target.directRouteSelected, dead_end_split_probability: target.deadEndSplitProbability ?? null, dead_end_split_selected: target.deadEndSplitSelected ?? null, dead_end_source_support: exact?.deadEndFit?.penalty === undefined ? null : Number((1 - exact.deadEndFit.penalty).toFixed(4)), direct_match_pool_size: exact?.matchPoolSize ?? 0, variant_rank: target.variantRank, variant_pool_size: target.variantPoolSize ?? 0, match_rms: target.matchRms === null ? null : Number(target.matchRms.toFixed(4)) });
    Object.assign(targetNotes[targetNotes.length - 1], {
      expected_profile_ms: Number(expectedProfileElapsedMs.toFixed(2)),
      composite_generation_ms: Number(compositeGenerationMs.toFixed(2)),
      composite_boundary_ms: composite.boundaryMatchMs ?? null,
      composite_house_placement_ms: composite.postPlacementMs ?? null,
      composite_frontage_evaluations: composite.frontageEvaluations ?? null,
      composite_max_frontage_pool: composite.maxCandidateFrontages ?? null,
      composite_boundary_match_ratio: composite.boundaryMatchRatio ?? null,
      composite_target_face_coverage: composite.targetFaceCoverage ?? null,
      composite_source_baseline_count: composite.compositeSourceBaseline?.count ?? null,
      composite_source_baseline_area_m2: composite.compositeSourceBaseline ? Math.round(composite.compositeSourceBaseline.area) : null,
      composite_boundary_retry_depth: composite.boundaryRetryDepth ?? null,
      placement_attempts: placementQA.attempts - placementAttemptsAtStart,
      placement_rejections: {
        outsideBlock: placementQA.outsideBlock - placementCountersAtStart.outsideBlock,
        roadClearance: placementQA.roadClearance - placementCountersAtStart.roadClearance,
        overlaps: placementQA.overlaps - placementCountersAtStart.overlaps,
        invalid: placementQA.invalid - placementCountersAtStart.invalid,
      },
    });
  }

  // Holdout context is bundled separately from templates, so every generated block can be compared against real OSM buildings.
  const validBuildingIds = new Set(buildings.map((building) => building.osmId));
  const contextWays = extract.elements.filter((element) => (element.tags?.building && validBuildingIds.has(element.id)) || element.tags?.highway || element.tags?.railway || element.tags?.waterway || element.tags?.natural === "water" || element.tags?.landuse === "reservoir" || element.tags?.landuse === "basin");
  processed.referenceFeatures = contextWays.map((element) => osmWayToFeature(area, element, frame));
  processed.contextFeatures = contextWays
    .filter((element) => !(element.tags?.building && replacedOsmBuildingIds.has(element.id)))
    .map((element) => osmWayToFeature(area, element, frame));
  processed.replacedOsmBuildingCount = replacedOsmBuildingIds.size;
}

const contextFeatures = allProcessed.filter(({ area }) => area.role !== "train").flatMap(({ contextFeatures = [] }) => contextFeatures);
const referenceFeatures = allProcessed.filter(({ area }) => area.role !== "train").flatMap(({ referenceFeatures = [] }) => referenceFeatures);
const replacedOsmBuildingCount = allProcessed.filter(({ area }) => area.role !== "train").reduce((sum, item) => sum + item.replacedOsmBuildingCount, 0);
const examples = {
  type: "FeatureCollection",
  metadata: {
    style: style.id,
    styleFamily,
    version: 1,
    description: "OSM-format held-out context layer with selected target blocks replaced by procedurally generated building footprints.",
    attribution: report.attribution,
    license: report.license,
    licenseUrl: report.licenseUrl,
    seed: seedText,
    replacedOsmBuildingCount,
    schema: "GeoJSON Features; geometry coordinates are WGS84; underscore-prefixed properties record provenance without replacing copied OSM tags.",
  },
  features: [...contextFeatures, ...generated],
};
const reference = {
  type: "FeatureCollection",
  metadata: {
    style: style.id,
    styleFamily,
    version: 1,
    description: "Original OSM reference context for held-out areas; kept separate from the mixed generated examples layer.",
    attribution: report.attribution,
    license: report.license,
    licenseUrl: report.licenseUrl,
    schema: "GeoJSON Features with original OSM tags and underscore-prefixed provenance metadata.",
  },
  features: referenceFeatures,
};

const templateBytes = gzipSync(Buffer.from(JSON.stringify(templatePack)), { level: 9 });
const binaryTemplatePack = encodeBlockPack(templatePack);
const exampleBytes = gzipSync(Buffer.from(JSON.stringify(examples)), { level: 9 });
const referenceBytes = gzipSync(Buffer.from(JSON.stringify(reference)), { level: 9 });
await fs.writeFile(path.join(processOutputDir, "templates-v1.json.gz"), templateBytes);
await fs.writeFile(path.join(outputDir, "templates-v1.ogb.br"), binaryTemplatePack.compressed);
await fs.writeFile(path.join(processOutputDir, "examples-v1.geojson.gz"), exampleBytes);
await fs.writeFile(path.join(processOutputDir, "reference-v1.geojson.gz"), referenceBytes);

report.templateCount = templates.length;
report.seed = seedText;
report.seedExplicit = hasExplicitSeed;
report.trainingBuildings = templates.reduce((sum, block) => sum + block.buildings.length, 0);
report.sourceTrainingBuildings = sourceTrainingBuildingCount;
report.frontageTemplateSegments = templateFrontages.length;
report.examples = targetNotes;
report.targetHoldoutLeakageAudit = { excludedBlocksSharingTrainingBuildingWays: holdoutTargetBlocksExcludedForTrainingOverlap, generatedTargetsAfterExclusion: targetNotes.length };
report.outputFeatures = {
  templateBlocks: templates.length,
  templateBuildings: report.trainingBuildings,
  targetBlocks: targetNotes.length,
  mixedLayerOsmContextFeatures: contextFeatures.length,
  mixedLayerGeneratedBuildings: generated.length,
  replacedOsmBuildingWays: replacedOsmBuildingCount,
  referenceFeatures: referenceFeatures.length,
};
report.holdoutMetrics = {
  note: "Computed only after generation for QA; holdout building geometry and counts are not used to choose templates or place generated footprints.",
  medianGeneratedToOsmCountRatio: quantile(targetNotes.map((target) => target.generated_buildings / Math.max(1, target.osm_buildings)), 0.5),
  medianGeneratedToOsmFootprintAreaRatio: quantile(targetNotes.map((target) => target.generated_footprint_area_m2 / Math.max(1, target.osm_footprint_area_m2)), 0.5),
  targetsWithInternalRoads: targetNotes.filter((target) => target.internal_road_segments > 0).length,
  medianInternalRoadSegments: quantile(targetNotes.map((target) => target.internal_road_segments), 0.5),
  medianGeneratedEdgeGapMeters: quantile(targetNotes.map((target) => target.generated_edge_gap_median_m).filter(Number.isFinite), 0.5),
  medianOsmEdgeGapMeters: quantile(targetNotes.map((target) => target.osm_edge_gap_median_m).filter(Number.isFinite), 0.5),
  medianPerBlockEdgeGapDifferenceMeters: quantile(targetNotes.filter((target) => target.generated_edge_gap_median_m !== null && target.osm_edge_gap_median_m !== null).map((target) => Math.abs(target.generated_edge_gap_median_m - target.osm_edge_gap_median_m)), 0.5),
  boundaryCompositeTargets: targetNotes.filter((target) => target.method.startsWith("composite-block")).length,
  boundarySegmentsConsidered: targetNotes.reduce((sum, target) => sum + target.boundary_fragments.length, 0),
  boundarySegmentsMatched: targetNotes.reduce((sum, target) => sum + target.boundary_fragments.filter((fragment) => fragment.matched).length, 0),
  boundaryLengthMeters: targetNotes.reduce((sum, target) => sum + target.boundary_fragments.reduce((length, fragment) => length + (fragment.targetLength ?? 0), 0), 0),
  boundaryMatchedLengthMeters: targetNotes.reduce((sum, target) => sum + target.boundary_fragments.filter((fragment) => fragment.matched).reduce((length, fragment) => length + (fragment.targetLength ?? 0), 0), 0),
  boundaryLengthCoverage: (() => {
    const all = targetNotes.flatMap((target) => target.boundary_fragments);
    const total = all.reduce((sum, fragment) => sum + (fragment.targetLength ?? 0), 0);
    const matched = all.filter((fragment) => fragment.matched).reduce((sum, fragment) => sum + (fragment.targetLength ?? 0), 0);
    return total > 0 ? matched / total : null;
  })(),
  boundarySegmentMatchRatioMedian: quantile(targetNotes.flatMap((target) => target.boundary_fragments.map((fragment) => fragment.ratio).filter(Number.isFinite)), 0.5),
  boundarySegmentScoreMedian: quantile(targetNotes.flatMap((target) => target.boundary_fragments.map((fragment) => fragment.score).filter(Number.isFinite)), 0.5),
  directRouteSelectedTargets: targetNotes.filter((target) => target.direct_route_selected).length,
  directRouteProbabilityMedian: quantile(targetNotes.map((target) => target.direct_route_probability).filter(Number.isFinite), 0.5),
  compositeRouteTargets: targetNotes.filter((target) => target.method.startsWith("composite-block")).length,
  targetsWithFrontageAdjustments: targetNotes.filter((target) => target.frontage_shifted_buildings > 0).length,
};
report.placementQA = placementQA;
report.internalRoadQA = internalRoadQA;
report.outputBytes = { templatesGzip: templateBytes.length, templatesBinaryBrotli: binaryTemplatePack.compressed.length, examplesGzip: exampleBytes.length, referenceGzip: referenceBytes.length };
await fs.writeFile(path.join(processOutputDir, "cleanup-report.json"), `${JSON.stringify(report, null, 2)}\n`);

for (const name of await fs.readdir(previewDir)) {
  if ((name.startsWith("yokohama-") || name.startsWith("tokyo-")) && name.endsWith(".svg")) await fs.rm(path.join(previewDir, name));
  if (["index.html", "review-check.png", "review-contact.png"].includes(name)) await fs.rm(path.join(previewDir, name));
}

console.log(JSON.stringify({
  trainBlocks: templates.length,
  trainBuildings: report.trainingBuildings,
  targets: targetNotes.length,
  methods: Object.fromEntries([...new Set(targetNotes.map((target) => target.method))].map((method) => [method, targetNotes.filter((target) => target.method === method).length])),
  generatedHouses: generated.length,
  sizes: report.outputBytes,
  rejected: report.cleanup,
}, null, 2));
