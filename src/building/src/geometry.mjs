import { prepareRing, nearbySegments } from "./prepared-ring.mjs";

export const METERS_PER_DEGREE_LAT = 110_574;

export function project(lon, lat, origin) {
  const latitude = origin.lat * Math.PI / 180;
  return {
    x: (lon - origin.lon) * 111_320 * Math.cos(latitude),
    y: (lat - origin.lat) * METERS_PER_DEGREE_LAT,
  };
}

export function unproject(point, origin) {
  const latitude = origin.lat * Math.PI / 180;
  return [
    origin.lon + point.x / (111_320 * Math.cos(latitude)),
    origin.lat + point.y / METERS_PER_DEGREE_LAT,
  ];
}

export function signedArea(ring) {
  if(ring.length<3)return 0;
  const origin=ring[0];
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a=ring[i],b=ring[(i+1)%ring.length];
    sum += (a.x-origin.x)*(b.y-origin.y)-(b.x-origin.x)*(a.y-origin.y);
  }
  return sum / 2;
}

export function polygonArea(ring) {
  return Math.abs(signedArea(ring));
}

export function polygonCentroid(ring) {
  if(!ring.length)return {x:0,y:0};
  const origin=ring[0];
  let twiceArea = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a=ring[i],b=ring[(i+1)%ring.length],ax=a.x-origin.x,ay=a.y-origin.y,bx=b.x-origin.x,by=b.y-origin.y,
      cross = ax*by-bx*ay;
    twiceArea += cross;
    x += (ax+bx) * cross;
    y += (ay+by) * cross;
  }
  if (Math.abs(twiceArea) < 1e-8) return ring[0] ?? { x: 0, y: 0 };
  return { x: origin.x+x / (3 * twiceArea), y: origin.y+y / (3 * twiceArea) };
}

