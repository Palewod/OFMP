// Taper collinear roads of different widths without changing their stored centerlines.
export function widthTransitions(
  p,
  batch,
  width,
  color,
  scale,
  edge,
  eligible = () => true,
  styleOf = () => ({}),
) {
  const borders = [],
    fills = [],
    terminalCaps = new Map(),
    endpoints = new Map(),
    pairs = new Map(),
    pointKey = (q) => q.x + ',' + q.y;
  // A transition can only occur where two roads share an endpoint. Grouping
  // endpoints avoids the previous all-road-pairs scan on dense street grids.
  for (const f of batch) {
    if (!eligible(f)) continue;
    for (const i of [0, f.nodes.length - 1]) {
      const q = p.nodes[f.nodes[i]],
        key = pointKey(q);
      if (!endpoints.has(key)) endpoints.set(key, []);
      endpoints.get(key).push({ f, i });
    }
  }
  for (const entries of endpoints.values())
    for (let i = 0; i < entries.length; i++)
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i].f,
          b = entries[j].f;
        if (a.id === b.id) continue;
        const key = a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id;
        if (!pairs.has(key)) pairs.set(key, [a, b]);
      }
  for (const [key, initial] of pairs) {
    let [a, b] = initial;
    if (width(a) < width(b)) [a, b] = [b, a];
    const wideStyle = styleOf(a) || {},
      narrowStyle = styleOf(b) || {};
    const wide = width(a) / 2,
      narrow = width(b) / 2;
    if (wide - narrow < 0.1) continue;
    for (const ai of [0, a.nodes.length - 1])
      for (const bi of [0, b.nodes.length - 1]) {
        const q = p.nodes[a.nodes[ai]],
          r = p.nodes[b.nodes[bi]];
        if (Math.hypot(q.x - r.x, q.y - r.y) > 1e-5) continue;
        const x = p.nodes[a.nodes[ai ? ai - 1 : 1]],
          y = p.nodes[b.nodes[bi ? bi - 1 : 1]],
          al = Math.hypot(x.x - q.x, x.y - q.y),
          bl = Math.hypot(y.x - q.x, y.y - q.y);
        if (!al || !bl || ((x.x - q.x) * (y.x - q.x) + (x.y - q.y) * (y.y - q.y)) / (al * bl) > -0.94) continue;
        const ux = (y.x - q.x) / bl,
          uy = (y.y - q.y) / bl,
          vx = (q.x - x.x) / al,
          vy = (q.y - x.y) / al,
          l = Math.min(bl * 0.45, wide * 4),
          pt = (s, w) => `${q.x + ux * s - uy * w} ${q.y + uy * s + ux * w}`;
        // Start on the wide road's actual cross-section and leave it along
        // its tangent. Using the narrow road's normal here opens a triangular
        // hole whenever the two centerlines are not exactly collinear.
        const start = (w, along = 0) => `${q.x - vy * w + vx * along} ${q.y + vx * w + vy * along}`;
        const left = `M${start(wide)} C${start(wide, l * 0.4)} ${pt(l * 0.6, narrow)} ${pt(l, narrow)}`,
          right = `M${pt(l, -narrow)} C${pt(l * 0.6, -narrow)} ${start(-wide, l * 0.4)} ${start(-wide)}`;
        // These endpoints belong to a single continuous band. Independent
        // round/square caps would cover the taper or leave a shoulder. Keep
        // this paint-only decision separate from the persisted cap settings.
        for (const [f, i] of [[a, ai], [b, bi]])
          terminalCaps.set(f.id, { ...terminalCaps.get(f.id), [i ? 'endCap' : 'startCap']: 'butt' });
        const edgeWidth = Number(typeof edge === 'function' ? edge(b) : edge) || 0,
          borderColor = narrowStyle.edgeColor || wideStyle.edgeColor || '#c5bcb0';
        borders.push(
          // This outline is a closed taper boundary. Endpoint caps belong to
          // the source road strokes; applying a round cap here creates a
          // second circular blob at the join.
          `<path data-width-transition="true" data-width-transition-features="${escTransitionOwner(a.id)} ${escTransitionOwner(b.id)}" d="${left} ${right}" fill="none" stroke="${borderColor}" stroke-width="${(2 * edgeWidth) / scale}" stroke-linejoin="round" stroke-linecap="butt"/>`,
        );
        fills.push(
          `<path data-width-transition="true" data-width-transition-features="${escTransitionOwner(a.id)} ${escTransitionOwner(b.id)}" d="${left} L${pt(l, -narrow)} C${pt(l * 0.6, -narrow)} ${start(-wide, l * 0.4)} ${start(-wide)} Z" fill="${escTransitionOwner(color(b))}" fill-rule="nonzero"/>`,
        );
      }
  }
  return { borders: borders.join(''), fills: fills.join(''), terminalCaps };
}

const escTransitionOwner = (id) => String(id).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
