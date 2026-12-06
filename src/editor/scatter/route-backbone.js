const arterials = new Set(["trunk", "primary", "secondary"]);
export const BUS_ROAD_CLASSES = new Set([...arterials, "tertiary"]);

const roadPoints = (f) => f.rings?.[0] || f.points || [];
const roadLength = (f) =>
  roadPoints(f)
    .slice(1)
    .reduce(
      (n, b, i) =>
        n + Math.hypot(b.x - roadPoints(f)[i].x, b.y - roadPoints(f)[i].y),
      0,
    );
// Length-weighted ranks make the preference independent of metres/feet-like
// rescaling and of splitting one road into several editing objects.
export function relativeRoadWidthRanks(features) {
  const roads = features.filter(
      (f) => f.role === "road" && f.widthM > 0 && Number.isFinite(f.widthM),
    ),
    rows = roads
      .map((f) => ({ id: f.id, width: f.widthM, weight: roadLength(f) || 1 }))
      .sort((a, b) => a.width - b.width),
    total = rows.reduce((n, r) => n + r.weight, 0),
    out = new Map();
  let before = 0;
  for (let i = 0; i < rows.length;) {
    let end = i + 1,
      weight = rows[i].weight;
    while (end < rows.length && rows[end].width === rows[i].width)
      weight += rows[end++].weight;
    const rank = (before + weight / 2) / total;
    for (let j = i; j < end; j++) out.set(rows[j].id, rank);
    before += weight;
    i = end;
  }
  return out;
}

function corridorPreferences(features, junctions, roles, networkRoot) {
  const roads = new Map(
      features.filter((f) => roles.has(f.id)).map((f) => [f.id, f]),
    ),
    parents = new Map([...roads.keys()].map((id) => [id, id]));
  const root = (id) => {
    while (parents.get(id) !== id) {
      parents.set(id, parents.get(parents.get(id)));
      id = parents.get(id);
    }
    return id;
  };
  const axis = (f) => {
      const ps = roadPoints(f);
      if (ps.length < 2) return null;
      const a = ps[0],
        b = ps.at(-1),
        length = Math.hypot(b.x - a.x, b.y - a.y);
      return length
        ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
        : null;
    },
    axes = new Map([...roads].map(([id, f]) => [id, axis(f)]));
  for (const junction of junctions) {
    const ids = junction.roads.filter((id) => roads.has(id));
    for (const id of ids) {
      const a = axes.get(id);
      if (!a) continue;
      let best = null;
      for (const other of ids) {
        if (other === id) continue;
        const b = axes.get(other);
        if (!b) continue;
        const alignment = Math.abs(a.x * b.x + a.y * b.y),
          same =
            roads.get(id).name && roads.get(id).name === roads.get(other).name;
        if (alignment < (same ? 0.5 : Math.cos(Math.PI / 6))) continue;
        if (
          !best ||
          alignment > best.alignment ||
          (alignment === best.alignment && other < best.id)
        )
          best = { id: other, alignment };
      }
      if (best) parents.set(root(id), root(best.id));
    }
  }
  const lengths = new Map(),
    contacts = new Map();
  for (const [id, f] of roads) {
    const r = root(id);
    lengths.set(r, (lengths.get(r) || 0) + (roadLength(f) || 1));
  }
  for (const j of junctions)
    for (const r of new Set(j.roads.filter((id) => roads.has(id)).map(root))) {
      if (!contacts.has(r)) contacts.set(r, new Set());
      contacts.get(r).add(j.id);
    }
  const populations = new Map(),
    seen = new Set();
  for (const id of roads.keys()) {
    const corridor = root(id);
    if (seen.has(corridor)) continue;
    seen.add(corridor);
    const network = networkRoot(id);
    if (!populations.has(network)) populations.set(network, []);
    populations.get(network).push(lengths.get(corridor));
  }
  const medians = new Map(
    [...populations].map(([id, values]) => {
      values.sort((a, b) => a - b);
      return [id, values[Math.floor(values.length / 2)] || 1];
    }),
  );
  return new Map(
    [...roads.keys()].map((id) => {
      if (roadPoints(roads.get(id)).length < 2) return [id, 1];
      const r = root(id),
        length = lengths.get(r),
        continuity = Math.max(
          0.5,
          Math.min(1.5, Math.sqrt(length / medians.get(networkRoot(id)))),
        ),
        connections = Math.min(
          1.25,
          1 + Math.log2(1 + (contacts.get(r)?.size || 0)) * 0.1,
        );
      return [id, continuity * connections];
    }),
  );
}

