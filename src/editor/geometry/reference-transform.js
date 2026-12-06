// A single affine map serves painting, picking, handles and imported SVG nodes.
// Sequential X/Y shears keep determinant 1 even when both axes are edited.
export const referenceTransform = ({ x, y, width, height, rotation = 0, shearX = 0, shearY = 0, flipX = false, flipY = false }) =>
  ({ x, y, width, height, rotation, shearX, shearY, flipX, flipY });

export function referenceAxes(ref) {
  const angle = (ref.rotation || 0) * Math.PI / 180;
  const sx = Math.tan((ref.shearX || 0) * Math.PI / 180);
  const sy = Math.tan((ref.shearY || 0) * Math.PI / 180);
  const c = Math.cos(angle), s = Math.sin(angle);
  const fx = ref.flipX ? -1 : 1, fy = ref.flipY ? -1 : 1;
  return { a: (c - s * sy) * fx, b: (s + c * sy) * fx,
    c: (c * sx - s * (1 + sx * sy)) * fy, d: (s * sx + c * (1 + sx * sy)) * fy };
}

export function referencePoint(ref, x, y) {
  const m = referenceAxes(ref);
  return { x: ref.x + ref.width / 2 + m.a * x + m.c * y,
    y: ref.y + ref.height / 2 + m.b * x + m.d * y };
}

export function referenceLocal(ref, point) {
  const m = referenceAxes(ref), x = point.x - ref.x - ref.width / 2,
    y = point.y - ref.y - ref.height / 2;
  const determinant = m.a * m.d - m.b * m.c;
  return { x: (m.d * x - m.c * y) / determinant, y: (m.a * y - m.b * x) / determinant };
}

export function referenceMatrix(ref) {
  const m = referenceAxes(ref), x = ref.x + ref.width / 2, y = ref.y + ref.height / 2;
  return `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${x - m.a * x - m.c * y} ${y - m.b * x - m.d * y})`;
}

export const referenceCorners = ref => [[-1,-1],[1,-1],[1,1],[-1,1]]
  .map(([x,y]) => referencePoint(ref, x * ref.width / 2, y * ref.height / 2));

export const REFERENCE_HANDLES = [
  ['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0],
  ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0],
];

export function referenceHandles(ref, scale) {
  const center = referencePoint(ref, 0, 0), top = referencePoint(ref, 0, -ref.height / 2);
  const length = Math.hypot(top.x - center.x, top.y - center.y) || 1;
  return [...REFERENCE_HANDLES.map(([name, x, y]) => {
    const edge = referencePoint(ref, x * ref.width / 2, y * ref.height / 2);
    const direction = referencePoint(ref, x, y);
    const angle = Math.atan2(direction.y - center.y, direction.x - center.x);
    return { name, x: edge.x + Math.cos(angle) * 9 / scale,
      y: edge.y + Math.sin(angle) * 9 / scale, angle };
  }),
  { name: 'rotate', x: top.x + (top.x - center.x) / length * 32 / scale,
    y: top.y + (top.y - center.y) / length * 32 / scale }];
}

export function referenceHandleHit(ref, point, scale, handles = true) {
  if (handles) {
    const near = (Array.isArray(handles) ? handles : referenceHandles(ref, scale)).map(handle => ({ handle,
      distance: Math.hypot(point.x - handle.x, point.y - handle.y) * scale }))
      .filter(item => item.distance <= 10).sort((a,b) => a.distance - b.distance)[0];
    if (near) return near.handle.name;
  }
  const local = referenceLocal(ref, point);
  return Math.abs(local.x) <= ref.width / 2 && Math.abs(local.y) <= ref.height / 2 ? 'move' : null;
}

export function dragReference(ref, initial, handle, start, point, { keepAspect = false, snapRotation = false } = {}) {
  if (handle === 'move') {
    ref.x = initial.x + point.x - start.x; ref.y = initial.y + point.y - start.y;
    return;
  }
  if (handle === 'rotate') {
    const center = referencePoint(initial, 0, 0);
    let delta = Math.atan2(point.y - center.y, point.x - center.x) - Math.atan2(start.y - center.y, start.x - center.x);
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    ref.rotation = (initial.rotation || 0) + delta * 180 / Math.PI;
    if (snapRotation) ref.rotation = Math.round(ref.rotation / 15) * 15;
    return;
  }
  const [, hx, hy] = REFERENCE_HANDLES.find(([name]) => name === (handle === 'scale' ? 'se' : handle)) || [];
  if (hx === undefined) return;
  const v = referenceLocal(initial, point), down = referenceLocal(initial, start);
  let width = hx ? Math.max(.001, initial.width + hx * (v.x - down.x)) : initial.width;
  let height = hy ? Math.max(.001, initial.height + hy * (v.y - down.y)) : initial.height;
  if (keepAspect && hx && hy) {
    const factor = Math.max(.001, (width * initial.width + height * initial.height) / (initial.width ** 2 + initial.height ** 2));
    width = initial.width * factor; height = initial.height * factor;
  }
  // Opposite edge/corner stays fixed in world coordinates, including shear.
  const center = referencePoint(initial, hx * (width - initial.width) / 2, hy * (height - initial.height) / 2);
  Object.assign(ref, { width, height, x: center.x - width / 2, y: center.y - height / 2 });
}

export function referenceCursor(ref, name, handles = referenceHandles(ref, 1)) {
  if (name === 'move') return 'move';
  if (name === 'rotate') return 'grab';
  const handle = handles.find(handle => handle.name === name);
  if (!handle) return 'default';
  const direction = ((Math.round(handle.angle * 4 / Math.PI) % 4) + 4) % 4;
  return ['ew-resize','nwse-resize','ns-resize','nesw-resize'][direction];
}
