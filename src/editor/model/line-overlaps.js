import { nearestCrossing, crossingLocations } from './crossing-location.js';
import { gradeKey, structureRank, compareGrade } from '../geometry/paint-order.js';
import { isRoad } from './catalog.js';
import { gradeAt } from '../geometry/structure-grade.js';
import { FeatureSpatialIndex } from '../geometry/spatial-index.js';
import { nodeWindow } from '../geometry/node-window.js';

const legacyKey = (key) => typeof key === 'string' && /^\d+:\d+$/.test(key);

// A local relation has to follow one physical crossing. New records use a
// pair of segment node IDs; old projects used an order number. Keep that
// fallback solely for old values, never for two distinct modern keys.
export function sameCrossing(a, b) {
  if (!a || !b) return false;
  if (a.key && b.key && a.key === b.key) return true;
  return (legacyKey(a.key) || legacyKey(b.key) || !a.key || !b.key) && a.order === b.order;
}

export function lineRelation(project, a, b, crossing = null) {
  return (project.extensions.lineOverlaps || []).find(
    (r) =>
      ((!r.crossing && !crossing) || (crossing && r.crossing && sameCrossing(r.crossing, crossing))) &&
      ((r.above === a && r.below === b) || (r.above === b && r.below === a)),
  );
}

// Versions before the local-overlap editor could save one relation for whole
// objects. It is unsafe to render that as one global painter-order edge: two
// paths may meet several times. Expand it only for display, once per real
// intersection, so opening an old project cannot make a decision at A change
// the result at B. The source record is left intact until the user next edits
// it, preserving backward-compatible saves.
export function localizeLegacyOverlaps(project, relationships = project.extensions.lineOverlaps || []) {
  const byId = new Map(project.features.map((feature) => [feature.id, feature]));
  return relationships.flatMap((relation) => {
    if (relation.crossing) return [relation];
    const above = byId.get(relation.above);
    const below = byId.get(relation.below);
    if (!above || !below || above.geometry !== 'line' || below.geometry !== 'line') return [relation];
    const crossings = crossingLocations(project, above, below);
    return crossings.length
      ? crossings.map((crossing) => ({
          ...relation,
          crossing: { x: crossing.x, y: crossing.y, order: crossing.order, key: crossing.key },
        }))
      : [relation];
  });
}
export function effectiveLineRelation(project, a, b, crossing = null) {
  if (crossing) {
    const gradeA = gradeAt(project, a, crossing),
      gradeB = gradeAt(project, b, crossing);
    // Structure bands are physical and absolute at the actual intersection.
    // A saved local decision from an older build cannot put ground over a
    // bridge or a tunnel over ground, including when the structure exists
    // only on a span of an otherwise-ground path.
    if (structureRank(gradeA.structure) !== structureRank(gradeB.structure)) {
      const order = compareGrade(gradeA, gradeB);
      return { above: order > 0 ? a.id : b.id, below: order > 0 ? b.id : a.id, automatic: true };
    }
  }
  // A crossing-aware lookup must never fall back to a whole-object record.
  // That old fallback made pressing Q at one of two intersections silently
  // change both intersections when an old project still contained a legacy
  // pair record. Legacy values are expanded by `localizeLegacyOverlaps` when
  // the runtime scene is built; the editor itself only reads the selected
  // crossing here.
  const stored = lineRelation(project, a.id, b.id, crossing);
  if (stored) return stored;
  const sameStructure = structureRank(a.structure) && structureRank(a.structure) === structureRank(b.structure);
  const order = sameStructure ? project.features.indexOf(a) - project.features.indexOf(b) : compareGrade(a, b);
  return order ? { above: order > 0 ? a.id : b.id, below: order > 0 ? b.id : a.id } : null;
}
export function setLineOverlap(project, above, below, flat = false, crossing = null) {
  const upper = project.features.find((feature) => feature.id === above),
    lower = project.features.find((feature) => feature.id === below);
  // A road pair never receives one global order: structure and level own that
  // rule.  The mapper may still override one concrete intersection.  Keeping
  // the crossing key here is what prevents a decision at A changing B.
  if (upper && lower && isRoad(upper.category) && isRoad(lower.category) && !crossing) return;
  if (
    crossing &&
    upper &&
    lower &&
    structureRank(gradeAt(project, upper, crossing).structure) !==
      structureRank(gradeAt(project, lower, crossing).structure)
  )
    return;
  const valid = new Set(project.features.filter((f) => f.geometry === 'line').map((f) => f.id));
  if (above === below || !valid.has(above) || !valid.has(below)) return;
  // Old projects can contain whole-object decisions. Local editing must retire
  // that decision while preserving it at every other existing intersection.
  if (crossing) {
    const previous = lineRelation(project, above, below);
    if (previous) {
      const a = project.features.find((f) => f.id === above);
      const b = project.features.find((f) => f.id === below);
      const inherited = crossingLocations(project, a, b)
        .filter((q) => !sameCrossing(q, crossing) && !lineRelation(project, above, below, q))
        .map((q) => ({ ...previous, crossing: { x: q.x, y: q.y, order: q.order, ...(q.key ? { key: q.key } : {}) } }));
      project.extensions.lineOverlaps = project.extensions.lineOverlaps.filter((r) => r !== previous);
      project.extensions.lineOverlaps.push(...inherited);
    }
  }
  project.extensions.lineOverlaps = (project.extensions.lineOverlaps || []).filter(
    (r) =>
      valid.has(r.above) &&
      valid.has(r.below) &&
      !(
        [above, below].includes(r.above) &&
        [above, below].includes(r.below) &&
        (crossing ? sameCrossing(r.crossing, crossing) : !r.crossing)
      ),
  );
  project.extensions.lineOverlaps.push({
    above,
    below,
    ...(flat ? { flat: true } : {}),
    ...(crossing
      ? {
          crossing: {
            x: crossing.x,
            y: crossing.y,
            order: crossing.order,
            ...(crossing.key ? { key: crossing.key } : {}),
          },
        }
      : {}),
  });
}

