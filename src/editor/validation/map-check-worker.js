import '../../webview-compat.js';
import { inspectMap } from './map-check.js';
import { withProjectCatalog } from '../model/project-catalog.js';
self.onmessage = (event) => {
  try {
    self.postMessage({ issues: withProjectCatalog(event.data, () => inspectMap(event.data)) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
// Dependencies read the style resources with top-level await. Chromium can
// deliver the initial message before module evaluation installs onmessage.
// Accept a snapshot only after this explicit readiness handshake.
self.postMessage({ready:true});
