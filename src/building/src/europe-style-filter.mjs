const HOUSE_LIKE_TYPES = new Set([
  "house", "detached", "semidetached_house", "terrace", "bungalow", "cabin",
  "chalet", "villa", "static_caravan", "mobile_home", "stilt_house",
]);
const INDUSTRIAL_TYPES = new Set([
  "industrial", "warehouse", "factory", "manufacture", "works", "storage_tank",
  "silo", "hangar", "depot", "transformer", "utility", "power", "plant",
  "workshop", "quarry", "mine",
]);
export const EUROPE_MINIMUM_MEDIAN_FOOTPRINT_M2 = 120;
export const EUROPE_HOUSE_DOMINANCE_RATIO = 0.5;
export const EUROPE_HOUSE_DOMINANT_MINIMUM_MEDIAN_FOOTPRINT_M2 = 180;
export const EUROPE_MAXIMUM_INDUSTRIAL_FOOTPRINT_SHARE = 0.25;

function footprintAreaM2(building) {
  const area = Number(building.area);
  if (Number.isFinite(area) && area > 0) return area;
  const areaDm2 = Number(building.area_dm2);
  if (Number.isFinite(areaDm2) && areaDm2 > 0) return areaDm2 / 100;
  const ringIsDecimeters = Array.isArray(building.ring_dm);
  const ring = building.ring ?? building.ring_dm ?? [];
  let twiceArea = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const a = Array.isArray(ring[index]) ? { x: ring[index][0], y: ring[index][1] } : ring[index];
    const b = Array.isArray(ring[index + 1]) ? { x: ring[index + 1][0], y: ring[index + 1][1] } : ring[index + 1];
    twiceArea += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twiceArea) / (ringIsDecimeters ? 200 : 2);
}

export function europeanBlockSizeProfile(buildings = []) {
  const valid = buildings.map((building) => {
    const tags = building.tags ?? {};
    const type = String(tags.building ?? "yes").toLowerCase();
    const explicitlyIndustrial = INDUSTRIAL_TYPES.has(type) || Boolean(tags.industrial)
      || ["industrial", "quarry", "extraction"].includes(String(tags.landuse ?? "").toLowerCase())
      || Boolean(tags.craft) || Boolean(tags.power);
    return {
      area: footprintAreaM2(building),
      type,
      industrial: explicitlyIndustrial,
    };
  }).filter((building) => Number.isFinite(building.area) && building.area > 0)
    .sort((a, b) => a.area - b.area);
  if (!valid.length) return { medianFootprintM2: 0, houseLikeBuildingShare: 0, industrialFootprintShare: 0 };
  const middle = Math.floor(valid.length / 2);
  const medianFootprintM2 = valid.length % 2
    ? valid[middle].area
    : (valid[middle - 1].area + valid[middle].area) / 2;
  const totalArea = valid.reduce((sum, building) => sum + building.area, 0);
  const houseLikeCount = valid.reduce((count, building) => count + Number(HOUSE_LIKE_TYPES.has(building.type)), 0);
  const industrialArea = valid.reduce((sum, building) => sum + Number(building.industrial) * building.area, 0);
  return {
    medianFootprintM2,
    houseLikeBuildingShare: houseLikeCount / valid.length,
    industrialFootprintShare: industrialArea / Math.max(1, totalArea),
  };
}

export function isEuropeanBlockSizeEligible(buildings = []) {
  const profile = europeanBlockSizeProfile(buildings);
  if (profile.medianFootprintM2 < EUROPE_MINIMUM_MEDIAN_FOOTPRINT_M2) return false;
  if (profile.houseLikeBuildingShare >= EUROPE_HOUSE_DOMINANCE_RATIO
    && profile.medianFootprintM2 < EUROPE_HOUSE_DOMINANT_MINIMUM_MEDIAN_FOOTPRINT_M2) return false;
  if (profile.industrialFootprintShare > EUROPE_MAXIMUM_INDUSTRIAL_FOOTPRINT_SHARE) return false;
  return true;
}
