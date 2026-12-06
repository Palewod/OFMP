// Once source geometry is edited, its sampled paths take over from the original
// SVG element. Materialize all subpaths together so the source is never drawn twice.
const dirtySources = new WeakSet();
export function markSVGSourceChanged(project) {
  dirtySources.add(project);
}
export function consumeSVGSourceChange(project) {
  const dirty = dirtySources.has(project);
  dirtySources.delete(project);
  return dirty;
}
export function materializeSVG(p, ids) {
  const selected = new Set(ids);
  const keys = new Set(
    p.features
      .filter((f) => selected.has(f.id) && f.extensions?.svgSource)
      .map((f) => f.extensions.svgSource.refId + ':' + f.extensions.svgSource.key),
  );
  if (!keys.size) return;
  markSVGSourceChanged(p);
  for (const f of p.features)
    if (f.extensions?.svgSource && keys.has(f.extensions.svgSource.refId + ':' + f.extensions.svgSource.key)) {
      // History restoration may share immutable SVG source coordinates with
      // other undo states. Once edited, this path owns writable node objects.
      f.nodes = [...f.nodes];
      if (f.holes) f.holes = f.holes.map((ring) => [...ring]);
      for (const id of [...f.nodes, ...(f.holes || []).flat()])
        if (p.nodes[id]) p.nodes[id] = { ...p.nodes[id] };
      delete f.extensions.svgSource;
    }
}
