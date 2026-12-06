import { measuredPath, pathPose, pathHit } from './turnout.js';
import { distance, wrapAngle } from './alignment.js';
import { transverseHit, platformLocked, platformSurface, eulerShift, approachLength,
  fitStationBody, stationBodyOptions, stationWidthFits } from './platform.js';
import { fishBow, equalWidthRange } from './fish-bow.js';
import { stationCurve, offsetStationCurve } from './station-curve.js';
import { openStationArcBank, straightStationLead } from './station-lead.js';
import { railwayPlaneAt } from './turnout-plan.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const shift = (p, d) => ({ x: p.x - Math.sin(p.angle) * d, y: p.y + Math.cos(p.angle) * d });
const samePlane = (a, b) => a.level === b.level && a.structure === b.structure;
const fixed = (rail) => rail.fixed || platformLocked(rail.feature);
function corridorHit(path, pose, limit = 2200) {
  const transverse = transverseHit(path, pose, limit);
  if (transverse) return transverse;
  const hit = pathHit(path, pose);
  if (!hit || hit.d > limit) return null;
  const dx = hit.x - pose.x,
    dy = hit.y - pose.y;
  if (Math.abs(dx * Math.cos(pose.angle) + dy * Math.sin(pose.angle)) > 1.5) return null;
  return {
    ...hit,
    lateral: -dx * Math.sin(pose.angle) + dy * Math.cos(pose.angle),
    endProjection: dx * Math.cos(pose.angle) + dy * Math.sin(pose.angle),
  };
}

// Reduce optional widening before using the fixed observations. Keep the
// baseline running-track spacing and the platform's minimum in that budget.
function separate(preferred, locked, gaps, minimumGaps, maximumGaps = null) {
  gaps = gaps.slice();
  const anchors = locked.map((value, index) => ({ value, index })).filter((p) => p.value != null);
  for (let j = 1; j < anchors.length; j++) {
    const a = anchors[j - 1],
      b = anchors[j],
      available = b.value - a.value;
    let minimum = 0,
      extra = 0;
    for (let i = a.index; i < b.index; i++) {
      const base = minimumGaps[i];
      minimum += base;
      extra += Math.max(0, gaps[i] - base);
    }
    if (minimum + extra <= available + 1e-7) continue;
    const ratio = Math.max(0, Math.min(1, (available - minimum) / (extra || 1))),
      baseRatio = minimum > available ? Math.max(0, available / minimum) : 1;
    for (let i = a.index; i < b.index; i++) {
      const base = minimumGaps[i];
      gaps[i] = base * baseRatio + Math.max(0, gaps[i] - base) * ratio;
    }
  }
  let prefix = 0;
  const prefixes = [];
  const blocks = [];
  for (let i = 0; i < preferred.length; i++) {
    if (i) prefix += gaps[i - 1];
    prefixes.push(prefix);
    const weight = locked[i] == null ? 1 : 1e14;
    blocks.push({ first: i, last: i, weight, sum: ((locked[i] ?? preferred[i]) - prefix) * weight });
    while (blocks.length > 1) {
      const a = blocks.at(-2),
        b = blocks.at(-1);
      if (a.sum / a.weight <= b.sum / b.weight + 1e-10) break;
      blocks.splice(-2, 2, { first: a.first, last: b.last, sum: a.sum + b.sum, weight: a.weight + b.weight });
    }
  }
  const result = preferred.slice();
  for (const block of blocks)
    for (let i = block.first; i <= block.last; i++) result[i] = locked[i] ?? block.sum / block.weight + prefixes[i];
  if (maximumGaps) {
    // The lower-bound solve alone can widen one platform to make room for
    // another. Project the coupled corridor onto both platform widths and
    // running-track spacings rather than clipping its platform polygons.
    for (let pass = 0; pass < 120; pass++) {
      let error = 0;
      for (let j = 0; j < gaps.length * 2; j++) {
        const i = j < gaps.length ? j : gaps.length * 2 - 1 - j;
        const difference = result[i + 1] - result[i],
          target = clamp(difference, gaps[i], Math.max(gaps[i], maximumGaps[i] ?? Infinity)),
          delta = target - difference;
        error = Math.max(error, Math.abs(delta));
        if (locked[i] == null) result[i] -= delta * (locked[i + 1] == null ? 0.5 : 1);
        if (locked[i + 1] == null) result[i + 1] += delta * (locked[i] == null ? 0.5 : 1);
      }
      if (error < 1e-8) break;
    }
  }
  return result;
}

function limitHostGap(preferred, locked, index, gap) {
  const left = locked[index], right = locked[index + 1];
  const a = left ?? preferred[index], b = right ?? preferred[index + 1];
  const excess = b - a - gap;
  if (excess <= 0) return;
  if (left == null) preferred[index] = a + excess * (right == null ? 0.5 : 1);
  if (right == null) preferred[index + 1] = b - excess * (left == null ? 0.5 : 1);
}

function regularity(rail, point) {
  const at = pathHit(rail.path, point).station,
    span = Math.min(500, rail.path.length / 3);
  const ps = Array.from({ length: 17 }, (_, i) =>
    pathPose(rail.path, clamp(at - span / 2 + (span * i) / 16, 0, rail.path.length)),
  );
  let previous = 0,
    total = 0;
  for (let i = 1; i < ps.length - 1; i++) {
    const a = ps[i - 1],
      b = ps[i],
      c = ps[i + 1],
      den = distance(a, b) * distance(b, c) * distance(a, c);
    const k = den ? (2 * ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x))) / den : 0;
    if (i > 1) total += Math.abs(k - previous);
    previous = k;
  }
  return total;
}

