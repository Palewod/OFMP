import { measure, nearestOnPoints } from '../../editor/geometry/line-math.js';
import { sourceRange } from './source-range.js';
import { smartMemberPart } from './smart-member.js';
import { crossSection } from '../geometry/cross-section.js';
import { offsetPath } from '../geometry/offset-path.js';
import { alignGeneratedEnds } from '../geometry/end-target.js';

// Pointer drags are quantised in screen pixels.  Returning to the same
// screen position can therefore leave a few micrometres of world-space
// rounding error (and may also allocate a detached node id).  Treat only
// this exact whole-path snap-back as inherited geometry; real local edits
// continue to use the stricter geometry comparison below.
const ROUND_TRIP_EPSILON = 1e-5;

// Retain an immutable baseline so an edited component can override only the
// affected source interval. The original object remains available for editing.
export function captureBandBaseline(scene, child) {
  if (child.geometry !== 'line') return undefined;
  const path = measure(child.nodes.map((id) => scene.nodes[id]));
  return path.points.map((q, i) => ({ x: q.x, y: q.y, fraction: path.stations[i] / (path.length || 1),
    ...(scene.nodes[child.nodes[i]]?.generatedBy ? { generatedBy: scene.nodes[child.nodes[i]].generatedBy } : {}) }));
}

// Topology may insert an automatic crossing/boundary after the member's
// baseline was captured. Preserve its original position before an edit
// removes generatedBy, so moving it back is still a geometric no-op. It is
// a member-only station, never a new source-vertex correspondence.
export function captureGeneratedMemberNodes(project, feature, ids) {
  const base = smartMemberPart(feature)?.baseline;
  if (!base?.length) return;
  const generated = ids.filter(id => project.nodes[id]?.generatedBy);
  if (!generated.length) return;
  const known = new Set(base.map(entry => entry.nodeId));
  for (const id of generated) {
    const point = project.nodes[id];
    if (!point?.generatedBy || known.has(id)) continue;
    const projected = nearestOnPoints(base, point);
    if (!projected) continue;
    const a = base[projected.index], b = base[projected.index + 1];
    const fraction = a.fraction + (b.fraction - a.fraction) * projected.t;
    // Inside an existing manual interval the inherited point still lies on
    // the old baseline. Capturing its edited position would silently shorten
    // that interval and let a subsequent source edit erase part of it.
    const entry = { ...point, x: projected.x, y: projected.y, nodeId: id, fraction };
    const index = base.findIndex(value => value.fraction > fraction);
    base.splice(index < 0 ? base.length : index, 0, entry);
    known.add(id);
  }
}

// A node id is a reference to a shared coordinate, not by itself a semantic
// correspondence between a source vertex and a member vertex.  The same
// coordinate can occur more than once on a ring or be shared by unrelated
// paths.  Give each occurrence on a smart source an explicit durable link so
// member edits never pair records merely because their raw ids happen to
// match.
function sourceOccurrence(parent, sourceIndex) {
  const id = parent?.nodes?.[sourceIndex];
  if (!id || sourceIndex < 0) return 0;
  let occurrence = 0;
  for (let i = 0; i < sourceIndex; i++) if (parent.nodes[i] === id) occurrence++;
  return occurrence;
}

export function sourceLinkId(project, parent, sourceIndex, sourceNodeId = null, localOccurrence = 0,
  occurrence = sourceOccurrence(parent, sourceIndex)) {
  if (!parent?.extensions?.smartRoad || sourceIndex < 0) return null;
  const id = sourceNodeId || parent.nodes?.[sourceIndex];
  if (!id) return null;
  parent.extensions.smartRoad.nodeLinks ??= {};
  const key = `${id}:${occurrence}:${localOccurrence}`;
  parent.extensions.smartRoad.nodeLinks[key] ??= crypto.randomUUID();
  return parent.extensions.smartRoad.nodeLinks[key];
}

