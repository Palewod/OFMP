function ringKey(ring = []) {
  const ps = ring.map((p) => [Math.round(p.x * 100), Math.round(p.y * 100)].join(','));
  if (ps.length > 1 && ps[0] === ps.at(-1)) ps.pop();
  const variants = [];
  for (const order of [ps, ps.slice().reverse()]) {
    const first = order.slice().sort()[0];
    for (let i = 0; i < order.length; i++)
      if (order[i] === first) variants.push([...order.slice(i), ...order.slice(0, i)].join(';'));
  }
  return variants.sort()[0] || '';
}
export function placementIdentity(placed) {
  if (placed.compositeParts?.length)
    return (
      'split:' +
      placed.compositeParts
        .map((p) => `${p.templateIndex}@${ringKey(p.targetRing)}`)
        .sort()
        .join('|')
    );
  if (Number.isInteger(placed.index)) return 'whole:' + placed.index;
  return 'whole:' + [...new Set(placed.sourceTemplateIndexes || [])].sort((a, b) => a - b).join(',');
}
export function generationIdentity(result, mode) {
  if (result.generationKey) return result.generationKey;
  const sources = result.source || [];
  if (mode === 'single' || result.kind === 'single')
    return 'single:' + sources.map((s) => s.template + ':' + s.building).join('|');
  if (mode === 'line') return 'row:' + sources.map((s) => s.template + ':' + s.building).join('|');
  return 'whole:' + [...new Set(sources.map((s) => s.template))].sort((a, b) => a - b).join(',');
}
export function unseenChoices(choices, seen) {
  return {
    ...choices,
    legal: choices.legal.filter((p) => !seen.has(placementIdentity(p))),
    composites: choices.composites.filter((p) => !seen.has(placementIdentity(p))),
  };
}
