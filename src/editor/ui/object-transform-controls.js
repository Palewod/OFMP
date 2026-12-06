import { allNodes } from "../geometry/rings.js";
import { moveObjects, transformObjects } from "../geometry/object-edit.js";
import { aspectRatioControl, rotationDirectionControl, flipAxisControl } from "./transform-icon-controls.js";
import { applyGeographicSelection, prepareAffineSelection } from '../geometry/affine-selection.js';
import { groundFrame, groundTransform, localPlanetCoordinates, projectedGroundTransform } from '../../planet/ground-transform.js';
import { geographicMoveFields } from './geographic-move-fields.js';

const fmt = (value) =>
  Number.isFinite(value) ? Number(value.toFixed(4)).toString() : "0";

export function transformBounds(project, features) {
  let x1 = Infinity,
    y1 = Infinity,
    x2 = -Infinity,
    y2 = -Infinity;
  for (const feature of features)
    for (const id of allNodes(feature)) {
      const point = project.nodes[id];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
        continue;
      x1 = Math.min(x1, point.x);
      y1 = Math.min(y1, point.y);
      x2 = Math.max(x2, point.x);
      y2 = Math.max(y2, point.y);
    }
  if (!Number.isFinite(x1)) return null;
  return {
    x1,
    y1,
    x2,
    y2,
    x: (x1 + x2) / 2,
    y: (y1 + y2) / 2,
    w: Math.max(1e-6, x2 - x1),
    h: Math.max(1e-6, y2 - y1),
  };
}

export function transformSelection(project, ids, box, options) {
  const geographic = localPlanetCoordinates(project);
  if (!geographic) return transformObjects(project, ids, { center: box, ...options });
  const frame = groundFrame(geographic.toGeo(box), geographic.planet);
  const map = groundTransform(frame, geographic.planet, options);
  const nearX = options.destination ? geographic.fromGeo(options.destination, box.x).x : box.x;
  return applyGeographicSelection(prepareAffineSelection(project, ids),
    projectedGroundTransform(geographic, map, nearX));
}

