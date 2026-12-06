// Text measurement is renderer/layout code, not feature classification.
export function labelMetrics(featureOrName, scale = 1, override = null) {
  const feature = typeof featureOrName === 'string' ? null : featureOrName;
  const name = typeof featureOrName === 'string' ? featureOrName : feature?.name || '';
  const style = { ...(feature?.label || {}), ...(override || {}) };
  const sizePx = Math.max(6, Number(style.sizePx) || 14),
    size = sizePx / scale;
  const lines = labelLines(name, style);
  const width = Math.max(
    (feature?.geometry === 'line' ? 0 : 28) / scale,
    Math.max(
      ...lines.map((line) => [...line].reduce((sum, c) => sum + (wideCharacter(c) ? 1 : 0.58) * size, 0)),
    ),
  );
  const lineHeightPx = style.lineSpacing == null ? sizePx * 1.25 : Math.max(1, sizePx + Number(style.lineSpacing));
  const height = Math.max(size, size + ((lines.length - 1) * lineHeightPx) / scale);
  // Carto's default text-margin is zero.  A previous editor-wide 5px pad
  // inflated every line-label collision box, so a dense z16 street grid could
  // reject almost every otherwise readable road name.
  const marginPx = Number.isFinite(Number(style.marginPx)) ? Number(style.marginPx) : 0;
  return {
    style,
    lines,
    lineHeightPx,
    sizePx,
    size,
    width,
    height,
    marginPx,
    boxWidth: width + (marginPx * 2) / scale,
    boxHeight: height + (marginPx * 2) / scale,
  };
}

export function labelLines(name, style = {}) {
  const limit = Number(style.wrapWidthPx),
    size = Number(style.sizePx) || 12;
  const result = [];
  for (const line of String(name).split(/\r?\n/)) {
    if (!(limit > 0)) {
      result.push(line);
      continue;
    }
    // CJK text has no whitespace word boundaries. Breaking it one character
    // at a time produces the vertical labels that previously appeared in
    // building and station names. Keep an authored line intact; collision
    // boxes use its real width and will still make the label yield normally.
    if (/[\u3400-\u9fff]/.test(line) || /\s/.test(line)) {
      result.push(line);
      continue;
    }
    let current = '',
      width = 0;
    for (const token of line.match(/[^\u0000-\u00ff\u0400-\u052f]|[\u0000-\u00ff\u0400-\u052f]+?(?=\s|[^\u0000-\u00ff\u0400-\u052f]|$)|\s+/g) || []) {
      const advance = [...token].reduce((sum, c) => sum + (wideCharacter(c) ? size : size * 0.58), 0);
      if (current.trim() && width + advance > limit && !/^\s+$/.test(token)) {
        result.push(current.trimEnd());
        current = '';
        width = 0;
      }
      if (!current && /^\s+$/.test(token)) continue;
      current += token;
      width += advance;
    }
    result.push(current);
  }
  return result;
}

function wideCharacter(character) {
  return /[^\u0000-\u00ff\u0400-\u052f]/.test(character);
}
