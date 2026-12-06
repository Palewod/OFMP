export class AssetURLs {
  constructor() {
    this.urls = new Map();
    // Ephemeral editor previews are deliberately kept out of project data and
    // undo snapshots.  They reduce Chromium's native SVG scene memory without
    // changing what is saved or exported.
    this.runtimePreviews = new Map();
  }
  sync(references) {
    const visibleById = new Map(references.filter((r) => r.visible !== false).map((r) => [r.id, r]));
    for (const [id, preview] of this.runtimePreviews) {
      const ref = visibleById.get(id);
      if (!ref || ref.data !== preview.source) {
        URL.revokeObjectURL(preview.url);
        this.runtimePreviews.delete(id);
      }
    }
    // Once a runtime preview is ready, revoke the original SVG URL as well.
    // Keeping that URL alive retains Chromium's parsed vector scene even though
    // the `<image>` has already switched to the PNG preview.
    const wanted = new Set(
      references.filter((r) => r.visible !== false && !this.hasRuntimePreview(r)).map((r) => r.previewData || r.data),
    );
    for (const [data, url] of this.urls)
      if (!wanted.has(data)) {
        URL.revokeObjectURL(url);
        this.urls.delete(data);
      }
  }
  hasRuntimePreview(ref) {
    const preview = this.runtimePreviews.get(ref.id);
    return !!preview && preview.source === ref.data;
  }
  setRuntimePreview(ref, blob) {
    const previous = this.runtimePreviews.get(ref.id);
    if (previous) URL.revokeObjectURL(previous.url);
    this.runtimePreviews.set(ref.id, { source: ref.data, url: URL.createObjectURL(blob) });
  }
  referenceURL(ref) {
    const preview = this.runtimePreviews.get(ref.id);
    return preview?.source === ref.data ? preview.url : this.get(ref.previewData || ref.data);
  }
  get(data) {
    // SVG <image> and ordinary raster references accept data URLs directly.
    // This avoids a JS atob string plus a copied byte array during open.
    if (typeof data === 'string' && data.startsWith('data:')) return data;
    if (this.urls.has(data)) return this.urls.get(data);
    const comma = data.indexOf(','),
      mime = data.slice(5, data.indexOf(';')),
      binary = atob(data.slice(comma + 1)),
      bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    this.urls.set(data, url);
    return url;
  }
  clear() {
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    for (const { url } of this.runtimePreviews.values()) URL.revokeObjectURL(url);
    this.runtimePreviews.clear();
  }
}
