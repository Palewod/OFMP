export function installSlidePicker(button, { hold = 0, open, pick, done, scrollContainer }) {
  let gesture, timer, frame, suppress = false;
  let lastTick = 0;
  const clear = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    lastTick = 0;
    if (gesture?.target) delete gesture.target.dataset.slidePicked;
    gesture = null;
  };
  const update = () => {
    const target = pick(gesture.x, gesture.y);
    if (gesture.target === target) return;
    if (gesture.target) delete gesture.target.dataset.slidePicked;
    gesture.target = target;
    if (target) target.dataset.slidePicked = '';
  };
  const scroll = now => {
    if (!gesture?.active) return;
    const elapsed = lastTick ? Math.min(now - lastTick, 40) : 16;
    lastTick = now;
    const column = scrollContainer(gesture.x, gesture.y);
    if (column) {
      const bounds = column.getBoundingClientRect();
      const edge = Math.min(36, bounds.height / 4);
      const distance = gesture.y < bounds.top + edge ? gesture.y - bounds.top - edge
        : Math.max(0, gesture.y - bounds.bottom + edge);
      const speed = Math.max(-1, Math.min(1, distance / edge)) * 400;
      if (speed) {
        const previous = column.scrollTop;
        column.scrollTop += Math.sign(speed) * Math.max(1, Math.abs(speed) * elapsed / 1000);
        if (column.scrollTop !== previous) update();
      }
    }
    frame = requestAnimationFrame(scroll);
  };
  const activate = () => {
    if (!gesture || gesture.active) return;
    gesture.active = true;
    open();
    if (scrollContainer) frame = requestAnimationFrame(scroll);
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    clear();
    suppress = false;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, startY: event.clientY, active: false };
    button.setPointerCapture(event.pointerId);
    if (hold) timer = setTimeout(activate, hold);
  });
  button.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (!hold && event.clientY < gesture.startY - 9) activate();
    if (!gesture.active) return;
    event.preventDefault();
    update();
  });
  const finish = event => {
    if (gesture?.id !== event.pointerId) return;
    const { active, target } = gesture;
    clear();
    if (!active) return;
    suppress = event.type === 'pointerup';
    done(suppress ? target : null);
  };
  button.addEventListener('pointerup', finish);
  button.addEventListener('pointercancel', finish);
  button.addEventListener('lostpointercapture', finish);
  button.addEventListener('click', event => {
    if (!suppress || event.detail === 0) return;
    suppress = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
