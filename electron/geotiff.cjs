const { nativeImage } = require('electron');
exports.decodeGeoTIFF = async function (data, mode = 'image') {
  if (typeof data !== 'string') throw Error('GeoTIFF 数据无效');
  const { fromArrayBuffer } = await import('geotiff');
  const buffer = Buffer.from(data, 'base64');
  const tiff = await fromArrayBuffer(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  try {
    const image = await tiff.getImage(),
      w = image.getWidth(),
      h = image.getHeight();
    const keys = image.getGeoKeys() || {},
      origin = image.getOrigin(),
      res = image.getResolution();
    if (!res.slice(0, 2).every((n) => Number.isFinite(n) && n !== 0)) throw Error('GeoTIFF 缺少有效的地理比例信息');
    const geo = { origin, resolution: res, keys, size: [w, h],
      transform: image.getFileDirectory().ModelTransformation
        ? Array.from(image.getFileDirectory().ModelTransformation) : null };
    if (mode === 'terrain') {
      if (image.getSamplesPerPixel() !== 1) throw Error('地形 GeoTIFF 必须包含一个高程波段');
      const values = await image.readRasters({ samples: [0], interleave: true });
      return { geo, values, noData: image.getGDALNoData() };
    }
    if (mode === 'inspect') return { terrainCandidate: image.getSamplesPerPixel() === 1 };
    let sx = res[0],
      sy = res[1];
    if (keys.GTModelTypeGeoKey === 2) {
      const lat = origin[1] + (sy * h) / 2;
      sx *= 111319.490793 * Math.cos((lat * Math.PI) / 180);
      sy *= 111319.490793;
    } else {
      const units = keys.ProjLinearUnitsGeoKey || 9001,
        factor = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937 }[units];
      if (!factor) throw Error('暂不支持此 GeoTIFF 坐标单位：' + units);
      sx *= factor;
      sy *= factor;
    }
    const ratio = Math.min(1, 4096 / Math.max(w, h), Math.sqrt(16e6 / (w * h))),
      width = Math.max(1, Math.round(w * ratio)),
      height = Math.max(1, Math.round(h * ratio));
    const rgb = await image.readRGB({ width, height, interleave: true }),
      channels = rgb.length / (width * height),
      bitmap = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      bitmap[i * 4] = rgb[i * channels + 2];
      bitmap[i * 4 + 1] = rgb[i * channels + 1];
      bitmap[i * 4 + 2] = rgb[i * channels];
      bitmap[i * 4 + 3] = channels === 4 ? rgb[i * channels + 3] : 255;
    }
    return {
      data: nativeImage.createFromBitmap(bitmap, { width, height }).toDataURL(),
      size: { width, height },
      widthM: Math.abs(sx * w),
      heightM: Math.abs(sy * h),
      geo,
      rotation: 0,
    };
  } finally {
    await tiff.close();
  }
};
