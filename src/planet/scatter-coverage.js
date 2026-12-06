import { clip, points, polygon } from '../editor/fill/geometry.js';
import { geographicCoordinate, planetExtent, projectCoordinate } from './coordinates.js';
import { polarMode } from './polar.js';

const fields = ['radius', 'flattening', 'crs', 'centralMeridian', 'editorProjection'];
const projectionOf = planet => Object.fromEntries(fields.map(key => [key, planet[key]]));
const sameProjection = (a, b) => fields.every(key => a[key] === b[key]);
const shift = (parts, x, y, scale = 1) => parts.map(poly =>
  poly.map(ring => ring.map(q => ({ x: x + q.x * scale, y: y + q.y * scale }))));
const geometry = parts => parts.map(polygon);
const rectangle = box => [
  { x: box.x, y: box.y }, { x: box.x + box.w, y: box.y },
  { x: box.x + box.w, y: box.y + box.h }, { x: box.x, y: box.y + box.h },
];
const footprint = box => [[box.polarPolygon?.length >= 3 ? box.polarPolygon : rectangle(box)]];

function clipToWindow(parts, box, mask) {
  const selected = [], crossing = [];
  for (const poly of parts) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const { x, y } of poly[0] || []) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (left >= box.x + box.w || right <= box.x || top >= box.y + box.h || bottom <= box.y) continue;
    if (!box.polarPolygon && left >= box.x && right <= box.x + box.w && top >= box.y && bottom <= box.y + box.h)
      selected.push(poly);
    else crossing.push(poly);
  }
  return crossing.length ? [...selected, ...points(clip.intersection(geometry(crossing), mask))] : selected;
}

function projectParts(parts, from, to) {
  if (sameProjection(from, to)) return parts;
  const world = polarMode(to) ? 0 : planetExtent(to).width;
  const project = (q, near) => {
    const { longitude, latitude } = geographicCoordinate(q, from);
    const next = projectCoordinate(longitude, latitude, to);
    if (world && near) next.x += Math.round((near.x - next.x) / world) * world;
    return next;
  };
  return parts.map(poly => {
    let outer;
    return poly.map(ring => {
      if (!ring.length) return [];
      let a = ring[0], pa = project(a, outer);
      outer ??= pa;
      const result = [pa];
      const segment = (a, b, pa, pb, depth) => {
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
        const pm = project(m, mid);
        if (depth < 12 && Math.hypot(pm.x - mid.x, pm.y - mid.y) > 0.02) {
          segment(a, m, pa, pm, depth + 1);
          segment(m, b, pm, pb, depth + 1);
        } else result.push(pb);
      };
      const closed = [...ring.slice(1), ring[0]];
      for (const b of closed) {
        const pb = project(b, pa);
        segment(a, b, pa, pb, 0);
        a = b;
        pa = pb;
      }
      return result;
    });
  });
}

function wrappedParts(parts, projection, box) {
  if (polarMode(projection)) return parts;
  const world = planetExtent(projection).width;
  return parts.flatMap(poly => {
    let left = Infinity, right = -Infinity;
    for (const q of poly[0]) {
      left = Math.min(left, q.x);
      right = Math.max(right, q.x);
    }
    const first = Math.ceil((box.x - right) / world);
    const last = Math.floor((box.x + box.w - left) / world);
    const copies = [];
    for (let i = first; i <= last; i++) copies.push(i ? shift([poly], i * world, 0)[0] : poly);
    return copies;
  });
}

function frames(project) {
  return project.extensions.planetScatterCoverage ?? (project.extensions.planetPlacements || []).flatMap(frame => {
    const areas = frame.workspaceState?.facilityScatter?.areas || [];
    if (!areas.length) return [];
    return [{
      projection: { ...projectionOf(project.extensions.planet), editorProjection: frame.projection, centralMeridian: frame.meridian },
      areas: areas.map(({ id, category, parts }) => ({ id, category, parts: shift(parts, frame.x, frame.y, frame.scale || 1) })),
    }];
  });
}

export function importScatterCoverage(target, source, projection, box, categories) {
  const areas = source.extensions.facilityScatter?.areas || [];
  if (!areas.length) return;
  const record = {
    projection: projectionOf(projection),
    areas: areas.map(({ id, category, parts }) => ({
      id, category: categories.get(category) || category, parts: shift(parts, box.x, box.y, box.scale),
    })),
  };
  (target.extensions.planetScatterCoverage ??= frames(target)).push(record);
}

export function windowScatterCoverage(project, projection, box, localScale = 0) {
  const stored = frames(project);
  if (!stored.length) return undefined;
  const mask = geometry(footprint(box));
  const areas = stored.flatMap(frame => frame.areas.flatMap(record => {
    const projected = wrappedParts(projectParts(record.parts, frame.projection, projection), projection, box);
    const clipped = clipToWindow(projected, box, mask);
    const parts = localScale ? shift(clipped, -box.x * localScale, -box.y * localScale, localScale) : clipped;
    return parts.length ? [{ id: record.id, category: record.category, parts, version: 1 }] : [];
  }));
  return areas.length ? { version: 1, areas } : undefined;
}

export function localScatterCoverage(coverage, box, scale = 1) {
  if (!coverage?.areas.length) return undefined;
  const mask = geometry(footprint(box));
  const areas = coverage.areas.flatMap(record => {
    const parts = clipToWindow(record.parts, box, mask);
    return parts.length ? [{ ...record, parts: shift(parts, -box.x * scale, -box.y * scale, scale) }] : [];
  });
  return areas.length ? { version: 1, areas } : undefined;
}

export function writeScatterCoverage(project, edited, projection, box, scale) {
  // Copy legacy placement records before its workspace settings are replaced.
  if (!project.extensions.planetScatterCoverage) {
    const legacy = frames(project);
    if (legacy.length) project.extensions.planetScatterCoverage = legacy;
  }
  const old = windowScatterCoverage(project, projection, box, 1 / scale)?.areas || [];
  const next = edited.extensions.facilityScatter?.areas || [];
  const categories = new Set([...old, ...next].map(record => record.category));
  for (const category of [...categories]) {
    const key = records => JSON.stringify(records.filter(record => record.category === category)
      .map(({ id, parts }) => ({ id, parts })));
    if (key(old) === key(next)) categories.delete(category);
  }
  if (!categories.size) return;
  const retained = frames(project).flatMap(frame => {
    const window = projectParts(footprint(box), projection, frame.projection);
    const areas = frame.areas.flatMap(record => {
      if (!categories.has(record.category)) return [record];
      let left = Infinity, right = -Infinity;
      for (const poly of record.parts) for (const ring of poly) for (const { x } of ring) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      if (!Number.isFinite(left)) return [];
      const mask = wrappedParts(window, frame.projection, { x: left, w: right - left });
      const parts = points(clip.difference(geometry(record.parts), geometry(mask)));
      return parts.length ? [{ ...record, parts }] : [];
    });
    return areas.length ? [{ ...frame, areas }] : [];
  });
  const mask = geometry(footprint(box));
  const areas = next.filter(record => categories.has(record.category)).flatMap(record => {
    const parts = clipToWindow(shift(record.parts, box.x, box.y, scale), box, mask);
    return parts.length ? [{ id: record.id, category: record.category, parts }] : [];
  });
  if (areas.length) retained.push({ projection: projectionOf(projection), areas });
  project.extensions.planetScatterCoverage = retained;
}
