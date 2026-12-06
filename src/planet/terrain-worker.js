import '../webview-compat.js';
import { terrainContours } from './terrain.js';
import { mosaicTerrainContours } from './terrain-mosaic.js';

self.onmessage = ({ data: tiles }) => {
  try {
    const [{ dem, options }] = tiles;
    const paths = tiles.length === 1
      ? terrainContours(dem, options.interval, options.majorEvery, options.elevationScale)
      : mosaicTerrainContours(tiles);
    self.postMessage({ paths });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
