import { referenceLocked } from "../model/reference-layer.js";
import { referenceTransform } from "../geometry/reference-transform.js";
import { aspectRatioControl, flipAxisControl, rotationDirectionControl } from "./transform-icon-controls.js";
import { geographicMoveFields } from './geographic-move-fields.js';

const labels = { move: "移动", scale: "缩放", rotate: "旋转", shear: "错切", flip: "翻转" };
const number = (value) => Number(value.toFixed(4)).toString();

export function referenceControls(
  project,
  id,
  edit,
  select,
  sync,
  host,
  onMemoryChange = () => {},
  geographic,
  view,
) {
  const ref = project.references.find((ref) => ref.id === id);
  if (!ref) return null;
  project.extensions ??= {};
  const state = (project.extensions.referenceTransformPreferences ??= {
    mode: "move",
    linked: true,
    rotationDirection: "clockwise",
  });
  const panel = view?.panel ?? document.createElement("section");
  if (!view) panel.id = "referenceTransform";
  if (!view) panel.className = "reference-transform-panel";
  const nav = document.createElement("div");
  nav.className = "transform-tabs";
  nav.setAttribute("role", "tablist");
  const body = view?.body ?? document.createElement("form");
  if (!view) body.className = "transform-form";
  if (!view) panel.append(nav, body);
  if (view) state.mode = view.mode;
  if (!view) for (const [mode, label] of Object.entries(labels)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.transformMode = mode;
    button.setAttribute("role", "tab");
    button.onclick = () => {
      if (state.mode === mode) return;
      state.mode = mode;
      onMemoryChange();
      render();
    };
    nav.append(button);
  }
  function render() {
    for (const button of nav.children) {
      const active = button.dataset.transformMode === state.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    }
    if (view) view.reset();
    else body.replaceChildren();
    const values = {},
      locked = referenceLocked(project, ref);
    if (state.mode === 'flip') {
      const flip = axis => {
        if (referenceLocked(project, ref)) return;
        const key = axis === 'horizontal' ? 'flipX' : 'flipY';
        edit(() => {
          if (geographic) geographic.apply({ [key]: true });
          else {
            const before = referenceTransform(ref);
            ref[key] = !ref[key];
            sync(project, before, ref);
          }
        }, axis === 'horizontal' ? '水平翻转图片' : '垂直翻转图片');
      };
      if (view) {
        view.flip('horizontal', '水平翻转', flip, locked);
        view.flip('vertical', '垂直翻转', flip, locked);
        view.actions('翻转', locked);
      } else {
        const buttons = document.createElement('div');
        buttons.className = 'transform-flip-grid';
        buttons.append(flipAxisControl('horizontal', '水平翻转', flip, locked),
          flipAxisControl('vertical', '垂直翻转', flip, locked));
        body.append(buttons);
      }
      body.onsubmit = event => event.preventDefault();
      return;
    }
    let destination;
    const grid = document.createElement("div");
    grid.className = "transform-grid";
    if (!view) body.append(grid);
    function field(key, label, value, unit, min, max) {
      const row = document.createElement("label"),
        caption = document.createElement("span");
      caption.textContent = label;
      const control = document.createElement("span");
      control.className = "transform-field";
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.value = number((geographic && ['width', 'height'].includes(key) ? undefined : state[key]) ?? value);
      input.name = key;
      input.disabled = locked;
      input.required = true;
      input.setAttribute("aria-label", label);
      if (min !== undefined) input.min = String(min);
      if (max !== undefined) input.max = String(max);
      const suffix = document.createElement("span");
      suffix.textContent = unit;
      control.append(input, suffix);
      row.append(caption, control);
      if (view) view.addField(input, label, unit);
      else grid.append(row);
      values[key] = input;
      input.addEventListener("input", () => {
        if (geographic && state.mode === 'move') return;
        for (const [name, control] of Object.entries(values))
          if (Number.isFinite(control.valueAsNumber))
            state[name] = control.valueAsNumber;
        onMemoryChange();
      });
      return input;
    }
    const note = document.createElement("p");
    note.className = "transform-note";
    if (state.mode === "move" && geographic) {
      destination = geographicMoveFields(field, geographic.frame);
    } else if (state.mode === "move") {
      const dx = field("dx", "水平位移", 0, "m");
      const dy = field("dy", "垂直位移", 0, "m");
      if (view) {
        const x = field('absoluteX', '目标X', ref.x + dx.valueAsNumber, 'm');
        const y = field('absoluteY', '目标Y', ref.y + dy.valueAsNumber, 'm');
        x.value = number(ref.x + dx.valueAsNumber);
        y.value = number(ref.y + dy.valueAsNumber);
        x.oninput = () => { dx.value = number(x.valueAsNumber - ref.x); };
        y.oninput = () => { dy.value = number(y.valueAsNumber - ref.y); };
        dx.oninput = () => { x.value = number(ref.x + dx.valueAsNumber); };
        dy.oninput = () => { y.value = number(ref.y + dy.valueAsNumber); };
      }
      note.textContent = `当前位置 X ${number(ref.x)} · Y ${number(ref.y)} m`;
    } else if (state.mode === "scale") {
      const x = field("scaleX", "宽度比例", 100, "%", 0.001),
        y = field("scaleY", "高度比例", 100, "%", 0.001);
      const width = field("width", "宽度", ref.width, "m", 0.001),
        height = field("height", "高度", ref.height, "m", 0.001);
      // The last edited representation is the command to repeat. Recompute
      // its linked fields against the current image after each application;
      // remembering an old absolute width must not turn a repeated 80% scale
      // into a no-op.
      if (state.scaleBasis === "absolute" && !geographic) {
        x.value = number((width.valueAsNumber / ref.width) * 100);
        y.value = number((height.valueAsNumber / ref.height) * 100);
      } else {
        width.value = number((ref.width * x.valueAsNumber) / 100);
        height.value = number((ref.height * y.valueAsNumber) / 100);
      }
      const saveFields = () => {
        for (const [key, input] of Object.entries(values))
          if (Number.isFinite(input.valueAsNumber))
            state[key] = input.valueAsNumber;
        onMemoryChange();
      };
      const refresh = (axis, origin) => {
        const source = axis === "x" ? x : y;
        if (!Number.isFinite(source.valueAsNumber) || source.valueAsNumber <= 0)
          return;
        if (state.linked) (axis === "x" ? y : x).value = source.value;
        if (origin !== "width")
          width.value = number((ref.width * x.valueAsNumber) / 100);
        if (origin !== "height")
          height.value = number((ref.height * y.valueAsNumber) / 100);
        saveFields();
      };
      x.oninput = () => {
        state.scaleBasis = "ratio";
        refresh("x");
      };
      y.oninput = () => {
        state.scaleBasis = "ratio";
        refresh("y");
      };
      width.oninput = () => {
        if (!Number.isFinite(width.valueAsNumber) || width.valueAsNumber <= 0)
          return;
        x.value = number((width.valueAsNumber / ref.width) * 100);
        state.scaleBasis = "absolute";
        refresh("x", "width");
      };
      height.oninput = () => {
        if (!Number.isFinite(height.valueAsNumber) || height.valueAsNumber <= 0)
          return;
        y.value = number((height.valueAsNumber / ref.height) * 100);
        state.scaleBasis = "absolute";
        refresh("y", "height");
      };
      const changeLink = linked => {
        state.linked = linked;
        onMemoryChange();
        if (state.linked) refresh("x");
      };
      if (view) view.aspect(state.linked, changeLink, locked);
      else body.append(aspectRatioControl(state.linked, changeLink, locked));
      note.textContent = view ? "以图片中心缩放。"
        : "以图片中心缩放；拖动角点保持比例，Shift 可自由缩放。";
    } else if (state.mode === "rotate") {
      field("rotation", "旋转角度", ref.rotation || 0, "°");
      note.textContent =
        view ? "以图片中心旋转。"
          : "以图片中心旋转；拖动旋转手柄时按住 Shift 可按 15° 对齐。";
    } else {
      field("shearX", "水平错切", ref.shearX || 0, "°", -80, 80);
      field("shearY", "垂直错切", ref.shearY || 0, "°", -80, 80);
      note.textContent = "以图片中心错切；先水平、后垂直。";
    }
    if (locked) note.textContent = "图片已锁定，请在图层栏解锁后编辑。";
    if (!view && note.textContent) body.append(note);
    if (state.mode === "rotate") {
      const changeDirection = direction => {
        state.rotationDirection = direction;
        onMemoryChange();
      };
      if (view) view.direction(state.rotationDirection, changeDirection, locked);
      else grid.prepend(rotationDirectionControl(state.rotationDirection, changeDirection, locked));
    }
    const message = view?.error ?? document.createElement("p");
    if (view) view.actions(`应用${labels[state.mode]}`, locked);
    else {
      message.className = "transform-error";
      message.setAttribute("role", "status");
      body.append(message);
      const actions = document.createElement("div");
      actions.className = "transform-actions";
      const apply = document.createElement("button");
      apply.type = "submit";
      apply.className = "primary";
      apply.textContent = `应用${labels[state.mode]}`;
      apply.disabled = locked;
      actions.append(apply);
      body.append(actions);
    }
    body.onsubmit = (event) => {
      event.preventDefault();
      if (referenceLocked(project, ref) || !body.reportValidity()) return;
      const next = Object.fromEntries(
        Object.entries(values).map(([key, input]) => [
          key,
          input.valueAsNumber,
        ]),
      );
      if (Object.values(next).some((value) => !Number.isFinite(value))) {
        message.textContent = "请输入有效数值";
        return;
      }
      if (state.mode === "move" && !next.dx && !next.dy) return;
      if (
        state.mode === "scale" &&
        Math.abs(next.width - ref.width) < 1e-8 &&
        Math.abs(next.height - ref.height) < 1e-8
      )
        return;
      edit(() => {
        if (geographic) {
          const options = state.mode === 'move' ? { destination: destination() }
            : state.mode === 'scale' ? { scaleX: next.scaleX / 100, scaleY: next.scaleY / 100 }
            : state.mode === 'rotate' ? { rotation: next.rotation * (state.rotationDirection === 'counterclockwise' ? -1 : 1) }
            : { shearX: next.shearX, shearY: next.shearY };
          geographic.apply(options);
          return;
        }
        const before = referenceTransform(ref);
        if (state.mode === "move") {
          ref.x += next.dx;
          ref.y += next.dy;
        } else if (state.mode === "scale") {
          ref.x += (ref.width - next.width) / 2;
          ref.y += (ref.height - next.height) / 2;
          ref.width = next.width;
          ref.height = next.height;
        } else if (state.mode === "rotate")
          ref.rotation =
            next.rotation *
            (state.rotationDirection === "counterclockwise" ? -1 : 1);
        else {
          ref.shearX = next.shearX;
          ref.shearY = next.shearY;
        }
        sync(project, before, ref);
      }, `${labels[state.mode]}图片`);
    };
  }
  render();
  host.append(panel);
  return panel;
}
