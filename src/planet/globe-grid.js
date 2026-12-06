import * as THREE from "../../assets/vendor/three/three.module.js";
import { longitudeLabel, latitudeLabel } from "./coordinates.js";
import {gridStep} from './grid-plan.js';

// Only the visible geographic neighbourhood is tessellated at close zoom.
// Cached grid cells are reused while panning within the same neighbourhood.
export function localGlobeGrid(globe, surface) {
  const rect =
    globe.frameRect || globe.renderer.domElement.getBoundingClientRect();
  const samples = [];
  for (const x of [0.02, 0.5, 0.98])
    for (const y of [0.02, 0.5, 0.98]) {
      const q = globe.pick(
        { clientX: rect.x + rect.width * x, clientY: rect.y + rect.height * y },
        rect,
      );
      if (!q) continue;
      q.longitude =
        globe.longitude +
        ((((q.longitude - globe.longitude + 180) % 360) + 360) % 360) -
        180;
      samples.push(q);
    }
  if (!samples.length) return [];
  const west = Math.min(...samples.map((q) => q.longitude)),
    east = Math.max(...samples.map((q) => q.longitude)),
    south = Math.min(...samples.map((q) => q.latitude)),
    north = Math.max(...samples.map((q) => q.latitude));
  const fallback=120/Math.max(1,globe.zoom);
  const dx = gridStep(east-west>1e-10?east-west:Math.min(360,fallback/Math.max(.01,Math.cos(globe.latitude*Math.PI/180)))),
    dy = gridStep(north-south>1e-10?north-south:fallback,6);
  const bounds = [
    Math.floor(west / dx) - 1,
    Math.ceil(east / dx) + 1,
    Math.floor(south / dy) - 1,
    Math.ceil(north / dy) + 1,
  ];
  const key = [...bounds, dx, dy, Math.round(Math.log2(globe.zoom) * 3)].join(
    ":",
  );
  if (key !== globe.localGridKey) {
    globe.localGridKey = key;
    globe.localGrid?.traverse((object) => {
      object.geometry?.dispose();
      object.material?.dispose();
    });
    if (globe.localGrid) globe.group.remove(globe.localGrid);
    globe.localGrid = new THREE.Group();
    globe.group.add(globe.localGrid);
    globe.localGridLines = [];
    const add = (value, meridian) => {
      const span = meridian
        ? (bounds[3] - bounds[2]) * dy
        : (bounds[1] - bounds[0]) * dx;
      const count = Math.max(
        32,
        Math.min(2048, Math.ceil(span / Math.max(0.15, 1 / globe.zoom))),
      );
      const points = Array.from({ length: count + 1 }, (_, i) => {
        const lon = meridian
          ? value
          : (bounds[0] + ((bounds[1] - bounds[0]) * i) / count) * dx;
        const lat = meridian
          ? (bounds[2] + ((bounds[3] - bounds[2]) * i) / count) * dy
          : value;
        return surface(
          lon,
          Math.max(-90, Math.min(90, lat)),
          globe.planet,
          1 + Math.min(0.00002, 0.02 / globe.zoom),
        );
      });
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({
          color: "#547e89",
          transparent: true,
          opacity: 0.55,
          depthTest: false,
        }),
      );
      line.renderOrder = 2;
      globe.localGrid.add(line);
      const longitude = ((((value + 180) % 360) + 360) % 360) - 180;
      globe.localGridLines.push({
        points,
        text: meridian ? longitudeLabel(longitude,Math.min(10,Math.max(0,1-Math.floor(Math.log10(dx))))) : latitudeLabel(value,Math.min(10,Math.max(0,1-Math.floor(Math.log10(dy))))),
      });
    };
    for (let i = bounds[0]; i <= bounds[1]; i++) add(i * dx, true);
    for (let i = bounds[2]; i <= bounds[3]; i++)
      if (Math.abs(i * dy) < 90) add(i * dy, false);
  }
  const labels = [];
  for (const line of globe.localGridLines) {
    let previous = null;
    const stride = Math.max(1, Math.floor(line.points.length / 64));
    for (let index = 0; index < line.points.length; index += stride) {
      const point = line.points[index];
      const p = point
        .clone()
        .applyMatrix4(globe.group.matrixWorld)
        .project(globe.camera);
      if (previous) {
        for (const [axis, border] of [
          ["x", -0.96],
          ["x", 0.96],
          ["y", -0.94],
          ["y", 0.94],
        ]) {
          const t = (border - previous[axis]) / (p[axis] - previous[axis]);
          if (!(t >= 0 && t <= 1)) continue;
          const x = previous.x + t * (p.x - previous.x),
            y = previous.y + t * (p.y - previous.y);
          if (Math.abs(x) > 0.97 || Math.abs(y) > 0.95) continue;
          const label = {
            text: line.text,
            x: ((x + 1) * rect.width) / 2,
            y: ((1 - y) * rect.height) / 2,
          };
          if (
            !labels.some((q) => Math.hypot(q.x - label.x, q.y - label.y) < 65)
          )
            labels.push(label);
        }
      }
      previous = p;
    }
  }
  return labels;
}
