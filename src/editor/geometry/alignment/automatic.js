import { distance, sampleAlignment, validateAlignment, wrapAngle } from './alignment.js';
import { measuredPath, pathPose } from './turnout.js';
import { routePointErrors, railwayEndHeadings, railwayHeadingError, railwayRouteWithContacts } from './route-plan.js';
import { railwayBendEvidence, preservesRailwayBends } from './intent.js';
import { intervalFit } from './segmentation.js';

function samples(points, count = 320) {
  const path = measuredPath(points);
  const size = Math.max(2, Math.min(count, Math.ceil(path.length / 2) + 1));
  return Array.from({ length: size }, (_, i) => pathPose(path, path.length * i / (size - 1)));
}

function sketchUncertainty(points) {
  if (points.length < 5) return 0;
  const residuals = [];
  const stride = Math.max(1, Math.floor(points.length / 160));
  for (let first = 0; first + 4 < points.length; first += stride) {
    const ps = points.slice(first, first + 5), weights = ps.map(() => 1 / Math.sqrt(5));
    const curvatures = ps.slice(1, -1).map((b, i) => {
      const a = ps[i], c = ps[i + 2];
      return 2 * ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) /
        (distance(a, b) * distance(b, c) * distance(a, c) || 1);
    });
    const turns = ps.slice(1, -1).map((b, i) => {
      const a = ps[i], c = ps[i + 2];
      return wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
    });
    // A junction between a tangent and a curve, or a genuine reverse bend,
    // is geometry rather than drawing uncertainty. Only measure coherent
    // circular windows, or dense alternating micro-jitter on a straight.
    const coherent = curvatures.every((k) => k * curvatures[0] > 0) &&
      Math.max(...curvatures.map(Math.abs)) < 3 * Math.min(...curvatures.map(Math.abs));
    const microJitter = turns.every((turn) => Math.abs(turn) < 0.3) &&
      turns[0] * turns[1] < 0 && turns[1] * turns[2] < 0;
    if (!coherent && !microJitter) continue;
    const line = intervalFit(ps, weights, 0, 4, false), circle = intervalFit(ps, weights, 0, 4, true);
    const cost = Math.min(line?.cost ?? Infinity, circle?.cost ?? Infinity);
    if (Number.isFinite(cost)) residuals.push(Math.sqrt(cost));
  }
  residuals.sort((a, b) => a - b);
  return (residuals[Math.floor(residuals.length * 0.5)] || 0) * 1.5;
}

// All models are measured in the same units against the same observations.
// Sampling by station keeps extra hand-drawn vertices from changing the score.
export function railwayCandidateQuality(raw, alignment, options, noise = 0) {
  const precision = Math.max(0.2, Math.min(3, options.minimumRadius * 0.003), noise * 2);
  const source = samples(raw), fitted = sampleAlignment(alignment, Math.max(0.025, precision / 5), 3200);
  const forward = routePointErrors(source, fitted), backward = routePointErrors(samples(fitted), raw);
  const errors = [...forward, ...backward].sort((a, b) => a - b);
  const rms = Math.sqrt(errors.reduce((sum, d) => sum + d * d, 0) / errors.length);
  const p95 = errors[Math.floor((errors.length - 1) * 0.95)], max = errors.at(-1);
  const pieces = alignment.pieces.filter((p) => p.type !== 'spiral' && p.length > 0.01);
  const price = Math.max(0.5, Math.min(5, options.minimumRadius * 0.005), noise) * 0.8;
  let redundant = 0, short = 0, shallow = 0, straightEquivalent = 0;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const minimumLength = Math.max(3, Math.min(30, options.minimumRadius * 0.035));
    short += Math.max(0, 1 - p.length / minimumLength);
    if (p.type !== 'arc') continue;
    const radius = 1 / Math.abs(p.k0), sweep = Math.abs(p.k0 * p.length);
    const sagitta = radius * (1 - Math.cos(sweep / 2));
    // A very large-radius, short-sweep arc is visually and operationally a
    // straight.  Keeping it as a separate curve makes the result look more
    // complicated without improving the route.  Use both an absolute
    // tolerance and a small fraction of the piece length so this remains
    // scale-aware for long real-world traces.
    // A broad, shallow arc is visually indistinguishable from a tangent over
    // this span.  Treat it as a straight-equivalent even when its radius is
    // only a few times the requested minimum; otherwise the planner can win
    // by inserting a mathematically curved segment that has no design value.
    const straightThreshold = Math.max(precision * 4, p.length * 0.005);
    if (sagitta <= straightThreshold && radius > options.minimumRadius * 2) {
      straightEquivalent += Math.max(0.5, 1 - sagitta / Math.max(1e-9, straightThreshold));
      shallow += Math.max(0, 1 - sagitta / Math.max(1e-9, precision * 4));
    } else if (radius > options.minimumRadius * 2 && sweep < 0.3) {
      // A short, low-deflection arc is normally a curved substitute for a
      // tangent.  It is especially common when the partition solver settles
      // in a local optimum. Keep the arc only when its measured sagitta is
      // large enough to carry real route intent.
      shallow += Math.max(0.25, 1 - Math.min(1, sweep / 0.3));
    }
    // A minimum-radius arc that lasts only a few metres is the other common
    // local-optimum artefact. It is a corner fillet, not a railway curve;
    // charge it even though its radius itself is within the warning limit.
    if (sweep < 0.1 && p.length < minimumLength) shallow += 10;
    // Two nearly equal same-hand circles separated only by a short transition
    // usually describe one circle, not two independent railway curves.
    let j = i + 1;
    if (pieces[j]?.type === 'line' && pieces[j].length <= Math.max(options.minimumTangent * 1.2, minimumLength)) j++;
    const next = pieces[j];
    if (!next || next.type !== 'arc' || next.k0 * p.k0 <= 0) continue;
    const difference = Math.abs(next.k0 - p.k0) / Math.max(Math.abs(next.k0), Math.abs(p.k0));
    const gap = next.station - p.station - p.length;
    if (gap <= Math.max(options.minimumTangent * 1.5, minimumLength * 3))
      redundant += Math.max(0, 1 - difference / 0.15);
  }
  const excess = (d) => Math.max(0, d - precision);
  const fit = excess(rms) + excess(p95) * 0.35 + excess(max) * 0.25;
  // Survey traces with sub-metre precision should spend their error budget on
  // geometry before trading it for fewer pieces.  Noisy hand traces still get
  // a meaningful model-size penalty, so this does not turn jitter into dozens
  // of tiny curves.
  const complexityScale = Math.max(0.25, Math.min(1, precision / 2));
  const complexity = complexityScale * price *
    // Straight-equivalent arcs are more harmful than an ordinary extra
    // segment: they create a false change of curvature while buying almost no
    // positional accuracy.  Price them strongly enough that a real line-based
    // candidate wins whenever it stays within the same error budget.
    (pieces.length + redundant * 6 + short * 2 + shallow * 3 + straightEquivalent * 3);
  const headings = railwayHeadingError(alignment, railwayEndHeadings(raw)) * Math.max(3, Math.min(30, options.minimumRadius * 0.04));
  // Keep geometric departure primary.  A simpler model is useful only when
  // it remains close to the source; otherwise a long straight replacement can
  // beat a real bend merely because its piece count is smaller.
  const score = fit * 2 + complexity + headings;
  return { score, rms, p95, max, pieces: pieces.length, redundant, short, shallow, straightEquivalent, precision };
}

