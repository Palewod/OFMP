import { drivingSide } from '../../editor/model/driving-side.js';
import { roadProfile, hasDirectionalMain } from '../model/profile.js';

// Positive offsets are to the right of the centreline in canvas coordinates.
export function crossSection(project, feature, width) {
  const p = roadProfile(feature, width);
  for (const side of ['Left', 'Right']) {
    if (
      (feature.extensions?.smartRoadSections || []).some(
        (r) => r.enabled && (r.side === 'both' || r.side === side.toLowerCase()),
      )
    )
      p['side' + side] = true;
  }
  const handedness = drivingSide(project, feature) === 'left' ? -1 : 1;
  const bands = [];
  const add = (id, role, offset, width, category, direction = '', color) => {
    if (width > 0) bands.push({ id, role, offset, width, category, direction, color });
  };
  let left, right;
  if (hasDirectionalMain(p)) {
    const median = p.medianWidth;
    add(
      'forward',
      'main',
      (handedness * (median + p.forwardWidth)) / 2,
      p.forwardWidth,
      feature.category,
      'yes',
    );
    add(
      'backward',
      'main',
      (-handedness * (median + p.backwardWidth)) / 2,
      p.backwardWidth,
      feature.category,
      '-1',
    );
    left = median / 2 + (handedness > 0 ? p.backwardWidth : p.forwardWidth);
    right = median / 2 + (handedness > 0 ? p.forwardWidth : p.backwardWidth);
  } else {
    const total = p.forwardWidth + (p.mode === 'undivided' ? p.backwardWidth : 0);
    add('main', 'main', 0, total, feature.category, p.mode === 'undivided' ? 'no' : p.onewayDirection);
    left = right = total / 2;
  }
  for (const [side, sign, distance] of [
    ['Left', -1, left],
    ['Right', 1, right],
  ]) {
    let edge = distance;
    if (p['side' + side]) {
      edge += p.sideGap;
      add(
        'side-' + side,
        'side',
        sign * (edge + p.sideWidth / 2),
        p.sideWidth,
        p.sideType,
        sign === handedness ? 'yes' : '-1',
      );
      edge += p.sideWidth;
    }
    if (p['cycle' + side]) {
      add(
        'cycle-' + side,
        'path',
        sign * (edge + p.cycleWidth / 2),
        p.cycleWidth,
        'cycleway',
        sign === handedness ? 'yes' : '-1',
      );
      edge += p.cycleWidth;
    }
    if (p['sidewalk' + side])
      add('walk-' + side, 'path', sign * (edge + p.sidewalkWidth / 2), p.sidewalkWidth, 'footway');
  }
  return bands.filter((band) => !feature.extensions?.detachedBands?.includes(band.id));
}
