import '../../assets/vendor/proj4/proj4.js';
import { geographicCoordinate, projectCoordinate, planetExtent, MAX_LATITUDE } from './coordinates.js';
import { polarMode } from './polar.js';
import { dragReference, referenceAxes, referenceLocal, referencePoint, REFERENCE_HANDLES } from '../editor/geometry/reference-transform.js';

export const longitudeNear = (longitude, center) =>
  longitude + 360 * Math.round((center - longitude) / 360);

// East/south coordinates on an azimuthal equidistant chart. Proj4js uses
// ellipsoidal geodesics to express distance and bearing from its centre.
export function groundFrame(center, planet) {
  const longitude = longitudeNear(center.longitude, 0);
  const ellipsoid = `+a=${planet.radius} +b=${planet.radius * (1 - planet.flattening)} +nadgrids=@null`;
  const projection = globalThis.proj4(
    `+proj=longlat ${ellipsoid}`,
    `+proj=aeqd +lon_0=${longitude} +lat_0=${center.latitude} +x_0=0 +y_0=0 +units=m ${ellipsoid}`,
  );
  return {
    center,
    forward(geo) {
      const [x, y] = projection.forward([longitudeNear(geo.longitude, longitude), geo.latitude]);
      return { x, y: -y };
    },
    inverse(point) {
      if (!point.x && !point.y) return { ...center };
      const [lon, latitude] = projection.inverse([point.x, -point.y]);
      return { longitude: longitudeNear(lon, center.longitude), latitude };
    },
  };
}

export function localPlanetCoordinates(project) {
  const origin = project.extensions?.planetOrigin;
  if (origin?.editMode !== 'full-geometry') return null;
  const { planet, box } = origin, scale = project.extensions.planetWorkspaceScale || 1;
  return {
    planet,
    toGeo: ({ x, y }) => geographicCoordinate({ x: box.x + x * scale, y: box.y + y * scale }, planet),
    fromGeo(geo, nearX = project.extent.width / 2) {
      const polar = polarMode(planet);
      if (!polar && Math.abs(geo.latitude) > MAX_LATITUDE + 1e-9)
        throw Error('变换超出局部编辑的墨卡托纬度范围');
      const point = projectCoordinate(geo.longitude, geo.latitude, planet);
      if (!polar) {
        const width = planetExtent(planet).width;
        point.x += width * Math.round((box.x + nearX * scale - point.x) / width);
      }
      return { x: (point.x - box.x) / scale, y: (point.y - box.y) / scale };
    },
  };
}

export function groundBounds(points, id = '') {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    right = Math.max(right, p.x); bottom = Math.max(bottom, p.y);
  }
  return { id, x, y, width: Math.max(.001, right - x), height: Math.max(.001, bottom - y) };
}

export function rasterTransformFrame(points, id) {
  const n = Math.round(Math.sqrt(points.length));
  const [a, b, c, d] = [points[0], points[n - 1], points[n * (n - 1)], points.at(-1)];
  if (!a || !b || !c || !d) return null;
  const dx = ((b.x - a.x) + (d.x - c.x)) / 2, dy = ((b.y - a.y) + (d.y - c.y)) / 2;
  const ex = ((c.x - a.x) + (d.x - b.x)) / 2, ey = ((c.y - a.y) + (d.y - b.y)) / 2;
  const width = Math.hypot(dx, dy), signedHeight = (dx * ey - dy * ex) / width;
  if (width < .001 || !Number.isFinite(signedHeight) || Math.abs(signedHeight) < .001)
    return groundBounds([a, b, c, d], id);
  const height = Math.abs(signedHeight);
  const center = points[Math.floor(points.length / 2)];
  const shear = (dx * ex + dy * ey) / (width * signedHeight);
  return {
    id, x: center.x - width / 2, y: center.y - height / 2, width, height,
    rotation: Math.atan2(dy, dx) * 180 / Math.PI,
    shearX: Math.atan(shear) * 180 / Math.PI, flipY: signedHeight < 0,
  };
}

export function projectReferenceMesh(mesh, project, wrapWidth, centerX) {
  const points = mesh.map(([longitude, latitude]) => project({ longitude: longitude / 1e8, latitude: latitude / 1e8 }));
  const middle = points[Math.floor(points.length / 2)];
  if (wrapWidth) {
    const offset = wrapWidth * Math.round((centerX - middle.x) / wrapWidth);
    for (const point of points) point.x += offset;
  }
  return points;
}

const meshBoundaries = new Map();
function meshBoundary(n) {
  if (meshBoundaries.has(n)) return meshBoundaries.get(n);
  const edge = [];
  for (let i = 0; i < n; i++) edge.push(i);
  for (let i = 1; i < n; i++) edge.push(i * n + n - 1);
  for (let i = n - 2; i >= 0; i--) edge.push((n - 1) * n + i);
  for (let i = n - 2; i > 0; i--) edge.push(i * n);
  meshBoundaries.set(n, edge);
  return edge;
}

