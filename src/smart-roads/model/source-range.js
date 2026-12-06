// Source intervals are ascending even when a one-way component is stored in
// the opposite direction to the parent centreline.
export function sourceRange(part, first, last) {
  const from = part.sourceFrom || 0;
  const width = (part.sourceTo ?? 1) - from;
  return {
    from: from + (part.sourceReversed ? 1 - last : first) * width,
    to: from + (part.sourceReversed ? 1 - first : last) * width,
  };
}

export function localFraction(part, fraction) {
  const from = part.sourceFrom || 0;
  const width = (part.sourceTo ?? 1) - from;
  const value = width > 1e-12 ? Math.max(0, Math.min(1, (fraction - from) / width)) : 0;
  return part.sourceReversed ? 1 - value : value;
}
