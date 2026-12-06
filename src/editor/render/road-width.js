import { resolvedStyle } from '../model/style-resolver.js';
import { settings,osmZoom } from '../state/settings.js';
import { smartMemberPart } from '../../smart-roads/model/smart-member.js';
import { displayedRoadPixels, metricWidthFloor } from './road-width-presets.js';

export function roadScreenFloor(project, feature, scale = 1) {
  const zoom = osmZoom(scale);
  const style = resolvedStyle(project, feature, zoom);
  return metricWidthFloor(style, zoom);
}

function metricRoadWidth(project, feature, style, safeScale) {
  const widthM = Number(style.widthM);
  const configured = Number.isFinite(widthM) && widthM > 0 ? widthM : 1;
  // Reuse the style already resolved above. roadWidth is called repeatedly
  // by arrow avoidance, junction layout and paint ordering; resolving the
  // same zoom-range style a second time for the screen floor was measurable
  // on dense maps.
  const zoom = osmZoom(safeScale);
  const screenPixels = displayedRoadPixels(configured, safeScale,
    metricWidthFloor(style, zoom), style.roadWidthPreset, style.widthPx, style.widthFactor);
  return screenPixels / safeScale;
}

// A divided road is one cross-section. Applying the floor independently to
// its two directions made equal-total roads have different outer widths when
// their directional widths differed. Add one shared overview compensation to
// the actual paths; never replace them with a synthetic centreline or move a
// node. The same lookup includes materialised, locally edited members.
const pairedWidthCache = new WeakMap();
function pairedMetrics(project, feature, scale, resolved = null) {
  if (!project.smartParents || !project.smartBands) return null;
  const currentStyle=resolved||resolvedStyle(project,feature,osmZoom(scale));
  let cache = pairedWidthCache.get(project);
  if (!cache || cache.scale !== scale) {
    cache = { scale, values: new WeakMap() };
    pairedWidthCache.set(project, cache);
  }
  const saved=cache.values.get(feature);
  if(saved?.style===currentStyle)return saved.result;
  const part = feature.extensions?.smartPart || smartMemberPart(feature);
  let result = null;
  if (part?.role === 'main' && ['forward', 'backward'].includes(part.band)) {
    const parent = project.smartParents.get(part.parent);
    const other = parent?.extensions?.smartRoad?.enabled &&
      project.smartBands.get(part.parent)?.find((candidate) => {
        const sibling = candidate.extensions?.smartPart || smartMemberPart(candidate);
        return sibling?.role === 'main' && sibling.band === (part.band === 'forward' ? 'backward' : 'forward') &&
          candidate.category === feature.category &&
          Number(sibling.sourceTo ?? 1) > Number(part.sourceFrom ?? 0) &&
          Number(sibling.sourceFrom ?? 0) < Number(part.sourceTo ?? 1);
      });
    if (other) {
      const zoom = osmZoom(scale);
      const style = currentStyle;
      const otherStyle = resolvedStyle(project, other, zoom);
      const ownWidth = Number(style.widthM), otherWidth = Number(otherStyle.widthM);
      const sibling = other.extensions?.smartPart || smartMemberPart(other);
      const separation = Math.abs(Number(part.offset) - Number(sibling.offset));
      // A removed or differently classified counterpart stays independent.
      // The physical median remains in the envelope even when it is wide.
      const profile=style.roadWidthPreset||'cartographic', otherProfile=otherStyle.roadWidthPreset||'cartographic';
      if (profile === otherProfile && (style.widthFactor ?? 1) === (otherStyle.widthFactor ?? 1) &&
          (style.roadWidthPreset !== 'road' || metricWidthFloor(style, zoom) === metricWidthFloor(otherStyle, zoom)) &&
          style.widthUnits !== 'px' && otherStyle.widthUnits !== 'px' &&
          !(Number(style.widthPx) > 0) && !(Number(otherStyle.widthPx) > 0) &&
          ownWidth > 0 && otherWidth > 0 && Number.isFinite(separation)) {
        const physicalEnvelope = separation + (ownWidth + otherWidth) / 2;
        const target = metricRoadWidth(project, feature, { ...style, widthM: ownWidth + otherWidth }, scale);
        const compensation = Math.max(0, target - physicalEnvelope);
        result = { width: ownWidth + compensation, envelope: physicalEnvelope + compensation };
      }
    }
  }
  cache.values.set(feature, {style:currentStyle,result});
  return result;
}

export function roadWidth(project, feature, scale = 1, resolved = null) {
  const safeScale = Math.max(scale, 1e-12);
  const style = resolved || resolvedStyle(project, feature, osmZoom(safeScale));
  const paired = pairedMetrics(project, feature, safeScale, style);
  if (paired) return paired.width;
  if (style.widthUnits === 'px' || (!style.widthUnits && Number(style.widthPx) > 0)) return Math.max(0,Number(style.widthPx)||1) / safeScale;
  return metricRoadWidth(project, feature, style, safeScale);
}

export function casingInteriorWidthPx(style, mainWidthPx) {
  return Math.max(mainWidthPx, style.backgroundColor ? Number(style.backgroundWidthPx) || 0 : 0);
}

export function casingEdgeWidthPx(project, feature, scale, style, mainWidthPx) {
  const interior = casingInteriorWidthPx(style, mainWidthPx);
  // Old saved styles can still specify the full backstroke width.
  if (Number(style.casingWidthPx) > 0) return Math.max(0, (Number(style.casingWidthPx) - interior) / 2);
  return roadEdgeWidth(project, feature, scale, style) * scale;
}

export function roadEdgeWidth(project, feature, scale = 1, style = resolvedStyle(project, feature, osmZoom(scale))) {
  const authored = style.edgeWidthPx;
  if(authored!=null&&Number.isFinite(Number(authored)))return Math.max(0,Number(authored))/scale;
  const configured = settings(project).roadEdgePx;
  // Keep a readable screen-space casing, but taper it before it dominates a narrow road.
  // Casing belongs to this carriageway, independently of its siblings and
  // median. The whole-cross-section overview floor only controls the fill.
  const screenWidth = (Number(style.widthPx) > 0 && (!style.roadWidthPreset || style.roadWidthPreset === 'cartographic') ? Number(style.widthPx) / scale :
    metricRoadWidth(project, feature, style, Math.max(scale, 1e-12))) * scale;
  const band = style.lineFamily === 'road';
  return (band ? Math.min(configured, Math.max(0.25, screenWidth * 0.18)) : configured) / scale;
}
