import { settings } from '../../editor/state/settings.js';
import { matchesKey } from '../../editor/input/bindings.js';
import { shortcutLabel } from '../../editor/ui/operation-hints.js';
import { FeatureSpatialIndex } from '../../editor/geometry/spatial-index.js';
import { nearestOnPoints, measure, sliceLine } from '../../editor/geometry/line-math.js';
import { deriveSmartProject } from '../model/derived-project.js';
import { detachJunctionPath, detachRoadPart } from '../model/detach-part.js';
import { isPersistentSmartMember } from '../model/smart-member.js';
import { smartSourceAt } from '../model/selection.js';

// Ordinary path selection and frontage-section gestures are the only editor
// responsibilities here. Engineering alignments will have their own tool.
export function installSmartRoadEditor({
  map, getProject, getRevision, getScale, canSelect = () => true,
  isSelectedNode = () => false, select = () => {}, editable = () => true,
  point, edit, redraw, panels, resetTool, cancelGesture = () => {},
  allowPathGesture = () => false,
  visualHit = () => null,
}) {
  const project = () => getProject();
  const scene = () => deriveSmartProject(project(), getRevision());
  let sideRange = null, rangeHover = null, indexedScene = null, index = null, ownedClick = false;
  const consume = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const refresh = () => { redraw(); panels(); };
  const close = () => {
    sideRange = null;
    rangeHover = null;
    ownedClick = false;
    indexedScene = null;
    index = null;
  };

  function nearestBand(q) {
    const current = scene();
    if (indexedScene !== current) {
      indexedScene = current;
      index = new FeatureSpatialIndex(
        current,
        current.features.filter((feature) => ['main', 'side'].includes(feature.extensions?.smartPart?.role)),
      );
    }
    const hit = index.nearest(q);
    if (!hit || hit.d > Math.max(14 / getScale(), (hit.feature.style?.widthM || 0) / 2)) return null;
    return hit.feature;
  }

  function passiveSelection(event, q) {
    if (document.body.classList.contains('picking-layer') || document.body.classList.contains('restyling-layer'))
      return false;
    if (!canSelect() || event.shiftKey || event.ctrlKey || event.altKey) return false;
    if (isSelectedNode(q)) return false;
    const owner = visualHit(q);
    if (owner && !['line', 'polygon'].includes(owner.geometry)) return false;
    const current = scene();
    const paintedId = event.target.closest?.('[data-smart-child]')?.dataset.smartChild;
    const paintedChild = paintedId && current.features.find((feature) => feature.id === paintedId);
    const target = event.target.closest?.('[data-id],[data-casing]');
    const direct = paintedChild ||
      project().features.find((feature) => feature.id === (target?.dataset.id || target?.dataset.casing));
    const child = direct?.extensions?.smartPart?.band ? direct :
      !direct || direct.extensions?.smartRoad?.enabled ? nearestBand(q) : null;
    if (child && !editable(child)) return false;
    const source = smartSourceAt(project(), current, child, q, getScale(), editable);
    if (source) {
      // Persisted centreline selection belongs to the common pointer
      // transaction, including modifiers and structural-span resolution.
      return false;
    }
    // A materialized member is a real editable path.  When its rendered
    // wrapper was captured by the line-drag resolver, select that persisted
    // feature directly instead of resolving the wrapper back to its source.
    if (isPersistentSmartMember(direct)) {
      return false;
    }
    if (direct?.extensions?.detachedFrom || direct?.extensions?.detachedJunctionPath)
      return false;
    if (direct?.extensions?.smartPart?.junction && direct.extensions.smartPart.item) {
      const parent = project().features.find((feature) => feature.id === direct.extensions.smartPart.parent);
      if (!parent || !editable(parent)) return false;
      let copy;
      edit(() => {
        copy = detachJunctionPath(project(), current, direct);
        if (copy) select([copy.id]);
      }, '编辑路口道路路径');
      return !!copy;
    }
    const part = child?.extensions?.smartPart;
    if (!part?.band) return false;
    const parent = project().features.find((feature) => feature.id === part.parent);
    if (!parent || !editable(parent) || !parent.extensions?.smartRoad?.enabled) return false;
    const center = nearestOnPoints(parent.nodes.map((id) => project().nodes[id]), q);
    const physical = nearestOnPoints(child.nodes.map((id) => current.nodes[id]), q);
    if (center.d <= physical.d) return false;
    let copy;
    edit(() => {
      copy = detachRoadPart(project(), current, child);
      if (copy) select([copy.id]);
    }, '独立编辑道路组成对象');
    return !!copy;
  }

  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !map.contains(event.target)) return;
    const q = point(event);
    if (!sideRange) {
      ownedClick = false;
      // Path gestures are resolved once by the map's common path handler.
      // Do not classify ordinary, intelligent, or derived roads here. The
      // callback is one common path-gesture gate; the editing backend handles
      // any feature-specific follow-up after the gesture has been captured.
      if (allowPathGesture(event, q)) return;
      if (passiveSelection(event, q)) {
        cancelGesture();
        ownedClick = true;
        consume(event);
      }
      return;
    }
    ownedClick = true;
    cancelGesture();
    consume(event);
    const feature = project().features.find((item) => item.id === sideRange.id);
    if (!feature) { close(); refresh(); return; }
    const hit = nearestOnPoints(feature.nodes.map((id) => project().nodes[id]), q);
    if (hit.d > Math.max(20 / getScale(), 30)) return;
    if (sideRange.first === null) {
      sideRange.first = hit.fraction;
      rangeHover = hit.fraction;
      refresh();
    } else if (Math.abs(sideRange.first - hit.fraction) > 1e-7) {
      const record = {
        id: crypto.randomUUID(), side: sideRange.side, enabled: sideRange.enabled,
        from: Math.min(sideRange.first, hit.fraction), to: Math.max(sideRange.first, hit.fraction),
      };
      close();
      edit(() => {
        feature.extensions.smartRoadSections = [...(feature.extensions.smartRoadSections || []), record];
      }, record.enabled ? '设置辅路区段' : '清除辅路区段');
      if (record.enabled) {
        select([feature.id]);
        panels();
        const input = document.querySelector('[data-smart-road="sideWidth"]');
        document.querySelector('#properties .property-tabs [data-tab="road"]')?.click();
        input?.focus({ preventScroll: true });
      }
    }
  }, true);
  map.addEventListener('click', (event) => {
    if(event.button!==0)return;
    if (!ownedClick && !sideRange) return;
    consume(event);
    ownedClick = false;
  }, true);
  window.addEventListener('pointerup', (event) => {
    if (ownedClick && !sideRange) consume(event);
  }, true);
  window.addEventListener('pointermove', (event) => {
    if(event.buttons&4)return;
    if (!sideRange || sideRange.first === null || !map.contains(event.target)) return;
    consume(event);
    const feature = project().features.find((item) => item.id === sideRange.id);
    if (!feature) return;
    rangeHover = nearestOnPoints(feature.nodes.map((id) => project().nodes[id]), point(event)).fraction;
    redraw(false);
  }, true);
  window.addEventListener('keydown', (event) => {
    if (!sideRange || event.target.closest?.('input,select,textarea,dialog')) return;
    if (['Escape', 'Enter'].includes(event.key) ||
        matchesKey(event, settings(project()).shortcuts.finish) ||
        matchesKey(event, settings(project()).shortcuts.cancel)) {
      consume(event);
      close();
      refresh();
    }
  }, true);

  function renderPanel(container) {
    if (!sideRange) return false;
    container.replaceChildren();
    const heading = document.createElement('h3');
    heading.textContent = sideRange.enabled ? '设置辅路区段' : '清除辅路区段';
    const help = document.createElement('p');
    help.textContent = sideRange.first === null ? '在主路上选择区段起点。' : '选择区段终点。区段两端自动并入主路。';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.onclick = () => { close(); refresh(); };
    container.append(heading, help, cancel);
    return true;
  }

  function overlay() {
    if (!sideRange || sideRange.first === null || rangeHover === null) return '';
    const feature = project().features.find((item) => item.id === sideRange.id);
    if (!feature) return '';
    const path = measure(feature.nodes.map((id) => project().nodes[id]));
    const points = sliceLine(path,
      Math.min(sideRange.first, rangeHover) * path.length,
      Math.max(sideRange.first, rangeHover) * path.length);
    const scale = getScale();
    return `<path data-side-range-preview="true" d="${points.map((q, i) => `${i ? 'L' : 'M'}${q.x} ${q.y}`).join('')}" fill="none" stroke="${sideRange.enabled ? '#29c48c' : '#edab78'}" stroke-width="${6 / scale}" opacity=".65" pointer-events="none"/>`;
  }

  return {
    close, renderPanel, overlay,
    // A line-drag press is intentionally captured before selection so an
    // offset carriageway can become an insertion gesture.  If the pointer is
    // released without moving, hand that same press back to the smart picker
    // so legacy/runtime members can still be selected independently.
    selectAt(target, q, modifiers = {}) {
      return passiveSelection({
        target,
        shiftKey: !!modifiers.shiftKey,
        ctrlKey: !!modifiers.ctrlKey,
        altKey: !!modifiers.altKey,
      }, q);
    },
    beginSideRange(feature, enabled, side) {
      resetTool();
      sideRange = { id: feature.id, enabled, side, first: null };
      refresh();
    },
    isActive: () => !!sideRange,
    hint: () => `选择区段两端 取消(${shortcutLabel(settings(project()).shortcuts.cancel)})`,
  };
}
