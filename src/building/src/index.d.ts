export type StyleFamily =
  | "japan"
  | "europe"
  | "north-america"
  | "china"
  | "global-mixed-residential"
  | "global-commercial"
  | "global-office"
  | "global-industrial";

export interface Point { x: number; y: number }
export interface GeographicOrigin { lon: number; lat: number }
export type Ring = Point[];

export interface OfmpFeature {
  id?: string;
  category?: string;
  geometry?: "point" | "line" | "polygon" | string;
  nodes?: string[];
  properties?: Record<string, unknown>;
  tags?: Record<string, string>;
  [key: string]: unknown;
}

export interface OfmpProject {
  name?: string;
  nodes?: Record<string, Point>;
  features?: OfmpFeature[];
  [key: string]: unknown;
}

export interface BuildingTemplatePack {
  styleFamily: StyleFamily;
  version: number;
  unitsPerMeter: number;
  templates: Array<Record<string, unknown> & { ring_dm: number[][]; buildings: unknown[] }>;
  frontageSegments?: unknown[];
  attribution?: string;
  license?: string;
  licenseUrl?: string;
  [key: string]: unknown;
}

export interface RoadFeature {
  id?: string;
  category?: string;
  widthM?: number;
  points: Point[];
  deadEnd?: boolean;
  [key: string]: unknown;
}

export interface GenerateOptions {
  project: OfmpProject;
  pack: BuildingTemplatePack;
  /** Closed or open polygon ring in OFMP project metres. */
  targetRing?: Ring;
  /** A road-anchored fringe envelope returned by extractEdgeTarget. */
  edgeTarget?: EdgeTarget | null;
  /** Interior roads/lanes that must remain clear. Do not pass boundary roads already used for inset. */
  roads?: RoadFeature[];
  /** Additional clearance beyond each supplied interior road's half-width, in metres. */
  roadClearance?: number;
  /** Omit for a fresh random result; pass a string to make the result repeatable. */
  seed?: string | number | null;
  allowSplit?: boolean;
  includeTarget?: boolean;
  name?: string;
  targetCategory?: string;
  targetTags?: Record<string, string> | null;
  excludeTemplateIndexes?: number[];
  qualityFirst?: boolean;
}

export interface EdgeTarget {
  ring: Ring;
  roads: RoadFeature[];
  frontage: Array<{ point: Point; tangent: Point; distance: number }>;
  frontageLengthM: number;
  depthProfile: Array<{ fraction: number; depth: number }>;
  normalSign: number;
  road: { id?: string; widthM: number; [key: string]: unknown };
  [key: string]: unknown;
}

export interface GeneratedPlacement {
  project: OfmpProject;
  placed: Record<string, unknown> & { buildings: Ring[]; index: number | null; template: unknown };
  seed: string | number;
}