export function appendObjectTransformControls({
  project,
  features,
  edit,
  coordinateLabels = { x: "X", y: "Y" },
  host,
  onMemoryChange = () => {},
  view,
}) {
  if (!project || !features?.length || !host) return null;
  project.extensions ??= {};
  const geographic = localPlanetCoordinates(project);
  const state = (project.extensions.transformPreferences ??= {
    mode: "move",
    linked: true,
    dx: 0,
    dy: 0,
    scaleX: 100,
    scaleY: 100,
    rotation: 0,
    rotationDirection: "clockwise",
  });
  const remember = () => onMemoryChange();
  const panel = view?.panel ?? document.createElement("section");
  if (!view) panel.id = "objectTransform";
  if (!view) panel.className = "object-transform-panel";
  const nav = document.createElement("div");
  nav.className = "transform-tabs";
  nav.setAttribute("role", "tablist");
  const body = view?.body ?? document.createElement("form");
  if (!view) body.className = "transform-form";
  if (!view) panel.append(nav, body);
  const modes = [
    ["move", "移动"],
    ["scale", "缩放"],
    ["rotate", "旋转"],
    ...(geographic ? [["shear", "错切"]] : []),
    ["flip", "翻转"],
  ];
  if (!modes.some(([mode]) => mode === state.mode)) state.mode = 'move';
  if (view) state.mode = view.mode;
  if (!view) for (const [mode, label] of modes) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.transformMode = mode;
    button.setAttribute("role", "tab");
    button.onclick = () => {
      if (state.mode === mode) return;
      state.mode = mode;
      remember();
      render();
    };
    nav.append(button);
  }
  function render() {
    const box = transformBounds(project, features);
    if (!box) return;
    const frame = geographic && groundFrame(geographic.toGeo(box), geographic.planet);
    const ids = features.map(feature => feature.id);
    const transform = options => transformSelection(project, ids, box, options);
    for (const button of nav.children) {
      const active = button.dataset.transformMode === state.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    }
    if (view) view.reset();
    else body.replaceChildren();
    const grid = document.createElement("div");
    grid.className = "transform-grid";
    if (!view) body.append(grid);
    const values = {};
    let destination;
    const field = (key, label, value, unit = "", min, max) => {
      const row = document.createElement("label");
      const caption = document.createElement("span");
      caption.textContent = label;
      const wrap = document.createElement("span");
      wrap.className = "transform-field";
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.required = true;
      if (min !== undefined) input.min = min;
      if (max !== undefined) input.max = max;
      input.value = fmt(state[key] ?? value);
      input.name = key;
      input.setAttribute("aria-label", label);
      const suffix = document.createElement("span");
      suffix.textContent = unit;
      wrap.append(input, suffix);
      row.append(caption, wrap);
      if (view) view.addField(input, label, unit);
      else grid.append(row);
      values[key] = input;
      input.addEventListener("input", () => {
        if (!(frame && state.mode === 'move') && Number.isFinite(input.valueAsNumber)) {
          state[key] = input.valueAsNumber;
          remember();
        }
      });
      return input;
    };
    if (state.mode === 'move' && frame) {
      destination = geographicMoveFields(field, frame);
    } else if (state.mode === "move") {
      const absX = field("absoluteX", `目标${coordinateLabels.x}`, box.x, "m");
      const absY = field("absoluteY", `目标${coordinateLabels.y}`, box.y, "m");
      const dx = field("dx", `${coordinateLabels.x} 位移`, 0, "m");
      const dy = field("dy", `${coordinateLabels.y} 位移`, 0, "m");
      const syncRelative = () => {
        dx.value = fmt(absX.valueAsNumber - box.x);
        dy.value = fmt(absY.valueAsNumber - box.y);
        state.moveBasis = "absolute";
        state.dx = dx.valueAsNumber;
        state.dy = dy.valueAsNumber;
        remember();
      };
      const syncAbsolute = () => {
        absX.value = fmt(box.x + (dx.valueAsNumber || 0));
        absY.value = fmt(box.y + (dy.valueAsNumber || 0));
        state.moveBasis = "relative";
        state.absoluteX = absX.valueAsNumber;
        state.absoluteY = absY.valueAsNumber;
        remember();
      };
      if (state.moveBasis === "absolute") {
        dx.value = fmt(absX.valueAsNumber - box.x);
        dy.value = fmt(absY.valueAsNumber - box.y);
      } else {
        absX.value = fmt(box.x + (dx.valueAsNumber || 0));
        absY.value = fmt(box.y + (dy.valueAsNumber || 0));
      }
      absX.oninput = syncRelative;
      absY.oninput = syncRelative;
      dx.oninput = syncAbsolute;
      dy.oninput = syncAbsolute;
    } else if (state.mode === "scale") {
      const sx = field("scaleX", "水平比例", 100, "%");
      const sy = field("scaleY", "垂直比例", 100, "%");
      if (frame) sx.min = sy.min = '0.001';
      const changeLink = linked => {
        state.linked = linked;
        if (linked) {
          sy.value = sx.value;
          state.scaleY = sy.valueAsNumber;
        }
        remember();
      };
      if (view) view.aspect(state.linked, changeLink, false);
      else body.append(aspectRatioControl(state.linked, changeLink));
      sx.oninput = () => {
        if (state.linked) {
          sy.value = sx.value;
          state.scaleY = sy.valueAsNumber;
        }
        remember();
      };
      sy.oninput = () => {
        if (state.linked) {
          sx.value = sy.value;
          state.scaleX = sx.valueAsNumber;
        }
        remember();
      };
    } else if (state.mode === "rotate") {
      const changeDirection = direction => {
        state.rotationDirection = direction;
        remember();
      };
      if (view) view.direction(state.rotationDirection, changeDirection, false);
      else grid.append(rotationDirectionControl(state.rotationDirection, changeDirection));
      field("rotation", "旋转角度", 0, "°");
    } else if (state.mode === 'shear') {
      field('shearX', '水平错切', 0, '°', -80, 80);
      field('shearY', '垂直错切', 0, '°', -80, 80);
    } else {
      grid.classList.add('transform-flip-grid');
      const flip = (axis) => edit(
        () => transform({
          scaleX: axis === 'horizontal' ? -1 : 1,
          scaleY: axis === 'vertical' ? -1 : 1,
        }),
        `${axis === 'horizontal' ? '水平' : '垂直'}翻转`,
      );
      if (view) {
        view.flip('horizontal', '水平翻转', flip);
        view.flip('vertical', '垂直翻转', flip);
      } else {
        grid.append(
          flipAxisControl('horizontal', '水平翻转', flip),
          flipAxisControl('vertical', '垂直翻转', flip),
        );
      }
    }
    const message = view?.error ?? document.createElement("p");
    if (view) view.actions(`应用${modes.find(([id]) => id === state.mode)[1]}`, false);
    else {
      message.className = "transform-error";
      message.setAttribute("role", "status");
      body.append(message);
      const actions = document.createElement("div");
      actions.className = "transform-actions";
      const apply = document.createElement("button");
      apply.type = "submit";
      apply.className = "primary";
      apply.textContent = `应用${modes.find(([id]) => id === state.mode)[1]}`;
      if (state.mode !== 'flip') actions.append(apply);
      body.append(actions);
    }
    body.onsubmit = (event) => {
      event.preventDefault();
      const numbers = Object.fromEntries(
        Object.entries(values).map(([name, input]) => [
          name,
          input.valueAsNumber,
        ]),
      );
      if (state.mode === 'flip') return;
      if (!body.reportValidity()) return;
      if (Object.values(numbers).some((value) => !Number.isFinite(value))) {
        message.textContent = "请输入有效数值";
        return;
      }
      edit(
        () => {
          if (state.mode === 'move' && frame) {
            if (numbers.dx || numbers.dy || numbers.dLon || numbers.dLat)
              transform({ destination: destination() });
          } else if (state.mode === "move")
            moveObjects(
              project,
              features.map((feature) => feature.id),
              { x: numbers.dx, y: numbers.dy },
            );
          else if (state.mode === "scale")
            transform({
              scaleX: numbers.scaleX / 100,
              scaleY: numbers.scaleY / 100,
            });
          else if (state.mode === 'shear') transform({ shearX: numbers.shearX, shearY: numbers.shearY });
          else
            transform({
              rotation: numbers.rotation * (state.rotationDirection === "counterclockwise" ? -1 : 1),
            });
        },
        `变换${modes.find(([id]) => id === state.mode)[1]}`,
      );
    };
  }
  render();
  host.append(panel);
  return panel;
}
