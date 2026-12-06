// Rendering policy is shared by the editor gesture paths. Only a drag that
// changes path geometry needs the lightweight scene; panning, reference
// transforms and selection/drawing overlays leave the ordinary scene intact.
const GEOMETRY_DRAG_TYPES = new Set(['node', 'objects']);

export function sceneGestureOptions(drag, showLabels = true) {
  // Smart-road drags are repainted as a complete scene (the overlay is
  // intentionally disabled for them), so keep their labels, arrows and joins.
  const geometryDrag = GEOMETRY_DRAG_TYPES.has(drag?.type) && !drag?.smartSourceIds?.length;
  return {
    labels: !!showLabels && !geometryDrag,
    fastDrag: geometryDrag,
    arrows: !geometryDrag,
  };
}
