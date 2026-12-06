import { addFeature, uid, category } from './model.js';
import { isRail } from './catalog.js';
import { measuredPath, pathHit, pathPose } from '../geometry/alignment/turnout.js';
import { availablePlatformSurface, fixedIslandSurface, platformSurface, platformLocked, platformPlacement,
  stationBodyOptions, stationWidthFits, surfaceBodyRange, withPlatformSearchCache } from '../geometry/alignment/platform.js';
import { stationLayout } from '../geometry/alignment/station-layout.js';
import { stationCurve } from '../geometry/alignment/station-curve.js';
import { transverseHit } from '../geometry/alignment/platform.js';
import { equalWidthRange } from '../geometry/alignment/fish-bow.js';
import { closestAlignmentPoint } from '../geometry/alignment/alignment.js';
import { clearUnusedNodes } from '../geometry/rings.js';
import { railwayPlaneAt } from '../geometry/alignment/turnout-plan.js';
import { simplifyChain } from '../geometry/simplify-kernel.js';
import { platformRailIntrudes } from '../geometry/alignment/platform-edit-policy.js';

const platformNodeJournals = new WeakMap();
export function withPlatformNodeJournal(project, nodeIds, apply) {
  platformNodeJournals.set(project.nodes, nodeIds);
  try { return apply(); }
  finally { platformNodeJournals.delete(project.nodes); }
}
function assignPlatformNode(project, id, value) {
  platformNodeJournals.get(project.nodes)?.add(id);
  project.nodes[id] = value;
}

export function platformRails(project, visible = () => true) {
  const blocked = new Set([...(project.extensions.layers?.locked || []), ...(project.extensions.layers?.hidden || [])]);
  return project.features
    .filter((f) => (isRail(f.category) || project.extensions.platformLayout?.bases?.[f.id]) && f.geometry === 'line' && visible(f))
    .map((feature) => {
      const points = feature.nodes.map((id) => project.nodes[id] && { id, ...project.nodes[id] }).filter(Boolean);
      return {
        id: feature.id,
        feature,
        points,
        path: measuredPath(points),
        fixed: blocked.has(feature.category) || blocked.has('group:' + category(feature.category).group),
      };
    })
    .filter((r) => r.path.segments.length);
}
export const platformAxis = (feature) => feature?.extensions?.railwayPlatform?.center;
export const platformUsesTrack = (project, feature, ids) => feature.extensions.railwayPlatform.tracks.some((id) =>
  ids.has(id) || project.extensions.platformLayout?.chains?.[id]?.some((part) => ids.has(part.id)),
);
const copyPoint = ({ x, y }) => ({ x, y });
const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

function replaceRail(project, feature, points, alignment, original, desired, pinned = new Set(), local = null, simplifyTolerance = 0, spanAnchors = null) {
  let station = 0;
  const path = measuredPath(points),
    entries = points.map((p, i) => {
      if (i) station += distance(points[i - 1], p);
      return { ...copyPoint(p), ...(p.id ? { id: p.id } : {}), station };
    });
  const retainedIds = new Set(entries.map((p) => p.id).filter(Boolean));
  const source = measuredPath(original);
  for (let i = 0; i < original.length; i++) {
    if (spanAnchors?.has(original[i].id)) continue;
    if (retainedIds.has(original[i].id)) continue;
    if (i > 0 && i < original.length - 1 && !pinned.has(original[i].id)) continue;
    const old = original[i],
      target = desired?.(old) || pathPose(path, (pathHit(source, old).station / source.length) * path.length);
    const nearest =
      i === 0
        ? points[0]
        : i === original.length - 1
          ? points.at(-1)
          : alignment
            ? closestAlignmentPoint(alignment, target)
            : pathHit(path, target);
    const station = pathHit(path, nearest).station;
    const existing = entries.find((p) => Math.abs(p.station - station) < 1e-5 && !p.id);
    if (existing) Object.assign(existing, { id: old.id, ...copyPoint(nearest) });
    else entries.push({ ...copyPoint(nearest), id: old.id, station });
  }
  // Structure limits describe positions along one continuous railway. They
  // do not constrain its fit or follow the station's lateral deformation.
  for (const [id, point] of spanAnchors || []) {
    const nearest = pathHit(path, point);
    const oldIndex = entries.findIndex(entry => entry.id === id);
    if (oldIndex >= 0) entries.splice(oldIndex, 1);
    const existing = entries.find(entry => !entry.id && Math.abs(entry.station - nearest.station) < 1e-7);
    const target = { id, ...copyPoint(nearest), station: nearest.station };
    if (existing) Object.assign(existing, target);
    else entries.push(target);
  }
  entries.sort((a, b) => a.station - b.station);
  feature.nodes = entries
    .filter((p, i) => !i || p.id || distance(p, entries[i - 1]) > 1e-7)
    .map((p) => {
      const id = p.id || uid();
      assignPlatformNode(project, id, copyPoint(p));
      return id;
    });
  if (simplifyTolerance > 0) {
    const protectedIds = new Set(pinned);
    protectedIds.add(feature.nodes[1]);
    protectedIds.add(feature.nodes.at(-2));
    // Only simplify the newly generated corridor. Preserve the original
    // geometry outside it, together with bridge/tunnel and shared-node anchors.
    if (local?.points?.length) {
      const from = pathHit(path, local.points[0]).station, to = pathHit(path, local.points.at(-1)).station;
      for (const entry of entries) if (entry.station <= from + 1e-6 || entry.station >= to - 1e-6)
        if (entry.id) protectedIds.add(entry.id);
    }
    feature.nodes = simplifyChain(project, feature.nodes, Math.min(simplifyTolerance, .01), protectedIds);
  }
  feature.extensions ??= {};
  if (alignment && !local)
    feature.extensions.railwayAlignment = {
      version: 1,
      pieces: alignment.pieces,
      length: alignment.length,
      options: alignment.options,
      result: feature.nodes.map((id) => copyPoint(project.nodes[id])),
      sketch: feature.nodes.map((id) => copyPoint(project.nodes[id])),
    };
  else delete feature.extensions.railwayAlignment;
  if (local) {
    const ranges = (local.ranges || [local]).map((r) => ({
      from: r.from,
      to: r.to,
      pieces: r.pieces || alignment?.pieces || [],
    }));
    feature.extensions.stationRailSegments = {
      pieces: ranges.flatMap((r) => r.pieces),
      from: local.from,
      to: local.to,
      ranges,
    };
  }
  if (alignment?.stationProfile)
    feature.extensions.stationRailProfile = {
      ...alignment.stationProfile,
      result: feature.nodes.map((id) => copyPoint(project.nodes[id])),
    };
  else delete feature.extensions.stationRailProfile;
  if (feature.extensions.railwayTurnout) {
    feature.extensions.railwayTurnout.pieces = local ? [] : alignment?.pieces || [];
    feature.extensions.railwayTurnout.result = feature.nodes.map((id) => copyPoint(project.nodes[id]));
  }
}

function applyTrackChanges(project, plan) {
  const features = new Map(project.features.map((f) => [f.id, f]));
  const rails = platformRails(project),
    original = new Map(
      rails.map((r) => [r.id, r.feature.nodes.map((id) => ({ id, ...copyPoint(project.nodes[id]) }))]),
    );
  const moved = new Set(plan.changes.map((c) => c.id));
  const owners = new Map(),
    pinned = new Set();
  for (const f of project.features) {
    for (const id of new Set(f.nodes)) {
      if (owners.has(id)) pinned.add(id);
      else owners.set(id, f.id);
    }
    for (const id of f.extensions?.stationChainCuts || []) pinned.add(id);
    for (const contact of f.extensions?.railwayTurnout?.contacts || []) { pinned.add(contact.railNode); pinned.add(contact.node); }
    for (const span of f.spans || []) {
      pinned.add(span.from);
      pinned.add(span.to);
    }
  }
  const nodeTargets = new Map();
  for (const change of plan.changes) {
    const f = features.get(change.id),
      w = change.warp;
    replaceRail(
      project,
      f,
      change.points,
      change.alignment,
      original.get(f.id),
      (old) => {
        const hit = pathHit(w.rail.path, old),
          d = w.at(hit.station);
        return { x: old.x - Math.sin(hit.angle) * d, y: old.y + Math.cos(hit.angle) * d };
      },
      pinned,
      change.local,
      plan.options?.simplifyTolerance,
      plan.spanAnchors?.get(f.id),
    );
    const retained = new Set(f.nodes);
    for (const p of original.get(f.id))
      if (retained.has(p.id) && distance(p, project.nodes[p.id]) > 1e-6)
        nodeTargets.set(p.id, copyPoint(project.nodes[p.id]));
  }
  // Shared junctions and turnout endpoints stay shared. Rebuild the connected
  // branch with Euler/circular elements after moving its two support contacts.
  const processed = new Map();
  for (let pass = 0; pass < rails.length; pass++) {
    let advanced = false;
    for (const r of rails) {
      if (plan.changes.some((c) => c.id === r.id) || r.fixed || platformLocked(r.feature)) continue;
      const old = original.get(r.id), links = new Map((r.feature.extensions?.railwayTurnout?.contacts || []).map(c => [c.node, c.railNode])),
        contacts = old.map((p, i) => ({ p, i, to: nodeTargets.get(links.get(p.id) || p.id) })).filter((c) => c.to);
      if (!contacts.length) continue;
      const signature = contacts.map((c) => `${c.p.id}:${c.to.x}:${c.to.y}`).join('|');
      if (processed.get(r.id) === signature) continue;
      processed.set(r.id, signature);
      advanced = true;
      moved.add(r.id);
      rememberBase(project, r, old);
      const path = r.path,
        shifts = contacts.map((c) => ({ station: pathHit(path, c.p).station, dx: c.to.x - c.p.x, dy: c.to.y - c.p.y }));
      const target = (p) => {
        const station = pathHit(path, p).station;
        let dx = 0,
          dy = 0,
          weight = 0;
        for (const c of shifts) {
          const span = Math.max(40, Math.min(path.length, 220)),
            t = Math.max(0, 1 - Math.abs(station - c.station) / span);
          const w = t * t * (3 - 2 * t);
          dx += c.dx * w;
          dy += c.dy * w;
          weight += w;
        }
        if (weight > 1) {
          dx /= weight;
          dy /= weight;
        }
        return { x: p.x + dx, y: p.y + dy };
      };
      const from = Math.max(0, Math.min(...shifts.map((c) => c.station)) - 220),
        to = Math.min(path.length, Math.max(...shifts.map((c) => c.station)) + 220);
      const count = Math.max(8, Math.ceil((to - from) / 10));
      const points = Array.from({ length: count + 1 }, (_, i) =>
        target(pathPose(path, from + ((to - from) * i) / count)),
      );
      const alignment = stationCurve(points);
      let station = 0;
      const previous = old.map((p, i) => {
        if (i) station += distance(old[i - 1], p);
        return { ...p, station };
      });
      const combined = [
        ...previous.filter((p) => p.station < from - 1e-5),
        ...alignment.points,
        ...previous.filter((p) => p.station > to + 1e-5),
      ];
      replaceRail(
        project,
        r.feature,
        combined,
        alignment,
        old,
        target,
        pinned,
        from > 0 || to < path.length ? { from, to } : null,
        0,
        plan.spanAnchors?.get(r.id),
      );
      // Endpoint constraints are exact. A persisted shared node must not drift
      // because the branch's display sampling differs from its parent's.
      for (const c of contacts) assignPlatformNode(project, c.p.id, copyPoint(c.to));
      const retained = new Set(r.feature.nodes);
      for (const p of old)
        if (retained.has(p.id) && !nodeTargets.has(p.id) && distance(p, project.nodes[p.id]) > 1e-6)
          nodeTargets.set(p.id, copyPoint(project.nodes[p.id]));
    }
    if (!advanced) break;
  }
  return moved;
}

