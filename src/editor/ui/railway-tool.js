import { transitionControlOptions } from '../geometry/alignment/transition-length.js';
import { installRailwayLayout } from './railway-layout.js';
import { installRailwayPlatform } from './railway-platform.js';
import { railwayOptions } from '../geometry/alignment/fit.js';
import { RAILWAY_PRESETS, railwayPreset, defaultRailwayPreset } from '../geometry/alignment/presets.js';
import { railwaySelection, prepareRailwayApplication, applyRailwayApplication } from '../geometry/alignment/project.js';
import { matchesKey } from '../input/bindings.js';
import { shortcutLabel } from './operation-hints.js';
import { railwayAnnotations } from './railway-annotations.js';
import { sameRailwayGeometry } from '../geometry/alignment/project.js';
import { sampleAlignment } from '../geometry/alignment/alignment.js';
import { simplifyTolerance } from '../state/settings.js';

export function installRailwayTool(api) {
  const buttons = {
    double: document.getElementById('parallelRailwayTool'),
    turnout: document.getElementById('turnoutRailwayTool'),
    platform: document.getElementById('platformRailwayTool'),
  };
  const root = document.createElement('div');
  root.className = 'railway-editor';
  root.innerHTML = `<label><span>线形预设</span><select id="railwayPreset" aria-label="铁路线形预设"></select></label>
    <label><span>最小圆曲线半径 / m</span><input id="railwayRadius" aria-label="最小圆曲线半径" type="number" min="5" max="10000000" step="10"></label>
    <label><span>半径步长 / m</span><input id="railwayRadiusStep" aria-label="半径步长" type="number" min="0" step="any"></label>
    <label><span>缓和曲线控制方式</span><select id="railwayTransitionControl" aria-label="缓和曲线控制方式"></select></label>
    <label><span>最大缓和曲线长度 / m</span><input id="railwayTransitionLength" aria-label="最大缓和曲线长度" type="number" min="0.1" max="1000000" step="any"></label>
    <label><span>最大曲率变化率 / 10⁻⁶ m⁻²</span><input id="railwayRate" aria-label="缓和曲线变化率" type="number" min="0.000001" max="100000" step="0.01"></label>
    <label><span>最小夹直线长度 / m</span><input id="railwayTangent" aria-label="最小夹直线长度" type="number" min="0" max="1000000" step="5"></label>
    `;
  const summary = document.createElement('p');
  summary.id = 'railwayStatus';
  summary.className = 'geometry-tool-status';
  summary.setAttribute('role', 'status');
  let mode = 'smooth';
  let smoothDialog = null;
  const layout = installRailwayLayout(
    {
      ...api,
      enabled: () => active && mode !== 'smooth' && api.getTool() === 'select',
    },
    () => { if (active && mode === 'double') close(false); },
  );
  const control = (id) => root.querySelector('#' + id);
  for (const [key, title] of transitionControlOptions)
    control('railwayTransitionControl').add(new Option(title, key));
  const platform = installRailwayPlatform({ ...api, enabled: () => active && mode === 'platform' && ['select', 'box'].includes(api.getTool()) });
  for (const p of RAILWAY_PRESETS) control('railwayPreset').add(new Option(p.name, p.id));
  control('railwayPreset').add(new Option('自定义', 'custom'));
  let active = false,
    force = false,
    owner = null,
    options = null,
    preset = null,
    invalid = false;
  let worker = null,
    workerBusy = false,
    timer = null,
    ticket = 0,
    signature = '',
    result = null,
    paths = null,
    applied = '';
  let selectionCache = null;
  function sourceSelection() {
    const project = api.getProject(),
      revision = api.getRevision(),
      ids = api.getSelected().join('|');
    if (selectionCache?.project === project && selectionCache.revision === revision && selectionCache.ids === ids)
      return selectionCache.value;
    const value = railwaySelection(project, api.getSelected());
    selectionCache = { project, revision, ids, value };
    return value;
  }
  const stop = (dispose = false) => {
    clearTimeout(timer);
    timer = null;
    ticket++;
    if (dispose || workerBusy) {
      worker?.terminate();
      worker = null;
    }
    workerBusy = false;
    result = null;
  };
  function status(text, busy = false) {
    summary.textContent = text;
    root.setAttribute('aria-busy', String(busy));
    for (const id of ['smoothDialogApply']) {
      const button = smoothDialog?.querySelector('#' + id);
      if (button) button.disabled = !result || signature === applied;
    }
  }
  function chrome() {
    for (const [key, button] of Object.entries(buttons)) {
      button.classList.toggle('active', active && key === mode);
      button.setAttribute('aria-pressed', String(active && key === mode));
    }
  }
  function controls() {
    control('railwayPreset').value = preset;
    control('railwayRadius').value = options.minimumRadius;
    control('railwayRadiusStep').value = options.radiusStep ?? '';
    control('railwayRate').value = Number((options.curvatureRate * 1e6).toPrecision(6));
    control('railwayTransitionControl').value = options.transitionControl;
    control('railwayTransitionLength').value = options.maximumTransitionLength;
    const lengthMode = options.transitionControl === 'length';
    for (const [id, enabled] of [['railwayTransitionLength', lengthMode], ['railwayRate', !lengthMode]]) {
      const input = control(id);
      input.disabled = !enabled;
      input.closest('label').hidden = !enabled;
      input.closest('label').style.display = enabled ? '' : 'none';
    }
    control('railwayTangent').value = options.minimumTangent;
  }
  function automaticOptions(value) {
    const { overview, ...parameters } = railwayOptions({ ...value, overview: 0.35 });
    return parameters;
  }
  function remember() {
    api.getProject().extensions.railwayTool = { preset, ...options, radiusStep: options.radiusStep ?? null };
    api.dirty?.();
  }
  function load() {
    const project = api.getProject();
    if (owner === project) return;
    owner = project;
    signature = applied = '';
    invalid = false;
    stop();
    const saved = project.extensions.railwayTool;
    preset =
      saved?.preset ||
      defaultRailwayPreset(api.getSelected().map(api.getFeature).find(Boolean)?.category || api.getActive());
    const defaults = railwayPreset(preset) || railwayPreset('mainline');
    try {
      options = automaticOptions(saved
        ? { ...saved, radiusStep: Object.hasOwn(saved, 'radiusStep') ? saved.radiusStep : saved.preset === 'custom' ? null : defaults.radiusStep }
        : defaults);
    } catch {
      options = automaticOptions(defaults);
      preset = defaults.id;
    }
    controls();
  }
  function refresh() {
    chrome();
    api.redraw();
    api.panels();
  }
  function close(changeTool = true, refreshPanel = true) {
    if (!active) return;
    const dialogs = [smoothDialog];
    smoothDialog = null;
    active = force = false;
    layout.close();
    platform.close();
    stop(true);
    signature = applied = '';
    chrome();
    for (const dialog of dialogs) if (dialog?.open) dialog.close();
    if (changeTool) api.setTool('select', false, { railway: true, deferRender: true });
    if (refreshPanel) {
      api.redraw();
      api.panels();
    }
  }
  function begin(next = 'smooth') {
    if (!api.canEdit()) return api.notify('请先进入平面地图编辑区');
    if (active && mode === next) {
      force = true;
      refresh();
      return;
    }
    if (active) close(false, false);
    stop();
    api.closeEngineering();
    signature = applied = '';
    paths = null;
    mode = next;
    layout.close();
    load();
    invalid = false;
    controls();
    active = true;
    force = true;
    api.setTool('select', false, {
      railway: true,
      preserveSelection: true,
      clearReference: true,
      deferRender: true,
    });
    if (mode === 'platform') platform.activate();
    else if (mode !== 'smooth') layout.activate(mode);
    refresh();
  }
  function request(immediate = false) {
    stop();
    result = null;
    let next;
    try {
      next = sourceSelection();
      if (next.some((p) => !api.editable(api.getFeature(p.id)))) throw Error('所选线路已锁定或隐藏');
    } catch (error) {
      paths = null;
      signature = '';
      status(error.message);
      api.redraw();
      return;
    }
    paths = next;
    signature = JSON.stringify({ paths, options });
    if (signature === applied) {
      status('已应用；调整参数或选择另一条草图继续');
      return;
    }
    const own = ticket,
      project = api.getProject(),
      key = signature;
    status('正在拟合铁路…', true);
    api.redraw();
    timer = setTimeout(
      () => {
        timer = null;
        worker ||= new Worker(new URL('../geometry/alignment/worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          if (own !== ticket || !active || project !== api.getProject() || key !== signature) return;
          if (data.stage) {
            root.dataset.workerStage = data.stage;
            return;
          }
          workerBusy = false;
          if (data.error) {
            result = null;
            status(data.error);
            api.redraw();
            return;
          }
          try {
            data.prepared = prepareRailwayApplication(project, data.results);
            data.preparedRevision = api.getRevision();
          } catch (error) {
            result = null;
            status(error.message);
            api.redraw();
            return;
          }
          result = data;
          root.dataset.nativeFits = String(data.native?.fits || 0);
          const pieces = data.results.flatMap((r) => r.pieces),
            count = (type) => pieces.filter((p) => p.type === type).length;
          status(`${count('line')} 段直线 · ${count('arc')} 段圆曲线 · ${count('spiral')} 段缓和曲线`);
          api.redraw();
        };
        worker.onerror = (event) => {
          if (own !== ticket) return;
          event.preventDefault();
          stop(true);
          status('铁路拟合未完成，请重试');
          api.redraw();
        };
        workerBusy = true;
        worker.postMessage({ paths, options });
      },
      immediate ? 0 : 110,
    );
  }
  function synchronize() {
    load();
    if (invalid) return;
    let key;
    try {
      key = JSON.stringify({
        paths: sourceSelection(),
        options,
      });
    } catch {
      key = '';
    }
    if (key !== signature || (!key && !paths)) request();
  }
  function apply(simplify = false) {
    if (!active || !result || signature === applied) return;
    try {
      if (api.getSelected().some((id) => !api.editable(api.getFeature(id)))) throw Error('所选线路已锁定或隐藏');
      const current = JSON.stringify({
        paths: sourceSelection(),
        options,
      });
      if (current !== signature) {
        request();
        return;
      }
      const project = api.getProject();
      let prepared;
      if (simplify) {
        const tolerance = simplifyTolerance(project);
        const simplified = result.results.map((alignment) => {
          try {
            const points = sampleAlignment(alignment, tolerance, alignment.points.length - 1);
            return points.length < alignment.points.length ? { ...alignment, points, reused: false } : alignment;
          } catch {
            // The preview already uses fewer nodes than this sampling would.
            return alignment;
          }
        });
        prepared = prepareRailwayApplication(project, simplified);
      } else prepared = result.preparedRevision === api.getRevision()
        ? result.prepared : prepareRailwayApplication(project, result.results);
      const done = signature;
      result = null;
      applied = done;
      if (!api.edit(() => applyRailwayApplication(project, prepared), simplify ? '平滑并简化真实线形' : '真实线形')) {
        applied = '';
        request();
        return;
      }
      stop();
      signature = applied = JSON.stringify({
        paths: sourceSelection(),
        options,
      });
      status('已应用；调整参数或选择另一条草图继续');
      api.redraw();
      return true;
    } catch (error) {
      status(error.message);
      api.notify(error.message);
    }
  }
  function settingsChanged() {
    try {
      if (['railwayRadius', 'railwayRate', 'railwayTransitionLength', 'railwayTangent'].some((id) => control(id).value === ''))
        throw Error('请输入完整的铁路参数');
      options = automaticOptions({
        minimumRadius: Number(control('railwayRadius').value),
        radiusStep: control('railwayRadiusStep').value,
        transitionControl: control('railwayTransitionControl').value,
        maximumTransitionLength: Number(control('railwayTransitionLength').value),
        curvatureRate: Number(control('railwayRate').value) * 1e-6,
        minimumTangent: Number(control('railwayTangent').value),
      });
      invalid = false;
      preset = 'custom';
      control('railwayPreset').value = preset;
      remember();
      applied = '';
      request();
    } catch (error) {
      invalid = true;
      stop();
      signature = '';
      status(error.message);
      api.redraw();
    }
  }
  for (const id of ['railwayRadius', 'railwayRadiusStep', 'railwayRate', 'railwayTransitionLength', 'railwayTangent']) control(id).onchange = settingsChanged;
  control('railwayTransitionControl').onchange = () => {
    options = automaticOptions({ ...options, transitionControl: control('railwayTransitionControl').value });
    controls();
    remember();
    applied = '';
    request();
  };
  control('railwayPreset').onchange = () => {
    const p = railwayPreset(control('railwayPreset').value);
    if (!p) {
      preset = 'custom';
      remember();
      return;
    }
    invalid = false;
    options = automaticOptions({ ...p, transitionControl: options.transitionControl });
    preset = p.id;
    controls();
    remember();
    applied = '';
    request();
  };
  for (const [next, button] of Object.entries(buttons)) button.onclick = () => begin(next);
  api.map.addEventListener('editor-tool-change', (event) => {
    if (!active) return;
    if (event.detail.engineering) return close(false, false);
    if (mode === 'platform' && event.detail.tool === 'box') { platform.cancelDrawing(); return; }
    // Any non-selection tool leaves the railway panel, including turnout
    // mode. This also clears turnout's temporary additive-selection session.
    if (!event.detail.railway && event.detail.tool !== 'select')
      return close(false, false);
    if (!event.detail.railway) {
      stop();
      signature = applied = '';
    }
  });
  return {
    apply,
    cancelDraft:()=>active&&mode==='platform'&&platform.cancelDrawing(),
    mountSmooth(dialog, enabled) {
      if (!enabled) {
        if (smoothDialog === dialog) {
          smoothDialog = null;
          close(false);
        }
        root.remove();
        summary.remove();
        return;
      }
      if (!active || mode !== 'smooth') begin('smooth');
      smoothDialog = dialog;
      dialog.querySelector('.geometry-tool-fields').append(root);
      dialog.querySelector('.geometry-tool-feedback').prepend(summary);
      dialog.addEventListener('close', () => {
        if (smoothDialog === dialog) close(false);
      }, { once: true });
      synchronize();
    },
    sync() {
      if (active && mode === 'smooth' && smoothDialog?.open) synchronize();
    },
    begin,
    close,
    isActive: () => active,
    ownsDrawKey: () =>
      active && api.getTool() === 'select' && (['turnout', 'platform'].includes(mode) || (mode === 'smooth' && !!result)),
    takeNavigation: () => {
      const value = force;
      force = false;
      return value;
    },
    renderPanel: (container) => {
      if (!active || !['double', 'turnout', 'platform'].includes(mode)) return false;
      (mode === 'platform' ? platform : layout).render(container);
      chrome();
      return true;
    },
    overlay: () =>
      active && mode === 'platform' ? platform.overlay() : active && mode !== 'smooth'
        ? layout.overlay()
        : !active
          ? ''
          : !result
            ? api
                .getSelected()
                .map(api.getFeature)
                .filter((f) => f && sameRailwayGeometry(api.getProject(), f, f.extensions?.railwayAlignment))
                .map((f) => railwayAnnotations(f.extensions.railwayAlignment, api.getScale(), api.getView(), f.id))
                .join('')
            : `<g data-railway-preview="true" pointer-events="none">${result.results
                .map(
                  (r) =>
                    `<path d="${r.points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ')}" fill="none" stroke="#16a779" stroke-width="3" vector-effect="non-scaling-stroke"/>${railwayAnnotations(r, api.getScale(), api.getView(), r.id)}`,
                )
                .join('')}</g>`,
    mode: () => mode,
    hint: () => (mode === 'turnout' ? `切换道岔方向(${shortcutLabel(api.shortcuts().railwayTurnout)}) 取消吸附(${shortcutLabel(api.snapModifier?.() || 'ctrl')})` : ''),
    handleKey: (event, shortcuts) => {
      if (!active || event.target.closest?.('input,select,textarea,dialog') || document.querySelector('.layer-picker'))
        return false;
      if (!event.repeat && mode === 'double' && matchesKey(event, shortcuts.railwayDouble)) {
        event.preventDefault(); layout.cycleSide(); return true;
      }
      if (!event.repeat && mode === 'turnout' && matchesKey(event, shortcuts.railwayTurnout)) {
        event.preventDefault(); layout.reverseDirection(); return true;
      }
      if (!event.repeat && mode === 'platform' && matchesKey(event, shortcuts.railwayPlatform)) {
        event.preventDefault(); platform.beginDrawing(); return true;
      }
      if (mode === 'turnout' && matchesKey(event, api.snapModifier?.() || 'ctrl')) {
        event.preventDefault();
        return true;
      }
      if (mode !== 'smooth' && api.getTool() === 'select' && (mode === 'platform' ? platform : layout).handleKey(event)) return true;
      if (matchesKey(event, shortcuts.cancel)) {
        event.preventDefault();
        close();
        return true;
      }
      if (
        mode === 'smooth' &&
        api.getTool() === 'select' &&
        result &&
        matchesKey(event, shortcuts.finish)
      ) {
        event.preventDefault();
        apply();
        return true;
      }
      return false;
    },
    reverseTurnout: () => active && mode === 'turnout' && layout.reverseDirection(),
  };
}