// Identify inherited physical vertices by an explicit source occurrence link,
// not by a normalized station or raw node id. Stations change when geometry
// is edited, and one shared id can occur at several source positions.
// Crossing/structure nodes between those vertices deliberately stay unbound.
export function bindSourceNodeIds(project, parent, part, baseline) {
  if (!parent?.nodes?.length || !Array.isArray(baseline) || !part?.band) return;
  const band = crossSection(project, parent, parent.style?.widthM || project.styles?.[parent.category]?.widthM || 14)
    .find((candidate) => candidate.id === part.band);
  if (!band) return;
  const source = parent.nodes.map((id) => project.nodes[id]);
  if (source.some((point) => !point)) return;
  const offset = alignGeneratedEnds(parent, offsetPath(source, band.offset, { withSourceIndex: true }),0,1,source,project);
  const bins = new Map();
  const key = (x, y) => `${Math.round(x * 10000)}:${Math.round(y * 10000)}`;
  for (const point of offset) {
    const bucket = key(point.x, point.y);
    if (!bins.has(bucket)) bins.set(bucket, []);
    bins.get(bucket).push(point);
  }
  const localOccurrences = new Map();
  for (const entry of baseline) {
    let nearest = null;
    const x = Math.round(entry.x * 10000), y = Math.round(entry.y * 10000);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const point of bins.get(`${x + dx}:${y + dy}`) || [])
        if (!nearest || Math.hypot(entry.x - point.x, entry.y - point.y) < nearest.distance)
          nearest = { point, distance: Math.hypot(entry.x - point.x, entry.y - point.y) };
    if (nearest?.distance <= 0.0002) {
      const sourceIndex = nearest.point.sourceIndex;
      entry.sourceNodeId = parent.nodes[sourceIndex];
      const localOccurrence = localOccurrences.get(sourceIndex) || 0;
      localOccurrences.set(sourceIndex, localOccurrence + 1);
      entry.sourceLinkId = sourceLinkId(project, parent, sourceIndex, entry.sourceNodeId, localOccurrence);
    }
  }
}

