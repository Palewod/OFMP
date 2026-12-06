import { polarMode, polarExtent, polarForward, polarInverse } from './polar.js';
export const EARTH = Object.freeze({ radius: 6378137, flattening: 1 / 298.257223563 });
export const MAX_LATITUDE = 85.0511287798066;
export const isPlanet = (project) => project.coordinateSystem?.type === 'planet';
export function planetParameters(input = {}) {
  input ??= {};
  const radius = Number(input.radius ?? EARTH.radius);
  const flattening = Number(input.flattening ?? EARTH.flattening);
  if (!Number.isFinite(radius) || radius < 1 || radius > 1e8) throw Error('赤道半径应在 1 至 100000000 米之间');
  if (!Number.isFinite(flattening) || flattening < 0 || flattening >= 0.5) throw Error('扁率应在 0 至 0.5 之间');
  const crs = input.crs || 'EPSG:3857';
  if (!['EPSG:3857', 'EPSG:3395'].includes(crs)) throw Error('不支持此星球投影');
  const centralMeridian = Number(input.centralMeridian || 0);
  if (!Number.isFinite(centralMeridian) || Math.abs(centralMeridian) > 180)
    throw Error('中央经线应在 -180° 至 180° 之间');
  const editorProjection = ['north', 'south'].includes(input.editorProjection) ? input.editorProjection : 'mercator';
  return { radius, flattening, crs, centralMeridian, editorProjection };
}
export const earthLike = (p) =>
  Math.abs(p.radius - EARTH.radius) < 1e-6 && Math.abs(p.flattening - EARTH.flattening) < 1e-12;
const radians = (v) => (v * Math.PI) / 180;
export function northing(latitude, planet) {
  const phi = radians(Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)));
  const e = planet.crs === 'EPSG:3395' ? Math.sqrt(planet.flattening * (2 - planet.flattening)) : 0;
  const s = Math.sin(phi);
  return planet.radius * Math.log(Math.tan(Math.PI / 4 + phi / 2) * ((1 - e * s) / (1 + e * s)) ** (e / 2));
}
const extents = new WeakMap();
function projectionExtent(planet) {
  let cached = extents.get(planet);
  if (!cached || cached.radius !== planet.radius || cached.flattening !== planet.flattening ||
      cached.crs !== planet.crs || cached.projection !== planet.editorProjection) {
    const extent = polarMode(planet) ? polarExtent(planet)
      : {width:2*Math.PI*planet.radius,height:2*northing(MAX_LATITUDE,planet)};
    cached={radius:planet.radius,flattening:planet.flattening,crs:planet.crs,projection:planet.editorProjection,...extent};
    extents.set(planet,cached);
  }
  return cached;
}
export function planetExtent(planet) {
  const {width,height}=projectionExtent(planet);
  return {width,height};
}
export function projectCoordinate(longitude, latitude, planet) {
  if (polarMode(planet)) return polarForward(longitude, latitude, planet);
  const extent = projectionExtent(planet);
  return {
    x: ((longitude - (planet.centralMeridian || 0) + 180) / 360) * extent.width,
    y: extent.height / 2 - northing(latitude, planet),
  };
}
export function geographicCoordinate(point, planet) {
  if (polarMode(planet)) return polarInverse(point, planet);
  const extent = projectionExtent(planet);
  const y = (extent.height / 2 - point.y) / planet.radius;
  const e = planet.crs === 'EPSG:3395' ? Math.sqrt(planet.flattening * (2 - planet.flattening)) : 0;
  let phi = 2 * Math.atan(Math.exp(y)) - Math.PI / 2;
  if (e) {
    // Invert isometric latitude with the Newton formulation documented by
    // PROJ (mercator, ellipsoidal inverse). Fixed-point iteration converges
    // too slowly for the high flattenings supported by custom planets.
    const tauPrime = Math.sinh(y), oneMinusE2 = 1 - e * e;
    let tau = tauPrime / oneMinusE2;
    if (Number.isFinite(tau)) {
      for (let i = 0; i < 12; i++) {
        const norm = Math.hypot(1, tau);
        const sigma = Math.sinh(e * Math.atanh(e * tau / norm));
        const estimate = tau * Math.hypot(1, sigma) - sigma * norm;
        const change = (tauPrime - estimate) * (1 + oneMinusE2 * tau * tau) /
          (oneMinusE2 * norm * Math.hypot(1, estimate));
        tau += change;
        if (Math.abs(change) <= 1e-13 * Math.max(1, Math.abs(tau))) break;
      }
      phi = Math.atan(tau);
    }
  }
  return {
    longitude: (point.x / extent.width) * 360 - 180 + (planet.centralMeridian || 0),
    latitude: (phi * 180) / Math.PI,
  };
}
export function planetCRS(planet) {
  const scale = planet.radius / EARTH.radius;
  return {
    type: 'planet',
    unit: 'm',
    projection: planet.crs,
    referenceCRS: planet.crs,
    customEllipsoid: !earthLike(planet),
    scale,
    origin: [-Math.PI * planet.radius, northing(MAX_LATITUDE, planet)],
    axis: 'east-south',
  };
}
export const longitudeLabel = (value, precision = 4) => {
  let n = ((((value + 180) % 360) + 360) % 360) - 180;
  if (n === -180 && value > 0) n = 180;
  return `${Math.abs(Number(n.toFixed(precision)))}°${n < 0 ? 'W' : n > 0 ? 'E' : ''}`;
};
export const latitudeLabel = (n, precision = 4) => `${Math.abs(Number(n.toFixed(precision)))}°${n < 0 ? 'S' : n > 0 ? 'N' : ''}`;
