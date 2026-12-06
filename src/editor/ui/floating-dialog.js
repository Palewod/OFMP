let front = 2000;
const installed = new WeakSet();
const observers = new WeakMap();

function place(dialog, initial = false) {
  const bounds = dialog.getBoundingClientRect();
  const width = Math.min(bounds.width, innerWidth - 24);
  const height = Math.min(bounds.height, innerHeight - 24);
  const right = dialog.dataset.floatingPlacement === 'right-center';
  const left = initial ? right ? innerWidth - width - 12 : (innerWidth - width) / 2 : parseFloat(dialog.style.left);
  const top = initial ? right ? (innerHeight - height) / 2 : Math.max(24, (innerHeight - height) / 3) : parseFloat(dialog.style.top);
  dialog.style.left = `${Math.max(12, Math.min(innerWidth - width - 12, left || 0))}px`;
  dialog.style.top = `${Math.max(12, Math.min(innerHeight - height - 12, top || 0))}px`;
}

export function showFloatingDialog(dialog) {
  dialog.classList.add('floating-dialog');
  if (document.documentElement.classList.contains('android-editor')) {
    dialog.classList.add('android-sheet');
    if (!dialog.matches('.info-dialog,.android-compact-form')) dialog.classList.add('android-page');
    if (!dialog.open) dialog.showModal();
    return dialog;
  }
  if (!dialog.open) dialog.show();
  place(dialog, !dialog.dataset.floatingPlaced);
  dialog.dataset.floatingPlaced = 'true';
  dialog.style.zIndex = String(++front);
  if (installed.has(dialog)) {
    observers.get(dialog)?.observe(dialog);
    return dialog;
  }
  installed.add(dialog);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (dialog.open)
        place(dialog, dialog.dataset.floatingPlacement === 'right-center' && !dialog.dataset.floatingMoved);
    });
    observer.observe(dialog);
    observers.set(dialog, observer);
    dialog.addEventListener('close', () => observer.disconnect());
  }
  const heading = dialog.querySelector('.dialog-heading') || dialog.querySelector('h2');
  if (heading) {
    heading.classList.add('floating-dialog-handle');
    heading.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button,input,select,textarea,a')) return;
      event.preventDefault();
      dialog.style.zIndex = String(++front);
      const originX = event.clientX, originY = event.clientY;
      const left = parseFloat(dialog.style.left), top = parseFloat(dialog.style.top);
      heading.setPointerCapture(event.pointerId);
      const move = (next) => {
        dialog.dataset.floatingMoved = 'true';
        dialog.style.left = `${left + next.clientX - originX}px`;
        dialog.style.top = `${top + next.clientY - originY}px`;
        place(dialog);
      };
      const stop = () => {
        heading.removeEventListener('pointermove', move);
        heading.removeEventListener('pointerup', stop);
        heading.removeEventListener('pointercancel', stop);
      };
      heading.addEventListener('pointermove', move);
      heading.addEventListener('pointerup', stop);
      heading.addEventListener('pointercancel', stop);
    });
  }
  dialog.addEventListener('pointerdown', () => { dialog.style.zIndex = String(++front); });
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    if (!cancel.defaultPrevented) dialog.close();
  });
  addEventListener('resize', () => { if (dialog.open) place(dialog); });
  return dialog;
}
