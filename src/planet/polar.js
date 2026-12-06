const rad = Math.PI / 180;
export const polarMode = (p) => ['north', 'south'].includes(p.editorProjection);
export const polarExtent = (p) => ({ width: Math.PI * p.radius, height: Math.PI * p.radius });
export function polarForward(longitude, latitude, p) {
  const sign = p.editorProjection === 'south' ? -1 : 1;
  const distance = p.radius * (Math.PI / 2 - sign * latitude * rad);
  // Keep east longitudes in the same clockwise screen direction in both
  // polar views.  The previous sign made the north and south grids run in
  // opposite directions, so crop boundaries and graticules appeared reversed.
  const angle = -(longitude - (p.centralMeridian || 0)) * rad;
  const center = (Math.PI * p.radius) / 2;
  return { x: center + distance * Math.sin(angle), y: center - sign * distance * Math.cos(angle) };
}
export function polarInverse(point, p) {
  const sign = p.editorProjection === 'south' ? -1 : 1;
  const center = (Math.PI * p.radius) / 2,
    x = point.x - center,
    y = point.y - center;
  return {
    longitude: Math.atan2(-x, -sign * y) / rad + (p.centralMeridian || 0),
    latitude: sign * (90 - Math.hypot(x, y) / p.radius / rad),
  };
}
