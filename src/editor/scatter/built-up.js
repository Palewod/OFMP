import profile from "./bus-profiles-data.js";
import {
  clip,
  polygon,
  points,
  offset,
  area,
  contains,
  simpleGeometry,
  pointDistance,
  lineBuffer,
} from "../fill/geometry.js";
import { bounds } from "../geometry/line-math.js";
import { BoundsIndex } from "../render/bounds-index.js";
import { scatterSourceManifest, SCATTER_COVERAGE_VERSION } from "./coverage-sources.js";
import contextProfile from "./context-profiles-data.js";
import {prepareCanonicalIntersection} from '../fill/prepared-intersection.js';
const cache = new WeakMap();
const developed = new Set([
  "residential",
  "commercial",
  "retail",
  "industrial",
  "education",
  "university",
  "college",
  "kindergarten",
  "hospital_area",
  "parking",
  "sports_centre",
  "stadium",
  "cemetery",
  "grave_yard",
]);
const parks = new Set([
  "park",
  "garden",
  "playground",
  "recreation_ground",
  "village_green",
]);
const quantile = (values, q) =>
  values.slice().sort((a, b) => a - b)[Math.round((values.length - 1) * q)] ||
  0;
function prepare(snapshot) {
  if (cache.has(snapshot)) return cache.get(snapshot);
  const anchors = snapshot.features
    .filter(
      (f) =>
        f.geometry === "polygon" &&
        (f.role === "building" ||
          (f.role === "land" && developed.has(f.category))),
    )
    .map((f) => polygon(f.rings));
  if (!anchors.length) {
    const empty = { parts: [], margin: 0 };
    cache.set(snapshot, empty);
    return empty;
  }
  const widths = snapshot.features
    .filter(
      (f) =>
        f.role === "road" &&
        !["motorway", "motorway_link"].includes(f.category),
    )
    .map((f) => f.widthM)
    .filter((w) => w > 0);
  const reach = profile.urban.buildingCenterDistance95 + quantile(widths, 0.9),
    radius = reach / 2,
    margin = profile.urban.buildingCenterDistance95 / 2;
  let expanded = offset(clip.union(...anchors), radius, {
    angular: true,
    miterLimit: 2,
  });
  // A drawn urban park may complete a neighbourhood; forests and farmland do
  // not turn a mostly empty map into a completed city.
  const adjoining = snapshot.features
    .filter(
      (f) =>
        f.role === "land" &&
        parks.has(f.category) &&
        area(clip.intersection(expanded, [polygon(f.rings)])) > 0.001,
    )
    .map((f) => polygon(f.rings));
  if (adjoining.length)
    expanded = clip.union(
      expanded,
      offset(adjoining, radius, { angular: true, miterLimit: 2 }),
    );
  let geometry = offset(expanded, margin - radius, {
    angular: true,
    miterLimit: 2,
  });
  // Include both curbs of completed edge streets. Only the original urban
  // mask seeds this pass, so adding one road cannot recursively urbanise an
  // entire road network. Long rural connectors retain only their urban part.
  const support = offset(geometry, reach, { angular: true, miterLimit: 2 }),
    corridors = [],
    roadMargin = Math.max(
      margin,
      profile.spatialStatistics.curb.q90,
      contextProfile.signals.associationDistance90,
    );
  const urbanIntersection=prepareCanonicalIntersection(geometry),supportIntersection=prepareCanonicalIntersection(support);
  const urbanBounds = new BoundsIndex();
  for (const rings of points(geometry)) urbanBounds.insert(true, bounds(rings[0]));
  try{for (const f of snapshot.features) {
    if (
      f.role !== "road" ||
      f.geometry !== "line" ||
      ["motorway", "motorway_link"].includes(f.category) ||
      f.motorroad === "yes"
    )
      continue;
    let chain = [];
    const corridorRadius = (f.widthM || 0) / 2 + roadMargin;
    const flush = () => {
      // Round joins stay within the buffer radius, with up to 1 mm of
      // coordinate rounding. A disjoint box cannot touch the urban mask.
      if (chain.length > 1 && urbanBounds.query(bounds(chain, corridorRadius + 0.002)).length) {
        const corridor = lineBuffer(chain, corridorRadius, {
          startCap: "butt",
          endCap: "butt",
        });
        if (area(urbanIntersection.intersection(corridor)) > 0.01) {
          const near = supportIntersection.intersection(corridor),
            fraction = area(near) / Math.max(0.01, area(corridor));
          corridors.push(...(fraction >= 0.5 ? corridor : near));
        }
      }
      chain = [];
    };
    for (let i = 1; i < f.rings[0].length; i++) {
      if ((f.kinds?.[i - 1] || "ground") === "ground") {
        if (!chain.length) chain.push(f.rings[0][i - 1]);
        chain.push(f.rings[0][i]);
      } else flush();
    }
    flush();
  }}finally{urbanIntersection.dispose();supportIntersection.dispose();}
  if (corridors.length) geometry = clip.union(geometry, corridors);
  // A completed bridge connects built banks. Unfinished approach roads and
  // long rural roads are never used as urban anchors.
  const { width, height } = snapshot.extent;
  geometry = simpleGeometry(
    clip.intersection(geometry, [
      polygon([
        [
          { x: 0, y: 0 },
          { x: width, y: 0 },
          { x: width, y: height },
          { x: 0, y: height },
        ],
      ]),
    ]),
  );
  const existingParts = points(geometry),
    parents = existingParts.map((_, i) => i),
    links = [];
  const find = (i) => {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  };
  for (const f of snapshot.features.filter((f) => f.role === "road")) {
    let chain = [];
    const flush = () => {
      if (chain.length > 1) {
        const a = existingParts.findIndex((r) => contains(r, chain[0])),
          b = existingParts.findIndex((r) => contains(r, chain.at(-1)));
        if (a >= 0 && b >= 0 && a !== b) {
          parents[find(a)] = find(b);
          links.push({ points: chain, width: f.widthM, part: a });
        }
      }
      chain = [];
    };
    for (let i = 1; i < f.rings[0].length; i++) {
      if (f.kinds?.[i - 1] === "bridge") {
        if (!chain.length) chain.push(f.rings[0][i - 1]);
        chain.push(f.rings[0][i]);
      } else flush();
    }
    flush();
  }
  // Bridges join city membership, not the emitted scatter mask: the water
  // crossing never becomes a long, thin appendage of the selected area.
  const result = {
    parts: existingParts.map((rings, i) => ({
      rings,
      box: bounds(rings[0]),
      city: find(i),
      area: area([polygon(rings)]),
    })),
    links: links.map((l) => ({ ...l, city: find(l.part) })),
    sourceByCity: new Map(),
    margin,
  };
  cache.set(snapshot, result);
  return result;
}
export function builtUpArea(
  snapshot,
  point,
  coverage = [],
  { includeManifest = false } = {},
) {
  const prepared = prepare(snapshot);
  const selected = prepared.parts
    .filter(
      (p) =>
        point.x >= p.box.x &&
        point.x <= p.box.x2 &&
        point.y >= p.box.y &&
        point.y <= p.box.y2 &&
        contains(p.rings, point),
    )
    .sort((a, b) => a.area - b.area)[0];
  const city =
    selected?.city ??
    prepared.links?.find((l) =>
      l.points
        .slice(1)
        .some((b, i) => pointDistance(point, l.points[i], b) <= l.width / 2),
    )?.city;
  if (city == null) return null;
  let region = prepared.sourceByCity.get(city);
  if (!region) {
    const source = prepared.parts.filter((p) => p.city === city).map((p) => polygon(p.rings));
    const parts = points(source).filter((r) => area([polygon(r)]) > 0.01);
    const size = area(source);
    region = { source, uncut: { rings: parts[0] || [], parts, area: size, builtUpArea: size, complete: !parts.length } };
    prepared.sourceByCity.set(city, region);
  }
  const cuts = coverage.flatMap((record) => record.parts || []).map(polygon);
  const manifest = includeManifest ? { coverageManifest: scatterSourceManifest(snapshot) } : {};
  if (!cuts.length) return { ...region.uncut, ...manifest };
  // Coverage records are spatial. Edits to a source feature (including a
  // long road spanning both neighbourhoods) cannot uncheck old ground.
  const remaining = simpleGeometry(clip.difference(region.source, cuts));
  const parts = points(remaining).filter((r) => area([polygon(r)]) > 0.01);
  return {
    rings: parts[0] || [],
    parts,
    area: area(remaining),
    builtUpArea: region.uncut.builtUpArea,
    complete: !parts.length,
    ...manifest,
  };
}
export function scatterCoverage(project, category, excludeBatch = null) {
  return (project.extensions.facilityScatter?.areas || [])
    .filter((a) => a.category === category && a.id !== excludeBatch);
}
export function recordScatterCoverage(
  project,
  category,
  parts,
  id,
  manifest = null,
) {
  const geometry = simpleGeometry(clip.union(...parts.map(polygon)));
  if (!geometry.length) return;
  project.extensions.facilityScatter ??= { version: 1, areas: [] };
  const records = project.extensions.facilityScatter.areas.flatMap((record) => {
    if (record.category !== category) return [record];
    const remaining = points(
      simpleGeometry(clip.difference(record.parts.map(polygon), geometry)),
    );
    return remaining.length ? [{ ...record, parts: remaining }] : [];
  });
  const merged = points(geometry);
  const manifests = (project.extensions.facilityScatter.manifests ??= {});
  if (manifest) manifests[manifest.id] = manifest;
  project.extensions.facilityScatter.areas = [
    ...records,
    {
      id,
      category,
      parts: merged,
      version: manifest ? SCATTER_COVERAGE_VERSION : 1,
      ...(manifest ? { manifestId: manifest.id } : {}),
    },
  ];
  const used = new Set(
    project.extensions.facilityScatter.areas.map((record) => record.manifestId),
  );
  for (const key of Object.keys(manifests))
    if (!used.has(key)) delete manifests[key];
}
