import { nodeWindow } from '../editor/geometry/node-window.js';
import { category } from '../editor/model/model.js';
import { minimumZoom, osmZoom } from '../editor/state/settings.js';

// Overview geometry is a disposable display representation. Persistent nodes
// and bridge boundaries are never rewritten to generate a globe texture.
export function overviewFeatures(project, pixels = 2048) {
  const tolerance = Math.max(project.extent.width, project.extent.height) / pixels;
  const zoom = osmZoom(1 / tolerance);
  const box = { x: -Infinity, y: -Infinity, x2: Infinity, y2: Infinity };
  const result = [];
  for (const f of project.features) {
    if (f.extensions?.svgSource || zoom < minimumZoom(category(f.category), project, f.display?.minZoom)) continue;
    if (f.nodes.length <= 4096 || f.spans?.length) {
      result.push(f);
      continue;
    }
    const [nodes, ...holes] = nodeWindow(project, f).outline(box, tolerance);
    if (nodes.length < (f.geometry === 'polygon' ? 3 : 2)) continue;
    result.push({ ...f, nodes, ...(f.holes ? { holes: holes.filter((ring) => ring.length >= 3) } : {}) });
  }
  return result;
}
