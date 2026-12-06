import { drivingSide } from '../../editor/model/driving-side.js';
import { setProperty } from '../../editor/model/properties.js';
import { hasDirectionalMain, roadProfile, syncRoadPartTraffic } from './profile.js';
import { crossSection } from '../geometry/cross-section.js';
import { smartMemberPart } from './smart-member.js';
import { markDetachedPartOverride } from './detach-part.js';

const oppositeBand = band => band === 'forward' ? 'backward' : band === 'backward' ? 'forward' : band;
const trafficBands = (project, parent) => new Map(crossSection(project, parent,
  parent.style?.widthM || project.styles?.[parent.category]?.widthM || 14).map(band => [band.id, band]));

function refreshTraffic(project, parent, children) {
  const bands = trafficBands(project, parent);
  for (const child of children) {
    const part = smartMemberPart(child), band = part?.parent === parent.id && bands.get(part.band);
    if (!band) continue;
    if (!part.splitDirection) {
      part.offset = band.offset;
      if (part.legacy) child.extensions.detachedFrom.offset = band.offset;
    }
    syncRoadPartTraffic(parent, child, part, band);
  }
}

// Traffic handedness changes travel, never the physical identity of a road.
// The legacy main-band names describe direction, so swap their bindings and
// directional widths together. Saved/manual nodes, side paths and source
// fractions stay exactly where they were. Range edits and deleted bands must
// follow the same physical strip rather than jumping to the opposite side.
function updateSmartTrafficSide(project, parent, before, children = null) {
  if (!parent.extensions?.smartRoad?.enabled || before === drivingSide(project, parent)) return;
  const profile = roadProfile(parent), members = children || project.features;
  if (hasDirectionalMain(profile)) {
    const saved = parent.extensions.smartRoad;
    saved.forwardWidth = profile.backwardWidth;
    saved.backwardWidth = profile.forwardWidth;
    for (const child of members) {
      const part = smartMemberPart(child);
      if (part?.parent !== parent.id) continue;
      part.band = oppositeBand(part.band);
      if (part.legacy) child.extensions.detachedFrom.band = part.band;
    }
    for (const key of ['bandOverrides', 'smartRoadRemovedMembers', 'smartRoadPartOverrides'])
      for (const record of parent.extensions[key] || []) record.band = oppositeBand(record.band);
    if (parent.extensions.detachedBands)
      parent.extensions.detachedBands = parent.extensions.detachedBands.map(oppositeBand);
  }
  for (const child of members) {
    const part = smartMemberPart(child);
    if (part?.parent !== parent.id || !part.splitDirection) continue;
    part.splitDirection *= -1;
    if (part.legacy) child.extensions.detachedFrom.splitDirection = part.splitDirection;
  }
  refreshTraffic(project, parent, members);
}

// Old versions could save a new handedness alongside members still bound to
// the old side. A uniformly opposite signed baseline offset proves that case;
// repair bindings/flow only, without guessing from manually moved coordinates.
function repairStaleBindings(project, parent, children) {
  if (!parent.extensions?.smartRoad?.enabled || !children.length) return;
  const bands = trafficBands(project, parent), offsets = [];
  for (const child of children) {
    const part = smartMemberPart(child), band = part?.parent === parent.id && bands.get(part.band);
    if (!band || !['forward', 'backward'].includes(part.band) ||
        !Number.isFinite(part.offset) || Math.abs(part.offset) < 1e-7) continue;
    offsets.push(Math.sign(part.offset) !== Math.sign(band.offset));
  }
  if (offsets.length && offsets.every(Boolean))
    updateSmartTrafficSide(project, parent, drivingSide(project, parent) === 'left' ? 'right' : 'left', children);
}

export function restoreSmartTrafficSides(project) {
  const parents = new Map(project.features.filter(f => f.extensions?.smartRoad?.enabled)
    .map(f => [f.id, { parent: f, children: [] }]));
  for (const child of project.features) {
    const entry = parents.get(smartMemberPart(child)?.parent);
    if (entry) entry.children.push(child);
  }
  for (const { parent, children } of parents.values()) repairStaleBindings(project, parent, children);
}

export function changeRoadDrivingSide(project, feature, side) {
  const children = feature.extensions?.smartRoad?.enabled
    ? project.features.filter(child => smartMemberPart(child)?.parent === feature.id) : [];
  repairStaleBindings(project, feature, children);
  const before = drivingSide(project, feature);
  setProperty(feature, 'driving_side', side);
  if (smartMemberPart(feature)) markDetachedPartOverride(feature, 'drivingSide');
  updateSmartTrafficSide(project, feature, before, children);
}

export function changeGlobalDrivingSide(project, side) {
  if (!['left', 'right'].includes(side)) throw Error('通行侧设置无效');
  const parents = new Map(), children = new Map();
  for (const feature of project.features) {
    if (feature.extensions?.smartRoad?.enabled) parents.set(feature, drivingSide(project, feature));
    const part = smartMemberPart(feature);
    if (!part?.parent) continue;
    if (!children.has(part.parent)) children.set(part.parent, []);
    children.get(part.parent).push(feature);
  }
  for (const [parent] of parents) repairStaleBindings(project, parent, children.get(parent.id) || []);
  project.extensions.display ??= {};
  project.extensions.display.drivingSide = side;
  for (const [parent, before] of parents) updateSmartTrafficSide(project, parent, before, children.get(parent.id) || []);
}