export function fitAutomaticRailway(raw, value, solve, prepare) {
  const options = { ...value, overview: 0.35 };
  const closed = raw.length > 2 && distance(raw[0], raw.at(-1)) < 0.01;
  let sketch;
  try { sketch = closed ? { observations: raw, noiseScale: 0 } : prepare(raw, { ...options, groupObservations: true }); }
  catch { return solve(raw, { ...value, overview: 0.35 }); }
  sketch.noiseScale = Math.max(sketch.noiseScale, Math.min(options.minimumRadius * 0.02, sketchUncertainty(raw)));
  const observations = sketch.reversed ? sketch.observations.slice().reverse() : sketch.observations;
  const bends = closed ? [] : railwayBendEvidence(raw, options, sketch.noiseScale);
  const candidates = [], began = performance.now();
  // These are search strategies, not user preferences. The final comparison
  // never uses the solver's differently scaled internal objective values.
  const searches = [{ overview: 0.35 }, { overview: 0.03 }, { overview: 0.85 }];
  if (raw.length > 4 && raw.length <= 60 && !value._partitioned) searches.push({ overview: 0.65, _partitioned: true });
  if (raw.length <= 60) searches.push({ overview: 0.03, _automatic: false });
  for (const search of searches) {
    let result;
    try {
      result = solve(raw, { ...value, ...search, _observationNoise: sketch.noiseScale });
      validateAlignment(result, result.options);
    } catch {
      if (performance.now() - began > 5500) break;
      continue;
    }
    if (result.reused) return { ...result, selection: { method: 'automatic', reused: true, candidates: 1 } };
    const quality = railwayCandidateQuality(observations, result, options, sketch.noiseScale);
    const preservesBends = closed || preservesRailwayBends(result, bends, sketch.noiseScale);
    candidates.push({ result, quality, preservesBends });
    if (closed || (quality.max < 0.05 && quality.pieces === 1) || performance.now() - began > 5500) break;
  }
  if (!candidates.length) {
    const result = railwayRouteWithContacts(raw, options, value.constraints);
    return { ...result, selection: { method: 'automatic', recovery: true, candidates: 0 } };
  }
  const faithful = candidates.filter((c) => c.preservesBends);
  const eligible = faithful.length ? faithful : candidates;
  eligible.sort((a, b) => a.quality.score - b.quality.score || a.quality.pieces - b.quality.pieces);
  const best = eligible[0];
  return {
    ...best.result,
    selection: {
      method: 'automatic',
      ...best.quality,
      candidates: candidates.map((c) => ({ ...c.quality, preservesBends: c.preservesBends, selected: c === best })),
    },
  };
}
