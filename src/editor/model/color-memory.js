export function normalizedColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(text)) return '#' + [...text.slice(1)].map((c) => c + c).join('');
  return /^#[0-9a-f]{6}$/.test(text) ? text : null;
}
export function recentColors(project) {
  return [
    ...new Set(
      (Array.isArray(project.extensions?.display?.recentColors)
        ? project.extensions.display.recentColors
        : []
      )
        .map(normalizedColor)
        .filter(Boolean),
    ),
  ].slice(0, 30);
}
export function rememberColor(project, value) {
  const color = normalizedColor(value);
  if (!color) return false;
  project.extensions ??= {};
  project.extensions.display ??= {};
  project.extensions.display.recentColors = [
    color,
    ...recentColors(project).filter((item) => item !== color),
  ].slice(0, 30);
  return true;
}
