import { geographicCoordinate, projectCoordinate } from './coordinates.js';
import { referencePoint } from '../editor/geometry/reference-transform.js';

export function projectReference(ref, previous, next) {
  const source = ref.projectionSource || {
    planet: { ...previous },
    x: ref.x,
    y: ref.y,
    width: ref.width,
    height: ref.height,
    rotation: ref.rotation || 0,
    shearX: ref.shearX || 0,
    shearY: ref.shearY || 0,
    flipX: !!ref.flipX,
    flipY: !!ref.flipY,
    crop: ref.crop,
  };
  const subdivisions = 16,
    points = [];
  for (let y = 0; y <= subdivisions; y++)
    for (let x = 0; x <= subdivisions; x++) {
      const dx = (x / subdivisions - 0.5) * source.width,
        dy = (y / subdivisions - 0.5) * source.height;
      const geo = geographicCoordinate(
        referencePoint(source, dx, dy),
        source.planet,
      );
      points.push(projectCoordinate(geo.longitude, geo.latitude, next));
    }
  const x = Math.min(...points.map((q) => q.x)),
    y = Math.min(...points.map((q) => q.y));
  const width = Math.max(...points.map((q) => q.x)) - x,
    height = Math.max(...points.map((q) => q.y)) - y;
  ref.projectionSource = source;
  ref.projectionMesh = { points, subdivisions, x, y, width, height };
  Object.assign(ref, { x, y, width, height, rotation: 0, shearX: 0, shearY: 0, flipX: false, flipY: false });
  delete ref.crop;
}

export function projectedReferenceMarkup(ref, url, escape) {
  const mesh = ref.projectionMesh,
    n = mesh.subdivisions,
    id = 'projected-ref-' + String(ref.id).replace(/[^\w-]/g, '');
  // Atlas-backed references intentionally omit the transient projectionSource
  // fields. Their source image is already in the reference record, so use the
  // persisted crop (or the full image) when rebuilding a local window.
  const crop = ref.projectionSource?.crop || ref.crop || { x: 0, y: 0, w: 1, h: 1 };
  const parts = [
    `<defs><image id="${id}" href="${escape(url)}" x="${-crop.x / crop.w}" y="${-crop.y / crop.h}" width="${1 / crop.w}" height="${1 / crop.h}" preserveAspectRatio="none"/></defs>`,
  ];
  let index = 0;
  const triangle = (uv, points) => {
    const [a, b, c] = uv,
      [p, q, r] = points,
      det = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    // Near a pole several geographic mesh samples can collapse to the same
    // projected point.  Emitting a matrix with an infinite determinant lets
    // Chromium rasterize a huge stray triangle (the “shards” seen on the
    // globe).  A collapsed cell carries no visible area and is safe to omit.
    if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return;
    const m1 = ((q.x - p.x) * (c.y - a.y) - (r.x - p.x) * (b.y - a.y)) / det;
    // m2 is the output y component for the input u axis.  The previous
    // implementation accidentally used q/r.x here, which sheared every
    // raster triangle vertically into thin strips on the planet overview.
    const m2 = ((q.y - p.y) * (c.y - a.y) - (r.y - p.y) * (b.y - a.y)) / det;
    const m3 = ((r.x - p.x) * (b.x - a.x) - (q.x - p.x) * (c.x - a.x)) / det;
    const m4 = ((r.y - p.y) * (b.x - a.x) - (q.y - p.y) * (c.x - a.x)) / det;
    const key = id + '-clip-' + index++;
    const tx = p.x - m1 * a.x - m3 * a.y,
      ty = p.y - m2 * a.x - m4 * a.y;
    if (![m1, m2, m3, m4, tx, ty].every(Number.isFinite)) return;
    parts.push(
      `<g transform="matrix(${m1} ${m2} ${m3} ${m4} ${tx} ${ty})"><defs><clipPath id="${key}"><path d="M${a.x} ${a.y}L${b.x} ${b.y}L${c.x} ${c.y}Z"/></clipPath></defs><use href="#${id}" clip-path="url(#${key})"/></g>`,
    );
  };
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const a = { x: x / n, y: y / n },
        b = { x: (x + 1) / n, y: y / n },
        c = { x: x / n, y: (y + 1) / n },
        d = { x: (x + 1) / n, y: (y + 1) / n };
      const i = y * (n + 1) + x;
      triangle([a, b, c], [mesh.points[i], mesh.points[i + 1], mesh.points[i + n + 1]]);
      triangle([b, d, c], [mesh.points[i + 1], mesh.points[i + n + 2], mesh.points[i + n + 1]]);
    }
  // Mesh triangle matrices already map normalized image coordinates directly
  // into projected world coordinates. Applying the ordinary reference matrix
  // here a second time shifts and scales the raster away from the graticule,
  // especially in polar projections.
  return `<g opacity="${ref.opacity ?? 1}">${parts.join('')}</g>`;
}
