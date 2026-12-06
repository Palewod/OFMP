// Styles that intentionally use only collector roads to polygonize blocks.
// Traditional commercial districts follow the all-road policy so their local
// street grid remains visible to extraction.
export const MAJOR_ROAD_BOUNDARY_STYLES = new Set([
  "china",
  "global-office",
  "global-industrial",
]);

// These styles still suppress a separate internal-road layer after the
// target has already been divided into road-bounded faces.
export const MAJOR_BOUNDARY_STYLES = new Set([
  ...MAJOR_ROAD_BOUNDARY_STYLES,
  "global-commercial",
]);

export function boundaryRoadPolicyForStyle(styleFamily) {
  return MAJOR_ROAD_BOUNDARY_STYLES.has(styleFamily)
    ? "tertiary-and-above-only"
    : "all";
}

export function preserveInteriorRoadsForStyle(styleFamily) {
  return !MAJOR_BOUNDARY_STYLES.has(styleFamily);
}
