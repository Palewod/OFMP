// Shared by engineering validation and map checks. Dimensions stay constant
// on screen while the map zooms.
export function issueMarker(point, scale, severity = 'error') {
  const color = severity === 'warning' ? '#c78a16' : '#ae4236';
  const symbol = severity === 'warning' ? '!' : '×';
  return `<circle cx="${point.x}" cy="${point.y}" r="${8 / scale}" fill="white" stroke="${color}" stroke-width="${2.5 / scale}"/><text x="${point.x}" y="${point.y}" text-anchor="middle" dominant-baseline="central" font-size="${12 / scale}" font-weight="bold" fill="${color}">${symbol}</text>`;
}
