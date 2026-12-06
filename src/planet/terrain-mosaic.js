import { rasterProjection } from './geotiff.js';
import { longitudeNear } from './ground-transform.js';
import { terrainLevels, terrainSampleCoordinate, traceTerrainContours } from './terrain.js';

const EPSILON = 1e-6; // In raster pixels
const SIDE = 128;

function rasterGrid(geo) {
  const projection = rasterProjection(geo);
  const origin = terrainSampleCoordinate(geo, { x: .5, y: .5 });
  const { transform: m, resolution: [rx, ry] } = geo;
  const [a, b, c, d] = m ? [m[0], m[1], m[4], m[5]] : [rx, 0, 0, ry];
  const det = a * d - b * c;
  if (!Number.isFinite(det) || det === 0) throw Error('底图地理范围无效');
  const toSource = (x, y) => [origin[0] + a * x + b * y, origin[1] + c * x + d * y];
  const fromSource = ([east, north]) => {
    const x = east - origin[0], y = north - origin[1];
    return [(d * x - b * y) / det, (a * y - c * x) / det];
  };
  const middleX = (geo.size[0] - 1) / 2, middleY = (geo.size[1] - 1) / 2;
  const [referenceLongitude] = toSource(middleX, middleY);
  const toGeo = (x, y) => projection.forward(toSource(x, y));
  const fromGeo = lonlat => {
    const source = projection.inverse(lonlat);
    if (!geo.keys?.ProjectedCSTypeGeoKey && geo.keys?.GTModelTypeGeoKey !== 1)
      source[0] = longitudeNear(source[0], referenceLongitude);
    return fromSource(source);
  };
  const center = toGeo(middleX, middleY);
  return { geo, center, toGeo, fromGeo };
}

function perimeter([width, height], transform) {
  const left = -.5, right = width - .5;
  const top = -.5, bottom = height - .5;
  const samples = [];
  for (let i = 0; i <= 16; i++) {
    const x = left + (right - left) * i / 16, y = top + (bottom - top) * i / 16;
    samples.push(transform(x, top), transform(x, bottom), transform(left, y), transform(right, y));
  }
  if (!samples.every(point => point.every(Number.isFinite))) throw Error('底图地理范围无效');
  return [
    Math.min(...samples.map(p => p[0])), Math.min(...samples.map(p => p[1])),
    Math.max(...samples.map(p => p[0])), Math.max(...samples.map(p => p[1])),
  ];
}

export function terrainBounds(geo) {
  const grid = rasterGrid(geo);
  return perimeter(geo.size, (x, y) => {
    const [lon, lat] = grid.toGeo(x, y);
    return [longitudeNear(lon, grid.center[0]), lat];
  });
}

export function connectedTerrain(tiles, incoming) {
  const found = new Set([incoming]), queue = [incoming];
  for (const a of queue) for (const b of tiles) {
    if (found.has(b)) continue;
    const [west, south, east, north] = a.bounds;
    const [w, s, e, n] = b.bounds;
    const offset = 360 * Math.round((west + east - w - e) / 720);
    const tolerance = 1e-9; // Geographic round-off at touching footprints
    if (west <= e + offset + tolerance && w + offset <= east + tolerance &&
        south <= n + tolerance && s <= north + tolerance) {
      found.add(b);
      queue.push(b);
    }
  }
  return tiles.filter(tile => found.has(tile));
}

function pixelTransforms(base, grid) {
  const toGrid = (x, y) => grid.fromGeo(base.toGeo(x, y));
  const fromGrid = (x, y) => base.fromGeo(grid.toGeo(x, y));
  const reference = JSON.stringify(base.geo.keys), candidate = JSON.stringify(grid.geo.keys);
  const sameCRS = reference === candidate ||
    base.geo.keys?.GeographicTypeGeoKey === 4326 && grid.geo.keys?.GeographicTypeGeoKey === 4326 &&
    !base.geo.keys?.ProjectedCSTypeGeoKey && !grid.geo.keys?.ProjectedCSTypeGeoKey;
  if (!sameCRS) return { toGrid, fromGrid, aligned: null };
  const [x, y] = fromGrid(0, 0), ix = Math.round(x), iy = Math.round(y);
  const [width, height] = grid.geo.size;
  const aligned = [[0, 0], [width, 0], [0, height], [width, height]].every(([u, v]) => {
    const [a, b] = fromGrid(u, v);
    return Math.abs(a - ix - u) < EPSILON && Math.abs(b - iy - v) < EPSILON;
  });
  return { toGrid, fromGrid, aligned: aligned ? [ix, iy] : null };
}

