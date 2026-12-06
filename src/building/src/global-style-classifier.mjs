// Shared, deliberately conservative classification for the global employment
// libraries.  `global-office` and `global-commercial` are intentionally
// different families: office needs explicit office evidence or a high-rise
// non-residential footprint; commercial needs retail/market evidence and a
// dense traditional urban block.  Generic `building=yes` remains unknown so a
// residential or apartment area cannot enter either family by accident.

const officeBuildingValues = new Set([
  "office", "government", "civic", "bank", "data_center",
]);

const commercialBuildingValues = new Set([
  "commercial", "retail", "mall", "shop", "supermarket", "department_store",
  "market", "marketplace", "store", "hotel", "restaurant", "cafe", "pub",
]);

const industrialBuildingValues = new Set([
  "industrial", "warehouse", "factory", "manufacture", "works", "storage_tank",
  "silo", "hangar", "depot", "transformer", "utility", "power", "plant",
  "workshop", "quarry", "mine",
]);

const residentialBuildingValues = new Set([
  "residential", "house", "apartments", "detached", "semidetached_house", "terrace",
  "terraced_house", "townhouse", "bungalow", "cabin", "dormitory", "farm",
  "garage", "garages", "shed", "hut", "kindergarten", "school", "houseboat",
]);

// A separate residential morphology class for dense city and inner-suburb
// blocks.  Detached houses remain residential evidence but are deliberately
// not “typed” for this class; apartments, terraces, townhouses and other
// attached/multi-family footprints are the signal we want to model.
const mixedResidentialBuildingValues = new Set([
  "apartments", "residential", "terrace", "terraced_house", "townhouse",
  "semidetached_house", "dormitory",
]);

const industrialManMadeValues = new Set([
  "works", "storage_tank", "silo", "depot", "wastewater_plant", "water_works",
]);

function normalized(value) {
  return value === undefined || value === null ? "" : String(value).trim().toLowerCase();
}

function numericTag(tags, key) {
  const value = Number.parseFloat(String(tags?.[key] ?? "").replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

export function isHighRiseBuilding(tags = {}) {
  const levels = numericTag(tags, "building:levels");
  const height = numericTag(tags, "height");
  return (levels !== null && levels >= 8) || (height !== null && height >= 28);
}

// Apply this to each retained face, not merely its downloaded source window:
// a mostly low-rise window may still contain an individual office-tower block.
export const commercialHighRiseFootprintMax = 0.25;
export function highRiseFootprintShare(buildings, areaOf) {
  let total = 0; let highRise = 0;
  for (const building of buildings) {
    const area = Math.max(0, Number(areaOf(building)) || 0);
    total += area;
    if (isHighRiseBuilding(building.tags ?? {})) highRise += area;
  }
  return total > 0 ? highRise / total : 0;
}

export const traditionalCommercialThresholds = Object.freeze({ minimumCoverage: 0.35, minimumTypedFootprintShare: 0.50, maximumIncompatibleShare: 0.25, maximumHighRiseShare: commercialHighRiseFootprintMax });
const nonCommercialBuildingValues = new Set([
  "church", "cathedral", "chapel", "mosque", "temple", "synagogue", "religious",
  "school", "university", "college", "hospital", "kindergarten", "stadium", "sports_hall",
  "industrial", "warehouse", "factory", "storage_tank", "silo", "hangar", "greenhouse",
]);
export function traditionalCommercialEvidence(buildings, areaOf, parcelArea) {
  let area=0,typed=0,incompatible=0;
  for(const building of buildings){
    const footprint=Math.max(0,Number(areaOf(building))||0),tags=building.tags??{};
    area+=footprint;
    if(isTypedBuilding(tags,"global-commercial"))typed+=footprint;
    if(nonCommercialBuildingValues.has(normalized(tags.building)))incompatible+=footprint;
  }
  const evidence={coverage:area/Math.max(1,parcelArea),typedFootprintShare:typed/Math.max(1,area),incompatibleFootprintShare:incompatible/Math.max(1,area),highRiseFootprintShare:highRiseFootprintShare(buildings,areaOf)};
  const t=traditionalCommercialThresholds;
  evidence.accepted=evidence.coverage>=t.minimumCoverage&&evidence.typedFootprintShare>=t.minimumTypedFootprintShare&&evidence.incompatibleFootprintShare<=t.maximumIncompatibleShare&&evidence.highRiseFootprintShare<=t.maximumHighRiseShare;
  return evidence;
}

export function isOfficeBuilding(tags = {}) {
  const building = normalized(tags.building);
  if (officeBuildingValues.has(building) || Boolean(tags.office) || normalized(tags.commercial) === "office") return true;
  // A high-rise explicitly mapped as commercial is a useful office signal.
  // Apartments, residences, hotels and detached homes are excluded even when
  // their level count is high.
  return isHighRiseBuilding(tags)
    && building === "commercial"
    && !isResidentialBuilding(tags)
    && !commercialBuildingValues.has(building === "commercial" ? "" : building);
}

export function isCommercialBuilding(tags = {}) {
  const building = normalized(tags.building);
  return commercialBuildingValues.has(building)
    || Boolean(tags.shop)
    || normalized(tags.amenity) === "marketplace"
    || ["commercial", "retail"].includes(normalized(tags.landuse));
}

export function isResidentialBuilding(tags = {}) {
  return residentialBuildingValues.has(normalized(tags.building));
}

export function isTypedBuilding(tags = {}, style) {
  const building = normalized(tags.building);
  if (style === "global-office") {
    return isOfficeBuilding(tags);
  }
  if (style === "global-commercial") {
    return isCommercialBuilding(tags) && !isOfficeBuilding(tags);
  }
  if (style === "global-mixed-residential") {
    return mixedResidentialBuildingValues.has(building)
      || normalized(tags.landuse) === "residential";
  }
  return industrialBuildingValues.has(building)
    || Boolean(tags.industrial)
    || ["industrial", "quarry", "extraction"].includes(normalized(tags.landuse))
    || industrialManMadeValues.has(normalized(tags.man_made))
    || Boolean(tags.craft)
    || Boolean(tags.power);
}

export function isStyleContext(tags = {}, style) {
  const landuse = normalized(tags.landuse);
  if (style === "global-office") {
    return isOfficeBuilding(tags)
      || Boolean(tags.office)
      || normalized(tags.commercial) === "office"
      || (landuse === "commercial" && isHighRiseBuilding(tags));
  }
  if (style === "global-commercial") {
    return isCommercialBuilding(tags)
      || ["commercial", "retail"].includes(landuse)
      || normalized(tags.amenity) === "marketplace";
  }
  if (style === "global-mixed-residential") {
    return ["residential", "apartments"].includes(landuse)
      || mixedResidentialBuildingValues.has(normalized(tags.building));
  }
  return ["industrial", "quarry", "extraction"].includes(landuse)
    || Boolean(tags.industrial)
    || industrialManMadeValues.has(normalized(tags.man_made))
    || Boolean(tags.craft)
    || Boolean(tags.power)
    || industrialBuildingValues.has(normalized(tags.building));
}

export function classifyBuilding(tags = {}, style) {
  const building = normalized(tags.building);
  return {
    typed: isTypedBuilding(tags, style),
    residential: isResidentialBuilding(tags),
    detached: ["house", "detached", "bungalow", "cabin", "farm"].includes(building),
    mixedResidential: mixedResidentialBuildingValues.has(building),
    context: isStyleContext(tags, style),
  };
}

export const classifierVersion = "global-style-purity-v6-office-vs-downtown-commercial";