export function cycleLineOverlap(project, selected, pointer = null) {
  const lines = selected.map((id) => project.features.find((f) => f.id === id)).filter((f) => f?.geometry === 'line');
  if (lines.length !== 2) return;
  const [a, b] = lines;
  const crossing = pointer ? nearestCrossing(project, a, b, pointer) : null;
  if (isRoad(a.category) && isRoad(b.category) && !crossing) return;
  const effective = effectiveLineRelation(project, a, b, crossing),
    stored = lineRelation(project, a.id, b.id, crossing);
  if (effective?.automatic) return;
  // The first key press must visibly reverse the current result. Previously
  // it often saved a flat record that looked identical to the automatic
  // insertion order, which made Q appear broken until a second press.
  if (!stored) setLineOverlap(project, effective?.below || a.id, effective?.above || b.id, false, crossing);
  else if (!stored.flat) setLineOverlap(project, stored.below, stored.above, true, crossing);
  else setLineOverlap(project, stored.above, stored.below, false, crossing);
}
export function overlapMenu(project, selected, edit, pointer = null) {
  const lines = selected.map((id) => project.features.find((f) => f.id === id)).filter((f) => f?.geometry === 'line');
  if (lines.length !== 2) return [];
  const [a, b] = lines;
  const crossing = pointer ? nearestCrossing(project, a, b, pointer) : null;
  if (isRoad(a.category) && isRoad(b.category) && !crossing) return [];
  const r = effectiveLineRelation(project, a, b, crossing);
  if (r?.automatic) return [];
  return [
    {
      label: '遮挡关系',
      children: [
        { label: '交叉', action: () => edit(() => setLineOverlap(project, a.id, b.id, true, crossing)) },
        ...(r && !r.flat
          ? [
              {
                label: '反转遮挡关系',
                action: () => edit(() => setLineOverlap(project, r.below, r.above, false, crossing)),
              },
            ]
          : [
              { label: '位于上方', action: () => edit(() => setLineOverlap(project, a.id, b.id, false, crossing)) },
              { label: '位于下方', action: () => edit(() => setLineOverlap(project, b.id, a.id, false, crossing)) },
            ]),
      ],
    },
  ];
}

// Flat relations form shared casing batches, independent of the stored level.
const pointSegmentDistance = (point, a, b) => {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
};
const segmentDistance = (a, b, c, d) => {
  const cross = (u, v, w) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  const abC = cross(a, b, c),
    abD = cross(a, b, d),
    cdA = cross(c, d, a),
    cdB = cross(c, d, b);
  if (abC * abD <= 0 && cdA * cdB <= 0) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
};

