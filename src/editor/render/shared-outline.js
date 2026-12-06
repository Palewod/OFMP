import { resolvedStyle, lineFamily } from "../model/style-resolver.js";
import { roadWidth, casingEdgeWidthPx } from "./road-width.js";
import { featureOpacity } from "../model/layer-opacity.js";
import { paintClass, paintStructure, structureRank } from "../geometry/paint-order.js";
import { osmZoom } from "../state/settings.js";
import {areaOutlineVisible}from './area-outline.js';
import { BoundsIndex } from './bounds-index.js';

const color = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/\s/g, "")
    .replace(/^#([\da-f])([\da-f])([\da-f])$/, "#$1$1$2$2$3$3");
export function outlinePaint(project, feature, scale, width = null, paintContext = null) {
  if (!["line", "polygon"].includes(feature.geometry)) return null;
  const zoom = osmZoom(scale),
    style = resolvedStyle(project, feature, zoom),
    kind =
      feature.geometry === "polygon"
        ? "area"
        : feature.geometry === "line" &&
            lineFamily(feature, style) === "road"
          ? "band"
          : null;
  if (!kind) return null;
  if(kind==='area'&&!areaOutlineVisible(project,feature,style,scale))return null;
  if (
    kind === "band" &&
    (style.casingPattern === "none" ||
      (style.casingPattern ||
        (feature.structure === "tunnel" ? "dash" : "solid")) !== "solid")
  )
    return null;
  const inner =
      kind === "band"
        ? (width ?? roadWidth(project, feature, scale)) * scale
        : 0,
    edge =
      kind === "area"
        ? Number(style.areaStrokeWidthPx || 0)
        : casingEdgeWidthPx(project, feature, scale, style, inner);
  if (!(edge > 0)) return null;
  const rank = structureRank(paintStructure(project, feature, zoom)),
    authoredPlane = style.paintClass && style.paintClass !== 'default',
    plane = authoredPlane || paintContext?.railwayEditing ? paintClass(feature, project, zoom, paintContext) : '',
    explicitPlane = (authoredPlane || (plane !== '' && plane !== paintClass(feature, project, zoom))) ? plane : '',
    opacity = featureOpacity(project, feature) * (style.opacity ?? 1) * (kind==='area'?(style.areaStrokeOpacity??1):1),
    key = [
      rank,
      rank ? feature.level || 0 : 0,
      color(style.edgeColor || "#c5bcb0"),
      edge.toPrecision(9),
      opacity,
      explicitPlane,
    ].join(":");
  // A plaza and its pedestrian access are one paved surface. Their own edge
  // colours and widths still apply along the exposed boundary, including
  // styles saved before their stock outlines were brought back into sync.
  const pedestrianKey = (feature.category === 'plaza' && kind === 'area' ||
    feature.category === 'pedestrian' && kind === 'band')
    ? [rank, rank ? feature.level || 0 : 0, color(style.color), opacity, explicitPlane].join(':')
    : null;
  return { kind, key, pedestrianKey, edge, inner };
}
const fusionKey = paint => paint.pedestrianKey ? 'pedestrian:' + paint.pedestrianKey : paint.key;
export function compatibleOutlines(left, right) {
  return (
    !!left && !!right && left.kind !== right.kind && fusionKey(left) === fusionKey(right)
  );
}
function outlineBounds(project, feature, padding) {
  const bounds = { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity };
  for (const id of feature.nodes) {
    const q = project.nodes[id];
    if (!q) continue;
    bounds.x = Math.min(bounds.x, q.x - padding);
    bounds.y = Math.min(bounds.y, q.y - padding);
    bounds.x2 = Math.max(bounds.x2, q.x + padding);
    bounds.y2 = Math.max(bounds.y2, q.y + padding);
  }
  return bounds;
}
export function sharedOutlinePlan(
  project,
  features,
  scale,
  { width, path, lineFootprint, ownerId, viewport, paintContext },
) {
  const groups = new Map(),
    masks = new Map(),
    definitions = [];
  for (const f of features) {
    const paint = outlinePaint(project, f, scale, f.geometry === 'line' ? width(f) : null, paintContext);
    if (!paint) continue;
    const key = fusionKey(paint);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ f, paint });
  }
  const region = viewport || {
      x: 0,
      y: 0,
      w: project.extent.width,
      h: project.extent.height,
    },
    padding = 100 / scale,
    x = region.x - padding,
    y = region.y - padding,
    w = (region.w ?? region.x2 - region.x) + padding * 2,
    h = (region.h ?? region.y2 - region.y) + padding * 2,
    white = `<path d="M${x} ${y}h${w}v${h}h${-w}Z" fill="white"/>`,
    escape = (value) =>
      String(value).replace(
        /[&<>"']/g,
        (c) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[c],
      );
  for (const entries of groups.values()) {
    const bands = entries.filter((e) => e.paint.kind === "band"),
      areas = entries.filter((e) => e.paint.kind === "area");
    if (!bands.length || !areas.length) continue;
    const index = new BoundsIndex(), touchedAreas = new Set();
    for (const area of areas) index.insert(area, outlineBounds(project, area.f, 0));
    const activeBands = bands.filter(band => {
      const touches = index.query(outlineBounds(project, band.f, band.paint.inner / scale / 2));
      for (const area of touches) touchedAreas.add(area);
      return touches.length > 0;
    });
    const activeAreas = areas.filter(area => touchedAreas.has(area));
    if (!activeBands.length || !activeAreas.length) continue;
    const id = "outline-fusion-" + definitions.length,
      areaFootprints = activeAreas
        .map(
          ({ f }) =>
            `<path data-outline-source="${escape(ownerId(f))}" d="${path(f)}" fill="black" fill-rule="evenodd"/>`,
        )
        .join(""),
      bandFootprints = activeBands
        .map(
          ({ f }) =>
            `<g data-outline-source="${escape(ownerId(f))}">${lineFootprint(f)}</g>`,
        )
        .join("");
    definitions.push(
      `<mask data-outline-fusion="true" id="${id}-bands" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}">${white}${areaFootprints}</mask><mask data-outline-fusion="true" id="${id}-areas" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}">${white}${areaFootprints}${bandFootprints}</mask>`,
    );
    activeBands.forEach(({ f }) => masks.set(f.id, id + "-bands"));
    activeAreas.forEach(({ f }) => masks.set(f.id, id + "-areas"));
  }
  return {
    defs: definitions.length ? "<defs>" + definitions.join("") + "</defs>" : "",
    isMasked: (f) => masks.has(f.id),
    wrap: (f, markup) =>
      masks.has(f.id)
        ? `<g mask="url(#${masks.get(f.id)})">${markup}</g>`
        : markup,
  };
}
