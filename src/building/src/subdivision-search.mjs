import { polygonArea, polygonCentroid, selfIntersects } from './geometry.mjs';

const unit = (random) => Math.max(0, Math.min(0.999999999, Number(random()) || 0));
function sample(items, score, random, temperature = 0.14) {
  if (!items.length) return null;
  const costs = items.map(score),
    best = Math.min(...costs),
    weights = costs.map((c) => Math.exp(-(c - best) / temperature));
  let pick = unit(random) * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    pick -= weights[i];
    if (pick <= 0) return items[i];
  }
  return items.at(-1);
}
const key = (rings) =>
  rings
    .map((r) => {
      const p = polygonCentroid(r);
      return `${p.x.toFixed(2)}:${p.y.toFixed(2)}:${polygonArea(r).toFixed(1)}`;
    })
    .sort()
    .join('|');

// Geometry exploration has a separate, cheap budget. Only the chosen few
// plans enter expensive source registration; a seed changes real seams and
// mixed subdivision depths, rather than just changing their building ids.
export function searchSubdivisions(
  targetRing,
  { prototypes, roads, frameOf, cueOf, clipByLine, reflexCount, lanePlans, random, limits },
) {
  const originalArea = polygonArea(targetRing),
    stats = new WeakMap();
  const rarity = (ring) => {
    if (stats.has(ring)) return stats.get(ring);
    const f = frameOf(ring),
      size = polygonArea(ring),
      envelope = size / Math.max(1, f.area);
    const result =
      Math.min(
        ...prototypes.map((p) => {
          const mismatch = Math.min(...p.areaSamples.map((a) => Math.abs(Math.log((size + 1) / (a + 1)))));
          return (
            Math.abs(Math.log((f.aspect + 0.1) / (p.stats.aspect + 0.1))) * 0.45 +
            Math.abs(envelope - p.stats.shapeEnvelope) * 0.65 +
            mismatch * 0.06 +
            Math.max(0, mismatch - 0.57) * 0.22 +
            0.09 / Math.sqrt(p.commonCount)
          );
        }),
      ) +
      reflexCount(cueOf(ring)) * 0.06;
    stats.set(ring, result);
    return result;
  };
  const cost = (rings) =>
    rings.reduce((n, r) => n + (rarity(r) * polygonArea(r)) / originalArea, 0) + Math.max(0, rings.length - 1) * 0.018;
  const lanes = typeof lanePlans === 'function' ? lanePlans(cost) : lanePlans;
  const areas = prototypes.flatMap((p) => p.areaSamples).sort((a, b) => a - b),
    minimum = Math.max(120, Math.min(originalArea * 0.025, areas[Math.floor(areas.length * 0.2)] * 0.56));
  const splits = (ring) => {
    const cue = cueOf(ring),
      f = frameOf(ring),
      axes = [f.angle + Math.PI / 2, f.angle],
      candidates = [];
    const add = (angle, position, priority, kind) => {
      if (candidates.some((c) => Math.abs(Math.sin(c.angle - angle)) < 0.03 && Math.abs(c.position - position) < 0.25))
        return;
      candidates.push({ angle, position, priority, kind });
    };
    // Both primary frame directions are kept before sampled curved edges can
    // occupy all axis slots. A third direction follows a real oblique edge.
    const oblique = cue
      .slice(1)
      .map((b, i) => ({
        angle: Math.atan2(b.y - cue[i].y, b.x - cue[i].x) + Math.PI / 2,
        length: Math.hypot(b.x - cue[i].x, b.y - cue[i].y),
      }))
      .filter((e) => axes.every((a) => Math.abs(Math.sin(e.angle - a)) > 0.25))
      .sort((a, b) => b.length - a.length);
    if (oblique.length) axes.push(sample(oblique, (e) => -Math.log(e.length), random, 0.6).angle);
    const sign = Math.sign(cue.slice(1).reduce((n, b, i) => n + cue[i].x * b.y - b.x * cue[i].y, 0)) || 1;
    for (const angle of axes) {
      const nx = Math.cos(angle),
        ny = Math.sin(angle),
        values = cue.map((p) => p.x * nx + p.y * ny),
        lo = Math.min(...values),
        hi = Math.max(...values),
        span = hi - lo;
      for (const road of roads) {
        const a = road.points?.[0],
          b = road.points?.at(-1);
        if (!a || !b) continue;
        const normal = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
        if (Math.abs(Math.sin(normal - angle)) < 0.08)
          add(angle, ((a.x + b.x) * nx + (a.y + b.y) * ny) / 2, -2, 'road');
      }
      for (let i = 0; i < cue.length - 1; i++) {
        const a = cue[(i + cue.length - 2) % (cue.length - 1)],
          b = cue[i],
          c = cue[(i + 1) % (cue.length - 1)];
        if (((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) * sign < 0)
          add(angle, b.x * nx + b.y * ny, -1, 'reflex');
      }
      // Actual catalogue area ratios produce unequal cuts. The square root of
      // those areas previously pulled almost every proposal towards the middle.
      for (let i = 0; i < 4; i++) {
        const a = prototypes[Math.floor(unit(random) * prototypes.length)],
          b = prototypes[Math.floor(unit(random) * prototypes.length)],
          aa = a.areaSamples[Math.floor(unit(random) * a.areaSamples.length)],
          bb = b.areaSamples[Math.floor(unit(random) * b.areaSamples.length)],
          fraction = Math.max(0.18, Math.min(0.82, aa / (aa + bb) + (unit(random) - 0.5) * 0.06));
        add(angle, lo + span * fraction, 0.1, 'source');
      }
      for (const fraction of [0.3, 0.5, 0.7]) add(angle, lo + span * fraction, 0.2, 'regular');
    }
    const structural = candidates
        .filter((c) => c.priority < 0)
        .sort((a, b) => a.priority - b.priority)
        .slice(0, 4),
      other = candidates.filter((c) => !structural.includes(c)),
      chosen = [...structural];
    while (chosen.length < limits.splitCutsPerPiece && other.length) {
      const c = sample(other, (v) => v.priority, random, 0.25);
      chosen.push(c);
      other.splice(other.indexOf(c), 1);
    }
    return chosen.flatMap((c) => {
      const normal = { x: Math.cos(c.angle), y: Math.sin(c.angle) },
        a = clipByLine(ring, normal, c.position, false),
        b = clipByLine(ring, normal, c.position, true);
      if (
        a.length < 4 ||
        b.length < 4 ||
        selfIntersects(a) ||
        selfIntersects(b) ||
        Math.min(polygonArea(a), polygonArea(b)) < minimum
      )
        return [];
      return [{ rings: [a, b], axisAngle: c.angle, cut: c.position, priority: c.priority }];
    });
  };
  let beam = lanes.length ? lanes : [{ rings: [targetRing], parts: 1, splitLevels: [], cost: cost([targetRing]) }];
  const complete = [...lanes],
    seen = new Set();
  for (let level = 0; level < limits.splitLevels; level++) {
    const expanded = [];
    for (const plan of beam) {
      if (plan.parts >= limits.maximumPieces) continue;
      const ordered = plan.rings
          .map((ring, index) => ({ ring, index, weight: rarity(ring) * Math.sqrt(polygonArea(ring)) }))
          .sort((a, b) => b.weight - a.weight),
        second = sample(ordered.slice(1, 3), (v) => -v.weight, random, Math.max(0.1, ordered[0].weight * 0.4)),
        pieces = second ? [ordered[0], second] : ordered.slice(0, 1);
      for (const part of pieces)
        for (const option of splits(part.ring)) {
          const rings = [...plan.rings.slice(0, part.index), ...option.rings, ...plan.rings.slice(part.index + 1)],
            identity = key(rings);
          if (seen.has(identity)) continue;
          seen.add(identity);
          expanded.push({
            ...plan,
            rings,
            parts: rings.length,
            axisAngle: option.axisAngle,
            cost: cost(rings) + option.priority * 0.012,
            splitLevels: [
              ...plan.splitLevels,
              { parentPart: part.index, axisAngle: option.axisAngle, cut: option.cut },
            ],
          });
        }
    }
    expanded.sort((a, b) => a.cost - b.cost);
    if (!expanded.length) break;
    beam = [expanded[0]];
    const alternatives = expanded.slice(1);
    while (beam.length < limits.splitBeam && alternatives.length) {
      const selected = sample(alternatives, (p) => p.cost, random);
      beam.push(selected);
      alternatives.splice(alternatives.indexOf(selected), 1);
    }
    complete.push(...beam);
  }
  const ordered = complete.sort((a, b) => a.cost - b.cost),
    result = ordered.length ? [ordered[0]] : [],
    remaining = ordered.slice(1);
  // A short geometric menu keeps a stable good option and explores different
  // piece counts and seam directions under the same source-matching budget.
  while (result.length < 6 && remaining.length) {
    const chosen = sample(
      remaining,
      (p) => p.cost - (result.some((s) => s.parts === p.parts) ? 0 : 0.08),
      random,
      0.18,
    );
    result.push(chosen);
    remaining.splice(remaining.indexOf(chosen), 1);
  }
  return result;
}