export function overlapBatches(project, features, paintedWidth = null) {
  // Every ground road shares one edge plane. Bridges/tunnels share a plane
  // only when both structure and level match. Within a plane all casings are
  // painted first and all fills second: where two fills overlap, only the
  // middle edge disappears, while both original paths and directions remain.
  const parent = new Map();
  const find = (id) => {
    let root = parent.get(id) || id;
    while ((parent.get(root) || root) !== root) root = parent.get(root);
    for (let at = id; parent.has(at) && parent.get(at) !== root;) {
      const next = parent.get(at);
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  const join = (a, b) => {
    const first = find(a),
      second = find(b);
    if (first !== second) parent.set(first, second);
  };
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  // A concrete crossing with an above/below decision must remain two paint
  // units. If both short crossing fragments are first joined into the common
  // bridge/ground casing plane, the later local ordering edge becomes a
  // self-edge and the user's decision has no visible effect.
  const locallyOrdered = new Set(
    (project.extensions.lineOverlaps || [])
      .filter((relation) => relation.local && !relation.flat)
      .flatMap((relation) => [relation.above, relation.below]),
  );
  const eligible = features.filter((feature) => isRoad(feature.category) && !locallyOrdered.has(feature.id));
  const plane = (feature) => (structureRank(feature.structure) ? gradeKey(feature) : 'ground');
  if (!paintedWidth) {
    // Model-only callers do not have a display scale. Preserve the semantic
    // answer (one edge plane per compatible structure band) for them.
    const planes = new Map();
    for (const feature of eligible)
      if (planes.has(plane(feature))) join(feature.id, planes.get(plane(feature)));
      else planes.set(plane(feature), feature.id);
  } else if (eligible.length) {
    // Rendering needs only connected paint silhouettes in one batch. The old
    // implementation joined every ground road on the map into one huge unit,
    // which made local crossings leak and made junction work approach an
    // all-roads calculation. Query nearby segments and union only roads whose
    // visible strokes actually touch at this zoom interval.
    const widths = new Map(eligible.map((feature) => [feature.id, Math.max(0, paintedWidth(feature) || 0)])),
      maxHalf = Math.max(0, ...widths.values()) / 2,
      index = new FeatureSpatialIndex(project, eligible);
    for (const feature of eligible) {
      const ownHalf = widths.get(feature.id) / 2;
      for (const segment of nodeWindow(project, feature).segments()) {
        const pad = ownHalf + maxHalf,
          box = {
            x: Math.min(segment.a.x, segment.b.x) - pad,
            y: Math.min(segment.a.y, segment.b.y) - pad,
            x2: Math.max(segment.a.x, segment.b.x) + pad,
            y2: Math.max(segment.a.y, segment.b.y) + pad,
          };
        for (const other of index.query(index.segments, box, (candidate) => candidate !== feature)) {
          if (plane(feature) !== plane(other.f)) continue;
          const threshold = ownHalf + widths.get(other.f.id) / 2;
          if (segmentDistance(segment.a, segment.b, other.a, other.b) <= threshold + 1e-7) join(feature.id, other.f.id);
        }
      }
    }
  }
  // `localCrossingScene` turns one chosen crossing into short fragments and
  // marks its relation local.  A flat relation may merge only those two
  // fragments' edge planes, even when their normal bridge levels differ.
  for (const relation of project.extensions.lineOverlaps || [])
    if (relation.flat && relation.local && byId.has(relation.above) && byId.has(relation.below))
      join(relation.above, relation.below);
  return (feature) =>
    isRoad(feature.category) ? 'road-plane:' + find(feature.id) : gradeKey(feature) + ':' + feature.id;
}

export function overlapMasks(
  project,
  features,
  { width, path, escape, bounds, silhouette, idPrefix = 'overlap-', filterRelation = () => true },
) {
  const byId = new Map(features.map((f) => [f.id, f]));
  const groups = new Map();
  for (const r of project.extensions.lineOverlaps || []) {
    if (r.flat) continue;
    const a = byId.get(r.above),
      b = byId.get(r.below);
    if (!a || !b || a.geometry !== 'line' || b.geometry !== 'line') continue;
    if (isRoad(a.category) && isRoad(b.category) && !r.local) continue;
    // Structure bands are absolute: bridge > ground > tunnel.  A stale or
    // user-created relation may order fills inside one band, never punch a
    // ground road through a bridge or a tunnel through ground.
    if (structureRank(a.structure) !== structureRank(b.structure)) continue;
    if (!filterRelation(r, a, b)) continue;
    if (!groups.has(b.id)) groups.set(b.id, []);
    groups.get(b.id).push(a);
  }
  const ids = new Map(),
    definitions = [];
  for (const [below, above] of groups) {
    const id = idPrefix + ids.size;
    ids.set(below, id);
    definitions.push(
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}" style="mask-type:luminance"><rect x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}" fill="white"/>${above.map((f) => (silhouette ? silhouette(f) : `<path d="${path(f)}" fill="none" stroke="black" stroke-width="${width(f)}" stroke-linecap="round" stroke-linejoin="round"/>`)).join('')}</mask>`,
    );
  }
  return {
    definitions: `<defs>${definitions.join('')}</defs>`,
    wrap: (f, markup) => (ids.has(f.id) ? `<g mask="url(#${escape(ids.get(f.id))})">${markup}</g>` : markup),
    involved: new Set([...groups.keys(), ...[...groups.values()].flat().map((f) => f.id)]),
  };
}

// Build masks for road *edges*, not complete roads.  Painter order correctly
// decides which fill is visible, while these masks remove only the casing that
// lies underneath another road fill.  This is deliberately per feature: a
// connected-component batch is transitive (A touches B, B touches C) and
// cannot preserve A's edge in the A/B/C overlap even when A is above both.
export function roadEdgeMasks(project, features, { width, silhouette, escape, bounds, idPrefix = 'road-edge-' }) {
  const roads = features.filter((feature) => feature.geometry === 'line' && isRoad(feature.category));
  const blockers = new Map();
  if (roads.length < 2) return { definitions: '', wrap: (_feature, markup) => markup, blockers };

  const byPair = new Map();
  const below = new Map();
  for (const relation of project.extensions.lineOverlaps || []) {
    if (!relation.local) continue;
    byPair.set([relation.above, relation.below].sort().join('\u0000'), relation);
    if (!relation.flat) {
      if (!below.has(relation.above)) below.set(relation.above, new Set());
      below.get(relation.above).add(relation.below);
    }
  }
  const reaches = (above, target) => {
    const open = [...(below.get(above) || [])],
      seen = new Set();
    while (open.length) {
      const id = open.pop();
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      open.push(...(below.get(id) || []));
    }
    return false;
  };
  const add = (below, above) => {
    if (below.id === above.id) return;
    if (!blockers.has(below.id)) blockers.set(below.id, new Map());
    blockers.get(below.id).set(above.id, above);
  };
  const widths = new Map(roads.map((feature) => [feature.id, Math.max(0, width(feature) || 0)]));
  const maxHalf = Math.max(0, ...widths.values()) / 2;
  const index = new FeatureSpatialIndex(project, roads);
  const visited = new Set();
  for (const feature of roads) {
    const ownHalf = widths.get(feature.id) / 2;
    for (const segment of nodeWindow(project, feature).segments()) {
      const pad = ownHalf + maxHalf;
      const box = {
        x: Math.min(segment.a.x, segment.b.x) - pad,
        y: Math.min(segment.a.y, segment.b.y) - pad,
        x2: Math.max(segment.a.x, segment.b.x) + pad,
        y2: Math.max(segment.a.y, segment.b.y) + pad,
      };
      for (const other of index.query(index.segments, box, (candidate) => candidate !== feature)) {
        const pair = [feature.id, other.f.id].sort().join('\u0000');
        const segmentPair =
          pair +
          '\u0000' +
          (feature.id < other.f.id ? `${segment.index}:${other.index}` : `${other.index}:${segment.index}`);
        if (visited.has(segmentPair)) continue;
        visited.add(segmentPair);
        const distance = segmentDistance(segment.a, segment.b, other.a, other.b);
        if (distance > ownHalf + widths.get(other.f.id) / 2 + 1e-7) continue;

        const relation = byPair.get(pair);
        if (relation) {
          if (relation.flat) {
            add(feature, other.f);
            add(other.f, feature);
          } else {
            const above = relation.above === feature.id ? feature : other.f;
            const below = above === feature ? other.f : feature;
            add(below, above);
          }
          continue;
        }

        // Local orders can form A > B > C at one shared footprint. Resolve
        // that transitive order for this pair without ever merging A/B/C into
        // one paint batch. This is the case that used to erase A's edge.
        if (reaches(feature.id, other.f.id)) {
          add(other.f, feature);
          continue;
        }
        if (reaches(other.f.id, feature.id)) {
          add(feature, other.f);
          continue;
        }

        const grade = compareGrade(feature, other.f);
        if (grade > 0) add(other.f, feature);
        else if (grade < 0) add(feature, other.f);
        else if (distance <= 1e-7 || feature.category === other.f.category) {
          // Same-plane crossings share their boundary. Nearby parallel roads
          // merge only when their type is also the same; a differently styled
          // adjacent road keeps the boundary between the two colours.
          add(feature, other.f);
          add(other.f, feature);
        }
      }
    }
  }

  const ids = new Map();
  const definitions = [];
  for (const [below, above] of blockers) {
    const id = idPrefix + ids.size;
    ids.set(below, id);
    definitions.push(
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}" style="mask-type:luminance"><rect x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}" fill="white"/>${[...above.values()].map((feature) => silhouette(feature)).join('')}</mask>`,
    );
  }
  return {
    definitions: definitions.length ? `<defs>${definitions.join('')}</defs>` : '',
    wrap: (feature, markup) =>
      ids.has(feature.id) ? `<g mask="url(#${escape(ids.get(feature.id))})">${markup}</g>` : markup,
    blockers,
  };
}