function sampledHeight({ geo, values, noData }, x, y) {
  const [w, h] = geo.size;
  if (x < -.5 - EPSILON || x > w - .5 + EPSILON ||
      y < -.5 - EPSILON || y > h - .5 + EPSILON) return NaN;
  x = Math.max(0, Math.min(w - 1, x));
  y = Math.max(0, Math.min(h - 1, y));
  if (Math.abs(x - Math.round(x)) < EPSILON) x = Math.round(x);
  if (Math.abs(y - Math.round(y)) < EPSILON) y = Math.round(y);
  const left = Math.floor(x), top = Math.floor(y);
  let height = 0;
  for (const [col, dx] of [[left, 1 - x + left], [left + 1, x - left]])
    for (const [row, dy] of [[top, 1 - y + top], [top + 1, y - top]]) {
      if (!dx || !dy) continue;
      const sample = values[row * w + col];
      if (!Number.isFinite(sample) || sample === noData) return NaN;
      height += sample * dx * dy;
    }
  return height;
}

// Work in a sparse sample grid. Every cell is contoured once, including the
// cells spanning two touching rasters. Missing samples stay missing.
export function mosaicTerrainContours(tiles) {
  const levels = tiles.map(({ options }) => terrainLevels(options));
  const base = rasterGrid(tiles[0].dem.geo);
  const chunks = new Map();
  const key = (col, row) => `${col}:${row}`;
  const set = (x, y, height, owner) => {
    const col = Math.floor(x / SIDE), row = Math.floor(y / SIDE);
    const id = key(col, row);
    let chunk = chunks.get(id);
    if (!chunk) {
      chunk = { col, row, height: new Float64Array(SIDE * SIDE), owner: new Uint32Array(SIDE * SIDE) };
      chunks.set(id, chunk);
    }
    const at = (y - row * SIDE) * SIDE + x - col * SIDE;
    if (chunk.owner[at]) return;
    chunk.height[at] = height;
    chunk.owner[at] = owner;
  };

  for (const [index, { dem }] of tiles.entries()) {
    const [w, h] = dem.geo.size;
    if (dem.values.length !== w * h) throw Error('GeoTIFF 高程数据不完整');
    const scale = levels[index].elevationScale, owner = index + 1;
    const { toGrid, fromGrid, aligned } = index === 0
      ? { aligned: [0, 0] }
      : pixelTransforms(base, rasterGrid(dem.geo));
    if (aligned) {
      const [left, top] = aligned;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const value = dem.values[y * w + x];
        if (Number.isFinite(value) && value !== dem.noData) set(left + x, top + y, value * scale, owner);
      }
    } else {
      const [left, top, right, bottom] = perimeter(dem.geo.size, fromGrid);
      for (let y = Math.ceil(top - EPSILON); y <= bottom + EPSILON; y++)
        for (let x = Math.ceil(left - EPSILON); x <= right + EPSILON; x++) {
          const value = sampledHeight(dem, ...toGrid(x, y));
          if (Number.isFinite(value)) set(x, y, value * scale, owner);
        }
    }
    levels[index].elevationScale = 1;
  }

  return traceTerrainContours(cell => {
    for (const chunk of chunks.values()) {
      const { col, row } = chunk;
      const right = chunks.get(key(col + 1, row)), below = chunks.get(key(col, row + 1));
      const diagonal = chunks.get(key(col + 1, row + 1));
      for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
        const i = y * SIDE + x, owner = chunk.owner[i];
        if (!owner) continue;
        const lastX = x === SIDE - 1, lastY = y === SIDE - 1;
        const b = lastX ? right : chunk, bi = lastX ? i - x : i + 1;
        const d = lastY ? below : chunk, di = lastY ? x : i + SIDE;
        const c = lastX ? lastY ? diagonal : right : d;
        const ci = lastX ? lastY ? 0 : bi + SIDE : di + 1;
        if (b?.owner[bi] && c?.owner[ci] && d?.owner[di])
          cell(col * SIDE + x, row * SIDE + y,
            [chunk.height[i], b.height[bi], c.height[ci], d.height[di]], levels[owner - 1]);
      }
    }
  });
}