export function decodeBlockPack(compressed: Uint8Array): BuildingTemplatePack;
export function encodeBlockPack(pack: BuildingTemplatePack): { raw: Uint8Array; compressed: Uint8Array; templateCount: number; frontageCount: number; tagSetCount: number };
export function generateOfmpProject(options: GenerateOptions): GeneratedPlacement;
export function createSeededRandom(seed: string | number): () => number;
export function readOfmp(filePath: string): Promise<OfmpProject>;
export function readPack(filePath: string, options?: { prepare?: boolean }): Promise<BuildingTemplatePack>;
/** Precompute immutable source geometry once when loading a style. */
export function preparePack(pack: BuildingTemplatePack): BuildingTemplatePack;
export interface StreetAlignmentDiagnostics {
  meanDegrees: number | null;
  p90Degrees: number | null;
  frontageBuildings: number;
  frontageFacades: number;
  withinFiveDegreeShare: number | null;
  beyondTenDegreeLengthShare: number | null;
}
/** Audit only; building-wall angles are never used to rank source blocks. */
export function measureStreetAlignment(buildings: Ring[], targetRing: Ring, roads?: RoadFeature[]): StreetAlignmentDiagnostics;
export const STREET_STRUCTURE_LIMITS: Readonly<Record<string, number>>;
export function writeOfmp(filePath: string, project: OfmpProject): Promise<void>;
export function readRoadFeatures(project: OfmpProject): RoadFeature[];
export function extractRoadFaces(project: OfmpProject, options?: Record<string, unknown>): { faces: Array<Record<string, unknown> & { buildableRing: Ring; innerRoads: RoadFeature[] }>; [key: string]: unknown };
export function extractEdgeTarget(project: OfmpProject, options: Record<string, unknown>): EdgeTarget;
export function placeEdgeTemplate(pack: BuildingTemplatePack, edgeTarget: EdgeTarget, options: { random?: () => number; candidatesOnly: true; acceptBuilding?: (ring: Ring) => boolean }): Array<Record<string, unknown> & { buildings: Ring[] }>;
export function placeEdgeTemplate(pack: BuildingTemplatePack, edgeTarget: EdgeTarget, options?: { random?: () => number; candidates?: Array<Record<string, unknown> & { buildings: Ring[] }>; acceptBuilding?: (ring: Ring) => boolean }): Record<string, unknown> & { buildings: Ring[] };
export function rectangleRing(width: number, height: number, origin?: Point): Ring;
export function insetRing(ring: Ring, edgeWidths?: number[], extraInset?: number): { ring: Ring; [key: string]: unknown };
export function placeTemplate(pack: BuildingTemplatePack, targetRing: Ring, options?: Record<string, unknown>): Record<string, unknown> & { buildings: Ring[] };
export function rankTemplates(pack: BuildingTemplatePack, targetRing: Ring, options?: Record<string, unknown>): Array<Record<string, unknown>>;
export function summarizePlacement(placed: Record<string, unknown>, targetRing: Ring, roads: RoadFeature[], setback: number): Record<string, unknown>;
export function addGeneratedBuildingsToOfmpProject(project: OfmpProject, placed: Record<string, unknown>, options?: Record<string, unknown>): OfmpProject;
export function dominantRingAngle(ring: Ring): number;
export function bounds(points: Point[]): { minX: number; minY: number; maxX: number; maxY: number };
export function cleanRing(points: Point[], collinearTolerance?: number): Point[];
export function distance(a: Point, b: Point): number;
export function pointInRing(point: Point, ring: Ring): boolean;
export function polygonArea(ring: Ring): number;
export function polygonCentroid(ring: Ring): Point;
export function polygonContainsRing(outer: Ring, inner: Ring): boolean;
export function project(lon: number, lat: number, origin: GeographicOrigin): Point;
export function registerRings(sourceRing: Ring, targetRing: Ring, scale?: number): Record<string, unknown>;
export function rotateScale(point: Point, scale: number, angle: number): Point;
export function selfIntersects(ring: Ring): boolean;
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean;
export function transformRing(ring: Ring, sourceCenter: Point, targetCenter: Point, scale: number, angle: number, noise?: () => number): Ring;
export function unproject(point: Point, origin: GeographicOrigin): [number, number];

export type ParcelGeometry = number[][][][];
export interface GeneratedBuildingSource { template: number; building: number; tags: Record<string, string>; }
export interface IndividualBuildingOptions {
 point: Point; available?: ParcelGeometry; obstacles?: ParcelGeometry;
 roads?: Array<RoadFeature & { role?: string }>; roadClearance?: number; pathClearance?: number;
 buildingGap?: number; houseGap?: number; averageArea?: number; sizeRandomness?: number; similarity?: number; sizeSimilarity?: number;
 random?: () => number; maxShift?: number; strict?: boolean; allowShrink?: boolean;
}
export interface IndividualBuildingPlacement { ring: Ring; source: GeneratedBuildingSource; scale: number; angle: number; clearanceRelaxed: boolean; }
export function generateSingleBuilding(pack: BuildingTemplatePack, options: IndividualBuildingOptions): IndividualBuildingPlacement | null;
export function generateBuildingsAlongLine(pack: BuildingTemplatePack, line: Ring, options?: Omit<IndividualBuildingOptions,'point'>): { buildings: Ring[]; source: GeneratedBuildingSource[]; placements: Array<{s:number;scale:number;angle:number;frontAngle:number}> };
export function generateBuildingsInArea(pack: BuildingTemplatePack, options: IndividualBuildingOptions & { available: ParcelGeometry; maxBuildings?: number }): { buildings: Ring[]; source: GeneratedBuildingSource[] };
export function buildingEnvironment(options: IndividualBuildingOptions): {hard:ParcelGeometry;soft:ParcelGeometry;fits(ring:Ring,strict?:boolean):boolean;contains(point:Point):boolean;add(ring:Ring):void};