export function manualInterval(project, feature) {
  const saved = smartMemberPart(feature);
  const baseline = saved?.baseline;
  if (!baseline?.length || feature.geometry !== 'line') return null;
  const points = feature.nodes.map((id) => project.nodes[id]);
  if (points.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  // Preserve prefix/suffix identity through inserted/deleted nodes, without
  // pairwise searches over the entire path.
  const same = (a, b) => a && b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-7;
  let first = 0;
  while (first < Math.min(points.length, baseline.length) && same(points[first], baseline[first])) first++;
  if (first === points.length && first === baseline.length) return null;
  let last = baseline.length - 1,
    end = points.length - 1;
  while (last >= first && end >= first && same(baseline[last], points[end])) {
    last--;
    end--;
  }
  const low = Math.max(0, first - 1),
    high = Math.min(baseline.length - 1, last + 1);
  const localFrom = baseline[low].fraction,
    localTo = baseline[high].fraction;
  return {
    ...sourceRange(saved, localFrom, localTo),
    first: low,
    last: Math.min(points.length - 1, end + 1),
  };
}

export function manualIntervals(project, feature) {
  const saved = smartMemberPart(feature),
    base = saved?.baseline;
  if (!base?.length || !base.every((q) => typeof q.nodeId === 'string')) {
    const range = manualInterval(project, feature);
    return range ? [range] : [];
  }
  const points = feature.nodes.map((id) => project.nodes[id]);
  if (points.some((point) => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return [];
  // A drag may detach a shared node and then snap it back to exactly the
  // inherited coordinate under a new physical id. The geometry is unchanged,
  // so this must not leave a permanent manual interval. Rebind only in this
  // exact whole-path match; any coordinate difference remains a real edit.
  if (points.length === base.length && points.every((point, index) =>
    Math.hypot(point.x - base[index].x, point.y - base[index].y) <= ROUND_TRIP_EPSILON)) {
    base.forEach((entry, index) => { entry.nodeId = feature.nodes[index]; });
    return [];
  }
  const positions = new Map(feature.nodes.map((id, i) => [id, i]));
  const baselineIndices = new Map(base.map((q, i) => [q.nodeId, i]));
  const dirty = new Uint8Array(Math.max(0, base.length - 1));
  const mark = (i) => {
    if (i >= 0 && i < dirty.length) dirty[i] = 1;
  };
  base.forEach((q, i) => {
    const current = positions.has(q.nodeId) && project.nodes[q.nodeId];
    if (current?.generatedBy || (!current && q.generatedBy)) return;
    if (!current || Math.hypot(current.x - q.x, current.y - q.y) > 1e-7) {
      mark(i - 1);
      mark(i);
    }
  });
  let previous = -1,
    inserted = false;
  for (const id of feature.nodes) {
    const index = baselineIndices.get(id);
    if (index === undefined) {
      if (project.nodes[id]?.generatedBy) continue;
      inserted = true;
      continue;
    }
    if (index < previous) {
      return [{ from: saved.sourceFrom || 0, to: saved.sourceTo ?? 1, first: 0, last: feature.nodes.length - 1 }];
    }
    if (inserted) {
      if (previous < 0) mark(0);
      for (let i = Math.max(0, previous); i < index; i++) mark(i);
    }
    previous = index;
    inserted = false;
  }
  if (inserted) mark(base.length - 2);
  const ranges = [];
  for (let i = 0; i < dirty.length;) {
    if (!dirty[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < dirty.length && dirty[i]) i++;
    let low = start,
      high = i;
    while (low > 0 && !positions.has(base[low].nodeId)) low--;
    while (high < base.length - 1 && !positions.has(base[high].nodeId)) high++;
    const first = low === 0 ? 0 : (positions.get(base[low].nodeId) ?? 0);
    const last =
      high === base.length - 1
        ? feature.nodes.length - 1
        : (positions.get(base[high].nodeId) ?? feature.nodes.length - 1);
    if (last <= first) continue;
    ranges.push({
      ...sourceRange(saved, base[low].fraction, base[high].fraction),
      first,
      last,
    });
  }
  return ranges;
}

export function resolveManualSections(project) {
  const edits = new Map();
  for (const f of project.features) {
    if (!smartMemberPart(f) || f.geometry !== 'line') continue;
    const ranges = manualIntervals(project, f).filter((r) => r.to - r.from > 1e-8);
    if (ranges.length) edits.set(f.id, ranges);
  }
  if (!edits.size) return project;
  return {
    ...project,
    features: project.features.flatMap((f) => {
      const ranges = edits.get(f.id);
      if (ranges) {
        const indices = new Map(f.nodes.map((id, i) => [id, i]));
        return ranges.map((range, index) => {
          const nodes = f.nodes.slice(range.first, range.last + 1);
          return {
            ...f,
            id: index ? f.id + ':manual:' + index : f.id,
            nodes,
            spans: (f.spans || []).flatMap((s) => {
              const a = indices.get(s.from),
                b = indices.get(s.to);
              if (a === undefined || b === undefined) return [];
              const from = Math.max(range.first, Math.min(a, b)),
                to = Math.min(range.last, Math.max(a, b));
              return to > from ? [{ ...s, from: f.nodes[from], to: f.nodes[to] }] : [];
            }),
            extensions: {
              ...f.extensions,
              smartPart: {
                ...f.extensions.smartPart,
                sourceObject: f.id,
                sourceFrom: range.from,
                sourceTo: range.to,
              },
            },
          };
        });
      }
      if (!f.extensions?.bandOverrides?.some((r) => edits.has(r.featureId))) return [f];
      return [
        {
          ...f,
          extensions: {
            ...f.extensions,
            bandOverrides: f.extensions.bandOverrides.flatMap((r) => {
              const ranges = edits.get(r.featureId);
              return ranges ? ranges.map((range) => ({ ...r, from: range.from, to: range.to })) : [r];
            }),
          },
        },
      ];
    }),
  };
}
