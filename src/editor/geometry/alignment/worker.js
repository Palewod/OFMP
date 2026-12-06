import '../../../webview-compat.js';
self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ stage: 'loading' });
    const { fitRailway } = await import('./fit.js');
    const { nativeRailwayStats } = await import('../../../geometry-native/index.mjs');
    self.postMessage({ stage: 'fitting' });
    const started = performance.now();
    const results = data.paths.map((path) => ({
      id: path.id,
      ...fitRailway(path.points, {
        ...data.options,
        constraints: path.constraints,
        existingAlignment: path.existingAlignment,
      }),
    }));
    self.postMessage({ results, elapsedMs: performance.now() - started, native: { ...nativeRailwayStats } });
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
