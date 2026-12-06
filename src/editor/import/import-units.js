export const SOURCE_UNITS = { px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72 };
export const MAP_UNITS = { m: 1, km: 1000, ft: 0.3048, mi: 1609.344 };
export const metresPerPixel = (value, source, world) => (value * MAP_UNITS[world]) / SOURCE_UNITS[source];
export const convertScale = (value, fromSource, fromWorld, toSource, toWorld) =>
  (metresPerPixel(value, fromSource, fromWorld) * SOURCE_UNITS[toSource]) / MAP_UNITS[toWorld];