// Use a road/junction bipartite graph. A tertiary corridor meeting the same
// arterial at two separate junctions is still a through route, whereas a
// chain of cul-de-sac branches is peeled back to its single entrance.
export function classifyRouteBackbone(features, junctions) {
  const roads = new Map(
      features
        .filter((f) => BUS_ROAD_CLASSES.has(f.category))
        .map((f) => [f.id, f]),
    ),
    contacts = new Map([...roads.keys()].map((id) => [id, new Set()])),
    groups = new Map();
  for (const junction of junctions) {
    const ids = new Set(junction.roads.filter((id) => roads.has(id)));
    if (ids.size < 2) continue;
    groups.set(junction.id, ids);
    for (const id of ids) contacts.get(id).add(junction.id);
  }
  const removed = new Set(),
    queue = [];
  const protectedRoad = (id) =>
    arterials.has(roads.get(id).category) || roads.get(id).boundaryOpen;
  for (const id of roads.keys())
    if (!protectedRoad(id) && contacts.get(id).size < 2) queue.push(id);
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at];
    if (removed.has(id)) continue;
    removed.add(id);
    for (const groupId of contacts.get(id)) {
      const group = groups.get(groupId);
      group.delete(id);
      if (group.size !== 1) continue;
      const [other] = group;
      contacts.get(other).delete(groupId);
      if (!protectedRoad(other) && contacts.get(other).size < 2)
        queue.push(other);
    }
  }
  return new Map(
    [...roads].map(([id, feature]) => [
      id,
      arterials.has(feature.category)
        ? "arterial"
        : removed.has(id)
          ? "branch"
          : "through",
    ]),
  );
}

export function snapshotRouteBackbone(snapshot, junctions) {
  return classifyRouteBackbone(
    snapshot.features.filter(
      (f) =>
        f.role === "road" &&
        f.geometry === "line" &&
        !["private", "no"].includes(f.access) &&
        f.motorroad !== "yes",
    ),
    junctions.map((j) => ({
      id: j.id,
      roads: [
        ...new Set(
          j.members.flatMap((member) =>
            member.arms.map((arm) => arm.feature.id),
          ),
        ),
      ],
    })),
  );
}

// A design preference, distinct from the empirical per-metre stop intensity.
// Rank roads within each connected network so an unrelated distant arterial
// cannot suppress a small town's own main street. A lower rank receives the
// reciprocal square of its distance from the best available rank.
export function routePreferenceWeights(features, junctions, roles) {
  const rank = { arterial: 0, through: 1, branch: 2 },
    parents = new Map([...roles.keys()].map((id) => [id, id]));
  const root = (id) => {
    while (parents.get(id) !== id) {
      parents.set(id, parents.get(parents.get(id)));
      id = parents.get(id);
    }
    return id;
  };
  for (const junction of junctions) {
    const ids = junction.roads.filter((id) => parents.has(id));
    for (let i = 1; i < ids.length; i++)
      parents.set(root(ids[i]), root(ids[0]));
  }
  const best = new Map();
  for (const [id, role] of roles) {
    const group = root(id);
    best.set(group, Math.min(best.get(group) ?? Infinity, rank[role]));
  }
  const widths = relativeRoadWidthRanks(features),
    corridors = corridorPreferences(features, junctions, roles, root);
  return new Map(
    [...roles].map(([id, role]) => [
      id,
      ((0.5 + (widths.get(id) ?? 0.5)) * (corridors.get(id) || 1)) /
        (1 + rank[role] - best.get(root(id))) ** 2,
    ]),
  );
}

export function snapshotRoutePreferences(snapshot, junctions, roles) {
  return routePreferenceWeights(
    snapshot.features,
    junctions.map((j) => ({
      id: j.id,
      roads: [
        ...new Set(
          j.members.flatMap((member) =>
            member.arms.map((arm) => arm.feature.id),
          ),
        ),
      ],
    })),
    roles,
  );
}
