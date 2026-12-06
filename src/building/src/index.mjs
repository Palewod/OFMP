// Stable public API for consumers of the packaged generator.
export { decodeBlockPack, encodeBlockPack } from "./binary-pack.mjs";
export {
  addGeneratedBuildingsToOfmpProject,
  createSeededRandom,
  dominantRingAngle,
  extractEdgeTarget,
  extractRoadFaces,
  generateOfmpProject,
  insetRing,
  placeTemplate,
  preparePack,
  placeEdgeTemplate,
  rankTemplates,
  readOfmp,
  readPack,
  readRoadFeatures,
  rectangleRing,
  summarizePlacement,
  measureStreetAlignment,
  STREET_STRUCTURE_LIMITS,
  writeOfmp,
} from "./ofmp-generator.mjs";
export {
  bounds,
  cleanRing,
  distance,
  pointInRing,
  polygonArea,
  polygonCentroid,
  polygonContainsRing,
  project,
  registerRings,
  rotateScale,
  selfIntersects,
  segmentsIntersect,
  transformRing,
  unproject,
} from "./geometry.mjs";

export { generateSingleBuilding, generateBuildingsAlongLine, generateBuildingsInArea, buildingEnvironment } from './individual-buildings.mjs';
