const cache = new WeakMap();
// Kept for legacy coverage diagnostics and import compatibility.
export const SCATTER_COVERAGE_VERSION = 5;
function digest(text) {
  let a = 2166136261,
    b = 2246822507;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 3266489909);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
export function scatterSourceManifest(snapshot) {
  if (cache.has(snapshot)) return cache.get(snapshot);
  const sources = {};
  for (const f of snapshot.features) {
    if (!f.id || !f.rings?.length) continue;
    let x = Infinity,
      y = Infinity,
      x2 = -Infinity,
      y2 = -Infinity;
    for (const ring of f.rings)
      for (const p of ring) {
        x = Math.min(x, p.x);
        y = Math.min(y, p.y);
        x2 = Math.max(x2, p.x);
        y2 = Math.max(y2, p.y);
      }
    if (!Number.isFinite(x)) continue;
    const radius = f.geometry === 'line' ? Math.max(0, Number(f.widthM) || 0) / 2 : 0;
    sources[f.id] = [
      digest(
        JSON.stringify([
          f.role,
          f.category,
          f.geometry,
          f.widthM,
          f.kinds,
          f.levels,
          f.level,
          f.startCap,
          f.endCap,
          f.oneway,
          f.name,
          f.access,
          f.motorroad,
          f.indoor,
          f.location,
          f.drivingSide,
          f.roundabout,
          f.hostUse,
          f.hostLand,
          f.rings,
        ]),
      ),
      x - radius,
      y - radius,
      x2 + radius,
      y2 + radius,
      f.role,
    ];
  }
  for (const marker of snapshot.facilities || []) {
    if (!marker.id || !['bank', 'mall', 'department_store'].includes(marker.category)) continue;
    const p = marker.point;
    sources['facility:' + marker.id] = [
      digest(JSON.stringify([marker.category, p])),
      p.x,
      p.y,
      p.x,
      p.y,
      'host-marker',
    ];
  }
  const id = digest(
      JSON.stringify(
        Object.keys(sources)
          .sort()
          .map((key) => [key, sources[key][0]]),
      ),
    ),
    result = { id, sources };
  cache.set(snapshot, result);
  return result;
}
