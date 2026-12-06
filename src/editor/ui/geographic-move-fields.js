import { longitudeNear } from '../../planet/ground-transform.js';
import { t } from './i18n.js';

export function geographicMoveFields(field, frame) {
  const { center } = frame;
  const fields = {
    dx: field('dx', '水平位移', 0, 'm'),
    dy: field('dy', '垂直位移', 0, 'm'),
    dLon: field('dLon', '经度位移', 0, '°'),
    dLat: field('dLat', '纬度位移', 0, '°'),
    longitude: field('longitude', '目标经度', center.longitude, '°', -180, 180),
    latitude: field('latitude', '目标纬度', center.latitude, '°', -90, 90),
  };
  const pair = (a, b) => [fields[a].valueAsNumber, fields[b].valueAsNumber];
  const round = (value, decimals) => Number(value.toFixed(decimals));
  const set = (key, value, active, decimals = 9) => {
    if (active !== key) fields[key].value = String(round(value, decimals));
  };
  let destination = center;
  const sync = (basis, active) => {
    let geo, offset;
    if (basis === 'meters') {
      const [x, north] = pair('dx', 'dy');
      if (![x, north].every(Number.isFinite)) return;
      offset = { x, y: -north };
      geo = frame.inverse(offset);
    } else {
      const [x, y] = basis === 'degrees' ? pair('dLon', 'dLat') : pair('longitude', 'latitude');
      if (![x, y].every(Number.isFinite)) return;
      geo = basis === 'degrees'
        ? { longitude: center.longitude + x, latitude: center.latitude + y }
        : { longitude: longitudeNear(x, center.longitude), latitude: y };
      if (Math.abs(geo.latitude) > 90) throw new RangeError('纬度须在 −90° 至 90° 之间');
      offset = frame.forward(geo);
    }
    if (![geo.longitude, geo.latitude, offset.x, offset.y].every(Number.isFinite))
      throw new RangeError('请输入有效数值');
    destination = geo;
    set('dx', offset.x, active, 5);
    set('dy', -offset.y, active, 5);
    set('dLon', longitudeNear(geo.longitude, center.longitude) - center.longitude, active);
    set('dLat', geo.latitude - center.latitude, active);
    set('longitude', longitudeNear(geo.longitude, 0), active);
    set('latitude', geo.latitude, active);
  };
  for (const [basis, keys] of [['meters', ['dx', 'dy']], ['degrees', ['dLon', 'dLat']],
    ['absolute', ['longitude', 'latitude']]])
    for (const key of keys) fields[key].oninput = () => {
      for (const input of Object.values(fields)) input.setCustomValidity('');
      try { sync(basis, key); }
      catch (error) {
        fields[key].setCustomValidity(t(error.message === '纬度须在 −90° 至 90° 之间' ? error.message : '请输入有效数值'));
      }
    };
  for (const [key, value] of Object.entries({ dx: 0, dy: 0, dLon: 0, dLat: 0,
    longitude: longitudeNear(center.longitude, 0), latitude: center.latitude }))
    set(key, value);
  return () => destination;
}