const layoutBusy = new WeakSet();
const basePaths = new WeakMap();
function basePath(nodes) {
  let path = basePaths.get(nodes);
  if (!path) {
    path = measuredPath(nodes);
    basePaths.set(nodes, path);
  }
  return path;
}
const geometryKeys = ['railwayAlignment', 'railwayTurnout', 'stationRailProfile', 'stationRailSegments'];
const railSnapshot = (project, f) => {
  const profile = f.extensions?.stationRailProfile;
  if (
    profile?.axis &&
    profile.result?.length === f.nodes.length &&
    profile.result.every((p, i) => distance(p, project.nodes[f.nodes[i]]) < 1e-6)
  ) {
    const { origin, heading, length } = profile.axis;
    return {
      owner: f.id,
      nodes: [
        { id: f.nodes[0], ...origin },
        { id: f.nodes.at(-1), x: origin.x + length * Math.cos(heading), y: origin.y + length * Math.sin(heading) },
      ],
      geometry: {},
    };
  }
  return {
    owner: f.id,
    nodes: f.nodes.map((id) => ({ id, ...copyPoint(project.nodes[id]) })),
    geometry: Object.fromEntries(
      geometryKeys.filter((k) => f.extensions?.[k]).map((k) => [k, structuredClone(f.extensions[k])]),
    ),
  };
};
const sameNodes = (f, project, points) =>
  points?.length === f.nodes.length &&
  points.every((p, i) => p.id === f.nodes[i] && distance(p, project.nodes[f.nodes[i]]) < 1e-7);

function layoutState(project) {
  return (project.extensions.platformLayout ??= { version: 1, bases: {}, platforms: {} });
}
function rememberBase(project, rail, original = null) {
  const state = layoutState(project);
  if (!state.bases[rail.id]) {
    const snapshot = railSnapshot(project, rail.feature);
    if (original) snapshot.nodes = original.map((p) => ({ ...p }));
    state.bases[rail.id] = snapshot;
  }
}
// A disconnect changes ownership of path segments, not the track under a platform.
// Keep an ordered view for the layout solver while the editor retains separate paths.
function partRange(feature, clip) {
  if (!clip) return [0, feature.nodes.length - 1];
  const a = feature.nodes.indexOf(clip[0]), b = feature.nodes.indexOf(clip[1]);
  return a >= 0 && b >= 0 ? [Math.min(a, b), Math.max(a, b)] : [0, feature.nodes.length - 1];
}
function stationTrackView(project) {
  const chains = project.extensions.platformLayout?.chains;
  if (!chains || !Object.keys(chains).length) return { project, groups: [] };
  const byId = new Map(project.features.map((f) => [f.id, f])),
    masked = new Set(), slots = new Map(), groups = [];
  for (const [id, members] of Object.entries(chains)) {
    const parts = members.map(({ id, reversed, clip }) => ({ feature: byId.get(id), reversed, clip }));
    if (!parts.length || parts.some(({ feature }) => feature?.geometry !== 'line' || feature.nodes.length < 2)) continue;
    const feature = { ...parts[0].feature, id, nodes: [], spans: [], extensions: { ...parts[0].feature.extensions } };
    const cuts = [];
    for (const part of parts) {
      const f = part.feature, [from, to] = partRange(f, part.clip);
      const nodes = f.nodes.slice(from, to + 1);
      if (part.reversed) nodes.reverse();
      const shared = feature.nodes.at(-1);
      part.start = nodes[0]; part.end = nodes.at(-1);
      part.cut = shared;
      part.coalesced = shared && distance(project.nodes[shared], project.nodes[part.start]) < 1e-7;
      if (shared) cuts.push(shared, ...(part.coalesced ? [] : [part.start]));
      if (part.clip) cuts.push(part.start, part.end);
      feature.nodes.push(...(part.coalesced ? nodes.slice(1) : nodes));
      const translate = (node) => part.coalesced && node === part.start ? shared : node;
      if (f.level !== feature.level || f.structure !== feature.structure)
        feature.spans.push({ from: translate(part.start), to: part.end, level: f.level, kind: f.structure });
      feature.spans.unshift(...(f.spans || []).map((span) => ({ ...span, from: translate(span.from), to: translate(span.to) })));
      masked.add(f.id);
    }
    for (const key of geometryKeys) delete feature.extensions[key];
    feature.extensions.stationChainCuts = cuts;
    feature.extensions.platformLocked = parts.some(({ feature }) => platformLocked(feature));
    groups.push({ feature, parts });
    const slot = parts[0].feature.id;
    if (!slots.has(slot)) slots.set(slot, []);
    slots.get(slot).push(feature);
  }
  return groups.length ? { project: { ...project, features: project.features.flatMap((f) =>
    masked.has(f.id) ? slots.get(f.id) || [] : [f]) }, groups } : { project, groups };
}

export function platformHostRails(project) {
  return platformRails(stationTrackView(project).project);
}

function writeStationTrackView(project, groups) {
  for (const { feature, parts } of groups) {
    const positions = new Map(feature.nodes.map((id, i) => [id, i]));
    for (const [i, part] of parts.entries()) {
      const start = i === 0 ? 0 : positions.get(part.coalesced ? part.cut : part.start);
      const end = i === parts.length - 1 ? feature.nodes.length - 1 : positions.get(part.end);
      if (start == null || end == null || end <= start) continue;
      const nodes = feature.nodes.slice(start, end + 1);
      if (part.coalesced && part.start !== part.cut) {
        assignPlatformNode(project, part.start, copyPoint(project.nodes[part.cut]));
        nodes[0] = part.start;
      }
      const [from, to] = partRange(part.feature, part.clip);
      part.feature.nodes = [...part.feature.nodes.slice(0, from), ...(part.reversed ? nodes.reverse() : nodes), ...part.feature.nodes.slice(to + 1)];
      for (const key of geometryKeys) delete part.feature.extensions[key];
    }
  }
}

function trackMemberships(state, id) {
  const refs = [];
  for (const [owner, members] of Object.entries(state.chains || {})) {
    members.forEach((member, index) => { if (member.id === id) refs.push({ owner, members, index }); });
  }
  return refs.length ? refs : [{ owner: id, members: [{ id, reversed: false }], index: 0 }];
}

export function reversePlatformTrack(project, feature) {
  const state = project.extensions.platformLayout;
  if (!state?.chains) return;
  for (const { owner, members, index } of trackMemberships(state, feature.id)) {
    if (state.chains[owner]) members[index].reversed = !members[index].reversed;
  }
}

function remapPlatformTracks(project, source, owner) {
  const map = (id) => source.has(id) ? owner : id;
  for (const f of project.features) if (f.extensions?.railwayPlatform)
    f.extensions.railwayPlatform.tracks = f.extensions.railwayPlatform.tracks.map(map);
  for (const entry of Object.values(project.extensions.platformLayout.platforms)) {
    entry.tracks = entry.tracks.map(map);
    entry.affected = [...new Set(entry.affected.map(map))];
  }
}

export function splitPlatformTrack(project, first, second, node) {
  const state = project.extensions.platformLayout;
  if (!state || first.geometry !== 'line') return;
  for (const membership of trackMemberships(state, first.id).reverse())
    splitPlatformTrackPart(project, state, first, second, node, membership);
}

function splitPlatformTrackPart(project, state, first, second, node, { members, index, owner }) {
  const base = state.bases[owner];
  if (!base) return;
  const { reversed, clip } = members[index];
  const next = { id: second.id, reversed };
  if (clip) {
    if (clip.every((id) => first.nodes.includes(id))) return;
    if (clip.every((id) => second.nodes.includes(id))) {
      members[index] = { ...next, clip };
      if (owner === first.id) {
        delete state.chains[owner]; delete state.bases[owner];
        remapPlatformTracks(project, new Set([owner]), second.id);
        owner = second.id;
        state.bases[owner] = base;
        base.owner = owner;
      }
      state.chains[owner] = members;
      return;
    }
    members[index] = { ...members[index], clip: [clip.find((id) => first.nodes.includes(id)), node] };
    next.clip = [node, clip.find((id) => second.nodes.includes(id))];
  }
  members.splice(index + (reversed ? 0 : 1), 0, next);
  (state.chains ??= {})[owner] = members;
  if (!base.nodes.some((p) => p.id === node)) {
    const path = basePath(base.nodes), current = measuredPath(base.result || base.nodes),
      at = pathHit(current, project.nodes[node]),
      hit = transverseHit(path, at, 2200) || pathHit(path, at);
    base.nodes = [...base.nodes.slice(0, hit.index + 1), { id: node, x: hit.x, y: hit.y }, ...base.nodes.slice(hit.index + 1)];
  }
  const track = stationTrackView(project).groups.find((group) => group.feature.id === owner)?.feature;
  if (track) {
    base.result = track.nodes.map((id) => ({ id, ...project.nodes[id] }));
    for (const key of geometryKeys) delete base.geometry[key];
  }
}

export function remapPlatformTrackNode(project, feature, previous, next) {
  if (previous === next) return;
  const state = project.extensions.platformLayout;
  if (!state?.chains) return;
  for (const { owner, members, index } of trackMemberships(state, feature.id)) {
    const member = members[index];
    if (state.chains[owner] && member.clip?.includes(previous))
      member.clip = member.clip.map((id) => id === previous ? next : id);
  }
}

export function capturePlatformJoin(project, first, second) {
  const state = project.extensions.platformLayout;
  if (!state || first.geometry !== 'line') return null;
  const refs = [first, second].map((f) => trackMemberships(state, f.id));
  if (!refs.flat().some(({ owner }) => state.bases[owner])) return null;
  const current = new Map(platformHostRails(project).map((r) => [r.id, r]));
  return refs.map((memberships, i) => {
    const rail = i ? second : first;
    const entries = memberships.map((ref) => {
      const points = current.get(ref.owner)?.points || rail.nodes.map((id) => ({ id, ...project.nodes[id] }));
      const range = partRange(rail, ref.members[ref.index].clip);
      return { ...ref, rail: rail.id, bounds: range.map((index) => rail.nodes[index]), points,
        base: state.bases[ref.owner]?.nodes || points };
    });
    return { ...entries[0], additional: entries.slice(1) };
  });
}

function retainPlatformRoute(state, ref, feature, reversed, joint) {
  const members = (state.chains?.[ref.owner] || ref.members).slice();
  const remap = (id) => id === joint?.removed ? joint.kept : id;
  members[ref.index] = { id: feature.id, reversed: members[ref.index].reversed !== reversed, clip: ref.bounds.map(remap) };
  (state.chains ??= {})[ref.owner] = members;
  state.bases[ref.owner].nodes = ref.base.map((p) => ({ ...p, id: remap(p.id) }));
  state.bases[ref.owner].result = ref.points.map((p) => ({ ...p, id: remap(p.id) }));
  state.bases[ref.owner].geometry = {};
}

