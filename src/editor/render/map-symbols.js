import { mapSymbols } from './map-symbol-data.js';

const aliases = {
  traffic_signals: 'traffic_light',
  crossing: 'crossing_markings-zebra',
  rail_crossing: 'level_crossing',
  fire_station: 'firestation',
  parking_entrance: 'parking_entrance_multistorey',
  waterfall: 'spring',
  natural_saddle: 'peak',
  natural_volcano: 'peak',
  historic_city_gate: 'gate',
  man_made_ceremonial_gate: 'gate',
  man_made_chimney: 'tower_generic',
  man_made_communications_tower: 'tower_generic',
  man_made_mast: 'tower_generic',
  power_generator: 'power_tower_small',
  power_pole: 'power_tower_small',
  power_substation: 'power_tower_small',
  barrier_toll_booth: 'gate',
  barrier_lift_gate: 'gate',
  arts_centre: 'theatre',
  bicycle_rental: 'bicycle_parking',
  bicycle_repair_station: 'bicycle_parking',
  doctors: 'hospital',
  dentist: 'hospital',
  fountain: 'spring',
  parcel_locker: 'post_box',
  veterinary: 'hospital',
  bicycle: 'bicycle_parking',
  books: 'library',
  department_store: 'shopping_mall',
};
export function mapSymbol(category, color) {
  const icon = mapSymbols[category] || mapSymbols[aliases[category]];
  if (!icon) return '';
  // Inline paths also work in exported SVGs and offline: no network or nested images.
  return `<svg data-map-symbol="${category}" x="${-icon.width / 2}" y="${-icon.height / 2}" width="${icon.width}" height="${icon.height}" viewBox="${icon.viewBox}" fill="${color}">${icon.body}</svg>`;
}

export function mapSymbolAppearance(category, color) {
  const icon = mapSymbols[category] || mapSymbols[aliases[category]];
  return icon ? { iconSvg: mapSymbol(category, color), iconSizePx: icon.width } : null;
}
