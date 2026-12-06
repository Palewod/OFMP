import { matchesKey } from '../input/bindings.js';
import { settings } from '../state/settings.js';
import { addFeature } from '../model/model.js';
import { circleConstruction, circleVertices } from '../geometry/circle-construction.js';
import { createRadiusPrompt, reverseRadiusInput, sizeRadiusInput, positionRadiusPrompt, circleDraftMarkup } from './circle-construction-ui.js';

export function installCircleTool({ map, active, point, edit, project, done, redraw, getView, getScale, select, getCategory }) {
  const mobile = document.documentElement.classList.contains('android-editor');
  const { root, input } = createRadiusPrompt(map, '圆半径');
  reverseRadiusInput(input, () => settings(project()).engineeringReverseRadiusInput);
  let pending = [], cursor = null, radiusOverride = null, editing = false, invalid = false, focusStage = '';
  const geometry = () => circleConstruction(pending, cursor, 'center-radius', radiusOverride);
  const consume = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  function close() {
    pending = []; cursor = null; radiusOverride = null;
    editing = false; invalid = false; focusStage = '';
    root.hidden = true;
  }
  function beginAt(event) {
    cursor = point(event, 'circle-center');
    pending = [{...cursor}]; radiusOverride = null;
    editing = invalid = false; focusStage = '';
    redraw();
  }
  function finish() {
    const circle = geometry();
    if (!circle || invalid || circle.invalid) return;
    if (edit(() => {
      const f = addFeature(project(), getCategory(), circleVertices(circle));
      f.extensions.circle = { radius: circle.radius, center: { ...circle.center } };
      select([f.id]);
    }, '绘制圆')) { close(); done(); map.focus(); }
  }
  function overlay() {
    if (!active()) { root.hidden = true; return ''; }
    const circle = geometry();
    root.hidden = !circle;
    if (circle) {
      root.classList.toggle('invalid', invalid || circle.invalid);
      positionRadiusPrompt(root, circle, getView(), getScale());
      if (!editing) input.value = (radiusOverride ?? circle.radius).toFixed(2);
      sizeRadiusInput(input);
      const stage = String(pending.length);
      if (!mobile && focusStage !== stage) {
        focusStage = stage; input.focus({ preventScroll: true }); input.select();
      }
    }
    return `<g data-circle-construction="true" pointer-events="none">${circleDraftMarkup(circle, pending, cursor, getScale())}</g>`;
  }
  input.addEventListener('input', () => {
    editing = true;
    const value = Number(input.value.trim());
    invalid = !Number.isFinite(value) || value <= 0;
    radiusOverride = invalid ? null : value;
    sizeRadiusInput(input); redraw();
  });
  window.addEventListener('keydown', event => {
    if (!active()) return;
    const keys = settings(project()).shortcuts;
    if (![keys.finish, keys.cancel].some(key => matchesKey(event, key))) return;
    if (event.target !== input && event.target.closest?.('input,select,textarea,dialog')) return;
    consume(event);
    if (pending.length) finish();
    else { close(); done(); }
  }, true);
  map.addEventListener('click', event => {
    if (!active() || event.button !== 0) return;
    consume(event);
    cursor = point(event, !pending.length ? 'circle-center' : 'line');
    if (!pending.length) {
      beginAt(event);
    } else finish();
    redraw();
  }, true);
  map.addEventListener('pointermove', event => {
    if (!active()) return;
    cursor = point(event, !pending.length ? 'circle-center' : 'line');
    redraw();
  });
  return { close, overlay, beginAt };
}
