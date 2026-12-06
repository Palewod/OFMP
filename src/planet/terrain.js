// Marching squares on DEM sample centres. Shared edge identities keep the
// interpolated contour continuous between neighbouring cells.
export function terrainContours({ geo, values, noData }, interval, majorEvery = 5, elevationScale = 1) {
  const levels = terrainLevels({ interval, majorEvery, elevationScale });
  const [width, height] = geo.size;
  if (values.length !== width * height) throw Error('GeoTIFF 高程数据不完整');
  const paths = traceTerrainContours(cell => {
    for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      const z = [values[i], values[i + 1], values[i + width + 1], values[i + width]];
      if (z.every(v => Number.isFinite(v) && v !== noData)) cell(x, y, z, levels);
    }
  });
  const onBorder = ({ x, y }) => x === .5 || y === .5 || x === width - .5 || y === height - .5;
  for (const path of paths) path.edges = [onBorder(path.points[0]), onBorder(path.points.at(-1))];
  return paths;
}

export function terrainLevels({ interval, majorEvery, elevationScale }) {
  if (!Number.isFinite(interval) || interval <= 0 || !Number.isSafeInteger(majorEvery) || majorEvery < 1 ||
      !Number.isFinite(elevationScale) || elevationScale <= 0)
    throw Error('等高线参数无效');
  return { interval, majorEvery, elevationScale };
}

export function traceTerrainContours(scan) {
  const graphs = new Map();
  const byOptions = new Map();
  const edges = [[0, 1], [1, 2], [3, 2], [0, 3]];
  scan((x, y, z, { interval, majorEvery, elevationScale }) => {
    const lo = Math.ceil(Math.min(...z) * elevationScale / interval);
    const hi = Math.ceil(Math.max(...z) * elevationScale / interval);
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi - lo > 100000)
      throw Error('等高距过小，无法为相邻像元之间的高差生成等高线');
    if (lo >= hi) return;
    const optionKey = `${interval}:${majorEvery}`;
    let levels = byOptions.get(optionKey);
    if (!levels) byOptions.set(optionKey, levels = new Map());
    const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    for (let level = lo; level < hi; level++) {
      let record = levels.get(level);
      if (!record) {
        const height = Number((level * interval).toPrecision(15)), major = level % majorEvery === 0;
        const key = `${height}:${major}`;
        if (!graphs.has(key)) graphs.set(key, { elevation: height, major, graph: new Map() });
        record = graphs.get(key);
        levels.set(level, record);
      }
      const elevation = record.elevation / elevationScale;
      const cuts = [];
      for (const [edge, [a, b]] of edges.entries()) {
        if ((z[a] > elevation) === (z[b] > elevation)) continue;
        const t = (elevation - z[a]) / (z[b] - z[a]);
        const start = corners[a], end = corners[b];
        cuts.push({ key: t === 0 ? start.join(':') : t === 1 ? end.join(':') : `${start}:${edge % 2}`,
          x: .5 + start[0] + (end[0] - start[0]) * t, y: .5 + start[1] + (end[1] - start[1]) * t });
      }
      if (cuts.length !== 2 && cuts.length !== 4) continue;
      const { graph } = record;
      const segment = (a, b) => {
        if (a.key === b.key) return;
        for (const [p, q] of [[a, b], [b, a]]) {
          if (!graph.has(p.key)) graph.set(p.key, { p, next: new Set() });
          graph.get(p.key).next.add(q.key);
        }
      };
      if (cuts.length === 2) segment(...cuts);
      else {
        const determinant = (z[0] - elevation) * (z[2] - elevation) - (z[1] - elevation) * (z[3] - elevation);
        const shift = determinant >= 0 ? 0 : 1;
        segment(cuts[shift], cuts[shift + 1]);
        segment(cuts[(shift + 2) % 4], cuts[(shift + 3) % 4]);
      }
    }
  });
  const result = [];
  for (const { elevation, major, graph } of graphs.values()) {
    const walk = start => {
      const path = [graph.get(start).p];
      let current = start;
      while (graph.get(current).next.size) {
        const node = graph.get(current), next = node.next.values().next().value;
        node.next.delete(next);
        graph.get(next).next.delete(current);
        path.push(graph.get(next).p);
        current = next;
        if (current === start) break;
      }
      if (path.length > 1) {
        result.push({ elevation, major, points: path.map(({ x, y }) => ({ x, y })) });
      }
    };
    for (const [key, { next }] of graph) if (next.size === 1) walk(key);
    for (const [key, { next }] of graph) while (next.size) walk(key);
  }
  return result;
}

export function terrainSampleCoordinate(geo, { x, y }) {
  const m = geo.transform;
  if (geo.keys?.GTRasterTypeGeoKey === 2) { x -= .5; y -= .5; }
  return m ? [m[3] + m[0] * x + m[1] * y, m[7] + m[4] * x + m[5] * y]
    : [geo.origin[0] + geo.resolution[0] * x, geo.origin[1] + geo.resolution[1] * y];
}