export function joinPlatformTracks(project, feature, captured, reversedA, reversedB, joint) {
  if (!captured) return;
  const state = project.extensions.platformLayout, [a, b] = captured;
  if (a.additional.length || b.additional.length) {
    for (const [ref, reverse] of [[a, reversedA], [b, reversedB]])
      for (const part of [ref, ...ref.additional])
        if (state.bases[part.owner]) retainPlatformRoute(state, part, feature, reverse, joint);
    return;
  }
  const flip = (members) => members.slice().reverse().map((member) => ({ ...member, reversed: !member.reversed }));
  let members, originalRoute;
  if (a.owner === b.owner) {
    const index = Math.min(a.index, b.index);
    if (Math.abs(a.index - b.index) !== 1) {
      retainPlatformRoute(state, a, feature, reversedA, joint);
      retainPlatformRoute(state, b, feature, reversedB, joint);
      return;
    }
    members = a.members.slice();
    members.splice(index, 2, { id: feature.id, reversed: a.index > b.index || a.members[a.index].reversed !== reversedA });
  } else {
    const orient = (ref, reverse) => ref.members[ref.index].reversed === reverse ? ref.members : flip(ref.members);
    const left = orient(a, reversedA), right = orient(b, reversedB);
    const platforms = Object.values(state.platforms);
    const hasBase = (ref) => !!state.bases[ref.owner];
    const separate = platforms.some((platform) => platform.tracks.includes(a.owner) && platform.tracks.includes(b.owner));
    const interior = left.at(-1).id !== a.rail || right[0].id !== b.rail || a.members[a.index].clip || b.members[b.index].clip;
    if (separate || (interior && hasBase(a) && hasBase(b))) {
      retainPlatformRoute(state, a, feature, reversedA, joint);
      retainPlatformRoute(state, b, feature, reversedB, joint);
      return;
    }
    if (interior) {
      originalRoute = hasBase(a) ? a : b;
      const reverse = originalRoute === a ? reversedA : reversedB;
      members = originalRoute.members.slice();
      const clip = originalRoute.bounds.map((id) => id === joint?.removed ? joint.kept : id);
      members[originalRoute.index] = { id: feature.id, reversed: members[originalRoute.index].reversed !== reverse, clip };
    } else members = [...left.slice(0, -1), { id: feature.id, reversed: false }, ...right.slice(1)];
  }
  const owner = feature.id;
  if (state.chains) { delete state.chains[a.owner]; delete state.chains[b.owner]; }
  if (members.length > 1 || members[0].clip) (state.chains ??= {})[owner] = members;
  const current = platformHostRails(project).find((r) => r.id === owner);
  if (!current) return;
  let nodes;
  if (originalRoute) {
    nodes = originalRoute.base.map((p) => p.id === joint?.removed ? { ...p, id: joint.kept } : p);
  } else if (a.owner === b.owner) {
    nodes = a.base.map((p) => p.id === joint?.removed ? { ...p, id: joint.kept } : p);
    if (members.length === 1 && members[0].reversed) nodes.reverse();
  } else {
    const left = a.members[a.index].reversed === reversedA ? a.base : a.base.slice().reverse(),
      right = b.members[b.index].reversed === reversedB ? b.base : b.base.slice().reverse();
    nodes = [...left, ...right.slice(joint && distance(left.at(-1), right[0]) < 1e-7 ? 1 : 0)];
    if (joint && nodes.some((p) => p.id === joint.removed))
      nodes = nodes.map((p) => p.id === joint.removed ? { ...p, id: joint.kept } : p);
  }
  const old = new Map(captured.map((entry) => [entry.owner, entry]));
  const nextBase = basePath(nodes);
  for (const f of project.features) {
    const data = f.extensions?.railwayPlatform;
    const entry = data && old.get(data.tracks[0]);
    if (entry && !originalRoute) {
      const from = basePath(entry.points), before = basePath(entry.base);
      const map = (path, target, fraction) => pathHit(target, pathPose(path, path.length * fraction)).station / target.length;
      const start = map(from, current.path, data.start), end = map(from, current.path, data.end);
      data.start = Math.min(start, end); data.end = Math.max(start, end);
      if (data.constraint) {
        const start = map(before, nextBase, data.constraint.start), end = map(before, nextBase, data.constraint.end);
        data.constraint = { start: Math.min(start, end), end: Math.max(start, end) };
      }
      if (start > end) reversePlatformOrientation(data);
    }
  }
  remapPlatformTracks(project, old, owner);
  delete state.bases[a.owner]; delete state.bases[b.owner];
  state.bases[owner] = { owner, nodes, geometry: {}, result: current.points };
}

function baseRails(project, current = null) {
  const state = project.extensions.platformLayout;
  return (current || platformHostRails(project)).map((r) => {
    const base = state?.bases[r.id];
    return base ? { ...r, points: base.nodes, path: basePath(base.nodes), currentPath: r.path } : r;
  });
}
function requestFor(feature) {
  const data = feature.extensions?.railwayPlatform;
  if (data?.version !== 2 || !data.constraint) return null;
  return {
    id: feature.id,
    tracks: data.tracks,
    side: data.side,
    start: data.constraint.start,
    end: data.constraint.end,
    options: data.options,
    fitExisting: data.fitExisting === true,
    fixedEdges: platformLocked(feature) ? data.result : null,
  };
}
function stationConflictTracks(project, rails, request) {
  if (request.tracks.length < 2) return null;
  const selected = new Set(request.tracks);
  const bases = baseRails(project, rails), byId = new Map(bases.map(rail => [rail.id, rail]));
  // A rail already displaced by an earlier station cannot be restored through
  // that station's locked tracks. Retain those actual ordering constraints;
  // stale `affected` membership alone is insufficient to link two stations.
  for (const id of selected) {
    const rail = byId.get(id);
    if (!rail?.currentPath || rail.fixed || platformLocked(rail.feature)) continue;
    const samples = Math.max(24, Math.ceil(rail.path.length / 8));
    for (let i = 0; i <= samples; i++) {
      const pose = pathPose(rail.path, rail.path.length * i / samples);
      const current = transverseHit(rail.currentPath, pose, 2200);
      if (!current || Math.abs(current.lateral) < 0.005) continue;
      const plane = railwayPlaneAt(rail.feature, pathHit(rail.path, pose).index);
      for (const other of rails) {
        if (selected.has(other.id)) continue;
        const limit = Math.abs(current.lateral) + 4.5, box = other.path.bounds;
        if (box && (box.maxX < pose.x - limit || box.minX > pose.x + limit ||
          box.maxY < pose.y - limit || box.minY > pose.y + limit)) continue;
        const hit = transverseHit(other.path, pose, limit);
        if (!hit) continue;
        const before = hit.lateral - current.lateral;
        const minimum = Math.min(4.5, Math.abs(before));
        if (before * hit.lateral > 0 && Math.abs(hit.lateral) >= minimum - 0.005) continue;
        const otherPlane = railwayPlaneAt(other.feature, hit.index);
        if (plane.level === otherPlane.level && plane.structure === otherPlane.structure) selected.add(other.id);
      }
    }
  }
  // Discover pressure from the actual proposed cross sections, including the
  // leads. An old `affected` list or proximity to a host is not a collision.
  // Only participating tracks use their undeformed baseline; other tracks
  // remain at their current positions until the separation solve reaches them.
  for (let pass = 0; pass <= rails.length; pass++) {
    const component = componentRequests(project, [...selected], request, selected);
    for (const related of component.requests) for (const id of related.tracks) selected.add(id);
    const sources = bases.map(rail => selected.has(rail.id)
      ? rail : { ...rail, points: rail.currentPath ? rails.find(r => r.id === rail.id).points : rail.points,
        path: rail.currentPath || rail.path });
    const proposed = stationLayout(sources, component.requests, { final: false, fallback: { curved: true } });
    const before = selected.size;
    for (const change of proposed.changes) selected.add(change.id);
    if (before === selected.size) break;
  }
  return selected;
}

function componentRequests(project, seeds, extra = null, allowed = null) {
  const state = project.extensions.platformLayout,
    rails = new Set(seeds.filter((id) => !allowed || allowed.has(id))),
    ids = new Set(extra ? [extra.id] : []);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const [id, entry] of Object.entries(state?.platforms || {})) {
      if (ids.has(id) || (allowed && !entry.tracks.some((id) => allowed.has(id))) ||
          ![...entry.tracks, ...entry.affected].some((id) => rails.has(id) && (!allowed || allowed.has(id)))) continue;
      ids.add(id);
      for (const rail of [...entry.tracks, ...entry.affected]) if (!allowed || allowed.has(rail)) rails.add(rail);
      expanded = true;
    }
  }
  const requests = project.features
    .filter((f) => ids.has(f.id))
    .map((f) => f.id === extra?.id ? extra : requestFor(f))
    .filter((request) => request?.tracks.length > 1);
  if (extra && !requests.includes(extra)) requests.push(extra);
  return { requests, rails, ids };
}
function requestFromPlan(project, plan, id, current = null) {
  const source = baseRails(project, current).find((r) => r.id === plan.pick.first.id),
    length = source.path.length;
  const fraction = (s) => (s < 1.5 ? 0 : length - s < 1.5 ? 1 : s / length);
  const start = fraction(pathHit(source.path, pathPose(plan.pick.first.path, plan.interval.start)).station),
    end = fraction(pathHit(source.path, pathPose(plan.pick.first.path, plan.interval.end)).station);
  return {
    id,
    tracks: [source.id, ...(plan.pick.second ? [plan.pick.second.id] : [])],
    side: plan.pick.side,
    start: Math.min(start, end),
    end: Math.max(start, end),
    options: { ...plan.options },
  };
}

export function previewPlatformPlan(project, pick, options, interval = null, currentRails = null) {
  return withPlatformSearchCache(() => previewPlatformPlanUncached(project, pick, options, interval, currentRails));
}
function previewPlatformPlanUncached(project, pick, options, interval, currentRails) {
  currentRails ||= platformHostRails(project);
  const ordinary = platformPlacement(pick, options, interval);
  if (!ordinary) return null;
  if (pick.second && [pick.first, pick.second].every(rail => rail.fixed || platformLocked(rail.feature))) {
    const surface = fixedIslandSurface(pick, ordinary.options, ordinary.interval);
    if (!surface) return null;
    const request = requestFromPlan(project, { ...ordinary, interval: surface.stationRange }, 'preview', currentRails);
    return { ...ordinary, ...surface, changes: [], request: { ...request, fitExisting: true } };
  }
  const request = requestFromPlan(project, ordinary, 'preview', currentRails),
    independent = independentStationPlan(project, ordinary, request, currentRails);
  if (independent) return independent;
  const allowed = stationConflictTracks(project, currentRails, request),
    rails = baseRails(project, currentRails).map((rail) => allowed && !allowed.has(rail.id) ? { ...rail, path: rail.currentPath || rail.path, fixed: true } : rail);
  const fitExisting = () => {
    const surface = availablePlatformSurface(pick, request.options, ordinary.interval);
    if (!surface) return null;
    return { ...ordinary, ...surface, changes: [], relaxed: true, request: { ...request, fitExisting: true } };
  };
  if (request.tracks.length === 1) {
    const surface = availablePlatformSurface(pick, request.options, ordinary.interval);
    return surface && { ...ordinary, ...surface, changes: [], request };
  }
  // Do not deform a curved corridor that already satisfies the requested
  // clearance and platform body.  Solving it again can introduce a long lead
  // shift even though neither host needs to move.
  const existingSurface = platformSurface(pick, request.options, ordinary.interval);
  const midPose = pathPose(pick.first.path, (ordinary.interval.start + ordinary.interval.end) / 2),
    midOther = transverseHit(pick.second.path, midPose, 2200),
    requestedGap = request.options.shape === 'belly' ? request.options.maxWidth + 2 * request.options.clearance :
      request.options.width + 2 * request.options.clearance,
    gapExcess = midOther ? Math.abs(midOther.lateral) - requestedGap : 0,
    movableHost = !platformLocked(pick.first.feature) || !platformLocked(pick.second.feature);
  if (stationWidthFits(existingSurface, request.options) && (!movableHost || gapExcess <= 0.25))
    return { ...ordinary, ...existingSurface, changes: [], request };
  let component = componentRequests(project, request.tracks, request, allowed),
    solved;
  for (let pass = 0; pass <= Object.keys(project.extensions.platformLayout?.platforms || {}).length; pass++) {
    solved = stationLayoutWithLocalRetry(rails, component.requests);
    if (solved.blocked) return fitExisting();
    const next = componentRequests(project, [...component.rails, ...solved.changes.map((c) => c.id)], request, allowed);
    if (next.ids.size === component.ids.size) break;
    component = next;
  }
  const current = new Map(currentRails.map((r) => [r.id, r]));
  for (const change of solved.changes)
    current.set(change.id, { ...current.get(change.id), points: change.points, path: measuredPath(change.points) });
  const first = current.get(request.tracks[0]),
    second = current.get(request.tracks[1]),
    base = rails.find((r) => r.id === first.id);
  const at = (fraction) => {
    const pose = pathPose(base.path, fraction * base.path.length);
    return (transverseHit(first.path, pose, 2200) || pathHit(first.path, pose)).station;
  };
  const effectiveOptions = stationBodyOptions(request.options, stationBodyFallback(solved, request.id));
  const surface = platformSurface({ first, second, side: request.side }, effectiveOptions, {
    start: at(request.start),
    end: at(request.end),
  });
  const minimumWidth = effectiveOptions.shape === 'belly' ? effectiveOptions.minWidth : effectiveOptions.width;
  const sampledWidthValid = solved.fallback?.sampled && surface?.width?.every((width) => width >= minimumWidth - 1e-5);
  if (!stationWidthFits(surface, effectiveOptions) && !sampledWidthValid) return fitExisting();
  // Carry the already validated solution across the Worker boundary. Creating
  // the feature must not run a second, potentially different layout search.
  const prepared = {
    key: platformPlanKey(project, currentRails),
    allowed: allowed && [...allowed],
    changes: solved.changes.map(({ id, points, alignment, local }) => ({ id, points, alignment, local })),
    fallback: solved.fallback,
    bodyRanges: solved.bodyRanges,
    surface,
  };
  return { ...ordinary, ...surface, changes: solved.changes, request, relaxed: solved.relaxed, blocked: null, prepared };
}

