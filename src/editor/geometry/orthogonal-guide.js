function projectSegment(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  if (length2 <= 1e-12) return { x: a.x, y: a.y, d: Math.hypot(point.x - a.x, point.y - a.y) };
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
  const x = a.x + dx * t;
  const y = a.y + dy * t;
  return { x, y, d: Math.hypot(point.x - x, point.y - y) };
}

export function orthogonalFrame(points, reference = null) {
  if (points.length < 2 && !reference) return null;
  const origin = reference?.a || points[0];
  const second = reference?.b || points.find(p => Math.hypot(p.x-origin.x,p.y-origin.y)>1e-9);
  if (!second) return null;
  const length = Math.hypot(second.x-origin.x,second.y-origin.y);
  if (!(length>1e-9)) return null;
  return { origin, ux:(second.x-origin.x)/length, uy:(second.y-origin.y)/length };
}

export function selectOrthogonalReference(points, reference, guide) {
  const dx=guide.b.x-guide.a.x,dy=guide.b.y-guide.a.y,length=Math.hypot(dx,dy);
  const frame=orthogonalFrame(points,reference);
  if (!(length>1e-9)) return {reference,distance:null};
  const dot=frame && Math.abs((frame.ux*dx+frame.uy*dy)/length);
  if (frame && (dot<1e-9 || Math.abs(dot-1)<1e-9)) return {reference,distance:length};
  return { reference:{a:{...guide.a},b:{...guide.b}},distance:null };
}

// Return the nearest drawable edge used as an orthogonal reference. Polygon
// outlines are closed even though their node list intentionally omits the
// repeated first node; hole rings are closed as well.
export function nearestOrthogonalGuide(project, point, tolerance, candidates = [], draft = []) {
  if (!point || !Number.isFinite(tolerance) || tolerance < 0) return null;
  let best = null;
  const consider = (a, b, featureId = null) => {
    if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) return;
    const hit = projectSegment(point, a, b);
    if (hit.d <= tolerance && (!best || hit.d < best.distance))
      best = { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, featureId, distance: hit.d };
  };
  for (let i = 1; i < draft.length; i++) consider(draft[i - 1], draft[i], 'draft');
  for (const feature of candidates) {
    if (!['line', 'polygon'].includes(feature?.geometry) || feature.extensions?.svgSource) continue;
    const rings = [feature.nodes || [], ...(feature.holes || [])];
    for (const [index, ring] of rings.entries()) {
      for (let i = 1; i < ring.length; i++)
        consider(project.nodes[ring[i - 1]], project.nodes[ring[i]], feature.id);
      const closed = index > 0 || (feature.geometry === 'polygon' && !feature.openPath);
      if (closed && ring.length > 2)
        consider(project.nodes[ring.at(-1)], project.nodes[ring[0]], feature.id);
    }
  }
  return best;
}
