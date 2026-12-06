import data from "./shop-spatial-profiles-data.js";
import { gaussian } from "./statistical-sampling.js";
import { inside } from "./context-geometry.js";
import { frontageRayDepth } from "./frontage-geometry.js";
import { frontageRate } from "./frontage-model.js";
export const SHOP_SPATIAL_STATISTICS = data;
const lognormal = (profile, random) =>
  Math.exp(profile.mu + profile.sigma * gaussian(random));
export function fitLayout(host, _source, faces, context, random) {
  host.shopfrontPlans ??= new Map();
  const key = random.layoutKey || "statistical-plan";
  if (host.shopfrontPlans.has(key)) return host.shopfrontPlans.get(key);
  const group = host.info?.group || "generic",
    profile = data.profiles[group] || data.profiles["*"],
    points = [];
  for (const [faceIndex, f] of faces.entries()) {
    let station = random() * lognormal(profile.spacing, random),
      ordinal = 0;
    while (station < f.length && ordinal < 1000) {
      const ray = frontageRayDepth(host.feature.rings, f, station / f.length),
        internal =
          random() < data.drawingCalibration.interiorCandidateProbability,
        depth = Math.min(
          ray * 0.49,
          internal
            ? ray *
                Math.max(
                  0.01,
                  profile.internal.mean +
                    profile.internal.sd * gaussian(random),
                )
            : lognormal(profile.depth, random) +
                profile.spacing.median *
                  data.drawingCalibration.inwardBayFraction,
        ),
        p = {
          x: f.a.x + f.ux * station + f.nx * depth,
          y: f.a.y + f.uy * station + f.ny * depth,
        };
      if (
        ray > 0 &&
        inside(host.feature.rings, p) &&
        !context.obstacleAt(p) &&
        !context.roadDeckAt(p)
      )
        points.push({
          ...p,
          host: host.feature.id,
          sourceUnit: faceIndex + ":" + ordinal,
          layoutSource: "statistical-v1:" + host.feature.id,
          model: "shop-spatial-v1",
          frontage: f.category,
          streetDistance: f.distance,
          frontageDepth: depth,
          depthFraction: depth / ray,
          placementBand: internal ? "interior" : "frontage",
          faceIndex,
          station,
          group,
          layoutScale: 1,
        });
      station += Math.max(1e-6, lognormal(profile.spacing, random));
      ordinal++;
    }
  }
  const plan = { points, scale: 1, model: "shop-spatial-v1" };
  host.shopfrontPlans.set(key, plan);
  return plan;
}
export function chooseUnits(
  plan,
  category,
  target,
  random,
  occupied,
  minimumSpacing,
  group,
) {
  if (!plan) return [];
  const ranked = plan.points
      .filter(
        (p) =>
          !occupied.some(
            (q) =>
              q.point &&
              Math.hypot(q.point.x - p.x, q.point.y - p.y) < minimumSpacing,
          ),
      )
      .map((p) => ({
        p,
        weight: frontageRate(category, group || p.group, {
          category: p.frontage,
          distance: p.streetDistance,
        }),
      }))
      .filter((q) => q.weight > 0)
      .map((q) => ({
        ...q,
        key: -Math.log(Math.max(Number.MIN_VALUE, random())) / q.weight,
      }))
      .sort((a, b) => a.key - b.key),
    result = [];
  for (const { p } of ranked) {
    if (result.length >= target) break;
    if (result.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < minimumSpacing))
      continue;
    result.push({ ...p });
  }
  return result;
}
export function indoorStatisticalPoint(category, group, basis, random) {
  const local=data.indoor[category+':'+group],pooled=data.indoor[category+':*'],
    model=local?.samples>1&&(local.cov[0]+local.cov[2])>1e-12?local:pooled;
  if (!model) return null;
  const [xx, xy, yy] = model.cov,
    sx = Math.sqrt(Math.max(0, xx)),
    z = gaussian(random),
    u = model.mean[0] + sx * z,
    v =
      model.mean[1] +
      (sx ? xy / sx : 0) * z +
      Math.sqrt(Math.max(0, yy - (sx ? (xy * xy) / xx : 0))) * gaussian(random);
  return basis.point(u, v);
}
