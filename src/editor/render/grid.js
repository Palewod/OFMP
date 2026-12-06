// Two reusable patterns keep grid work constant even on very large canvases.
export function gridMarkup(extent, view, scale) {
  const target = 100 / scale;
  const power = 10 ** Math.floor(Math.log10(target));
  const major = [1, 2, 5, 10].find((n) => n * power >= target) * power;
  const minor = major / 5;
  const x = Math.max(0, view.x),
    y = Math.max(0, view.y);
  const width = Math.max(0, Math.min(extent.width, view.x + view.w) - x);
  const height = Math.max(0, Math.min(extent.height, view.y + view.h) - y);
  const pattern = (name, step, opacity) =>
    `<pattern id="grid-${name}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M${step} 0H0V${step}" fill="none" stroke="#52685b" stroke-opacity="${opacity}" stroke-width="${1 / scale}"/></pattern>`;
  return `<g data-grid="true" pointer-events="none"><defs>${pattern('minor', minor, 0.12)}${pattern('major', major, 0.32)}</defs><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="url(#grid-minor)"/><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="url(#grid-major)"/></g>`;
}