export function rasterScreenFrame(points, id) {
  const box = rasterTransformFrame(points, id);
  if (!box) return null;
  const n = Math.round(Math.sqrt(points.length));
  const index = factor => (factor + 1) * (n - 1) / 2;
  const at = (x, y) => {
    const ix = index(x), iy = index(y), a = Math.floor(ix), b = Math.floor(iy);
    const top = points[b * n + a], bottom = points[Math.ceil(iy) * n + a];
    const right = points[b * n + Math.ceil(ix)], diagonal = points[Math.ceil(iy) * n + Math.ceil(ix)];
    const u = ix - a, v = iy - b;
    const mix = key => (top[key] * (1 - u) + right[key] * u) * (1 - v) +
      (bottom[key] * (1 - u) + diagonal[key] * u) * v;
    return { x: mix('x'), y: mix('y') };
  };
  const center = at(0, 0);
  const handle = (name, x, y, gap) => {
    const edge = at(x, y), angle = Math.atan2(edge.y - center.y, edge.x - center.x);
    return { name, angle, x: edge.x + Math.cos(angle) * gap, y: edge.y + Math.sin(angle) * gap };
  };
  return {
    box,
    outline: meshBoundary(n).map(index => points[index]),
    handles: [...REFERENCE_HANDLES.map(([name, x, y]) => handle(name, x, y, 9)),
      handle('rotate', 0, -1, 32)],
  };
}

export function geographicMeshContains(mesh, geo) {
  if (mesh.length < 4) return false;
  const edge = meshBoundary(Math.round(Math.sqrt(mesh.length)));
  const longitude = longitudeNear(geo.longitude, mesh[Math.floor(mesh.length / 2)][0] / 1e8);
  let inside = false;
  for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
    const [ax, ay] = mesh[edge[i]], [bx, by] = mesh[edge[j]];
    const y = geo.latitude * 1e8;
    if ((ay > y) !== (by > y) && longitude * 1e8 < ax + (bx - ax) * (y - ay) / (by - ay))
      inside = !inside;
  }
  return inside;
}

export function groundTransform(frame, planet, { destination, scaleX = 1, scaleY = 1, ...angles }) {
  const axes = referenceAxes(angles);
  const next = destination ? groundFrame(destination, planet) : frame;
  return (geo) => {
    const p = frame.forward(geo), x = p.x * scaleX, y = p.y * scaleY;
    return next.inverse({ x: axes.a * x + axes.c * y, y: axes.b * x + axes.d * y });
  };
}

export function groundDrag(frame, planet, before, handle, start, point, shift) {
  if (handle === 'move') {
    // Centre the source/destination charts on the grabbed point so it stays
    // beneath the pointer even during a long drag across latitudes.
    return groundTransform(groundFrame(start, planet), planet, { destination: point });
  }
  const after = { ...before };
  dragReference(after, before, handle, frame.forward(start), frame.forward(point),
    { keepAspect: !shift, snapRotation: shift });
  return (geo) => {
    const q = referenceLocal(before, frame.forward(geo));
    return frame.inverse(referencePoint(after, q.x * after.width / before.width,
      q.y * after.height / before.height));
  };
}

export function projectedGroundTransform(coordinates, transform, nearX) {
  return (point) => {
    const geo = transform(coordinates.toGeo(point));
    if (![geo.longitude, geo.latitude].every(Number.isFinite)) throw Error('无法执行变换');
    return coordinates.fromGeo(geo, nearX ?? point.x);
  };
}

export function referenceGrid(reference, subdivisions = 16) {
  if (reference.projectionMesh) return reference.projectionMesh.points;
  const points = [];
  for (let y = 0; y <= subdivisions; y++)
    for (let x = 0; x <= subdivisions; x++)
      points.push(referencePoint(reference, (x / subdivisions - .5) * reference.width,
        (y / subdivisions - .5) * reference.height));
  return points;
}

export function setLocalReferenceMesh(reference, points, subdivisions) {
  const box = groundBounds(points);
  const { x, y, width, height } = box;
  Object.assign(reference, { x, y, width, height, rotation: 0, shearX: 0, shearY: 0,
    flipX: false, flipY: false, groundTransformed: true,
    projectionMesh: { points, subdivisions, x, y, width, height } });
}

export function localReferenceTransform(reference, coordinates) {
  const points = referenceGrid(reference);
  const center = points[Math.floor(points.length / 2)];
  const frame = groundFrame(coordinates.toGeo(center), coordinates.planet);
  const box = rasterTransformFrame(points.map(p => frame.forward(coordinates.toGeo(p))), reference.id);
  const subdivisions = Math.round(Math.sqrt(points.length)) - 1;
  return {
    frame, box,
    apply(transform, nearX = center.x) {
      const project = projectedGroundTransform(coordinates, transform, nearX);
      setLocalReferenceMesh(reference, points.map(project), subdivisions);
      return project;
    },
  };
}
