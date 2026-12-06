const point = (event) => ({ x: event.clientX, y: event.clientY });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Keep touch arbitration ahead of the map's tool-specific capture listeners.
export function installAndroidInput(map, { mode, drawing, allowMenu, placement, previewPlacement, commitPlacement, measuring, previewMeasure, commitMeasure, commitEngineering, canStartConstruction, startConstruction, transform, doubleTap = () => false, blankTap = () => false }) {
  const contacts = new Map();
  let lastTap = null;
  let first = null, action = '', previous = null, blockedClick = false, longPress;
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const dispatch = (target, type, at, id, button = 0) => target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id,
      pointerType: 'mouse', isPrimary: true, clientX: at.x, clientY: at.y, button, detail: 1 }),
  );
  const cameraTarget = (target) => target.closest?.('#map, [data-ofmp-globe-canvas]');
  const pair = () => {
    const [a, b] = contacts.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, distance(a, b)) };
  };
  const listen = (type, handler) => window.addEventListener(type, handler, { capture: true, passive: false });
  listen('wheel', (event) => {
    if (!cameraTarget(event.target) || !event.deltaY) return;
    stop(event);
    const at = point(event);
    // Android's mouse input can report wheel deltas in lines or in pixels,
    // depending on the emulator and host. Both use the touch camera path.
    const units = event.deltaMode === 0 ? event.deltaY / 100 : event.deltaY / 3;
    const factor = Math.exp(-Math.max(-4, Math.min(4, units)) * .18);
    transform({ ...at, distance: 1 }, { ...at, distance: factor });
  });
  listen('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    const target = cameraTarget(event.target), at = point(event);
    if (!target && !contacts.size) return;
    if (!target && !document.querySelector('#viewport').contains(event.target)) return;
    contacts.set(event.pointerId, at);
    if (contacts.size === 1) {
      blockedClick = false;
      first = { id: event.pointerId, target, start: at, kind: drawing() };
      const currentDrawing = first.kind;
      action = measuring() ? 'measure' : target !== map ? 'native' : placement() ? 'placement' :
        ['quick','guide','roundabout','continue-pick','structure','point'].includes(currentDrawing) || currentDrawing && mode() === 'preview' ? 'preview' : 'native';
      if (action !== 'native') {
        stop(event);
        target.setPointerCapture(event.pointerId);
        if (action === 'placement') previewPlacement(at);
        else if (action === 'measure') previewMeasure(at);
        else dispatch(target, 'pointermove', at, event.pointerId);
      } else if (target === map && allowMenu()) {
        longPress = setTimeout(() => {
          if (action !== 'native' || contacts.size !== 1) return;
          dispatch(map, 'pointercancel', first.start, first.id);
          action = 'held';
          blockedClick = true;
          dispatch(map, 'contextmenu', first.start, first.id, 2);
        }, 500);
      }
      return;
    }
    stop(event);
    clearTimeout(longPress);
    target?.setPointerCapture(event.pointerId);
    if (action === 'pinch') return;
    if (action === 'native') dispatch(first.target, 'pointercancel', first.start, first.id);
    if (action === 'placement') previewPlacement(null);
    if (action === 'measure') previewMeasure(null);
    action = 'pinch';
    blockedClick = true;
    previous = pair();
  });
  listen('pointermove', (event) => {
    if (event.pointerType !== 'touch' || !contacts.has(event.pointerId)) return;
    const at = point(event);
    contacts.set(event.pointerId, at);
    if (distance(at, first.start) > 8) clearTimeout(longPress);
    if (action === 'native') return;
    stop(event);
    if (action === 'pinch' && contacts.size >= 2) {
      const next = pair();
      transform(previous, next);
      previous = next;
    } else if (action === 'placement') previewPlacement(at);
    else if (action === 'measure') previewMeasure(at);
    else if (action === 'preview') {
      if (!first.started && ['guide', 'roundabout', 'structure'].includes(first.kind) &&
          distance(at, first.start) > 8 && canStartConstruction(first.kind)) {
        first.started = true;
        startConstruction(first.kind, first.start);
      }
      dispatch(first.target, 'pointermove', at, event.pointerId);
    }
  });
  function finish(event) {
    if (event.pointerType !== 'touch' || !contacts.has(event.pointerId)) return;
    clearTimeout(longPress);
    contacts.delete(event.pointerId);
    if (action !== 'native') {
      stop(event);
      blockedClick = true;
      if (action === 'placement') {
        previewPlacement(null);
        if (event.type === 'pointerup' && placement()) commitPlacement(point(event));
      }
      if (action === 'measure') {
        if (event.type === 'pointerup' && measuring()) commitMeasure(point(event));
        else previewMeasure(null);
      }
      if (action === 'preview' && event.type === 'pointerup') {
        const kind = drawing();
        if (kind === 'quick' || kind === 'guide') commitEngineering(point(event));
        else if (kind) dispatch(first.target, 'click', point(event), event.pointerId);
      }
    }
    if (action === 'native' && !contacts.size && first?.target === map &&
        event.type === 'pointerup' && distance(first.start, point(event)) < 12) {
      const at = point(event), now = performance.now();
      if (blankTap(at)) {
        dispatch(map, 'pointercancel', first.start, first.id);
        stop(event);
        blockedClick = true;
        lastTap = null;
      } else if (lastTap && now - lastTap.time < 400 && distance(lastTap, at) < 24 && doubleTap(at)) {
        stop(event);
        blockedClick = true;
        lastTap = null;
      } else lastTap = { ...at, time: now };
    } else if (event.type === 'pointercancel' || !contacts.size) lastTap = null;
    if (!contacts.size) { first = null; action = ''; previous = null; }
    else if (action === 'pinch' && contacts.size >= 2) previous = pair();
  }
  listen('pointerup', finish);
  listen('pointercancel', finish);
  const fromTouch = event => event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents;
  listen('click', (event) => {
    if (!fromTouch(event) || !cameraTarget(event.target)) return;
    if (blockedClick) { stop(event); return; }
    // Android can generate a double click for two rapid taps on different
    // nearby features. Process both releases as independent touch taps.
    if (event.detail > 1) {
      stop(event);
      dispatch(event.target, 'click', point(event), event.pointerId);
    }
  });
  listen('dblclick', (event) => {
    if (cameraTarget(event.target) && fromTouch(event)) stop(event);
  });
  listen('contextmenu', (event) => {
    if (cameraTarget(event.target) && fromTouch(event)) stop(event);
  });
}
