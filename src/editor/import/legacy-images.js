import { uid } from '../model/model.js';
import { parseSVG, sanitizeSVG, svgSize } from './import.js';
import { separateSVGImages } from './svg-images.js';
import { rasterPreview } from '../render/raster-preview.js';
import { referenceLayerKey, referenceVisible, referenceLocked } from '../model/reference-layer.js';
import { layerOpacity } from '../model/layer-opacity.js';
import { insertPlanetReference } from '../../planet/atlas.js';

const encode = (text) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let start = 0; start < bytes.length; start += 32768)
    binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
  return 'data:image/svg+xml;base64,' + btoa(binary);
};
const sameFrame = (a, b) =>
  ['x', 'y', 'width', 'height', 'rotation', 'shearX', 'shearY', 'flipX', 'flipY'].every(
    (key) => (a[key] || 0) === (b[key] || 0),
  );

export async function migrateLegacyEmbeddedImages(project, { materialize = null } = {}) {
  const migrated = [],
    groups = [{ references: project.references, add: (r) => project.references.push(r) }];
  const atlas = project.extensions?.planetAtlas;
  if (atlas)
    groups.push({
      references: Object.values(atlas.references),
      add: (r) => {
        insertPlanetReference(project, r, r.sourceSvgId);
      },
    });
  for (const collection of groups)
    for (const reference of [...collection.references]) {
      if (!reference.svgMarkup || !/<image\b/i.test(reference.svgMarkup)) continue;
      const vector = parseSVG(reference.svgMarkup),
        imageMarkup = separateSVGImages(vector);
      if (!imageMarkup) continue;
      const imageData = encode(imageMarkup),
        vectorMarkup = sanitizeSVG(vector),
        vectorData = encode(vectorMarkup);
      let displayImage = imageData,
        displayVector = vectorData;
      if (reference.svgProjection) {
        if (!materialize) throw Error('旧 SVG 图片需要恢复局部地理投影后才能分离');
        [displayImage, displayVector] = await Promise.all([
          materialize(reference, imageData),
          materialize(reference, vectorData),
        ]);
      }
      const existing = collection.references.find(
        (r) =>
          r !== reference &&
          r.kind === 'image' &&
          (r.sourceSvgId === reference.id ||
            (r.name === reference.name + ' · 图片' && sameFrame(r, reference))),
      );
      if (!existing) {
        const image = {
          ...structuredClone(reference),
          id: uid(),
          name: reference.name + ' · 图片',
          kind: 'image',
          data: displayImage,
          sourceSvgId: reference.id,
        };
        for (const key of [
          'svgMarkup',
          'svgSignature',
          'textIndexed',
          'svgProjection',
          'previewData',
          'previewSignature',
        ])
          delete image[key];
        if (image.geo?.sourceData) image.geo.sourceData = imageData;
        // Preserve original source bytes. The bounded preview is only a decoded
        // view, never a replacement for embedded image resolution in the file.
        if (!reference.svgProjection)
          try {
            image.previewData = await rasterPreview(imageData, svgSize(parseSVG(imageMarkup)), {
              force: true,
              maxDimension: 4096,
              maxPixels: 16e6,
            });
          } catch {
            /* the original standalone SVG remains usable */
          }
        if (reference.svgProjection) image.embeddedImageSource = imageData;
        collection.add(image);
        const layers = (project.extensions.layers ??= {}),
          old = referenceLayerKey(reference.id),
          key = referenceLayerKey(image.id);
        const hidden = new Set(layers.hidden || []),
          locked = new Set(layers.locked || []);
        if (!referenceVisible(project, reference)) hidden.add(key);
        if (referenceLocked(project, reference)) locked.add(key);
        layers.hidden = [...hidden];
        layers.locked = [...locked];
        (layers.opacity ??= {})[key] = (layers.opacity?.[old] ?? 1) * layerOpacity(project, 'group:矢量对象');
        migrated.push(image.id);
      }
      reference.svgMarkup = vectorMarkup;
      reference.data = displayVector;
      if (reference.geo?.sourceData) reference.geo.sourceData = vectorData;
      delete reference.previewData;
      delete reference.svgSignature;
    }
  return migrated;
}
