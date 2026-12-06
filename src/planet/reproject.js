import { geographicCoordinate, projectCoordinate, planetExtent, planetCRS } from './coordinates.js';
import { projectReference } from './reference-projection.js';

// Preserve true polar coordinates while their Mercator preview is clamped.
// Edited points are recognized by changed projected coordinates.
export function nodeGeographic(point, planet) {
  const stored = point.geographic;
  // Projected coordinates pass through JSON, SVG and projection meshes. Tiny
  // floating-point noise is not an edit and must not discard an unclamped
  // geographic anchor (notably a true pole represented at Mercator's edge).
  const unchanged = stored && Number.isFinite(stored.x) && Number.isFinite(stored.y) &&
    Math.abs(stored.x - point.x) <= 1e-6 && Math.abs(stored.y - point.y) <= 1e-6;
  return unchanged
    ? { longitude: stored.longitude, latitude: stored.latitude }
    : geographicCoordinate(point, planet);
}
export function reprojectProject(project, next) {
  const previous = project.extensions.planet;
  // Analytic engineering supports retain their source coordinate frame.
  // Views materialize them separately; projection switching cannot rewrite
  // circles/transition curves or accumulate rounding in saved source data.
  if(previous&&project.extensions.engineeringGuides&&!project.extensions.engineeringProjection)
    project.extensions.engineeringProjection=structuredClone(previous);
  const sameProjection = previous && next &&
    previous.editorProjection === next.editorProjection &&
    (previous.centralMeridian || 0) === (next.centralMeridian || 0) &&
    previous.radius === next.radius && previous.flattening === next.flattening &&
    previous.crs === next.crs;
  for (const point of Object.values(project.nodes)) {
    const geo = nodeGeographic(point, previous);
    geo.latitude = Math.max(-90, Math.min(90, geo.latitude));
    if (next.editorProjection === 'mercator')
      geo.longitude =
        (next.centralMeridian || 0) + ((((geo.longitude - (next.centralMeridian || 0) + 180) % 360) + 360) % 360) - 180;
    Object.assign(point, projectCoordinate(geo.longitude, geo.latitude, next));
    point.geographic = { ...geo, x: point.x, y: point.y };
  }
  // A planetWindow reference already contains a projected mesh in the
  // current projection. Re-projecting it through its bounding rectangle when
  // the projection has not changed loses the original geographic transform and
  // produces large diagonal image wedges on the globe. Keep that mesh intact
  // for an equivalent projection; only rebuild it when the target projection
  // really changes.
  if (!sameProjection)
    for (const ref of project.references) projectReference(ref, previous, next);
  project.extensions.planet = { ...previous, ...next };
  project.extent = planetExtent(next);
  project.coordinateSystem = planetCRS(next);
}

export function projectedView(project, next, features = project.features) {
  const ids = new Set(features.flatMap((f) => [...f.nodes, ...(f.holes || []).flat()]));
  const polar = ['north', 'south'].includes(next.editorProjection);
  const polarNodes = {};
  const copy = {
    ...project,
    // Polar projections are curved geographic views.  Reprojecting only the
    // original vertices makes a long polygon edge a straight chord across a
    // pole, which is what produced the large triangular shards in both the
    // flat polar view and the globe cap.  Add display-only samples along each
    // geographic edge; the source atlas remains untouched and keeps its
    // original node topology.
    features: polar ? features.map((feature) => ({
      ...feature,
      nodes: densifyPolarPath(project, feature.nodes, next, feature.id, feature.geometry === 'polygon' && !feature.openPath, polarNodes),
      ...(feature.holes ? { holes: feature.holes.map((ring, index) =>
        densifyPolarPath(project, ring, next, `${feature.id}:hole:${index}`, true, polarNodes)) } : {}),
    })) : features,
    nodes: Object.fromEntries([...ids].map((id) => [id, { ...project.nodes[id] }])),
    references: project.references.map((r) => ({ ...r })),
    extensions: { ...project.extensions, planet: { ...project.extensions.planet } },
  };
  if (polar) {
    Object.assign(copy.nodes, polarNodes);
  }
  reprojectProject(copy, next);
  return copy;
}

function densifyPolarPath(project, ids, projection, key, closed, outputNodes) {
  if (!Array.isArray(ids) || ids.length < 2) return [...(ids || [])];
  const output = [];
  const count = ids.length;
  const segments = closed ? count : count - 1;
  const sourceGeo = (id) => nodeGeographic(project.nodes[id], project.extensions.planet);
  const pointId = (segment, step) => `${key}:polar:${segment}:${step}`;
  for (let segment = 0; segment < segments; segment++) {
    const aId = ids[segment], bId = ids[(segment + 1) % count],
      a = sourceGeo(aId), b = sourceGeo(bId);
    if (!a || !b) {
      if (!output.length) output.push(aId);
      if (segment < segments) output.push(bId);
      continue;
    }
    let deltaLon = ((b.longitude - a.longitude + 540) % 360) - 180;
    if (Math.abs(deltaLon) < 1e-9 && Math.abs(b.longitude - a.longitude) > 1e-9)
      deltaLon = b.longitude > a.longitude ? 180 : -180;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(deltaLon), Math.abs(b.latitude - a.latitude)) / 3));
    for (let step = 0; step < steps; step++) {
      const t = step / steps, id = pointId(segment, step), geo = {
        longitude: a.longitude + deltaLon * t,
        latitude: a.latitude + (b.latitude - a.latitude) * t,
      };
      if (!outputNodes[id]) {
        const point = projectCoordinate(geo.longitude, geo.latitude, project.extensions.planet);
        outputNodes[id] = { ...point, geographic: { ...geo, ...point } };
      }
      // Preserve the original endpoint IDs when possible.  Interior samples
      // get independent IDs because projectedView is a display-only copy.
      output.push(step === 0 ? aId : id);
    }
  }
  if (!closed) output.push(ids.at(-1));
  else {
    // The closing endpoint is the first source node; the renderer closes the
    // ring itself, so do not duplicate it in the sampled node list.
    const first = output[0];
    if (output.at(-1) === first) output.pop();
  }
  return output;
}