// A new station whose complete changed intervals miss every existing platform
// can be solved on the current tracks. Rebuilding old, disconnected stations
// from the pristine network needlessly changes their already finished leads.
function independentStationPlan(project, ordinary, request, rails, replacing = null) {
  if (request.tracks.length !== 2 || !request.tracks.some(id => project.extensions.platformLayout?.bases?.[id])) return null;
  const bases = new Map(baseRails(project, rails).map(rail => [rail.id, rail]));
  const state = project.extensions.platformLayout;
  const newHost = request.tracks.some(id => !state?.bases?.[id] || replacing &&
    !Object.entries(state?.platforms || {}).some(([owner, entry]) => owner !== replacing &&
      entry.tracks.includes(id)));
  // When only this station owns the movable host, retain the locked boundary
  // exactly as it is now. Its earlier undeformed baseline belongs to another
  // station and must not be widened a second time by this local operation.
  const sources = replacing ? [...bases.values()].map(rail => newHost && (rail.fixed || platformLocked(rail.feature))
    ? { ...rail, path: rail.currentPath || rail.path, points: rails.find(current => current.id === rail.id).points } : rail) : rails;
  const first = sources.find(rail => rail.id === request.tracks[0]);
  const baseFirst = bases.get(first.id);
  const localStation = fraction => {
    const pose = pathPose(baseFirst.path, fraction * baseFirst.path.length);
    return (transverseHit(first.path, pose, 2200) || pathHit(first.path, pose)).station / first.path.length;
  };
  const localRequest = replacing ? newHost ? { ...request, start: localStation(request.start), end: localStation(request.end) } : request : { ...request, start: ordinary.interval.start / first.path.length,
    end: ordinary.interval.end / first.path.length };
  const primaryBase = bases.get(request.tracks[0]);
  const ends = [request.start, request.end].map(fraction => pathPose(primaryBase.path, fraction * primaryBase.path.length));
  // A copied/parallel railway may retain old lead samples without belonging
  // to that station. Only a real station relationship can require a joint
  // rebuild. A locked shared host is already an immutable boundary and needs
  // no joint rebuild either; its current route is the local solve's baseline.
  const movable = id => {
    const rail = rails.find(rail => rail.id === id);
    return rail && !rail.fixed && !platformLocked(rail.feature);
  };
  for (const id of request.tracks) {
    const rail = rails.find(rail => rail.id === id), base = bases.get(id);
    const ranges = rail.feature.extensions?.stationRailSegments?.ranges || [];
    const stations = ends.map(q => pathHit(base.path, q).station), from = Math.min(...stations), to = Math.max(...stations);
    if (!replacing && project.extensions.platformLayout?.bases?.[id] && (!newHost || movable(id)) &&
        ranges.some(range => range.from <= to && range.to >= from)) return null;
  }
  // An overlapping platform is already known to require a joint solve. Avoid
  // spending a complete independent search on a candidate we must discard.
  for (const platform of project.features) {
    if (platform.id === replacing) continue;
    const data = platform.extensions?.railwayPlatform;
    if (!data?.center?.length || !data.tracks.some(id => request.tracks.includes(id) && (!newHost || movable(id)))) continue;
    const stations = data.center.map(q => pathHit(first.path, q).station);
    if (Math.min(...stations) <= ordinary.interval.end && Math.max(...stations) >= ordinary.interval.start) return null;
  }
  const solved = stationLayoutWithLocalRetry(sources, [localRequest]);
  if (solved.blocked || !solved.changes.length) return null;
  if (request.tracks.some(id => {
    const rail = rails.find(rail => rail.id === id);
    return !rail.fixed && !platformLocked(rail.feature) && !solved.changes.some(change => change.id === id);
  })) return null;
  for (const change of solved.changes) {
    const rail = sources.find(rail => rail.id === change.id);
    for (const platform of project.features) {
      if (platform.id === replacing) continue;
      const data = platform.extensions?.railwayPlatform;
      if (!data?.tracks.includes(change.id) || !data.center?.length) continue;
      const stations = data.center.map(q => pathHit(rail.path, q).station);
      const from = Math.min(...stations), to = Math.max(...stations);
      if ((change.local.ranges || [change.local]).some(range => range.from <= to && range.to >= from)) return null;
    }
  }
  // Editing uses the undeformed local baseline, so it does not widen an
  // already widened platform a second time. Only splice that local corridor
  // into the current route; unrelated, finished stations keep their geometry.
  if (replacing) {
    const old = project.features.find(feature => feature.id === replacing).extensions.railwayPlatform;
    for (const change of solved.changes) {
      const rail = rails.find(rail => rail.id === change.id), source = bases.get(change.id);
      const body = old.center.map(point => pathHit(source.path, point).station);
      const ranges = (rail.feature.extensions?.stationRailSegments?.ranges || []).filter(range =>
        range.from <= Math.max(...body) && range.to >= Math.min(...body));
      const from = Math.min(change.local.from, ...ranges.map(range => range.from));
      const to = Math.max(change.local.to, ...ranges.map(range => range.to));
      // Clearing the previous lead can extend beyond the new lead. Check the
      // complete replacement corridor too, before treating this edit as an
      // independent station.
      for (const platform of project.features) {
        if (platform.id === replacing) continue;
        const data = platform.extensions?.railwayPlatform;
        if (!data?.tracks.includes(change.id) || !data.center?.length) continue;
        const stations = data.center.map(point => pathHit(source.path, point).station);
        if (from <= Math.max(...stations) && to >= Math.min(...stations)) return null;
      }
      const target = measuredPath(change.points);
      const locate = (path, station) => {
        const pose = pathPose(source.path, station);
        return (transverseHit(path, pose, 2200) || pathHit(path, pose)).station;
      };
      const a = locate(rail.path, from), b = locate(rail.path, to);
      const ca = locate(target, from), cb = locate(target, to);
      const segment = [pathPose(rail.path, a),
        ...target.segments.filter(part => part.station > ca + 1e-7 && part.station < cb - 1e-7).map(part => part.a),
        pathPose(rail.path, b)];
      // A measured path omits zero-length segments. Keep the actual stored
      // vertices outside the corridor, including coincident nodes, rather
      // than performing unrelated cleanup elsewhere on this long railway.
      let station = 0;
      const vertices = rail.points.map((point, i) => {
        if (i) station += distance(rail.points[i - 1], point);
        return { point, station };
      });
      change.points = [...vertices.filter(vertex => vertex.station < a - 1e-7).map(vertex => vertex.point),
        ...segment, ...vertices.filter(vertex => vertex.station > b + 1e-7).map(vertex => vertex.point)];
      change.local = { ...change.local, from, to, points: segment, ranges: [{ from, to, pieces: change.local.pieces || change.alignment?.pieces || [] }] };
    }
  }
  const current = new Map(sources.map(rail => [rail.id, rail]));
  for (const change of solved.changes) current.set(change.id, { ...current.get(change.id), path: measuredPath(change.points) });
  const fallback = stationBodyFallback(solved, request.id), effectiveOptions = stationBodyOptions(request.options, fallback);
  const surface = platformSurfaceForRequest(localRequest, current.get(request.tracks[0]), current.get(request.tracks[1]), first, platformSurface, effectiveOptions);
  const minimum = effectiveOptions.shape === 'belly' ? effectiveOptions.minWidth : effectiveOptions.width;
  if (!stationWidthFits(surface, effectiveOptions) && !(solved.fallback?.sampled && surface?.width?.every(width => width >= minimum - 1e-5))) return null;
  const changes = solved.changes.map(change => {
    const rail = sources.find(rail => rail.id === change.id), base = bases.get(change.id);
    const station = s => pathHit(base.path, pathPose(rail.path, s)).station;
    const remap = range => ({ ...range, from: station(range.from), to: station(range.to) });
    const local = { ...remap(change.local), ...(change.local.ranges ? { ranges: change.local.ranges.map(remap) } : {}) };
    const retained = rails.find(current => current.id === change.id).feature.extensions?.stationRailSegments?.ranges?.filter(range => range.to < local.from || range.from > local.to) || [];
    if (retained.length) local.ranges = [...retained, ...(local.ranges || [{ ...local }])].sort((a, b) => a.from - b.from);
    return { ...change, local };
  });
  const allowed = [...new Set([...request.tracks, ...changes.map(change => change.id)])];
  const prepared = { key: platformPlanKey(project, rails), allowed, independent: true,
    changes: changes.map(({ id, points, alignment, local }) => ({ id, points, alignment, local })),
    fallback: solved.fallback, bodyRanges: solved.bodyRanges, surface };
  return { ...ordinary, ...surface, changes, request, relaxed: solved.relaxed, blocked: null, prepared };
}

function platformPlanKey(project, rails) {
  return JSON.stringify([
    rails.map(rail => [rail.id, !!rail.fixed, platformLocked(rail.feature), rail.feature.level, rail.feature.structure,
      rail.feature.spans, rail.points.map(({ id, x, y }) => [id, x, y])]),
    project.features.filter(feature => feature.extensions?.railwayPlatform)
      .map(feature => [feature.id, platformLocked(feature), feature.extensions.railwayPlatform]),
    Object.entries(project.extensions.platformLayout?.bases || {}).map(([id, base]) => [id, base.nodes]),
  ]);
}

function stationBodyFallback(solved, id) {
  const { bodyLength, bodyShift } = solved.fallback || {};
  const bodyRange = solved.bodyRanges?.get(id);
  return bodyLength != null || bodyShift != null || bodyRange ? { bodyLength, bodyShift, bodyRange } : null;
}

function platformSurfaceForRequest(request, first, second, base, build = platformSurface, options = request.options) {
  if (!first || !base || (request.tracks.length > 1 && !second)) return null;
  const station = (fraction) => {
    const pose = pathPose(base.path, fraction * base.path.length);
    return (transverseHit(first.path, pose, 2200) || pathHit(first.path, pose)).station;
  };
  const start = station(request.start), end = station(request.end);
  const interval = { start: Math.min(start, end), end: Math.max(start, end) };
  return build({ first, second, side: request.side }, options, interval);
}

