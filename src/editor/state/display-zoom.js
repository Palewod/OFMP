// Synchronous render context: output resolution and display rules are separate.
let chosenZoom = null;
export const displayZoomOverride = () => chosenZoom;
export function withDisplayZoom(zoom, render) {
  if (zoom != null && (!Number.isFinite(Number(zoom)) || zoom < 0 || zoom > 24))
    throw Error('导出显示级别应为 0–24');
  const previous = chosenZoom;
  chosenZoom = zoom == null ? null : Number(zoom);
  try {
    return render();
  } finally {
    chosenZoom = previous;
  }
}
