const rad = Math.PI / 180;

function surface(longitude, latitude, flattening, altitude = 1.003) {
  const lat = latitude * rad,
    lon = longitude * rad,
    e2 = flattening * (2 - flattening),
    n = altitude / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [
    n * Math.cos(lat) * Math.sin(lon),
    n * (1 - e2) * Math.sin(lat),
    n * Math.cos(lat) * Math.cos(lon),
  ];
}

export function globeSelectionGeometry(corners, flattening = 0, steps = 24, altitude = 1.003) {
  if (!Array.isArray(corners) || corners.length < 2 || !Number.isFinite(flattening)) return null;
  const [a, b] = corners,
    values = [a?.longitude, a?.latitude, b?.longitude, b?.latitude].map(Number);
  if (!values.every(Number.isFinite) || steps < 2) return null;
  const [longitude, latitude, otherLongitude, otherLatitude] = values;
  const raw = otherLongitude - longitude;
  let delta = ((raw + 540) % 360) - 180;
  if (Math.abs(delta) < 1e-9 && Math.abs(raw) > 1e-9) delta = raw > 0 ? 180 : -180;
  const south = Math.min(latitude, otherLatitude),
    north = Math.max(latitude, otherLatitude),
    positions = [],
    indices = [],
    at = (x, y) => surface(longitude + delta * x / steps, south + (north - south) * y / steps, flattening, altitude);
  for (let y = 0; y <= steps; y++)
    for (let x = 0; x <= steps; x++) positions.push(...at(x, y));
  const row = steps + 1;
  for (let y = 0; y < steps; y++) for (let x = 0; x < steps; x++) {
    const i = y * row + x;
    indices.push(i, i + 1, i + row + 1, i, i + row + 1, i + row);
  }
  const outline = [];
  for (let x = 0; x <= steps; x++) outline.push(...at(x, steps));
  for (let y = steps - 1; y >= 0; y--) outline.push(...at(steps, y));
  for (let x = steps - 1; x >= 0; x--) outline.push(...at(x, 0));
  for (let y = 1; y < steps; y++) outline.push(...at(0, y));
  return { positions, indices, outline };
}