function stationLayoutWithLocalRetry(rails, requests, options = {}) {
  const result = stationLayoutWithParameterRetry(rails, requests, options);
  if (options.final === false) return result;
  const curvedHosts = requests.some(request => request.tracks.some(id => {
    const rail = rails.find(rail => rail.id === id);
    if (!rail) return false;
    const points = [0.15, 0.5, 0.85].map(t => pathPose(rail.path, rail.path.length *
      (request.start + (request.end - request.start) * t)));
    return Math.abs(Math.sin(points[0].angle - points[1].angle)) > 0.001 ||
      Math.abs(Math.sin(points[1].angle - points[2].angle)) > 0.001;
  }));
  // Straight corridors already use the analytic common lead construction.
  // The curved-base correction must not replace that established solution.
  if (!curvedHosts) return result;
  const pathsFor = (solved) => {
    const paths = new Map(rails.map(rail => [rail.id, { ...rail, path:
      rail.fixed || platformLocked(rail.feature) ? rail.currentPath || rail.path : rail.path }]));
    for (const change of solved.changes) paths.set(change.id, { ...paths.get(change.id), path: measuredPath(change.points) });
    return paths;
  };
  const fits = (solved) => {
    if (!solved || solved.blocked) return false;
    const paths = pathsFor(solved);
    const changed = new Map(solved.changes.map(change => [change.id, change]));
    for (const request of requests) {
      if (request.fitExisting || request.fixedEdges || request.tracks.length < 2) continue;
      const a = paths.get(request.tracks[0]), b = paths.get(request.tracks[1]);
      if (!a || !b || (a.fixed || platformLocked(a.feature)) && (b.fixed || platformLocked(b.feature))) continue;
      const base = rails.find(rail => rail.id === a.id),
        surface = platformSurfaceForRequest(request, a, b, base, platformSurface,
          stationBodyOptions(request.options, stationBodyFallback(solved, request.id)));
      // Width trimming must not conceal an unsolved, over-wide track gap.
      // This tests the platform/track relationship, not how far a track moved.
      if (!surface || surface.clearanceExcess > 1) return false;
      // Check the entire lead as well as the platform itself. Independent
      // free-end fits can cross outside a correctly fitted platform while
      // each side's parallel follower still retains its original spacing.
      const change = changed.get(a.id) || changed.get(b.id);
      if (change) {
        const sourceA = rails.find(rail => rail.id === a.id), sourceB = rails.find(rail => rail.id === b.id);
        const firstChange = changed.get(a.id);
        const from = firstChange?.local?.from ?? pathHit(sourceA.path, change.local.points[0]).station;
        const to = firstChange?.local?.to ?? pathHit(sourceA.path, change.local.points.at(-1)).station;
        const count = Math.max(1, Math.ceil(Math.abs(to - from) / 5));
        for (let i = 0; i <= count; i++) {
          const pose = pathPose(sourceA.path, from + (to - from) * i / count),
            original = transverseHit(sourceB.path, pose, 2200);
          if (!original || Math.abs(original.lateral) < 0.2) continue;
          const first = transverseHit(a.path, pose, 2200) || pathHit(a.path, pose),
            second = first && transverseHit(b.path, first, 2200);
          // Retain the original lead spacing (with its existing 15% fitting
          // allowance), up to the ordinary 4.5m running-track separation.
          // This closes the all-movable fallback loophole without replacing
          // the already approved bank's feasible geometry.
          const floor = Math.min(4.5, Math.abs(original.lateral) * 0.85);
          if (second && second.lateral * Math.sign(original.lateral) < floor - 0.05)
            return false;
        }
      }
    }
    const entries = [...changed.keys()].map(id => rails.find(rail => rail.id === id));
    for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (requests.some(request => request.tracks.includes(a.id) && request.tracks.includes(b.id))) continue;
      const from = changed.get(a.id).local.from, to = changed.get(a.id).local.to;
      const samples = [0.15, 0.5, 0.85].map(t => {
        const pose = pathPose(a.path, from + (to - from) * t), hit = transverseHit(b.path, pose, 12);
        return hit && { pose, gap: hit.lateral };
      });
      if (samples.some(sample => !sample) || Math.max(...samples.map(sample => sample.gap)) -
          Math.min(...samples.map(sample => sample.gap)) > 0.02) continue;
      const middle = samples[1];
      if (rails.some(rail => {
        if (rail.id === a.id || rail.id === b.id) return false;
        const hit = transverseHit(rail.path, middle.pose, 12);
        return hit && hit.lateral > Math.min(0, middle.gap) + 0.1 && hit.lateral < Math.max(0, middle.gap) - 0.1;
      })) continue;
      for (const { pose, gap } of samples) {
        const at = transverseHit(paths.get(a.id).path, pose, 2200) || pathHit(paths.get(a.id).path, pose),
          other = transverseHit(paths.get(b.id).path, { ...at, angle: at.angle }, 20);
        if (!other || Math.abs(other.lateral - gap) > 0.05) return false;
      }
    }
    return true;
  };
  if (fits(result)) return result;
  // Last-resort fits follow the existing curved corridor. The requested
  // lead radius still controls its displacement envelope; existing tighter
  // curvature is retained instead of forcing the entire railway to that radius.
  const bodies = [{}, ...(requests.some(request => request.options.shape === 'belly') ? [
    ...(requests.some(request => request.options.bodyShift) ? [{ bodyShift: 0 }] : []),
    { bodyShift: 0, bodyLength: 0.75 }, { bodyShift: 0, bodyLength: 0.5 },
  ] : [])];
  for (const maintainRadius of [true, false])
    for (const fairness of maintainRadius ? [20] : [8000, 2000, 500, 100, 20])
      for (const extra of bodies) {
        const fallback = { curved: true, sampled: true, conforming: true, maintainRadius, fairness, fitBody: true, ...extra };
        const attempt = { ...stationLayout(rails, requests, { ...options, fallback }), fallback,
          relaxed: !maintainRadius || extra.bodyShift != null || extra.bodyLength != null };
        if (fits(attempt)) return attempt;
      }
  return result;
}

function stationLayoutWithParameterRetry(rails, requests, options = {}) {
  const broad = stationLayout(rails, requests, options);
  const scope = (result) => Math.max(0, ...result?.changes?.map((change) =>
    Math.max(0, (change.local?.to ?? 0) - (change.local?.from ?? 0))) || []);
  // A layout can satisfy all width checks while still choosing a long
  // corridor fit.  Compare successful layouts by the actual displacement of
  // the changed rail as well as the fitted interval.  This is deliberately a
  // relative choice between feasible candidates; it is not a distance cap.
  const movementCache = new WeakMap();
  const movement = (result) => {
    if (movementCache.has(result)) return movementCache.get(result);
    const value = Math.max(0, ...result?.changes?.flatMap((change) => {
    const rail = rails.find((candidate) => candidate.id === change.id),
      path = rail?.path;
    if (!path) return [];
    return (change.local?.points || change.points || []).map((point) => pathHit(path, point)?.d || 0);
    }) || []);
    movementCache.set(result, value);
    return value;
  };
  const preferLocal = (current, candidate) => {
    if (!candidate || candidate.blocked) return current;
    if (!current || current.blocked) return candidate;
    const currentMove = movement(current), candidateMove = movement(candidate),
      currentScope = scope(current), candidateScope = scope(candidate);
    if (candidateMove + 0.25 < currentMove * 0.95) return candidate;
    if (candidateMove <= currentMove + 0.25 && candidateScope + 1 < currentScope * 0.95) return candidate;
    return current;
  };
  const nearbyRange = Math.min(
    2200,
    Math.max(
      30,
      ...requests.map((request) => {
        const settings = request.options || {},
          width = settings.shape === 'belly' ? settings.maxWidth : settings.width;
        return (Number.isFinite(width) ? width : 0) + 2 * (Number(settings.clearance) || 0) + 20;
      }),
    ),
  );
  // A non-final sampled solve only identifies a possible corridor.  It does
  // not build a valid lead alignment (its changes intentionally have a null
  // `alignment`), so it must never replace a strict solution here.  Returning
  // it as a platform plan made the later apply/rebuild path treat sampled
  // points as a committed railway geometry and was the source of both null
  // alignments and very large fallback shifts.
  if (!broad.blocked) {
    const broadNetwork = rails.length === 2 || rails.length > 4;
    // These are necessary conditions for selecting the sampled candidate.
    // Do not spend another complete fit on a result that cannot be selected.
    if (!broadNetwork || scope(broad) <= 1000) return broad;
    const sampledCandidate = stationLayout(rails, requests, {
      ...options,
      nearbyRange,
      fallback: { curved: true, bodyShift: 0, bodyLength: 0.25, rate: 6, spacing: 0.5, radius: 0.25, sampled: true, fitBody: true },
    });
    const sampledOnlyMovable = sampledCandidate?.changes?.every((change) => {
      const rail = rails.find((candidate) => candidate.id === change.id);
      return rail && !rail.fixed && !platformLocked(rail.feature);
    });
    if (broadNetwork && sampledCandidate && !sampledCandidate.blocked && sampledOnlyMovable &&
        scope(broad) > 1000 && scope(sampledCandidate) + 1 < scope(broad) * 0.95) {
      return { ...sampledCandidate, relaxed: true, fallback: { sampled: true } };
    }
    return broad;
  }
  const local = stationLayout(rails, requests, { ...options, nearbyRange });
  if (!local.blocked) {
    return local;
  }
  const byId = new Map(rails.map(rail => [rail.id, rail]));
  const hosts = requests.at(-1)?.tracks.map(id => byId.get(id)) || [];
  if (hosts.length !== 2 || hosts.some(rail => !rail) ||
      hosts.every(rail => rail.fixed || platformLocked(rail.feature))) return local;
  // Try both geometric constructions with the original design. Move or
  // shorten the equal-width section before changing the lead's design.
  const candidates = [];
  for (const fallback of [
    { curved: true, exact: true },
    ...(requests.some(({ options }) => options.shape === 'belly') ? [
      { curved: true, fitBody: true },
      { fitBody: true },
      ...(requests.some(({ options }) => options.bodyShift) ? [{ curved: true, bodyShift: 0 }] : []),
      { curved: true, bodyShift: 0, bodyLength: 0.75 },
      { curved: true, bodyShift: 0, bodyLength: 0.5, fitBody: true },
    ] : []),
    { curved: true, bodyShift: 0, bodyLength: 0.5, rate: 1.5 },
    { curved: true, bodyShift: 0, bodyLength: 0.5, rate: 2, spacing: 0.85 },
    { curved: true, bodyShift: 0, bodyLength: 0.5, rate: 2, spacing: 0.85, radius: 0.8, fitBody: true },
    { bodyShift: 0, bodyLength: 0.5, rate: 2, spacing: 0.85, radius: 0.8, fitBody: true },
    { curved: true, bodyShift: 0, bodyLength: 0.25, rate: 4, spacing: 0.65, radius: 0.5, fitBody: true },
    { bodyShift: 0, bodyLength: 0.25, rate: 4, spacing: 0.65, radius: 0.5, fitBody: true },
    // This is an intentionally last-resort construction.  stationLayout's
    // final validation permits it only when every rail is movable and the
    // requested minimum width remains satisfied; it must never outrank a
    // valid lead/curved solution.
    ...(rails.length === 2 || rails.length > 4 ? [
      { curved: true, bodyShift: 0, bodyLength: 0.25, rate: 6, spacing: 0.5, radius: 0.25, sampled: true, fitBody: true },
    ] : []),
  ]) {
    const attempt = stationLayout(rails, requests, { ...options, nearbyRange, fallback });
    if (!attempt.blocked) candidates.push({ ...attempt, fallback, relaxed: !fallback.exact });
  }
  if (candidates.length) {
    const rank = (fallback) => fallback?.exact ? 0 :
      (fallback?.fitBody || fallback?.bodyShift != null || fallback?.bodyLength != null ? 1 : 2);
    const bestRank = Math.min(...candidates.map((candidate) => rank(candidate.fallback)));
    let selected = candidates.find((candidate) => rank(candidate.fallback) === bestRank);
    for (const candidate of candidates) {
      if (rank(candidate.fallback) !== bestRank) continue;
      selected = preferLocal(selected, candidate);
    }
    return selected;
  }
  if (requests.length === 1) {
    const [request] = requests, [first, second] = hosts;
    const start = request.start * first.path.length, end = request.end * first.path.length;
    const surface = platformSurface({ first, second, side: request.side }, request.options, { start, end });
    if (stationWidthFits(surface, request.options) && surface.length >= end - start - 0.1)
      return { changes: [], requests };
  }
  return local.failure === 'lead'
    ? { ...local, blocked: '现有引线空间内无法平顺接回原轨的端点和切线' }
    : local;
}