function gapEnvelope(spec, baselineGap) {
  const options = spec.options;
  const belly = options.shape === 'belly';
  const floor = options.minWidth + 2 * options.clearance + (options.widthMargin ?? 0.12);
  const first = Math.max(0, floor - baselineGap);
  const body = belly ? equalWidthRange(spec.end - spec.start, options) : { start: 0, end: spec.end - spec.start };
  const peakGap = (belly ? options.maxWidth : options.width) + 2 * options.clearance + (options.fitMargin ?? 0.12);
  const peak = Math.max(0, peakGap - baselineGap);
  // A locked host may leave its partner to provide all the extra width.
  const bow = belly && first < peak - 0.01
    ? fishBow(spec.start, spec.end, first, peak, first, options, eulerShift)
    : null;
  let before = bow?.left ?? (peak > 0.005 ? approachLength(peak, options) : 0),
    after = bow?.right ?? before;
  if (options.terminalStart) before = 0;
  if (options.terminalEnd) after = 0;
  const rampBefore = before ? eulerShift(before, 1) : null,
    rampAfter = after ? eulerShift(after, 1) : null;
  const weight = (s) =>
    s < spec.start
      ? before
        ? rampBefore.fraction((s - spec.start + before) / before)
        : 0
      : s > spec.end
        ? after
          ? 1 - rampAfter.fraction((s - spec.end) / after)
          : 0
        : 1;
  return {
    before,
    after,
    peakGap,
    gap(s, ordinary) {
      const extra = bow ? bow.at(s) : peak * weight(s);
      if (s < spec.start || s > spec.end) return ordinary + extra;
      if (!belly) return peakGap;
      const reach = Math.max(1, Math.min(spec.end - spec.start, options.bodyLength || 60));
      const blend = (v) => {
        const t = clamp(v, 0, 1);
        return t * t * (3 - 2 * t);
      };
      const terminal = belly && (options.terminalStart || options.terminalEnd)
        ? Math.max(options.terminalStart ? blend(1 - (s - spec.start) / reach) : 0,
          options.terminalEnd ? blend(1 - (spec.end - s) / reach) : 0)
        : 0;
      const withinBody = s >= spec.start + body.start - 1e-7 && s <= spec.start + body.end + 1e-7;
      return Math.max(withinBody ? peakGap : floor, ordinary + extra + terminal * (options.terminalMargin || 0));
    },
  };
}

function mergeWindows(windows) {
  const out = [];
  for (const w of windows.sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && w.start <= last.end + 1) last.end = Math.max(last.end, w.end);
    else out.push({ ...w });
  }
  return out;
}

// All station requests are evaluated from the same undeformed base. There is
// no branch based on a rail's editing history and no repeated whole-line fit.
export function stationLayout(rails, requests, { final = true, nearbyRange = Infinity, fallback = null } = {}) {
  if (!final) return solveStationLayout(rails, requests, false, 1, nearbyRange, fallback);
  let result, best;
  const strategies = fallback?.conforming && !fallback?.maintainRadius ? [[1, .25]] : fallback?.curved ? [[1, .12], [1.6, .35], [2.1, .8], [2.1, 1.6]] :
    [[1, .12], [1.45, .12], [2.1, .12], [3, .12], [3, .8]];
  for (const [spread, fitMargin] of strategies) {
    result = solveStationLayout(rails, requests, true, spread, nearbyRange, fallback, fitMargin);
    // A smooth fit can undershoot a sampled minimum-width face. Correct the
    // construction's clearance budget by that measured deficit and refit;
    // neither the user's platform width nor the requested clearance changes.
    if (fallback?.conforming && !fallback.maintainRadius) {
      let widthMargin = 0.12;
      for (let pass = 0; pass < 3 && result.widthDeficit > 1e-5; pass++) {
        widthMargin += result.widthDeficit + 0.025;
        result = solveStationLayout(rails, requests, true, spread, nearbyRange, { ...fallback, widthMargin }, fitMargin);
      }
    }
    if (result.blocked) continue;
    if (!result.layoutLoss) return result;
    if (!best || result.layoutLoss < best.layoutLoss) best = result;
  }
  return best || result;
}

