import {
  geographicCoordinate,
  projectCoordinate,
  planetExtent,
  longitudeLabel,
  latitudeLabel,
  MAX_LATITUDE,
} from './coordinates.js';

export function gridStep(span, count = 8) {
  const target = Math.max(1e-12, Math.abs(span) / count);
  if (target >= 1) return [1, 2, 5, 10, 15, 30, 45, 90, 180].find((step) => step >= target) || 180;
  const power = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].map((value) => value * power).find((step) => step >= target);
}
function values(low, high, step) {
  const first = Math.ceil((low - 1e-10 * step) / step),
    last = Math.floor((high + 1e-10 * step) / step);
  return Array.from({ length: Math.max(0, Math.min(64, last - first + 1)) }, (_, i) =>
    Number(((first + i) * step).toPrecision(12)),
  );
}
const normalizeLongitude = (value) => ((((value + 180) % 360) + 360) % 360) - 180;
const precision = (step) => Math.max(0, Math.min(10, 1 - Math.floor(Math.log10(step))));
const inView = (p, v) =>
  p.x >= v.x - 1e-5 && p.x <= v.x + v.w + 1e-5 && p.y >= v.y - 1e-5 && p.y <= v.y + v.h + 1e-5;
function clipSegment(a, b, v) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  let start = 0,
    end = 1;
  for (const [p, q] of [
    [-dx, a.x - v.x],
    [dx, v.x + v.w - a.x],
    [-dy, a.y - v.y],
    [dy, v.y + v.h - a.y],
  ]) {
    if (!p) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) start = Math.max(start, t);
    else end = Math.min(end, t);
    if (start > end) return null;
  }
  return [
    { x: a.x + start * dx, y: a.y + start * dy },
    { x: a.x + end * dx, y: a.y + end * dy },
  ];
}
export function projectedGridPlan(planet, view, pixels = { width: 1000, height: 700 }) {
  if (!(view.w > 0 && view.h > 0)) return { lines: [], labels: [] };
  const lines = [],
    extent = planetExtent(planet),
    scale = pixels.width / view.w;
  const add = (points, text, anchor = 'top') => {
    if (points?.length > 1) lines.push({ points, text, anchor });
  };
  if (['north', 'south'].includes(planet.editorProjection)) {
    const center = extent.width / 2,
      sign = planet.editorProjection === 'south' ? -1 : 1,
      degrees = (planet.radius * Math.PI) / 180;
    const minRadius = Math.hypot(
      Math.max(view.x - center, 0, center - view.x - view.w),
      Math.max(view.y - center, 0, center - view.y - view.h),
    );
    const corners = [
      [view.x, view.y],
      [view.x + view.w, view.y],
      [view.x, view.y + view.h],
      [view.x + view.w, view.y + view.h],
    ].map(([x, y]) => ({ x, y }));
    const maxRadius = Math.min(
      extent.width / 2,
      Math.max(...corners.map((p) => Math.hypot(p.x - center, p.y - center))),
    );
    if (minRadius > maxRadius) return { lines: [], labels: [] };
    const inside = inView({ x: center, y: center }, view),
      middle = geographicCoordinate({ x: view.x + view.w / 2, y: view.y + view.h / 2 }, planet).longitude;
    const angles = corners.map(
      (p) => middle + normalizeLongitude(geographicCoordinate(p, planet).longitude - middle),
    );
    const west = inside ? -180 : Math.min(...angles),
      east = inside ? 180 : Math.max(...angles);
    const low = Math.max(0, 90 - maxRadius / degrees),
      high = Math.min(90, 90 - minRadius / degrees);
    const latStep = gridStep(high - low, Math.max(4, pixels.height / 110)),
      lonStep = gridStep(east - west, inside ? 12 : Math.max(4, pixels.width / 150));
    for (const magnitude of values(low, high, latStep)) {
      if (magnitude >= 90) continue;
      const radius = (90 - magnitude) * degrees,
        chord = Math.sqrt(1.6 / Math.max(1, radius * scale));
      const count = Math.max(8, Math.min(2048, Math.ceil(((east - west) * Math.PI) / 180 / chord)));
      add(
        Array.from({ length: count + 1 }, (_, i) =>
          projectCoordinate(west + ((east - west) * i) / count, sign * magnitude, planet),
        ),
        latitudeLabel(sign * magnitude, precision(latStep)),
      );
    }
    for (const lon of values(west, east, lonStep)) {
      if (inside && lon === east) continue;
      add(
        clipSegment({ x: center, y: center }, projectCoordinate(lon, 0, planet), view),
        longitudeLabel(normalizeLongitude(lon), precision(lonStep)),
        'last',
      );
    }
  } else {
    const left = Math.max(0, view.x),
      right = Math.min(extent.width, view.x + view.w),
      top = Math.max(0, view.y),
      bottom = Math.min(extent.height, view.y + view.h);
    if (left > right || top > bottom) return { lines: [], labels: [] };
    const a = geographicCoordinate({ x: left, y: top }, planet),
      b = geographicCoordinate({ x: right, y: bottom }, planet);
    const step = gridStep(
      Math.max(Math.abs(b.longitude - a.longitude), Math.abs(a.latitude - b.latitude) * 1.3),
      Math.max(4, pixels.width / 150),
    );
    for (const lon of values(a.longitude, b.longitude, step)) {
      const q = projectCoordinate(lon, 0, planet);
      add(
        [
          { x: q.x, y: top },
          { x: q.x, y: bottom },
        ],
        longitudeLabel(lon, precision(step)),
        'first',
      );
    }
    for (const lat of values(Math.max(-MAX_LATITUDE, b.latitude), Math.min(MAX_LATITUDE, a.latitude), step)) {
      const q = projectCoordinate(0, lat, planet);
      add(
        [
          { x: left, y: q.y },
          { x: right, y: q.y },
        ],
        latitudeLabel(lat, precision(step)),
        'first',
      );
    }
  }
  const labels = [];
  for (const line of lines) {
    const visible = line.points.filter((p) => inView(p, view));
    if (!visible.length) continue;
    const point =
      line.anchor === 'last'
        ? visible.at(-1)
        : line.anchor === 'first'
          ? visible[0]
          : visible.reduce((best, p) => (p.y < best.y ? p : best));
    const x = Math.max(view.x + 4 / scale, Math.min(view.x + view.w - 88 / scale, point.x + 4 / scale));
    const y = Math.max(view.y + 16 / scale, Math.min(view.y + view.h - 5 / scale, point.y - 4 / scale));
    if (labels.some((q) => Math.abs(q.x - x) * scale < 88 && Math.abs(q.y - y) * scale < 22)) continue;
    labels.push({ text: line.text, x, y });
  }
  return { lines, labels };
}
export function gridMarkup(plan, scale, polar = false) {
  const paths = plan.lines
    .map((line) => `<path d="${line.points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('')}"/>`)
    .join('');
  const labels = plan.labels
    .map(
      (p) =>
        `<g transform="matrix(1 0 0 1 ${p.x} ${p.y}) scale(${1 / scale})"><text font-size="12" fill="#213e45" stroke="white" stroke-width="2" stroke-opacity="1" paint-order="stroke">${p.text}</text></g>`,
    )
    .join('');
  return `<g data-grid="true" pointer-events="none" fill="none" stroke="#63828b" stroke-opacity="${polar ? 1 : 0.5}" stroke-width="${1 / scale}">${paths}${labels}</g>`;
}