export function applyPlatformPlan(project, plan) {
  if (typeof plan.blocked === 'string') throw Error(plan.blocked);
  if (!plan.request) {
    plan = previewPlatformPlan(project, plan.pick, plan.options, plan.interval);
    if (!plan?.points) throw Error(plan?.blocked || '该位置无法放置站台');
  }
  const hosts = [plan.pick.first.id, ...(plan.pick.second ? [plan.pick.second.id] : [])];
  if ((plan.pick.mode === 'island' && hosts.length !== 2) ||
      plan.request.tracks.length !== hosts.length || hosts.some((id, index) => id !== plan.request.tracks[index]))
    throw Error('该位置无法放置站台');
  const prepared = plan.prepared && plan.prepared.key === platformPlanKey(project, platformHostRails(project)) ? plan.prepared : null;
  const feature = addFeature(project, 'platform_area', plan.points, { geometry: 'polygon' });
  const request = { ...plan.request, id: feature.id };
  feature.extensions.railwayPlatform = {
    version: 2,
    mode: request.tracks.length > 1 ? 'island' : 'side',
    tracks: request.tracks,
    side: request.side,
    constraint: { start: request.start, end: request.end },
    start: 0,
    end: 1,
    options: { ...request.options },
    center: plan.center,
    result: plan.points.map(copyPoint),
  };
  const plane = railwayPlaneAt(plan.pick.first.feature,
    pathHit(plan.pick.first.path, plan.center[Math.floor(plan.center.length / 2)]).index);
  feature.level = plane.level;
  feature.structure = plane.structure;
  if (request.fitExisting) {
    const host = plan.pick.first.path;
    const data = feature.extensions.railwayPlatform;
    data.fitExisting = true;
    data.start = plan.stationRange.start / host.length;
    data.end = plan.stationRange.end / host.length;
    rememberPlatformRails(project);
    return feature;
  }
  const affected = [...new Set([...request.tracks, ...plan.changes.map((c) => c.id)])];
  if (request.tracks.length > 1) {
    const state = layoutState(project);
    state.platforms[feature.id] = { tracks: request.tracks, affected };
    // Initial creation does not need the forced-edit surface fallback.  Keep
    // that path reserved for endpoint/body edits so a new island retains the
    // exact preview geometry.
    rebuildPlatformLayout(project, affected, null, { prepared: prepared && { ...prepared, id: feature.id } });
  }
  rememberPlatformRails(project);
  return feature;
}

function assignSurface(project, feature, surface) {
  const old = feature.nodes;
  feature.nodes = surface.points.map((p, i) => {
    const id = old[i] || uid();
    assignPlatformNode(project, id, copyPoint(p));
    return id;
  });
  const data = feature.extensions.railwayPlatform;
  data.center = surface.center;
  data.result = surface.points.map(copyPoint);
  return true;
}

export function rebuildPlatformLayout(project, seeds, forcePlatform = null, options = {}) {
  const view = stationTrackView(project);
  const changed = rebuildStationTrackView(view.project, seeds, forcePlatform, options);
  if (changed) {
    writeStationTrackView(project, view.groups);
    clearUnusedNodes(project, platformNodeJournals.get(project.nodes));
    if (view.groups.length) rememberPlatformRails(project);
  }
  return changed;
}

function rebuildStationTrackView(project, seeds, forcePlatform, { preferLocal = false, prepared = null } = {}) {
  if (layoutBusy.has(project)) return false;
  const state = project.extensions.platformLayout;
  if (!state) return false;
  layoutBusy.add(project);
  try {
    const edited = forcePlatform && project.features.find((f) => f.id === forcePlatform);
    const request = edited ? requestFor(edited) : prepared && requestFor(project.features.find(f => f.id === prepared.id));
    if (request) request.fixedEdges = null;
    const currentRails = platformRails(project), allowed = prepared?.allowed ? new Set(prepared.allowed) : request && stationConflictTracks(project, currentRails, request);
    // Capture the visible limits before restoring any historical baseline.
    const spanAnchors = new Map(currentRails.map(rail => [rail.id, new Map(
      (rail.feature.spans || []).flatMap(span => [span.from, span.to])
        .filter(id => project.nodes[id]).map(id => [id, copyPoint(project.nodes[id])]),
    )]));
    let component = prepared?.independent
      ? { requests: [request], rails: new Set(prepared.allowed), ids: new Set([request.id]) }
      : componentRequests(project, seeds, request, allowed),
      solved;
    const rails = baseRails(project, currentRails).map((rail) => allowed && !allowed.has(rail.id) ? { ...rail, path: rail.currentPath || rail.path, fixed: true } : rail),
      byId = new Map(rails.map((r) => [r.id, r]));
    // A newly widened corridor can reach an earlier platform's outer track.
    // Expand that dependency component before writing any geometry.
    for (let pass = 0; !prepared && pass <= Object.keys(state.platforms).length; pass++) {
      solved = stationLayoutWithLocalRetry(rails, component.requests, { final: false });
      const next = componentRequests(project, [...component.rails, ...solved.changes.map((c) => c.id)], request, allowed);
      if (next.ids.size === component.ids.size) {
        component = next;
        break;
      }
      component = next;
    }
    solved = prepared ? { ...prepared, bodyRanges: prepared.bodyRanges && new Map(
      [...prepared.bodyRanges].map(([id, range]) => [id === 'preview' ? prepared.id : id, range]),
    ) } : stationLayoutWithLocalRetry(rails, component.requests, { final: true, preferLocal });
    if (solved.blocked) {
      if (edited && request) {
        const first = currentRails.find(rail => rail.id === request.tracks[0]);
        const second = currentRails.find(rail => rail.id === request.tracks[1]);
        const surface = platformSurfaceForRequest(request, first, second, byId.get(request.tracks[0]), availablePlatformSurface);
        if (!surface) return false;
        const data = edited.extensions.railwayPlatform;
        data.start = surface.stationRange.start / first.path.length;
        data.end = surface.stationRange.end / first.path.length;
        return assignSurface(project, edited, surface);
      }
      return false;
    }
    const touched = new Set([...component.rails, ...solved.changes.map((c) => c.id)]);
    const shared = new Set(solved.changes.flatMap((c) => byId.get(c.id)?.feature.nodes || []));
    for (const rail of rails) if (rail.feature.nodes.some((id) => shared.has(id))) touched.add(rail.id);
    for (const id of touched) {
      const rail = byId.get(id);
      if (rail) rememberBase(project, rail);
    }
    const fixedNodes = new Set(
      rails.filter((r) => r.fixed || platformLocked(r.feature)).flatMap((r) => r.feature.nodes),
    );
    // Explicit construction edits solve from their recorded baseline rather
    // than accumulating approximate offsets. Ordinary edits/deletion never
    // enter this function or restore these nodes.
    for (const id of touched) {
      const base = state.bases[id],
        rail = byId.get(id);
      if (!base || !rail || rail.fixed || platformLocked(rail.feature)) continue;
      rail.feature.nodes = base.nodes.map((p) => {
        if (!fixedNodes.has(p.id)) assignPlatformNode(project, p.id, copyPoint(p));
        return p.id;
      });
      for (const key of geometryKeys) {
        if (base.geometry[key]) rail.feature.extensions[key] = structuredClone(base.geometry[key]);
        else delete rail.feature.extensions[key];
      }
    }
    const changes = solved.changes.map((change) => {
      const target = measuredPath(change.points),
        rail = byId.get(change.id);
      return {
        ...change,
        warp: {
          rail,
          start: change.local.from,
          end: change.local.to,
          at(s) {
            const pose = pathPose(rail.path, s),
              q = transverseHit(target, pose, 2200) || pathHit(target, pose);
            return (q.x - pose.x) * -Math.sin(pose.angle) + (q.y - pose.y) * Math.cos(pose.angle);
          },
        },
      };
    });
    for (const id of applyTrackChanges(project, {
      changes,
      spanAnchors,
      options: { rate: Math.max(100, ...component.requests.map((r) => r.options.rate)),
        simplifyTolerance: Math.max(0, ...component.requests.map(r => r.options.simplifyTolerance || 0)) },
    }))
      touched.add(id);
    const current = new Map(platformRails(project).map((r) => [r.id, r]));
    for (const request of component.requests) {
      const feature = project.features.find((f) => f.id === request.id),
        first = current.get(request.tracks[0]),
        second = current.get(request.tracks[1]),
        base = byId.get(request.tracks[0]);
      if (!feature || !first || (request.tracks[1] && !second)) continue;
      const fallback = stationBodyFallback(solved, request.id);
      const effectiveOptions = stationBodyOptions(request.options, fallback);
      let surface = prepared && request.id === prepared.id ? prepared.surface
        : platformSurfaceForRequest(request, first, second, base, platformSurface, effectiveOptions);
      if (!surface || (!prepared && feature.id === forcePlatform && !stationWidthFits(surface, effectiveOptions)))
        surface = platformSurfaceForRequest(request, first, second, base, availablePlatformSurface);
      if (!surface) continue;
      // A sampled lead is a last-resort local fit.  Its rail geometry is
      // valid, but the original island centre can retain the old bank offset
      // after an endpoint edit.  Re-centre the platform on the two current
      // tracks before committing the preview; this avoids leaving a visibly
      // floating island without moving either track farther.
      if (forcePlatform && !prepared && solved.fallback?.sampled && request.tracks.length > 1 && surface.center?.length) {
        const corrections = surface.center.map((point) => {
          const a = pathHit(first.path, point), b = pathHit(second.path, point);
          return a && b ? { x: (a.x + b.x) / 2 - point.x, y: (a.y + b.y) / 2 - point.y } : null;
        }).filter(Boolean);
        if (corrections.length) {
          const delta = corrections.reduce((sum, value) => ({ x: sum.x + value.x, y: sum.y + value.y }), { x: 0, y: 0 });
          delta.x /= corrections.length;
          delta.y /= corrections.length;
          surface.points = surface.points.map((point) => ({ x: point.x + delta.x, y: point.y + delta.y }));
          surface.center = surface.center.map((point) => ({ x: point.x + delta.x, y: point.y + delta.y }));
        }
      }
      const data = feature.extensions.railwayPlatform;
      data.start = surface.stationRange.start / first.path.length;
      data.end = surface.stationRange.end / first.path.length;
      const plane = railwayPlaneAt(
        first.feature,
        pathHit(first.path, surface.center[Math.floor(surface.center.length / 2)]).index,
      );
      feature.level = plane.level;
      feature.structure = plane.structure;
      if (!platformLocked(feature) || feature.id === forcePlatform) {
        if (fallback) data.layoutFallback = fallback;
        else delete data.layoutFallback;
        assignSurface(project, feature, surface);
      }
      state.platforms[request.id] = { tracks: request.tracks, affected: [...touched] };
    }
    for (const id of touched) {
      const rail = current.get(id);
      if (!rail || !state.bases[id]) continue;
      state.bases[id].result = rail.feature.nodes.map((id) => ({ id, ...copyPoint(project.nodes[id]) }));
    }
    // Construction components release baseline records they no longer use.
    const required = new Set(Object.values(state.platforms).flatMap((r) => r.affected));
    for (const id of Object.keys(state.bases)) if (!required.has(id)) delete state.bases[id];
    for (const id of Object.keys(state.chains || {})) if (!required.has(id)) delete state.chains[id];
    rememberPlatformRails(project);
    return true;
  } finally {
    layoutBusy.delete(project);
  }
}

function reversePlatformOrientation(data) {
  data.side *= -1;
  data.options.bodyShift = -(data.options.bodyShift || 0);
  const range = data.layoutFallback?.bodyRange;
  if (range) data.layoutFallback.bodyRange = { start: 1 - range.end, end: 1 - range.start };
  data.center.reverse();
}

function equalPoints(a, b) {
  return a?.length === b?.length && a.every((p, i) => distance(p, b[i]) < 1e-7);
}
const syncCache = new WeakMap();
const railEditRecord = (project, feature) => ({
  feature,
  nodes: feature.nodes.map(id => ({ id, ...copyPoint(project.nodes[id]) })),
  plane: `${feature.level}:${feature.structure}:${JSON.stringify(feature.spans)}`,
});
function rememberPlatformRails(project, features = stationTrackView(project).project.features, reuse = false) {
  const previous = reuse ? syncCache.get(project) : null;
  const records = new Map(features.filter(f => f.geometry === 'line' &&
    (isRail(f.category) || project.extensions.platformLayout?.bases?.[f.id]))
    .map(f => {
      const before = previous?.get(f.id);
      const plane = `${f.level}:${f.structure}:${JSON.stringify(f.spans)}`;
      if (before?.plane === plane && sameNodes(f, project, before.nodes)) {
        before.feature = f;
        return [f.id, before];
      }
      return [f.id, railEditRecord(project, f)];
    }));
  syncCache.set(project, records);
  return records;
}