function solveStationLayout(rails, requests, final, spread, nearbyRange = Infinity, fallback = null, fitMargin = 0.12) {
  const byId = new Map(rails.map((r) => [r.id, r])),
    islands = requests.filter((r) => !r.fitExisting && r.tracks.length > 1 && byId.has(r.tracks[0]) && byId.has(r.tracks[1]));
  if (!islands.length) return { changes: [], requests };
  const seed = islands.at(-1),
    primary = byId.get(seed.tracks[0]),
    anchor = pathPose(primary.path, ((seed.start + seed.end) / 2) * primary.path.length);
  const support = Math.min(500, primary.path.length / 3),
    left = pathPose(primary.path, anchor.station - support),
    right = pathPose(primary.path, anchor.station + support);
  anchor.angle = Math.atan2(right.y - left.y, right.x - left.x);
  const allHosts = new Set(islands.flatMap((s) => s.tracks));
  const hostLateral = rails
    .filter((r) => allHosts.has(r.id))
    .map((r) => corridorHit(r.path, anchor, 2200)?.lateral)
    .filter(Number.isFinite);
  const minHostLateral = Math.min(...hostLateral),
    maxHostLateral = Math.max(...hostLateral);
  const nearbyCandidates = rails.filter(
    (r) => {
      if (allHosts.has(r.id)) return true;
      // A turnout can be an explicitly selected platform host. Exclude
      // unrelated branches only; dropping a host silently turns a solvable
      // island into the exterior-side fallback.
      if (r.feature.extensions?.railwayTurnout) return false;
      const hit = corridorHit(r.path, anchor, 2200);
      return (
        hit &&
        (nearbyRange === Infinity || !hostLateral.length ||
          (hit.lateral >= minHostLateral - nearbyRange && hit.lateral <= maxHostLateral + nearbyRange))
      );
    },
  );
  const nearby = nearbyCandidates;
  const hosts = nearby.filter((rail) => allHosts.has(rail.id));
  const reference = hosts.sort((a, b) => (fallback?.curved ? Number(fixed(b)) - Number(fixed(a)) : 0) ||
    regularity(a, anchor) - regularity(b, anchor))[0] || primary;
  const specs = islands
    .map((request) => {
      const rail = byId.get(request.tracks[0]),
        a = pathPose(rail.path, request.start * rail.path.length),
        b = pathPose(rail.path, request.end * rail.path.length);
      const station = (p) => {
        const s = pathHit(reference.path, p).station;
        return s < 1.5 ? 0 : reference.path.length - s < 1.5 ? reference.path.length : s;
      };
      const sa = station(a),
        sb = station(b),
        reversed = sb < sa;
      const other = byId.get(request.tracks[1]),
        qa = pathHit(other.path, a),
        qb = pathHit(other.path, b);
      const terminal = (s, q) =>
        Math.min(s, rail.path.length - s) < 1.5 || Math.min(q.station, other.path.length - q.station) < 1.5;
      const options = stationBodyOptions({
        ...request.options,
        radius: request.options.radius * (fallback?.radius ?? 1),
        rate: request.options.rate * (fallback?.rate ?? 1),
        length: Math.abs(sb - sa),
        terminalStart: reversed
          ? terminal(request.end * rail.path.length, qb)
          : terminal(request.start * rail.path.length, qa),
        terminalEnd: reversed
          ? terminal(request.start * rail.path.length, qa)
          : terminal(request.end * rail.path.length, qb),
        bodyShift: (request.options.bodyShift || 0) * (reversed ? -1 : 1),
      }, fallback);
      const start = Math.min(sa, sb),
        end = Math.max(sa, sb),
        mid = pathPose(reference.path, (start + end) / 2),
        ha = corridorHit(rail.path, mid, 2200),
        hb = corridorHit(other.path, mid, 2200);
      const half = request.fixedEdges?.length / 2;
      const spec = {
        ...request,
        start,
        end,
        options,
        reversed,
        pinnedEdges: half
          ? [measuredPath(request.fixedEdges.slice(0, half)), measuredPath(request.fixedEdges.slice(half).reverse())]
          : null,
      };
      const outer = [Math.max(0, start - 300), Math.min(reference.path.length, end + 300)]
        .map((s) => {
          const p = pathPose(reference.path, s),
            a = corridorHit(rail.path, p, 2200),
            b = corridorHit(other.path, p, 2200);
          return a && b ? Math.abs(a.lateral - b.lateral) : null;
        })
        .filter((v) => v != null);
      const localGap = Math.abs((hb?.lateral || 0) - (ha?.lateral || 0)) || 4.8;
      const outerGap = outer.length ? outer.reduce((a, b) => a + b, 0) / outer.length : localGap;
      const requiredGap = (options.shape === 'belly' ? options.maxWidth : options.width) +
        2 * options.clearance + fitMargin;
      // Diverging approaches may already be wider than the whole station.
      // That cannot mean the narrow platform corridor needs no widening:
      // a zero-height envelope followed by the mandatory width floor makes
      // a step at each platform end, which the fit turns into short S bends.
      // Preserve the established approach construction when it does widen.
      const baselineGap = ha && hb && localGap < requiredGap && outerGap >= requiredGap
        ? localGap : outerGap;
      spec.envelope = gapEnvelope(
        { ...spec, options: { ...options, radius: options.radius * spread, allowWiderEnds: true,
          fitMargin, widthMargin: (fallback?.widthMargin ?? 0.12) + (spread - 1) * 0.65, terminalMargin: (spread - 1) * 1.7 } },
        baselineGap,
      );
      return spec;
    })
    .filter((s) => s.end - s.start > 2);
  let windows = mergeWindows(
    specs.map((s) => ({
      start: Math.max(0, s.start - s.envelope.before),
      end: Math.min(reference.path.length, s.end + s.envelope.after),
    })),
  );
  for (let pass = 0; pass < 3; pass++) {
    const expanded = mergeWindows(
      windows.map((w) => {
        const group = specs.filter((s) => s.start <= w.end && s.end >= w.start),
          design = {
            radius: Math.max(...group.map((s) => s.options.radius)) * spread,
            rate: Math.min(...group.map((s) => s.options.rate)),
          };
        const budget = group.reduce(
            (sum, s) =>
              sum +
              Math.max(
                0,
                (s.options.shape === 'belly' ? s.options.maxWidth : s.options.width) + 2 * s.options.clearance - 4.5,
              ),
            0,
          ),
          length = approachLength(budget, design);
        return {
          start: Math.max(0, Math.min(w.start, ...group.map((s) => s.start - length))),
          end: Math.min(reference.path.length, Math.max(w.end, ...group.map((s) => s.end + length))),
        };
      }),
    );
    if (JSON.stringify(expanded) === JSON.stringify(windows)) break;
    windows = expanded;
  }
  // A short through-free yard gives the common arc solution room to use
  // both termini. Keep this attempt local on lines that run beyond the yard.
  if (spread >= 3 && windows.length === 1 && reference.path.length < 800) {
    const [window] = windows;
    const terminalReach = Math.min(200, reference.path.length * 0.3);
    if (window.start < terminalReach && reference.path.length - window.end < terminalReach) {
      window.start = 0;
      window.end = reference.path.length;
    }
  }
  const changes = [], sections = [];
  for (const window of windows) {
    const middle = pathPose(reference.path, (window.start + window.end) / 2);
    const plane = railwayPlaneAt(primary.feature, pathHit(primary.path, middle).index);
    const requestedHosts = new Set(
      specs.filter((s) => s.start <= window.end && s.end >= window.start).flatMap((s) => s.tracks),
    );
    const rank = ({ rail, hit }) => {
      const ends = [window.start, window.end].map((s) => corridorHit(rail.path, pathPose(reference.path, s), 2200));
      return ends.every(Boolean) ? (ends[0].lateral + ends[1].lateral) / 2 : hit.lateral;
    };
    const rows = nearby
      .map((rail) => ({ rail, hit: corridorHit(rail.path, middle, 2200) }))
      .filter(
        ({ rail, hit }) =>
          hit &&
          (requestedHosts.has(rail.id) || samePlane(plane, railwayPlaneAt(rail.feature, hit.index))) &&
          (requestedHosts.has(rail.id) || Math.abs(Math.cos(hit.angle - middle.angle)) > 0.75),
      )
      .sort((a, b) => rank(a) - rank(b));
    const indices = new Map(rows.map((r, i) => [r.rail.id, i]));
    const constraints = specs.filter(
      (s) => s.start <= window.end && s.end >= window.start && s.tracks.every((id) => indices.has(id)),
    );
    if (!constraints.length) continue;
    const hosts = new Set(constraints.flatMap((s) => s.tracks));
    const parallelGaps = rows.slice(1).map((row, i) => {
      if (!fallback?.conforming || fixed(row.rail) || fixed(rows[i].rail) || constraints.some(spec =>
        spec.tracks.includes(row.rail.id) && spec.tracks.includes(rows[i].rail.id))) return null;
      const gaps = [0.15, 0.5, 0.85].map(fraction => {
        const pose = pathPose(reference.path, window.start + (window.end - window.start) * fraction),
          a = corridorHit(rows[i].rail.path, pose), b = corridorHit(row.rail.path, pose);
        return a && b ? b.lateral - a.lateral : NaN;
      });
      return gaps.every(Number.isFinite) && Math.max(...gaps) - Math.min(...gaps) < 0.02 && gaps[0] < 12
        ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
    });
    const bodyStart = Math.min(...constraints.map((s) => s.start)),
      bodyEnd = Math.max(...constraints.map((s) => s.end));
    const coreStation = (bodyStart + bodyEnd) / 2,
      corePose = pathPose(reference.path, coreStation);
    const pinPlatforms = (s, pose, locked) => {
      for (const spec of constraints) {
        if (!spec.pinnedEdges || s < spec.start - 1e-4 || s > spec.end + 1e-4) continue;
        const hits = spec.pinnedEdges.map((path) => corridorHit(path, pose));
        if (hits.some((h) => !h)) continue;
        const a = indices.get(spec.tracks[0]),
          b = indices.get(spec.tracks[1]);
        if (locked[Math.min(a, b)] == null)
          locked[Math.min(a, b)] = Math.min(...hits.map((h) => h.lateral)) - spec.options.clearance;
        if (locked[Math.max(a, b)] == null)
          locked[Math.max(a, b)] = Math.max(...hits.map((h) => h.lateral)) + spec.options.clearance;
      }
    };
    const coreActual = rows.map((r) => {
      const a = corridorHit(r.rail.path, pathPose(reference.path, window.start), 2200),
        b = corridorHit(r.rail.path, pathPose(reference.path, window.end), 2200);
      return !fallback?.curved && hosts.has(r.rail.id) && a && b
        ? a.lateral + ((b.lateral - a.lateral) * (coreStation - window.start)) / (window.end - window.start)
        : (corridorHit(r.rail.path, corePose, 2200)?.lateral ?? r.hit.lateral);
    });
    const coreLocked = rows.map((r, i) =>
      fixed(r.rail) ? (corridorHit(r.rail.currentPath || r.rail.path, corePose, 2200)?.lateral ?? coreActual[i]) : null,
    );
    pinPlatforms(coreStation, corePose, coreLocked);
    const coreMinimum = rows.slice(1).map((_, i) => Math.max(0.1, parallelGaps[i] ?? Math.min(4.5, coreActual[i + 1] - coreActual[i])));
    const coreGaps = coreMinimum.slice();
    const coreMaximum = fallback?.conforming ? parallelGaps.map(gap => gap ?? Infinity) : null;
    const corePreferred = coreActual.slice();
    for (const spec of constraints) {
      const a = indices.get(spec.tracks[0]),
        b = indices.get(spec.tracks[1]),
        i = Math.min(a, b);
      if (Math.abs(a - b) !== 1) continue;
      if (coreLocked[i] == null || coreLocked[i + 1] == null) {
        coreGaps[i] = Math.max(coreGaps[i], spec.envelope.gap(coreStation, coreActual[i + 1] - coreActual[i]));
        if (coreMaximum && coreStation >= spec.start && coreStation <= spec.end) coreMaximum[i] = spec.envelope.peakGap;
        if (spec.options.shape !== 'belly' && coreStation >= spec.start && coreStation <= spec.end)
          limitHostGap(corePreferred, coreLocked, i, spec.envelope.peakGap);
        if (spec.options.shape === 'belly' && coreStation >= spec.start && coreStation <= spec.end)
          coreMinimum[i] = Math.max(coreMinimum[i], spec.options.minWidth + 2 * spec.options.clearance);
      }
    }
    const core = separate(corePreferred, coreLocked, coreGaps, coreMinimum, coreMaximum);
    const localOffset = (i, s) => {
      let offset = 0;
      for (const spec of constraints) {
        const a = indices.get(spec.tracks[0]),
          b = indices.get(spec.tracks[1]),
          lo = Math.min(a, b),
          hi = Math.max(a, b);
        if (hi - lo !== 1 || (i !== lo && i !== hi) || coreLocked[i] != null) continue;
        const amount = spec.envelope.gap(s, coreActual[hi] - coreActual[lo]) - (coreActual[hi] - coreActual[lo]);
        offset += (i === lo ? -1 : 1) * amount * (coreLocked[i === lo ? hi : lo] != null ? 1 : 0.5);
      }
      return offset;
    };
    const design = {
      radius: Math.max(...constraints.map((s) => s.options.radius)),
      rate: Math.min(...constraints.map((s) => s.options.rate)),
    };
    const deltas = rows.map((r, i) => core[i] - coreActual[i] - localOffset(i, coreStation));
    // A common lead-in interval keeps adjacent tracks together. Giving every
    // rail an independent departure point creates unrelated short S bends.
    const commonLength = Math.max(
      ...deltas.map((delta) => (Math.abs(delta) > 0.005 ? approachLength(delta, { ...design, radius: design.radius * spread }) : 0)),
    );
    const shifts = rows.map((r, i) => {
      const delta = deltas[i],
        length = Math.abs(delta) > 0.005 ? commonLength : 0;
      const left = Math.min(length, bodyStart),
        right = Math.min(length, reference.path.length - bodyEnd),
        before = left ? eulerShift(left, delta) : null,
        after = right ? eulerShift(right, delta) : null;
      return {
        delta,
        length,
        at(s) {
          return !length
            ? 0
            : s < bodyStart
              ? before
                ? delta * before.fraction((s - bodyStart + left) / left)
                : delta
              : s > bodyEnd
                ? after
                  ? delta * (1 - after.fraction((s - bodyEnd) / right))
                  : delta
                : delta;
        },
      };
    });
    const longest = Math.max(...shifts.map((s) => s.length));
    window.start = Math.max(0, Math.min(window.start, bodyStart - longest));
    window.end = Math.min(reference.path.length, Math.max(window.end, bodyEnd + longest));
    const stations = new Set([window.start, window.end, ...constraints.flatMap((s) => [s.start, s.end])]);
    for (const { rail } of rows)
      for (const endpoint of [rail.path.segments[0].a, rail.path.segments.at(-1).b]) {
        const s = pathHit(reference.path, endpoint).station;
        if (s > window.start && s < window.end) stations.add(s);
      }
    const count = Math.max(24, Math.ceil((window.end - window.start) / (fallback?.sampled ? 3 : 8)));
    for (let i = 0; i <= count; i++) stations.add(window.start + ((window.end - window.start) * i) / count);
    const targets = rows.map(() => []);
    const bodyRanges = constraints.map((s) => s.options.shape === 'belly'
      ? equalWidthRange(s.end - s.start, s.options)
      : { start: 0, end: s.end - s.start });
    for (const [i, range] of bodyRanges.entries()) {
      for (const at of [range.start, (range.start + range.end) / 2, range.end]) stations.add(constraints[i].start + at);
    }
    const plateau = [
      pathPose(reference.path, Math.min(...constraints.map((s, i) => s.start + bodyRanges[i].start))),
      pathPose(reference.path, Math.max(...constraints.map((s, i) => s.start + bodyRanges[i].end))),
    ];
    const endpoints = rows.map(({ rail }) =>
      [window.start, window.end].map((s) => corridorHit(rail.path, pathPose(reference.path, s), 2200)),
    );
    for (const s of [...stations].sort((a, b) => a - b)) {
      const pose = pathPose(reference.path, s),
        hits = rows.map(({ rail }) => corridorHit(rail.path, pose, 2200));
      const actual = hits.map((h, i) => h?.lateral ?? rows[i].hit.lateral);
      const preferred = rows.map((row, i) => {
        const [a, b] = endpoints[i];
        const baseline =
          !fallback?.curved && hosts.has(row.rail.id) && a && b
            ? a.lateral + ((b.lateral - a.lateral) * (s - window.start)) / (window.end - window.start)
            : actual[i];
        return baseline + shifts[i].at(s) + localOffset(i, s);
      });
      const locked = rows.map(({ rail }, i) =>
        fixed(rail) ? (corridorHit(rail.currentPath || rail.path, pose, 2200)?.lateral ?? actual[i]) : null,
      );
      pinPlatforms(s, pose, locked);
      const minimum = rows.slice(1).map((_, i) => Math.max(0.1, parallelGaps[i] ?? Math.min(4.5, actual[i + 1] - actual[i])));
      const gaps = minimum.map((gap, i) => gap + (spread - 1) * Math.min(0.5, Math.max(
        Math.abs(preferred[i] - actual[i]), Math.abs(preferred[i + 1] - actual[i + 1]),
      ) * 0.15));
      const maximum = fallback?.conforming ? parallelGaps.map(gap => gap ?? Infinity) : null;
      for (const spec of constraints) {
        const a = indices.get(spec.tracks[0]),
          b = indices.get(spec.tracks[1]),
          i = Math.min(a, b);
        if (Math.abs(a - b) !== 1 || !hits[a] || !hits[b]) continue;
        const ordinary = coreActual[i + 1] - coreActual[i];
        const wanted =
          locked[i] != null && locked[i + 1] != null ? locked[i + 1] - locked[i] : spec.envelope.gap(s, ordinary);
        gaps[i] = Math.max(gaps[i], wanted);
        if (s >= spec.start && s <= spec.end && (locked[i] == null || locked[i + 1] == null)) {
          if (maximum) maximum[i] = spec.envelope.peakGap;
          const body = equalWidthRange(spec.end - spec.start, spec.options);
          const fullWidth = s >= spec.start + body.start - 1e-7 && s <= spec.start + body.end + 1e-7;
          const width = spec.options.shape !== 'belly' ? spec.options.width :
            fullWidth ? spec.options.maxWidth : spec.options.minWidth;
          minimum[i] = Math.max(minimum[i], width + 2 * spec.options.clearance);
        }
      }
      const solved = separate(preferred, locked, gaps, minimum, maximum);
      for (let i = 0; i < rows.length; i++)
        if (hits[i]) {
          const [a, b] = endpoints[i],
            sourceStation =
              !fallback?.curved && hosts.has(rows[i].rail.id) && a && b
                ? a.station + ((b.station - a.station) * (s - window.start)) / (window.end - window.start)
                : hits[i].station;
          const point = shift(pose, solved[i]),
            projection = hits[i].endProjection || 0;
          point.x += projection * Math.cos(pose.angle);
          point.y += projection * Math.sin(pose.angle);
          targets[i].push({ ...point, sourceStation });
        }
    }
    for (const [i, { rail }] of rows.entries()) {
      const ps = targets[i].sort((a, b) => a.sourceStation - b.sourceStation);
      if (fixed(rail) || ps.length < 3) continue;
      const start = ps[0], end = ps.at(-1);
      const toTerminal = Math.min(26, rail.path.length / 12);
      for (const [point, terminal] of [[start, 0], [end, rail.path.length]]) {
        if (Math.abs(point.sourceStation - terminal) > toTerminal) continue;
        const old = pathPose(rail.path, point.sourceStation), tip = pathPose(rail.path, terminal);
        point.x += tip.x - old.x;
        point.y += tip.y - old.y;
        point.sourceStation = terminal;
      }
    }
    let openBank;
    if (final && spread >= 3 && !fallback?.curved) {
      const at = middle.station, span = Math.min(60, at, reference.path.length - at);
      const a = pathPose(reference.path, at - span), b = pathPose(reference.path, at + span);
      const denominator = distance(a, middle) * distance(b, middle) * distance(a, b);
      const curvature = denominator ? 2 * ((middle.x - a.x) * (b.y - middle.y) - (middle.y - a.y) * (b.x - middle.x)) / denominator : 0;
      const axis = { ...middle, angle: Math.atan2(b.y - a.y, b.x - a.x) };
      const minimum = coreMinimum.slice();
      const platformGaps = new Set();
      for (const spec of constraints) {
        if (spec.options.shape !== 'belly') continue;
        const a = indices.get(spec.tracks[0]), b = indices.get(spec.tracks[1]), index = Math.min(a, b);
        if (Math.abs(a - b) === 1) {
          minimum[index] = Math.max(minimum[index], spec.options.minWidth + 2 * spec.options.clearance + 0.25);
          platformGaps.add(index);
        }
      }
      openBank = openStationArcBank(rows, targets, axis, curvature, core.map((offset) => shift(corePose, offset)), minimum, platformGaps, design);
    }
    if (final) sections.push({ window, rows });
    const windowChanges = [];
    for (const [i, { rail }] of rows.entries()) {
      const ps = targets[i];
      if (fixed(rail) || ps.length < 3) continue;
      const start = ps[0], end = ps.at(-1);
      const from = start.sourceStation, to = end.sourceStation;
      const changed = ps.some((p) => distance(p, pathPose(rail.path, p.sourceStation)) > 0.005);
      if (!changed) continue;
      // Positions outside this small corridor are copied verbatim. Fitting
      // work and its knot count depend on the station, not the whole railway.
      const startAngle = from > 1e-5 ? pathPose(rail.path, from).angle : undefined;
      const endAngle = to < rail.path.length - 1e-5 ? pathPose(rail.path, to).angle : undefined;
      if (startAngle != null) Object.assign(ps[0], pathPose(rail.path, from));
      if (endAngle != null) Object.assign(ps.at(-1), pathPose(rail.path, to));
      const smoothFit = Math.abs(wrapAngle(pathPose(rail.path, to).angle - pathPose(rail.path, from).angle)) < 1;
      let bankWidth = 0;
      if (fallback?.maintainRadius) {
        for (let j = i - 1; j >= 0 && parallelGaps[j] != null; j--) bankWidth += parallelGaps[j];
        for (let j = i; j < parallelGaps.length && parallelGaps[j] != null; j++) bankWidth += parallelGaps[j];
      }
      const fitDesign = { ...design, radius: design.radius + bankWidth };
      let minimumRadius = fitDesign.radius * 1.025;
      if (fallback?.conforming && !fallback.maintainRadius) {
        // The existing railway may already turn more tightly than the lead
        // design. Bound the added curvature instead of flattening that bend
        // and moving the platform-facing track away from its locked partner.
        const curvaturePath = rail.currentPath || rail.path;
        const base = Array.from({ length: 33 }, (_, j) => pathPose(curvaturePath,
          (from + (to - from) * j / 32) / rail.path.length * curvaturePath.length));
        let curvature = 0;
        for (let j = 1; j < base.length - 1; j++) {
          const a = base[j - 1], b = base[j], c = base[j + 1],
            denominator = distance(a, b) * distance(b, c) * distance(a, c);
          if (denominator > 1e-9) curvature = Math.max(curvature,
            2 * Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) / denominator);
        }
        minimumRadius = 1 / (curvature + 1 / fitDesign.radius);
      }
      // Give the sampled coordinates a small radius allowance so the
      // displayed rail still follows the specified radius at map scale.
      const straight = final && straightStationLead(rail, from, to, plateau, shift(corePose, core[i]), fitDesign);
      // A free end can already have moved with a previously widened bank.
      // A new analytic lead must meet the jointly solved end positions too;
      // otherwise its cropped tail can run into the neighboring locked rail.
      const straightFits = straight && (!fallback?.conforming || distance(straight.points[0], ps[0]) < 0.02 &&
        distance(straight.points.at(-1), ps.at(-1)) < 0.02);
      let alignment = final ? openBank?.get(rail.id) || (straightFits && straight) || stationCurve(ps, {
        sampleError: 0.002, minimumRadius,
        maximumRate: fallback?.conforming && !fallback?.maintainRadius ? undefined : design.rate * 1e-6,
        smoothness: fallback?.conforming ? (fallback.fairness ?? 20) : fallback?.sampled && smoothFit ? 8000 : 0.5, startAngle, endAngle,
      }) : null;
      const endPiece = alignment?.pieces.at(-1);
      const finalAngle = alignment?.endHeading ?? (endPiece && endPiece.heading + (endPiece.k0 + endPiece.k1) * endPiece.length / 2);
      if (alignment && (
          (startAngle != null && (distance(alignment.points[0], ps[0]) > 0.02 || Math.abs(wrapAngle(alignment.pieces[0].heading - startAngle)) > 0.001)) ||
          (endAngle != null && (distance(alignment.points.at(-1), ps.at(-1)) > 0.02 || Math.abs(wrapAngle(finalAngle - endAngle)) > 0.001))))
        if (fallback?.sampled && !fallback?.maintainRadius) alignment = null;
        else return { changes: [], requests, failure: 'lead', blocked: '当前范围内无法生成满足引线半径的平顺线形，请留出更长的引线空间' };
      if (fallback?.sampled && !fallback?.conforming && hosts.has(rail.id) && !smoothFit) alignment = null;
      const local = alignment?.points || ps;
      const prefix = rail.points.filter(
        (p, j) => j < rail.path.segments.length && rail.path.segments[j]?.station < from - 1e-5,
      );
      const suffix = rail.points.filter((p, j) =>
        j === rail.points.length - 1
          ? to < rail.path.length - 1e-5
          : (rail.path.segments[j]?.station ?? Infinity) > to + 1e-5,
      );
      const change = {
        id: rail.id,
        points: [...prefix, ...local, ...suffix],
        alignment,
        local: { from, to, points: local, pieces: alignment?.pieces || [] },
        rail,
      };
      changes.push(change);
      windowChanges.push(change);
    }
    if (fallback?.sampled) {
      const byChange = new Map(windowChanges.map((change) => [change.id, change]));
      const platformBetween = (i) => constraints.some((spec) => {
        const a = indices.get(spec.tracks[0]), b = indices.get(spec.tracks[1]);
        return Math.min(a, b) === i && Math.abs(a - b) === 1;
      });
      // Fit the platform-facing rail once, then offset the rest of its
      // moving bank. Do not give each parallel running track another fit.
      for (let first = 0; first < rows.length;) {
        if (!byChange.has(rows[first].rail.id)) { first++; continue; }
        let last = first + 1;
        while (last < rows.length && byChange.has(rows[last].rail.id) && !platformBetween(last - 1) &&
          rows[last].hit.lateral - rows[last - 1].hit.lateral < 12) last++;
        const bank = rows.slice(first, last);
        first = last;
        if (bank.length < 2) continue;
        const leader = bank.find(({ rail }) => hosts.has(rail.id) && byChange.get(rail.id).alignment);
        if (!leader) continue;
        const source = byChange.get(leader.rail.id);
        for (const { rail } of bank) {
          if (rail.id === leader.rail.id) continue;
          const change = byChange.get(rail.id);
          const offsets = [0.15, 0.5, 0.85].map((fraction) => {
            const s = source.local.from + (source.local.to - source.local.from) * fraction;
            return corridorHit(rail.path, pathPose(leader.rail.path, s), 100)?.lateral;
          });
          if (offsets.some((v) => !Number.isFinite(v)) || Math.max(...offsets) - Math.min(...offsets) > 0.02) continue;
          const alignment = offsetStationCurve(source.alignment, offsets.reduce((a, b) => a + b, 0) / offsets.length);
          if (!alignment) continue;
          const a = pathPose(rail.path, change.local.from), b = pathPose(rail.path, change.local.to);
          if ((change.local.from > 1e-5 && distance(a, alignment.points[0]) > 0.03) ||
              (change.local.to < rail.path.length - 1e-5 && distance(b, alignment.points.at(-1)) > 0.03)) continue;
          const prefix = change.points.slice(0, change.points.indexOf(change.local.points[0]));
          const suffix = change.points.slice(change.points.lastIndexOf(change.local.points.at(-1)) + 1);
          change.points = [...prefix, ...alignment.points, ...suffix];
          change.alignment = alignment;
          change.local = { ...change.local, points: alignment.points, pieces: alignment.pieces };
        }
      }
    }
  }
  const grouped = new Map();
  for (const change of changes) {
    if (!grouped.has(change.id)) grouped.set(change.id, []);
    grouped.get(change.id).push(change);
  }
  const combined = [];
  for (const group of grouped.values()) {
    if (group.length === 1) {
      combined.push(group[0]);
      continue;
    }
    group.sort((a, b) => a.local.from - b.local.from);
    const rail = group[0].rail,
      points = [];
    let station = 0,
      next = 0;
    for (let i = 0; i < rail.points.length; i++) {
      if (i) station += distance(rail.points[i - 1], rail.points[i]);
      while (next < group.length && group[next].local.from <= station) {
        points.push(...group[next].local.points);
        next++;
      }
      if (!group.some((c) => station >= c.local.from - 1e-5 && station <= c.local.to + 1e-5))
        points.push(rail.points[i]);
    }
    while (next < group.length) points.push(...group[next++].local.points);
    combined.push({
      ...group[0],
      alignment: null,
      points,
      local: {
        from: group[0].local.from,
        to: group.at(-1).local.to,
        points: group.flatMap((c) => c.local.points),
        ranges: group.map((c) => c.local),
      },
    });
  }
  let terminalWidthLoss = 0, spacingLoss = 0;
  const bodyRanges = new Map();
  if (final) {
    const paths = new Map(rails.map((rail) => [rail.id, { ...rail, path: fixed(rail) ? rail.currentPath || rail.path : rail.path }]));
    for (const change of combined) paths.set(change.id, { ...change.rail, path: measuredPath(change.points) });
    const changed = new Set(combined.map((change) => change.id));
    const connections = new Map();
    for (const { window, rows } of sections) {
      const count = Math.max(1, Math.ceil((window.end - window.start) / 5));
      for (let i = 0; i <= count; i++) {
        const pose = pathPose(reference.path, window.start + (window.end - window.start) * i / count);
        let previous;
        for (const { rail } of rows) {
          const old = corridorHit(rail.path, pose);
          const next = old && corridorHit(paths.get(rail.id).path, pose);
          if (!next) continue;
          if (previous && (changed.has(rail.id) || changed.has(previous.rail.id))) {
            const pair = previous.rail.id + '/' + rail.id;
            if (!connections.has(pair)) {
              const nodeIds = new Set(previous.rail.feature.nodes);
              connections.set(pair, rail.feature.nodes.some((id) => nodeIds.has(id)));
            }
            const before = old.lateral - previous.old.lateral;
            const after = next.lateral - previous.next.lateral;
            if (!connections.get(pair) && before > 0.2) {
              const floor = Math.min(3.5, before * 0.85) * (fallback?.spacing ?? 1);
              if (after < floor && !(fallback?.sampled && rails.every((rail) => !fixed(rail))))
                return { changes: [], requests, blocked: '当前引线空间无法保持相邻股道间距' };
              spacingLoss = Math.max(spacingLoss, Math.min(4.5, before) - 0.45 - after);
            }
          }
          previous = { rail, old, next };
        }
      }
    }
    for (const request of islands) {
      if (request.fixedEdges) continue;
      const first = paths.get(request.tracks[0]), second = paths.get(request.tracks[1]), base = byId.get(first.id);
      const at = (fraction) => {
        const pose = pathPose(base.path, fraction * base.path.length);
        return (transverseHit(first.path, pose, 2200) || pathHit(first.path, pose)).station;
      };
      const options = stationBodyOptions(request.options, fallback);
      const surface = platformSurface({ first, second, side: request.side }, options,
        { start: at(request.start), end: at(request.end) });
      if (!stationWidthFits(surface, options)) {
        const range = fallback?.fitBody && fitStationBody(surface, options);
        const minimumWidth = options.shape === 'belly' ? options.minWidth : options.width;
        if (!range && !(fallback?.sampled && rails.every((rail) => !fixed(rail)) && surface?.width?.every(width => width >= minimumWidth - 1e-5)))
          return { changes: [], requests, failure: 'width',
            widthDeficit: surface ? Math.max(0, minimumWidth - Math.min(...surface.width)) : 0,
            blocked: '现有轨道与引线空间无法满足站台宽度' };
        bodyRanges.set(request.id, range);
      }
      if (options.shape !== 'belly') continue;
      const endCount = Math.max(2, Math.round(surface.width.length * request.options.bodyLength / Math.max(surface.length, 1)));
      const terminalLoss = (widths) => Math.max(0,
        Math.min(request.options.maxWidth, Math.max(...widths.slice(0, endCount))) - widths[0] - 0.35);
      if (request.options.terminalStart) terminalWidthLoss += terminalLoss(surface.width);
      if (request.options.terminalEnd) terminalWidthLoss += terminalLoss(surface.width.slice().reverse());
    }
  }
  return { changes: combined, requests, specs, windows, reference, bodyRanges, layoutLoss: terminalWidthLoss + 2 * spacingLoss };
}

