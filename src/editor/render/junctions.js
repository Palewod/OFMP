import { widthTransitions } from './road-transitions.js';
import { resolvedStyle, lineFamily } from '../model/style-resolver.js';
import { osmZoom } from '../state/settings.js';

// Road crossing round patches were removed from the hot render path. The
// former implementation rebuilt a segment intersection index and emitted a
// quadratic fan for every road group on every zoom or node edit. Besides
// being expensive, those patches could cover a visually higher road. Normal
// casings and bounded width transitions preserve road topology without that
// global crossing work.
export function junctions(p, batch, scale, { width, color, edge }) {
  const byFeature = new Map();
  if (batch.length < 2) return { borders: '', fills: '', byFeature };
  // A taper is a road-width transition, not a generic line junction.  The
  // renderer must derive eligibility from the active style so custom line
  // layers opt out naturally (for example footways, steps, and cycleways),
  // without a growing category-specific exception list.
  const isWidthRoad = (feature) => {
    const style = resolvedStyle(p, feature, osmZoom(scale));
    // A width value alone does not make a filled road band. Imported custom
    // lines commonly use widthPx for a screen-space stroke; only an explicit
    // band render mode participates in taper construction.
    return feature.geometry === 'line' && lineFamily(feature,style) === 'road' && style.casingPattern !== 'none' &&
      (Number(style.widthM) > 0 || Number(style.widthPx) > 0);
  };
  const transitions = widthTransitions(p, batch, width, color, scale, edge, isWidthRoad,
    feature => resolvedStyle(p, feature, osmZoom(scale)));
  return { ...transitions, byFeature };
}