function adaptPlatformSurface(project, feature, first, second, obstacles) {
  const data = feature.extensions.railwayPlatform;
  const options = stationBodyOptions(data.options, data.layoutFallback);
  const interval = { start: data.start * first.path.length, end: data.end * first.path.length };
  const pick = { first, second, side: data.side };
  const clear = surface => surface && obstacles.every(rail =>
    !platformRailIntrudes(project, feature, rail, surface.points));
  const initial = platformSurface(pick, options, interval);
  if (clear(initial)) return initial;
  // A newly drawn or moved, unbound railway can also occupy a station.
  // Refit against current physical boundaries; never move that railway and
  // never run the construction displacement solver from ordinary editing.
  const candidates = [{ pick, interval, surface: initial }];
  const ends = [pathPose(first.path, interval.start), pathPose(first.path, interval.end)];
  const add = nextPick => {
    const stations = ends.map(q => pathHit(nextPick.first.path, q).station);
    const range = { start: Math.min(...stations), end: Math.max(...stations) };
    const surface = platformSurface(nextPick, options, range);
    if (surface) candidates.push({ pick: nextPick, interval: range, surface });
  };
  for (const rail of obstacles) {
    if (rail.id === first.id || rail.id === second?.id) continue;
    add({ first, second: rail, side: data.side });
    if (second) add({ first: rail, second, side: data.side });
  }
  const full = candidates.filter(candidate => clear(candidate.surface))
    .sort((a, b) => b.surface.length - a.surface.length);
  if (full.length) return full[0].surface;
  // If a crossing cuts the station, regenerate the longest free station
  // interval along its host instead of leaving a crossing through the face.
  const pieces = [];
  for (const candidate of candidates) {
    const raw = platformSurface(candidate.pick, { ...options, simplifyTolerance: 0 }, candidate.interval);
    if (!raw) continue;
    const n = raw.points.length / 2;
    let start = null;
    for (let i = 0; i < n; i++) {
      const free = i < n - 1 && obstacles.every(rail => !platformRailIntrudes(project, feature, rail,
        [raw.points[i], raw.points[i + 1], raw.points[2 * n - 2 - i], raw.points[2 * n - 1 - i]]));
      if (free && start === null) start = i;
      if (!free && start !== null) {
        const surface = platformSurface(candidate.pick, options, { start: raw.stations[start], end: raw.stations[i] });
        if (clear(surface)) pieces.push(surface);
        start = null;
      }
    }
  }
  if (pieces.length) return pieces.sort((a, b) => b.length - a.length)[0];
  // Ordinary rail edits may relocate an existing unlocked platform if its
  // former corridor closes. This never runs when constructing a new platform.
  for (const side of [{ first, side: -data.side }, ...(second ? [{ first: second, side: data.side }] : [])]) {
    const stations = ends.map(q => pathHit(side.first.path, q).station);
    const surface = platformSurface(side, options, { start: Math.min(...stations), end: Math.max(...stations) });
    if (clear(surface)) return surface;
  }
  return null;
}

// Ordinary editing is strictly one-way: railway edits may adapt an unlocked
// station after an actual invasion, but this function NEVER invokes the
// railway layout solver, restores a rail baseline, or writes a railway node.
// Deleting/editing a station polygon is just an ordinary polygon operation.
// Only applyPlatformPlan / commitPlatformEdit in the station drawing tool
// are allowed to solve and displace railway geometry.
export function syncPlatforms(project, _options = {}) {
  upgradeLegacyPlatforms(project);
  const platforms = project.features.filter(f => f.extensions?.railwayPlatform && f.geometry === 'polygon');
  const layout = project.extensions.platformLayout;
  const live = new Set(project.features.map(f => f.id));
  if (layout) {
    for (const id of Object.keys(layout.platforms)) if (!live.has(id)) delete layout.platforms[id];
  }
  if (!platforms.length) {
    // Drop construction bookkeeping without restoring any physical route.
    if (layout) { layout.bases = {}; delete layout.chains; }
    syncCache.delete(project);
    return false;
  }
  const features = stationTrackView(project).project.features;
  const previous = syncCache.get(project);
  const current = rememberPlatformRails(project, features, true);
  const edited = new Map();
  for (const [id, record] of current) {
    const before = previous?.get(id);
    const saved = layout?.bases[id]?.result;
    const modified = before
      ? before.plane !== record.plane || !sameNodes(record.feature, project, before.nodes)
      : previous ? true : saved && !sameNodes(record.feature, project, saved);
    if (!modified) continue;
    record.path = measuredPath(record.nodes);
    edited.set(id, record);
    // A genuine railway edit becomes the construction baseline. A later
    // station drawing operation must never resurrect the pre-edit railway.
    const base = layout?.bases[id];
    if (base) {
      base.nodes = record.nodes.map(p => ({ ...p }));
      base.result = record.nodes.map(p => ({ ...p }));
      base.geometry = Object.fromEntries(geometryKeys.filter(key => record.feature.extensions?.[key])
        .map(key => [key, structuredClone(record.feature.extensions[key])]));
    }
  }
  let changed = false;
  for (const feature of platforms) {
    const data = feature.extensions.railwayPlatform;
    const own = feature.nodes.map(id => project.nodes[id]);
    const manuallyEdited = data.result && !equalPoints(own, data.result);
    if (manuallyEdited) {
      // Keep both the exact user polygon and its existing lock setting.
      data.result = own.map(copyPoint);
      data.center = centerFromEdges(own);
    }
    if (!edited.size) continue;
    const first = current.get(data.tracks[0]);
    const second = current.get(data.tracks[1]);
    if (!first || data.tracks[1] && !second) continue;
    first.path ||= measuredPath(first.nodes);
    if (!first.path.segments.length) continue;
    if (edited.has(first.feature.id) && data.center?.length) {
      const stations = [data.center[0], data.center.at(-1)].map(q => pathHit(first.path, q).station / first.path.length);
      if (stations[0] > stations[1]) reversePlatformOrientation(data);
      data.start = Math.min(...stations); data.end = Math.max(...stations);
      if (layout?.bases[first.feature.id]) data.constraint = { start: data.start, end: data.end };
    }
    if (manuallyEdited || platformLocked(feature) || !edited.size) continue;
    const invaders = [...edited.values()].filter(rail => isRail(rail.feature.category) &&
      platformRailIntrudes(project, feature, { feature: rail.feature, path: rail.path }));
    if (!invaders.length) continue;
    if (second) second.path ||= measuredPath(second.nodes);
    const obstacles = [...current.values()].filter(rail => isRail(rail.feature.category)).map(rail => {
      rail.path ||= measuredPath(rail.nodes);
      return { ...rail, id: rail.feature.id };
    });
    const surface = adaptPlatformSurface(project, feature, { ...first, id: first.feature.id },
      second && { ...second, id: second.feature.id }, obstacles);
    if (!surface || equalPoints(own, surface.points)) continue;
    // A malformed legacy save can share nodes between an area and a railway.
    // Regenerating the station must still never move that railway.
    const shared = new Set(project.features.filter(f => f !== feature).flatMap(f => [f.nodes, ...(f.holes || [])].flat()));
    const old = feature.nodes;
    feature.nodes = surface.points.map((point, i) => {
      const id = old[i] && !shared.has(old[i]) ? old[i] : uid();
      assignPlatformNode(project, id, copyPoint(point));
      return id;
    });
    data.center = surface.center;
    data.result = surface.points.map(copyPoint);
    const limits = [surface.center[0], surface.center.at(-1)].map(q => pathHit(first.path, q).station / first.path.length);
    data.start = Math.min(...limits);
    data.end = Math.max(...limits);
    for (const id of old) if (!feature.nodes.includes(id) && !shared.has(id)) delete project.nodes[id];
    changed = true;
  }
  return changed;
}

function centerFromEdges(points) {
  const half = Math.floor(points.length / 2);
  return points
    .slice(0, half)
    .map((p, i) => ({ x: (p.x + points.at(-1 - i).x) / 2, y: (p.y + points.at(-1 - i).y) / 2 }));
}

export function movePlatformEnd(project, feature, index, q) {
  upgradeLegacyPlatforms(project);
  if (feature.extensions?.railwayPlatform?.version === 2)
    return commitPlatformEdit(project, feature, platformEdit(project, feature, { kind: 'end', index, q }));
  return false;
}

function upgradeLegacyPlatforms(project) {
  const old = project.features.filter((f) => f.extensions?.railwayPlatform?.version === 1);
  if (!old.length || layoutBusy.has(project)) return;
  const rails = platformRails(project),
    byId = new Map(rails.map((r) => [r.id, r])),
    state = layoutState(project);
  const affected = rails.filter((r) => r.feature.extensions?.stationRailProfile).map((r) => r.id);
  for (const id of new Set([...affected, ...old.flatMap((f) => f.extensions.railwayPlatform.tracks)])) {
    const rail = byId.get(id);
    if (rail) rememberBase(project, rail);
  }
  for (const feature of old) {
    const data = feature.extensions.railwayPlatform,
      rail = byId.get(data.tracks[0]);
    if (!rail) continue;
    const base = measuredPath(state.bases[rail.id].nodes);
    const at = (f) => pathHit(base, pathPose(rail.path, f * rail.path.length)).station / base.length;
    data.constraint = { start: at(data.start), end: at(data.end) };
    data.version = 2;
    state.platforms[feature.id] = { tracks: data.tracks, affected: [...new Set([...affected, ...data.tracks])] };
  }
  for (const id of Object.keys(state.bases)) {
    const rail = byId.get(id);
    if (rail) state.bases[id].result = rail.feature.nodes.map((id) => ({ id, ...copyPoint(project.nodes[id]) }));
  }
}

export function platformDragGuide(project, feature, currentRails = null) {
  const data = feature.extensions?.railwayPlatform;
  if (!data) return null;
  const current = currentRails || platformHostRails(project),
    a = current.find((r) => r.id === data.tracks[0]),
    b = current.find((r) => r.id === data.tracks[1]);
  if (!a || !data.center?.length) return null;
  const path = a.path,
    start = data.start * path.length,
    end = data.end * path.length;
  let lower = 0,
    upper = path.length;
  if (b) {
    const first = pathHit(path, b.path.segments[0].a).station,
      last = pathHit(path, b.path.segments.at(-1).b).station;
    lower = Math.min(start, first, last);
    upper = Math.max(end, first, last);
  }
  const edge = (station, anchor, point) => {
    const from = pathPose(path, anchor), p = pathPose(path, station);
    const angle = p.angle - from.angle, dx = point.x - from.x, dy = point.y - from.y;
    return { x: p.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: p.y + dx * Math.sin(angle) + dy * Math.cos(angle) };
  };
  const before = [lower, ...path.segments.map((segment) => segment.station)].filter((s) => s >= lower && s < start),
    after = [...path.segments.map((segment) => segment.station), upper].filter((s) => s > end && s <= upper);
  const stations = [...new Set(before), ...data.center.map((_, i) => start + (end - start) * i / (data.center.length - 1)), ...new Set(after)];
  const axis = measuredPath([
    ...[...new Set(before)].map((s) => edge(s, start, data.center[0])),
    ...data.center,
    ...[...new Set(after)].map((s) => edge(s, end, data.center.at(-1))),
  ]);
  const base = project.extensions.platformLayout?.bases[a.id],
    baseline = base ? basePath(base.nodes) : path;
  const baseStation = (s) => {
    if (path === baseline) return s;
    const p = pathPose(path, s);
    return (transverseHit(baseline, p, 2200) || pathHit(baseline, p)).station;
  };
  const baseLower = baseStation(lower), baseUpper = baseStation(upper);
  const segments = new Map(axis.segments.map((segment) => [segment.index, segment]));
  return (q) => {
    const point = pathHit(axis, q);
    if (!point) return null;
    const segment = segments.get(point.index),
      t = (point.station - segment.station) / segment.length,
      station = stations[point.index] + t * (stations[point.index + 1] - stations[point.index]);
    return { point, station, baseStation: baseStation(station), baseLength: baseline.length, lower, upper, baseLower, baseUpper };
  };
}

export function platformAxisPosition(project, feature, q, currentRails = null) {
  return platformDragGuide(project, feature, currentRails)?.(q) ?? null;
}

