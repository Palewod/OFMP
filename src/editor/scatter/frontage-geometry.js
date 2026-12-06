import { nativeFacilityRayDepth } from '../../geometry-native/index.mjs';
import { bounds, nearestOnPoints } from "../geometry/line-math.js";
import { BoundsIndex } from "../render/bounds-index.js";
import { projection } from "./segment.js";
const streetTypes = new Set([
  "primary",
  "secondary",
  "tertiary",
  "street",
  "residential",
  "unclassified",
  "living_street",
  "service",
  "pedestrian",
  "footway",
  "path",
  "steps",
]);
const cross = (ax, ay, bx, by) => ax * by - ay * bx;
export const frontageClass = (id) => (id === "street" ? "residential" : id);
export function frontageIndex(snapshot, buildingIndex, inside) {
  const index = new BoundsIndex();
  for (const f of snapshot.features) {
    const square = f.category === "plaza";
    if (
      !(["road", "path"].includes(f.role) || square) ||
      !streetTypes.has(square ? "pedestrian" : f.category) ||
      f.motorroad === "yes" ||
      f.location === "underground" ||
      (f.role === "path" && Number(f.level) < 0) ||
      ["private", "no"].includes(f.access) ||
      ["yes", "corridor", "room"].includes(f.indoor)
    )
      continue;
    if (f.geometry === "polygon") {
      index.insert(
        {
          areaRings: f.rings,
          feature: { ...f, category: square ? "pedestrian" : f.category },
          radius: 0,
        },
        bounds(f.rings[0]),
      );
      continue;
    }
    for (let i = 1; i < f.rings[0].length; i++) {
      if ((f.kinds?.[i - 1] || "ground") !== "ground") continue;
      const a = f.rings[0][i - 1],
        b = f.rings[0][i],
        length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 1e-8) continue;
      const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (
        f.role === "path" &&
        buildingIndex
          .query({
            x: midpoint.x,
            y: midpoint.y,
            x2: midpoint.x,
            y2: midpoint.y,
          })
          .some((h) => inside(h.feature.rings, midpoint))
      )
        continue;
      const radius = (f.widthM || 0) / 2;
      index.insert({ a, b, radius, feature: f }, bounds([a, b], radius));
    }
  }
  return {
    nearest(p) {
      const project = (s) =>
        s.areaRings
          ? inside(s.areaRings, p)
            ? { ...p, d: 0, d2: 0, ux: 1, uy: 0 }
            : s.areaRings
                .map((r) => nearestOnPoints([...r, r[0]], p))
                .sort((a, b) => a.d - b.d)[0]
          : projection(s, p);
      const found = index.nearest(p, (s) => {
        const q = project(s);
        return Math.max(0, Math.sqrt(q.d2 ?? q.d * q.d) - s.radius) ** 2;
      });
      if (!found) return null;
      const s = found.item,
        q = project(s),
        dx = s.areaRings ? q.ux : s.b.x - s.a.x,
        dy = s.areaRings ? q.uy : s.b.y - s.a.y,
        l = Math.hypot(dx, dy);
      return {
        ...q,
        d: Math.sqrt(found.distanceSquared),
        ux: dx / l,
        uy: dy / l,
        segment: { ...s, feature: s.feature },
        category: frontageClass(s.feature.category),
      };
    },
  };
}
export function clearFrontageSegment(a, b, index, inside) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  if (Math.hypot(dx, dy) < 1e-7) return true;
  for (const host of index.query(bounds([a, b]))) {
    const times = [0, 1];
    for (const ring of host.feature.rings)
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i],
          d = ring[(i + 1) % ring.length],
          ex = d.x - c.x,
          ey = d.y - c.y,
          den = cross(dx, dy, ex, ey);
        if (Math.abs(den) < 1e-10) continue;
        const px = c.x - a.x,
          py = c.y - a.y,
          t = cross(px, py, ex, ey) / den,
          u = cross(px, py, dx, dy) / den;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) times.push(t);
      }
    times.sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      const t = (times[i - 1] + times[i]) / 2;
      if (inside(host.feature.rings, { x: a.x + dx * t, y: a.y + dy * t }))
        return false;
    }
  }
  return true;
}
export function buildingFrontages(
  rings,
  nearest,
  inside,
  visible = () => true,
) {
  const faces = [];
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length],
        dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy);
      if (length < 1e-7) continue;
      const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        ux = dx / length,
        uy = dy / length;
      let nx = -uy,
        ny = ux;
      const epsilon = Math.min(0.001, length / 1000);
      if (
        !inside(rings, {
          x: midpoint.x + nx * epsilon,
          y: midpoint.y + ny * epsilon,
        })
      ) {
        nx = -nx;
        ny = -ny;
      }
      const street = nearest(midpoint);
      if (!street) continue;
      // Only walls facing an accessible street are frontages; the opposite wall
      // must not borrow that street through the whole building.
      const square =
        street.segment.areaRings &&
        inside(street.segment.areaRings, {
          x: midpoint.x - nx * epsilon,
          y: midpoint.y - ny * epsilon,
        });
      if (
        !square &&
        (street.x - midpoint.x) * nx + (street.y - midpoint.y) * ny >= -1e-8
      )
        continue;
      if (!visible(midpoint, street)) continue;
      faces.push({
        a,
        b,
        length,
        ux,
        uy,
        nx,
        ny,
        category: street.category,
        distance: street.d,
        streetId: street.segment.feature.id,
      });
    }
  return faces;
}
export function frontageRayDepth(rings, face, along) {
  const o = {
    x: face.a.x + (face.b.x - face.a.x) * along,
    y: face.a.y + (face.b.y - face.a.y) * along,
  };
  const native = nativeFacilityRayDepth(rings, o, face.nx, face.ny);
  if (native !== null) return native;
  let depth = Infinity;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length],
        dx = b.x - a.x,
        dy = b.y - a.y,
        den = cross(face.nx, face.ny, dx, dy);
      if (Math.abs(den) < 1e-10) continue;
      const px = a.x - o.x,
        py = a.y - o.y,
        t = cross(px, py, dx, dy) / den,
        u = cross(px, py, face.nx, face.ny) / den;
      if (t > 1e-6 && t < depth && u >= -1e-8 && u <= 1 + 1e-8) depth = t;
    }
  return Number.isFinite(depth) ? depth : 0;
}
export function frontagePoint(rings, face, slot) {
  const along = slot[1],
    normal =
      slot[2] >= 0 ? slot[2] * frontageRayDepth(rings, face, along) : slot[2];
  return {
    x: face.a.x + (face.b.x - face.a.x) * along + face.nx * normal,
    y: face.a.y + (face.b.y - face.a.y) * along + face.ny * normal,
  };
}
