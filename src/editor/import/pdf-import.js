let library;
export async function openPDF(file) {
  library ??= import('../../vendor/pdf/pdf.mjs');
  const pdf = await library;
  pdf.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdf/pdf.worker.mjs', import.meta.url).href;
  return pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
    cMapUrl: new URL('../../vendor/pdf/cmaps', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('../../vendor/pdf/standard_fonts', import.meta.url).href,
  }).promise;
}
export async function renderPDFPage(document, pageNumber) {
  const page = await document.getPage(pageNumber),
    size = page.getViewport({ scale: 96 / 72 });
  const ratio = Math.min(2, 4096 / Math.max(size.width, size.height), Math.sqrt(16e6 / (size.width * size.height)));
  const viewport = page.getViewport({ scale: (96 / 72) * ratio }),
    canvas = window.document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise;
    return { data: canvas.toDataURL('image/png'), size: { width: size.width, height: size.height } };
  } finally {
    page.cleanup();
    canvas.width = canvas.height = 1;
  }
}