function terminalOptions(data, a, b) {
  const first = pathPose(a.path, data.start * a.path.length),
    last = pathPose(a.path, data.end * a.path.length);
  const atEnd = (p) => {
    const hit = b && transverseHit(b.path, p, 2200);
    return hit && Math.min(hit.station, b.path.length - hit.station) < 1.5;
  };
  return {
    ...data.options,
    terminalStart: data.start * a.path.length < 1.5 || !!atEnd(first),
    terminalEnd: (1 - data.end) * a.path.length < 1.5 || !!atEnd(last),
  };
}

function bodyStations(request, baseLength, options) {
  const start = request.start * baseLength,
    range = equalWidthRange((request.end - request.start) * baseLength, options);
  return [start + range.start, start + range.end];
}

function centerHandles(center, start, end, request, base, a, b, fallback = null) {
  if (request.options.shape !== 'belly') return [];
  const options = stationBodyOptions(terminalOptions({ ...request, start: start / a.path.length, end: end / a.path.length }, a, b), fallback);
  const pointAt = (fraction) => {
    const position = Math.max(0, Math.min(center.length - 1, fraction * (center.length - 1))),
      j = Math.floor(position), next = center[j + 1] || center[j], t = position - j;
    return { x: center[j].x + (next.x - center[j].x) * t, y: center[j].y + (next.y - center[j].y) * t };
  };
  if (options.bodyRange) return [pointAt(options.bodyRange.start), pointAt(options.bodyRange.end)];
  return bodyStations(request, base.path.length, options).map((s, i) => {
    if (i === 0 && options.terminalStart) return center[0];
    if (i === 1 && options.terminalEnd) return center.at(-1);
    const pose = pathPose(base.path, s), hit = transverseHit(a.path, pose, 2200) || pathHit(a.path, pose);
    return pointAt((hit.station - start) / (end - start));
  });
}

export function platformBodyHandles(project, feature, currentRails = null) {
  const data = feature.extensions?.railwayPlatform;
  if (data?.options.shape !== 'belly' || !data.constraint) return [];
  const current = currentRails || platformHostRails(project),
    a = current.find((r) => r.id === data.tracks[0]),
    b = current.find((r) => r.id === data.tracks[1]);
  if (!a) return [];
  if (data.fitExisting && b && [a, b].every(rail => rail.fixed || platformLocked(rail.feature))) return [];
  const stored = project.extensions.platformLayout?.bases[a.id],
    base = stored ? { path: basePath(stored.nodes) } : a;
  return centerHandles(data.center, data.start * a.path.length, data.end * a.path.length, requestFor(feature), base, a, b, data.layoutFallback);
}

export function platformEdit(project, feature, { kind, index = 0, q, originStation = null, guide = null }, currentRails = null) {
  return withPlatformSearchCache(() => platformEditUncached(project, feature, { kind, index, q, originStation, guide }, currentRails));
}
function platformEditUncached(project, feature, { kind, index, q, originStation, guide }, currentRails) {
  upgradeLegacyPlatforms(project);
  currentRails ||= platformHostRails(project);
  const data = feature.extensions?.railwayPlatform,
    location = guide ? guide(q) : platformAxisPosition(project, feature, q, currentRails),
    request = requestFor(feature);
  if (!location || !request) return null;
  const hostA = currentRails.find((rail) => rail.id === request.tracks[0]),
    hostB = currentRails.find((rail) => rail.id === request.tracks[1]),
    fixedTracks = hostA && hostB && [hostA, hostB].every(rail => rail.fixed || platformLocked(rail.feature));
  if (kind === 'body' && data.fitExisting && fixedTracks) return null;
  if (request.tracks.length === 1) {
    const rail = currentRails.find((candidate) => candidate.id === request.tracks[0]);
    if (!rail) return null;
    const hit = pathHit(rail.path, q), minimum = 2.01 / rail.path.length;
    if (kind === 'end') {
      const fraction = hit.station / rail.path.length;
      if (index === 0) request.start = Math.max(0, Math.min(fraction, request.end - minimum));
      else request.end = Math.min(1, Math.max(fraction, request.start + minimum));
    } else if (kind === 'move' && originStation != null) {
      const delta = (hit.station - originStation) / rail.path.length,
        length = request.end - request.start;
      request.start = Math.max(0, Math.min(1 - length, request.start + delta));
      request.end = request.start + length;
    } else if (kind === 'body') {
      const baseLength = rail.path.length, range = equalWidthRange((request.end - request.start) * baseLength, request.options),
        from = index === 0 ? range.start : range.end,
        at = location.baseStation - request.start * baseLength;
      let { start, end } = range;
      if (index === 0) start = Math.max(0, Math.min(at, end - Math.min(1, end - start)));
      else end = Math.min(request.end * baseLength - request.start * baseLength, Math.max(at, start + Math.min(1, end - start)));
      if (Math.abs(start - range.start) + Math.abs(end - range.end) < 1e-6) return null;
      request.options.bodyLength = end - start;
      request.options.bodyShift = (start + end - (request.end - request.start) * baseLength) / 2;
    }
    request.options.length = (request.end - request.start) * rail.path.length;
    const surface = platformSurface({ first: rail, second: null, side: request.side }, request.options, {
      start: request.start * rail.path.length,
      end: request.end * rail.path.length,
    });
    const handles = surface ? centerHandles(surface.center, surface.stationRange.start, surface.stationRange.end, request, rail, rail, null) : [];
    return surface ? { request, surface, changes: [], point: location.point, handles } : null;
  }
  const { baseLength } = location,
    minimum = 2.01 / baseLength,
    value = location.baseStation / baseLength,
    lower = location.baseLower / baseLength,
    upper = location.baseUpper / baseLength,
    delta = originStation == null ? null : (location.baseStation - originStation) / baseLength;
  request.options = { ...request.options };
  request.fixedEdges = null;
  if (kind === 'end') {
    if (index === 0) request.start = Math.max(lower, Math.min(delta == null ? value : request.start + delta, request.end - minimum));
    else request.end = Math.min(upper, Math.max(delta == null ? value : request.end + delta, request.start + minimum));
  } else if (kind === 'move') {
    const length = Math.min(upper - lower, request.end - request.start);
    request.start = Math.max(lower, Math.min(upper - length, request.start + (delta ?? 0)));
    request.end = request.start + length;
  } else if (kind === 'body') {
    const first = currentRails.find((r) => r.id === data.tracks[0]),
      second = currentRails.find((r) => r.id === data.tracks[1]),
      options = stationBodyOptions(terminalOptions(data, first, second), data.layoutFallback),
      length = (request.end - request.start) * baseLength,
      range = surfaceBodyRange(length, options),
      from = index === 0 ? range.start : range.end,
      at = delta == null ? location.baseStation - request.start * baseLength : from + delta * baseLength;
    let { start: a, end: b } = range;
    if (index === 0 && !options.terminalStart) a = Math.max(0, Math.min(at, b - Math.min(1, b - a)));
    if (index === 1 && !options.terminalEnd) b = Math.min(length, Math.max(at, a + Math.min(1, b - a)));
    if (Math.abs(a - range.start) + Math.abs(b - range.end) < 1e-6) return null;
    request.options.bodyLength = b - a;
    request.options.bodyShift = (a + b - length) / 2;
  }
  if (kind !== 'body' && (Math.abs(request.start - data.constraint.start) + Math.abs(request.end - data.constraint.end)) * baseLength < 1e-6) return null;
  request.options.length = (request.end - request.start) * baseLength;
  if (fixedTracks) {
    const base = baseRails(project, currentRails).find((rail) => rail.id === hostA.id);
    if (data.fitExisting) {
      const surface = platformSurfaceForRequest(request, hostA, hostB, base, fixedIslandSurface);
      return surface && { request, surface, changes: [], fixedTracks: true, point: location.point, handles: [] };
    }
    let surface = platformSurfaceForRequest(request, hostA, hostB, base);
    if (!surface) return null;
    request.options = terminalOptions({ ...request, start: surface.stationRange.start / hostA.path.length,
      end: surface.stationRange.end / hostA.path.length }, hostA, hostB);
    surface = platformSurfaceForRequest(request, hostA, hostB, base);
    if (!surface) return null;
    const handles = centerHandles(surface.center, surface.stationRange.start, surface.stationRange.end, request, base, hostA, hostB, data.layoutFallback);
    return { request, surface, changes: [], fixedTracks: true, point: location.point, handles };
  }
  if (hostA && hostB) {
    const base = baseRails(project, currentRails).find(rail => rail.id === hostA.id);
    const at = fraction => {
      const pose = pathPose(base.path, fraction * base.path.length);
      return (transverseHit(hostA.path, pose, 2200) || pathHit(hostA.path, pose)).station;
    };
    const interval = { start: at(request.start), end: at(request.end) };
    const local = independentStationPlan(project, {
      pick: { first: hostA, second: hostB, side: request.side }, interval, options: request.options,
    }, request, currentRails, feature.id);
    if (local) {
      const surface = local.prepared.surface;
      const handles = centerHandles(surface.center, surface.stationRange.start, surface.stationRange.end,
        request, base, hostA, hostB, stationBodyFallback(local.prepared, request.id));
      return { request, surface, changes: local.changes, point: location.point, handles, prepared: local.prepared };
    }
  }
  const state = project.extensions.platformLayout,
    allowed = stationConflictTracks(project, currentRails, request),
    component = componentRequests(project, request.tracks, request, allowed);
  const requests = component.requests.map((r) => (r.id === request.id ? request : r)),
    rails = baseRails(project, currentRails).map((rail) =>
      allowed && !allowed.has(rail.id)
        ? { ...rail, path: rail.currentPath || rail.path, fixed: true }
        : rail),
    solved = stationLayoutWithLocalRetry(rails, requests, { preferLocal: true });
  if (solved.blocked && !request.fitExisting) return null;
  const current = new Map(currentRails.map((r) => [r.id, r]));
  for (const c of solved.changes) current.set(c.id, { ...current.get(c.id), path: measuredPath(c.points) });
  const base = rails.find((r) => r.id === request.tracks[0]),
    a = current.get(request.tracks[0]),
    b = current.get(request.tracks[1]);
  const map = (f) => {
    const p = pathPose(base.path, f * base.path.length);
    return (transverseHit(a.path, p, 2200) || pathHit(a.path, p)).station;
  };
  const buildSurface = request.fitExisting ? availablePlatformSurface : platformSurface;
  const fallback = stationBodyFallback(solved, request.id);
  const surface = buildSurface({ first: a, second: b, side: request.side }, stationBodyOptions(request.options, fallback), {
    start: map(request.start),
    end: map(request.end),
  });
  const handles = surface ? centerHandles(surface.center, surface.stationRange.start, surface.stationRange.end, request, base, a, b, fallback) : [];
  const prepared = surface && { key: platformPlanKey(project, currentRails),
    allowed: allowed && [...allowed],
    changes: solved.changes.map(({ id, points, alignment, local }) => ({ id, points, alignment, local })),
    fallback: solved.fallback, bodyRanges: solved.bodyRanges, surface };
  return surface ? { request, surface, changes: solved.changes, point: location.point, handles, prepared } : null;
}

// Construction-line editing only. Ordinary polygon/node tools must not use
// this entry point; they edit the stored polygon and call read-only rail sync.
export function commitPlatformEdit(project, feature, edit) {
  if (!edit) return false;
  const prepared = edit.prepared?.key === platformPlanKey(project, platformHostRails(project)) ? edit.prepared : null;
  const data = feature.extensions.railwayPlatform;
  data.constraint = { start: edit.request.start, end: edit.request.end };
  data.options = { ...edit.request.options };
  if (data.tracks.length === 1 || data.fitExisting || edit.fixedTracks) {
    const rail = platformHostRails(project).find((candidate) => candidate.id === data.tracks[0]);
    if (!rail) return false;
    data.start = edit.surface.stationRange.start / rail.path.length;
    data.end = edit.surface.stationRange.end / rail.path.length;
    assignSurface(project, feature, edit.surface);
    return true;
  }
  return rebuildPlatformLayout(
    project,
    project.extensions.platformLayout.platforms[feature.id]?.affected || data.tracks,
    feature.id,
    { preferLocal: true, prepared: prepared && { ...prepared, id: feature.id } },
  );
}