export function bounds(points) {
  return points.reduce((box, point) => ({
    minX: Math.min(box.minX, point.x),
    minY: Math.min(box.minY, point.y),
    maxX: Math.max(box.maxX, point.x),
    maxY: Math.max(box.maxY, point.y),
  }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
}

export function cleanRing(points, collinearTolerance = 0.04) {
  const ring = [];
  for (const point of points) {
    if (!ring.length || distance(point, ring.at(-1)) > 0.01) ring.push({ x: point.x, y: point.y });
  }
  if (ring.length > 1 && distance(ring[0], ring.at(-1)) < 0.01) ring.pop();
  // Road graph walks can enter a short spur and immediately return over the
  // same node, producing A-B-A in a nominally closed face. Remove only these
  // immediate backtracks so one mapped face cannot look like a union of two
  // blocks. Real narrow corners and ordinary small parcels are preserved.
  let backtrackChanged = true;
  while (backtrackChanged && ring.length > 3) {
    backtrackChanged = false;
    for (let i = 0; i < ring.length; i += 1) {
      const previous = ring[(i + ring.length - 1) % ring.length];
      const current = ring[i];
      const next = ring[(i + 1) % ring.length];
      if (distance(previous, next) <= 0.35 || distance(previous, current) <= 0.01) {
        ring.splice(i, 1);
        backtrackChanged = true;
        break;
      }
    }
  }
  let changed = true;
  while (changed && ring.length > 3) {
    changed = false;
    for (let i = 0; i < ring.length; i += 1) {
      const previous = ring[(i + ring.length - 1) % ring.length];
      const current = ring[i];
      const next = ring[(i + 1) % ring.length];
      if (pointLineDistance(current, previous, next) <= collinearTolerance) {
        ring.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  if (ring.length < 3) return [];
  ring.push({ ...ring[0] });
  return ring;
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function pointLineDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-10) return distance(point, a);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

export function pointInRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    const crosses = (a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / ((b.y - a.y) || 1e-12) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function polygonContainsRing(outer, inner) {
  if (!inner.every((point) => pointInRing(point, outer))) return false;
  for (let i = 0; i < inner.length - 1; i += 1) {
    const length = distance(inner[i], inner[i + 1]);
    const steps = Math.max(2, Math.ceil(length / 1.5));
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps;
      const sample = { x: inner[i].x + (inner[i + 1].x - inner[i].x) * t, y: inner[i].y + (inner[i + 1].y - inner[i].y) * t };
      if (!pointInRing(sample, outer)) return false;
    }
  }
  return true;
}

export function selfIntersects(ring) {
  if(ring.length>24){
    const prepared=prepareRing(ring);
    for(let i=0;i<ring.length-1;i++){
      const a=ring[i],b=ring[i+1];
      const candidates=nearbySegments(prepared,{minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)});
      for(const edge of candidates){
        if(edge.index<i+2||(i===0&&edge.index===ring.length-2))continue;
        if(segmentsIntersect(a,b,edge.a,edge.b))return true;
      }
    }
    return false;
  }
  for (let i = 0; i < ring.length - 1; i += 1) {
    for (let j = i + 2; j < ring.length - 1; j += 1) {
      if (i === 0 && j === ring.length - 2) continue;
      if (segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) return true;
    }
  }
  return false;
}

export function segmentsIntersect(a, b, c, d) {
  const orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return ((o1 > 1e-7 && o2 < -1e-7) || (o1 < -1e-7 && o2 > 1e-7))
    && ((o3 > 1e-7 && o4 < -1e-7) || (o3 < -1e-7 && o4 > 1e-7));
}

export function lineIntersection(a, b, c, d) {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = c.x - a.x;
  const qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, point: { x: a.x + t * rx, y: a.y + t * ry } };
}

export function segmentBoxIntersection(a, b, box) {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clips = [
    [-dx, a.x - box.minX],
    [dx, box.maxX - a.x],
    [-dy, a.y - box.minY],
    [dy, box.maxY - a.y],
  ];
  for (const [p, q] of clips) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  return {
    start: { x: a.x + t0 * dx, y: a.y + t0 * dy },
    end: { x: a.x + t1 * dx, y: a.y + t1 * dy },
    t0,
    t1,
  };
}

export function rotateScale(point, scale, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return { x: scale * (point.x * cosine - point.y * sine), y: scale * (point.x * sine + point.y * cosine) };
}

export function segmentTransform(point, sourceA, sourceB, targetA, targetB) {
  const sourceDx = sourceB.x - sourceA.x;
  const sourceDy = sourceB.y - sourceA.y;
  const targetDx = targetB.x - targetA.x;
  const targetDy = targetB.y - targetA.y;
  const sourceLength = Math.hypot(sourceDx, sourceDy);
  const targetLength = Math.hypot(targetDx, targetDy);
  const scale = targetLength / sourceLength;
  const angle = Math.atan2(targetDy, targetDx) - Math.atan2(sourceDy, sourceDx);
  const moved = rotateScale({ x: point.x - sourceA.x, y: point.y - sourceA.y }, scale, angle);
  return { x: targetA.x + moved.x, y: targetA.y + moved.y };
}

export function resampleRing(ring, count = 48) {
  const lengths = [];
  let perimeter = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const length = distance(ring[i], ring[i + 1]);
    lengths.push(length);
    perimeter += length;
  }
  if (perimeter < 0.01) return [];
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    let along = perimeter * i / count;
    let edge = 0;
    while (edge < lengths.length - 1 && along > lengths[edge]) {
      along -= lengths[edge];
      edge += 1;
    }
    const ratio = lengths[edge] < 1e-8 ? 0 : along / lengths[edge];
    samples.push({
      x: ring[edge].x + (ring[edge + 1].x - ring[edge].x) * ratio,
      y: ring[edge].y + (ring[edge + 1].y - ring[edge].y) * ratio,
    });
  }
  return samples;
}

export function registerRings(sourceRing, targetRing, scale) {
  const sourceCenter = polygonCentroid(sourceRing);
  const targetCenter = polygonCentroid(targetRing);
  const sourceAreaScale = Math.sqrt(polygonArea(sourceRing));
  const targetAreaScale = Math.sqrt(polygonArea(targetRing));
  const source = resampleRing(sourceRing).map((p) => ({ x: (p.x - sourceCenter.x) / sourceAreaScale, y: (p.y - sourceCenter.y) / sourceAreaScale }));
  const target = resampleRing(targetRing).map((p) => ({ x: (p.x - targetCenter.x) / targetAreaScale, y: (p.y - targetCenter.y) / targetAreaScale }));
  let best = null;
  for (let shift = 0; shift < source.length; shift += 1) {
    let dot = 0;
    let cross = 0;
    for (let i = 0; i < source.length; i += 1) {
      const a = source[(i + shift) % source.length];
      const b = target[i];
      dot += a.x * b.x + a.y * b.y;
      cross += a.x * b.y - a.y * b.x;
    }
    const angle = Math.atan2(cross, dot);
    let squared = 0;
    for (let i = 0; i < source.length; i += 1) {
      const a = rotateScale(source[(i + shift) % source.length], 1, angle);
      const b = target[i];
      squared += (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    }
    const rms = Math.sqrt(squared / source.length);
    if (!best || rms < best.rms) best = { rms, angle, shift, scale };
  }
  return best ?? { rms: Infinity, angle: 0, shift: 0, scale };
}

export function transformRing(ring, sourceCenter, targetCenter, scale, angle, noise = () => 0) {
  return ring.map((point) => {
    const moved = rotateScale({ x: point.x - sourceCenter.x, y: point.y - sourceCenter.y }, scale, angle);
    return { x: targetCenter.x + moved.x + noise(), y: targetCenter.y + moved.y + noise() };
  });
}
