export function projectFileName(filePath = '') {
  return String(filePath || '').split(/[\\/]/).at(-1).replace(/\.(ofmp|json)$/i, '');
}

export function exportFileBase(project, filePath = '') {
  const diskName = projectFileName(filePath);
  return (diskName || project.name || 'OFMP').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || 'OFMP';
}

export function exportDimensions(value, extent) {
  const width = Math.round(Number(value)),
    height = Math.round((width * extent.height) / extent.width);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1)
    throw Error('导出尺寸必须为有效的正数');
  return { width, height };
}
// Raster PDF uses the same canvas as PNG/JPG, so labels, icons and backgrounds
// retain their exact exported layout in both the browser and desktop app.
export function createRasterPDF(jpeg, width, height) {
  const encoder = new TextEncoder(),
    chunks = [],
    offsets = [0];
  let size = 0;
  const push = (value) => {
    const data = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(data);
    size += data.length;
  };
  const object = (id, text) => {
    offsets[id] = size;
    push(`${id} 0 obj\n${text}\nendobj\n`);
  };
  const factor = 841.89 / Math.max(width, height),
    w = +(width * factor).toFixed(4),
    h = +(height * factor).toFixed(4);
  push('%PDF-1.4\n%OFMP\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  offsets[4] = size;
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  push(jpeg);
  push('\nendstream\nendobj\n');
  const commands = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
  object(5, `<< /Length ${encoder.encode(commands).length} >>\nstream\n${commands}endstream`);
  const xref = size;
  push(
    `xref\n0 6\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((n) => String(n).padStart(10, '0') + ' 00000 n \n')
      .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
  const result = new Uint8Array(size);
  let index = 0;
  for (const chunk of chunks) {
    result.set(chunk, index);
    index += chunk.length;
  }
  return result;
}
export function dataURLBytes(url) {
  return Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
}
export function bytesDataURL(bytes, mime) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${mime};base64,${btoa(binary)}`;
}
// Baseline RGB TIFF. Planet exports include the full projected coordinate system.
export function createTIFF(rgba, width, height, extent, geographic = null) {
  const directory = [1, 1, 0, 0];
  const key = (id, value) => directory.push(id, 0, 1, value);
  const doubles = [];
  const parameter = (id, value) => {
    directory.push(id, 34736, 1, doubles.length);
    doubles.push(value);
  };
  key(1024, geographic ? 1 : 32767);
  key(1025, 1);
  if (geographic && !geographic.epsg) {
    key(2048, 32767);
    key(2050, 32767);
    key(2052, 9001);
    key(2054, 9102);
    key(2056, 32767);
    parameter(2057, geographic.radius);
    parameter(2058, geographic.radius * (1 - geographic.flattening));
  }
  if (geographic) key(3072, geographic.epsg || 32767);
  if (geographic && !geographic.epsg) {
    key(3074, 32767);
    key(3075, 7);
  }
  key(3076, 9001);
  if (doubles.length) {
    parameter(3080, 0);
    parameter(3081, 0);
    parameter(3082, 0);
    parameter(3083, 0);
    parameter(3092, 1);
  }
  directory[3] = (directory.length - 4) / 4;
  const count = 13 + Number(!!doubles.length),
    bits = 8 + 2 + count * 12 + 4,
    scale = bits + 6,
    tie = scale + 24,
    keys = tie + 48,
    parameters = keys + directory.length * 2,
    pixels = parameters + doubles.length * 8;
  const bytes = new Uint8Array(pixels + width * height * 3),
    view = new DataView(bytes.buffer);
  view.setUint16(0, 0x4949, true);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, count, true);
  const fields = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, 3, bits],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, pixels],
    [277, 3, 1, 3],
    [278, 4, 1, height],
    [279, 4, 1, width * height * 3],
    [284, 3, 1, 1],
    [33550, 12, 3, scale],
    [33922, 12, 6, tie],
    [34735, 3, directory.length, keys],
  ];
  if (doubles.length) fields.push([34736, 12, doubles.length, parameters]);
  fields.forEach(([tag, type, n, value], i) => {
    const at = 10 + 12 * i;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, n, true);
    if (type === 3 && n === 1) view.setUint16(at + 8, value, true);
    else view.setUint32(at + 8, value, true);
  });
  [8, 8, 8].forEach((n, i) => view.setUint16(bits + 2 * i, n, true));
  [extent.width / width, extent.height / height, 0].forEach((n, i) => view.setFloat64(scale + 8 * i, n, true));
  [0, 0, 0, geographic?.west ?? 0, geographic?.north ?? extent.height, 0].forEach((n, i) => view.setFloat64(tie + 8 * i, n, true));
  directory.forEach((n, i) =>
    view.setUint16(keys + 2 * i, n, true),
  );
  doubles.forEach((n, i) => view.setFloat64(parameters + 8 * i, n, true));
  for (let from = 0, to = pixels; from < width * height * 4; from += 4) {
    bytes[to++] = rgba[from];
    bytes[to++] = rgba[from + 1];
    bytes[to++] = rgba[from + 2];
  }
  return bytes;
}
