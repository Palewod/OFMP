import { androidButton } from './android-chrome.js';
import { selectedTurnoutPlan, turnoutTrims, railwayPlaneAt } from '../geometry/alignment/turnout-plan.js';
import { joinTurnout } from '../geometry/alignment/turnout-join.js';
import { keyName, matchesKey } from '../input/bindings.js';
import { addFeature, uid, category, intersection } from '../model/model.js';
import { clearUnusedNodes } from '../geometry/rings.js';
import { isRail } from '../model/catalog.js';
import { insertAt } from '../geometry/geometry.js';
import { parallelPlan } from '../geometry/alignment/parallel.js';
import { applyParallelPlan } from '../model/parallel-application.js';
import { distance } from '../geometry/alignment/alignment.js';
import { measuredPath, pathHit, pathBoxSegments, TURNOUT_RADII } from '../geometry/alignment/turnout.js';
import { autoSimplifyControls } from './simplify-controls.js';
import { simplifyTolerance } from '../state/settings.js';

export function lastSelectedParallelFeature(selection, getFeature) {
  for (let i = selection.length - 1; i >= 0; i--) {
    const feature = getFeature(selection[i]);
    if (
      ['line', 'polygon'].includes(feature?.geometry) &&
      !feature.extensions?.svgSource
    ) return feature;
  }
  return null;
}

export function installRailwayLayout(api, changed) {
  let railCache = null,
    railRevision = null,
    railProject = null;
  let snapKey = '';
  let mode = '',
    root = document.createElement('div'),
    result = null,
    pointer = null,
    frame = 0,
    direction = 1,
    key = '',
    spacing = 5,
    count = 1,
    side = 'right',
    radius = 350,
    autoSimplify = true,
    connect = false,
    snapWasEnabled = null,
    directionBeforeSnapModifier = null;
  root.className = 'smart-editor railway-layout';
  root.dataset.panel = 'railway';
  const mobile = document.documentElement.classList.contains('android-editor');
  const previewBar = document.createElement('div');
  previewBar.className = 'android-floating-tools android-railway-preview';
  previewBar.hidden = true;
  if (mobile) {
    const reverse = androidButton('androidTurnoutReverse', '切换道岔方向', 'reverse', reverseDirection);
    const accept = androidButton('androidTurnoutConfirm', '确认', 'finish', () => {
      commit();
      pointer = result = null;
      redraw();
    });
    const cancel = androidButton('androidTurnoutCancel', '取消', 'close', () => {
      pointer = result = null;
      redraw();
    });
    previewBar.append(reverse, accept, cancel);
    api.map.parentElement.append(previewBar);
  }
  let touchPress = null;
  let manualDirection = false;
  function reverseDirection() {
    if (mode !== 'turnout') return false;
    direction = -(result?.direction ?? direction);
    manualDirection = true;
    redraw();
    return true;
  }
  const redraw = () => {
    key = '';
    synchronize();
    api.redraw();
  };
  function activate(next) {
    mode = next;
    manualDirection = false;
    const cursor = api.getCursor?.();
    pointer = !mobile && cursor ? { x: cursor.x, y: cursor.y } : null;
    result = null;
    key = '';
    snapWasEnabled = null;
    directionBeforeSnapModifier = null;
    const saved = api.getProject().extensions.railwayLayout || {};
    spacing = saved.spacing || 5;
    count = saved.count || 1;
    side = saved.side || 'right';
    radius = saved.radius || 350;
    autoSimplify = saved.autoSimplify !== false;
    connect = saved.connect === true;
    renderControls();
    synchronize();
  }
  function remember() {
    api.getProject().extensions.railwayLayout = { spacing, count, side, radius, autoSimplify, connect };
    api.dirty();
  }
  function renderControls() {
    root.innerHTML =
      mode === 'double'
        ? `<h3 class="railway-tool-heading">复线</h3><div class="railway-side-options" role="group" aria-label="源路径位置">${[
            ['left', '左边线', 'M5 3v24M17 3v24'],
            ['center', '中心线', 'M5 3v24M17 3v24M11 1v28'],
            ['right', '右边线', 'M5 3v24M17 3v24'],
          ]
            .map(
              ([id, title, d]) =>
                `<button data-railway-side="${id}" title="以当前线为${title}生成" aria-label="${title}" aria-pressed="${side === id}"><svg width="28" height="30" viewBox="0 0 22 30"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${side === id ? 2.5 : 1.5}"/><path d="M${id === 'left' ? 5 : id === 'right' ? 17 : 11} 3v24" stroke="#6fc49d" stroke-width="3"/></svg></button>`,
            )
            .join('')}</div><label><span>线间距 / m</span><input id="railwaySpacing" type="number" min="0.01" max="10000" step="0.1" value="${spacing}"></label><label><span>复线数量</span><input id="railwayCount" type="number" min="1" max="50" step="1" value="${count}"></label><button id="railwayLayoutApply">生成复线</button>`
        : `<h3 class="railway-tool-heading">道岔</h3><div class="railway-side-options" role="group" aria-label="道岔生成方式">${[
          ['turnout', '只生成道岔', 'M3 8h22M3 21h22M5 21c8 0 10-13 18-13'],
          ['join', '生成道岔并接入', 'M3 9h24', 'M3 23h4c8 0 10-14 18-14'],
        ].map(([id, name, path, branch]) => `<button data-turnout-mode="${id}" title="${name}" aria-label="${name}" aria-pressed="${connect === (id === 'join')}"><svg width="28" height="28" viewBox="0 0 30 30" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="${path}" stroke="currentColor"/>${branch ? `<path d="${branch}" stroke="#6fc49d"/>` : ''}</svg></button>`).join('')}</div><label><span>道岔半径 / m</span><input id="turnoutRadius" type="number" min="5" max="1000000" step="1" value="${radius}"></label><label><span>道岔号数</span><select id="turnoutNumber"><option value="custom">自定义半径</option>${Object.entries(
            TURNOUT_RADII,
          )
            .map(([n, r]) => `<option value="${n}" ${radius === r ? 'selected' : ''}>${n} 号</option>`)
            .join('')}</select></label><button id="turnoutReverse">切换方向</button>`;
    root.insertAdjacentHTML('beforeend', '<p id="railwayLayoutStatus" role="status"></p>');
    for (const button of root.querySelectorAll('[data-turnout-mode]')) button.onclick = () => {
      connect = button.dataset.turnoutMode === 'join';
      remember();
      renderControls();
      redraw();
    };
    const spacingInput = root.querySelector('#railwaySpacing');
    if (spacingInput)
      spacingInput.onchange = () => {
        const value = Number(spacingInput.value);
        if (!(value > 0 && value <= 10000)) return;
        spacing = value;
        remember();
        redraw();
      };
    const countInput = root.querySelector('#railwayCount');
    if (countInput)
      countInput.onchange = () => {
        const v = Number(countInput.value);
        if (!Number.isInteger(v) || v < 1 || v > 50) return;
        count = v;
        remember();
        redraw();
      };
    for (const button of root.querySelectorAll('[data-railway-side]'))
      button.onclick = () => {
        side = button.dataset.railwaySide;
        remember();
        renderControls();
        redraw();
      };
    const apply = root.querySelector('#railwayLayoutApply');
    if (apply) apply.onclick = commit;
    const r = root.querySelector('#turnoutRadius');
    if (r)
      r.onchange = () => {
        const value = Number(r.value);
        if (!(value >= 5 && value <= 1e6)) return;
        radius = value;
        root.querySelector('#turnoutNumber').value = 'custom';
        remember();
        redraw();
      };
    const n = root.querySelector('#turnoutNumber');
    if (n)
      n.onchange = () => {
        if (!TURNOUT_RADII[n.value]) return;
        radius = TURNOUT_RADII[n.value];
        r.value = radius;
        remember();
        redraw();
      };
    const reverse = root.querySelector('#turnoutReverse');
    if (reverse) { reverse.onclick = reverseDirection; reverse.hidden = mobile; }
    if(mode==='turnout'){
      const { rows } = autoSimplifyControls({
        id: 'turnoutAutoSimplify', label: '生成道岔时自动简化节点', enabled: autoSimplify,
        project: api.getProject, toggle(value) { autoSimplify = value; remember(); redraw(); },
        changed() { api.dirty(); redraw(); },
      });
      root.querySelector('#turnoutReverse').before(...rows);
    }
  }
  function status(text) {
    root.querySelector('#railwayLayoutStatus').textContent = text;
    previewBar.hidden = !mobile || mode !== 'turnout' || !result;
    const apply = root.querySelector('#railwayLayoutApply');
    if (apply) apply.disabled = mode !== 'double' && !result;
  }
  function rails() {
    if (railCache && railProject === api.getProject() && railRevision === api.getRevision()) return railCache;
    railProject = api.getProject();
    railRevision = api.getRevision();
    return (railCache = api
      .getProject()
      .features.filter((f) => isRail(f.category) && f.geometry === 'line' && api.editable(f))
      .map((f, order) => ({
        id: f.id,
        order,
        feature: f,
        path: measuredPath(f.nodes.map((id) => api.getProject().nodes[id])),
      }))
      .filter((r) => r.path.segments.length));
  }
  function selectedRails() {
    return api.getSelected().filter((id) => {
      const feature = api.getFeature(id);
      return feature?.geometry === 'line' && isRail(feature.category);
    });
  }
  function railAt(pointer, scope = null) {
    let best = null, tolerance = Math.min(1.25, 1.5 / api.getScale());
    for (const rail of rails()) {
      if (scope && !scope.includes(rail.id)) continue;
      const hit = pathHit(rail.path, pointer);
      if (hit && hit.d < tolerance) { best = rail; tolerance = hit.d; }
    }
    return best;
  }
  function synchronize() {
    if (!mode) return;
    if (mode === 'double') {
      const feature = lastSelectedParallelFeature(api.getSelected(), api.getFeature),
        nodes = (api.getNodes?.() || []).filter((id) => feature?.nodes.includes(id));
      const next = JSON.stringify({
        feature: feature && {
          id: feature.id,
          geometry: feature.geometry,
          nodes: feature.nodes.map((id) => api.getProject().nodes[id]),
        },
        nodes: nodes.map((id) => api.getProject().nodes[id]),
        spacing,
        count,
        side,
      });
      if (next === key) return;
      key = next;
      result = null;
      if (!feature) {
        status('');
        api.redraw();
        return;
      }
      try {
        if (!api.editable(feature)) throw Error('所选对象已锁定或隐藏');
        result = [{
          id: feature.id,
          ...parallelPlan(api.getProject(), feature, { spacing, count, side, nodes }),
        }];
        status('已预览复线');
      } catch (e) {
        status(e.message);
      }
      api.redraw();
    } else {
      const tolerance = autoSimplify ? simplifyTolerance(api.getProject()) : 0;
      const selected = selectedRails();
      const snapEnabled = api.isSnapEnabled?.() !== false;
      // A temporary snap modifier must not permanently change the turnout
      // direction.  The unsnapped branch can legitimately choose the other
      // tangent; restore the direction that was active before the modifier
      // was pressed when the snapped preview returns.
      if (snapWasEnabled === true && !snapEnabled) directionBeforeSnapModifier = direction;
      if (snapWasEnabled === false && snapEnabled && directionBeforeSnapModifier != null) {
        direction = directionBeforeSnapModifier;
        directionBeforeSnapModifier = null;
      }
      snapWasEnabled = snapEnabled;
      const next=`${api.getRevision()}:${pointer?.x}:${pointer?.y}:${radius}:${direction}:${api.getScale()}:${snapEnabled}:${snapKey}:${tolerance}:${connect}:${selected.join(',')}`;
      if(next===key)return;
      key=next;
      result = null;
      if (!pointer) {
        status('选择道岔位置');
        return;
      }
      const occupied = railAt(pointer, selected.length >= 2 ? selected : null);
      // An existing turnout is a reusable snap target, not an occupied host
      // that should suppress the next turnout preview.  Let turnoutPlan see
      // its metadata so the opposite crossover can be previewed at the same
      // location; ordinary railway strokes still block duplicate previews.
      if (occupied && !occupied.feature?.extensions?.railwayTurnout) { snapKey = ''; status(''); return; }
      const best = selectedTurnoutPlan(rails(), pointer, {
        radius,
        direction,
        reach: Math.min(60, Math.max(30, 24 / api.getScale())),
        snapReach: Math.min(15, 12 / api.getScale()),
        snap: snapEnabled,
        snapId: snapKey,
        simplifyTolerance: tolerance, selected, manualDirection,
      }, connect);
      snapKey = best?.snapId || '';
      if (best) direction = best.direction;
      result = best;
      status(result ? '已预览道岔' : '该处暂时无法连接，请换一个位置或调整半径');
    }
  }
  function commit() {
    synchronize();
    if (!result) {
      if (mode === 'double') {
        try {
          const feature = lastSelectedParallelFeature(api.getSelected(), api.getFeature);
          if (!feature) throw Error('请选择一条路径或面');
          if (!api.editable(feature)) throw Error('所选对象已锁定或隐藏');
          const nodes = (api.getNodes?.() || []).filter((id) => feature.nodes.includes(id));
          parallelPlan(api.getProject(), feature, { spacing, count, side, nodes });
        } catch (e) {
          api.notify(e.message);
        }
      }
      return;
    }
    const project = api.getProject();
    try {
      const applied = api.edit(
        () => {
          if (mode === 'double') {
            for (const plan of result) applyParallelPlan(project, api.getFeature(plan.id), plan);
          }
          else {
            const contacts = result.contacts || [],
              trims = turnoutTrims(rails(), result, connect),
              sources = result.sources.map((id) => api.getFeature(id)).filter(Boolean);
            const ranks = [
              'rail_highspeed',
              'rail',
              'rail_branch',
              'rail_preserved',
              'rail_industrial',
              'rail_disused',
              'narrow_gauge',
              'subway',
              'light_rail',
              'tram',
            ];
            const source = sources.slice().sort((a, b) => ranks.indexOf(b.category) - ranks.indexOf(a.category))[0];
            const contact = contacts.find((c) => c.id === source.id) || contacts[0],
              sourcePlane = railwayPlaneAt(
                source,
                contact.index ?? pathHit(measuredPath(source.nodes.map((id) => project.nodes[id])), contact).index,
              );
            const feature = addFeature(project, source.category, result.points, {
              geometry: 'line',
              level: sourcePlane.level,
              structure: sourcePlane.structure,
              style: structuredClone(source.style || {}),
              extensions: {
                railwayTurnout: {
                  radius,
                  direction,
                  center: result.center,
                  sources: result.sources,
                  contacts: [],
                  pieces: result.pieces,
                },
              },
            });
            for (const [i, c] of contacts.entries()) {
              if (connect && trims[0]?.index !== i) continue;
              const target = api.getFeature(c.id);
              const railNode = insertAt(project, target, c), endpointIndex = i ? feature.nodes.length - 1 : 0;
              const node = feature.nodes[endpointIndex];
              // Keep the turnout's node identity until joinTurnout validates
              // the oriented tangents. insertAt returns a coincident target
              // node, but assigning it here bypassed that check and could
              // manufacture a zero-length/reversing splice before the join
              // routine had a chance to reject it.
              feature.extensions.railwayTurnout.contacts[i] = { rail: target.id, railNode, node };
            }
            if (trims.length) {
              joinTurnout(project, feature, feature.extensions.railwayTurnout.contacts, trims);
              clearUnusedNodes(project);
              return;
            }
            const ownPath=measuredPath(result.points);
            const selected = selectedRails();
            for (const other of sources.concat(
              project.features.filter(
                (f) => isRail(f.category) && f.geometry === 'line' && f.id !== feature.id && !sources.includes(f) &&
                  (selected.length < 2 || selected.includes(f.id)),
              ),
            )) {
              const path=measuredPath(other.nodes.map((id) => project.nodes[id]));
              const joins = [];
              for(const segment of pathBoxSegments(path,ownPath.bounds))
                for(const own of pathBoxSegments(ownPath,{minX:Math.min(segment.a.x,segment.b.x),maxX:Math.max(segment.a.x,segment.b.x),minY:Math.min(segment.a.y,segment.b.y),maxY:Math.max(segment.a.y,segment.b.y)})){
                  const plane = railwayPlaneAt(other, segment.index);
                  if (plane.level !== feature.level || plane.structure !== feature.structure) continue;
                  const a = own.a,
                    b = own.b,
                    q = intersection(a, b, segment.a, segment.b);
                  if (q && distance(q, a) > 1e-5 && distance(q, b) > 1e-5) joins.push(q);
                }
              for (const q of joins) {
                insertAt(project, other, q);
                insertAt(project, feature, q);
              }
              if (other.extensions?.railwayTurnout)
                other.extensions.railwayTurnout.result = other.nodes.map((id) => ({ ...project.nodes[id] }));
            }
          }
          for (const f of project.features)
            if (f.extensions?.railwayTurnout && !f.extensions.railwayTurnout.result)
              f.extensions.railwayTurnout.result = f.nodes.map((id) => ({ ...project.nodes[id] }));
          clearUnusedNodes(project);
        },
        mode === 'double' ? '生成复线' : connect ? '生成道岔并接入' : '生成道岔',
      );
      if (applied && mode === 'double') return changed();
      if (applied) api.select?.([]);
      key = '';
      result = null;
      api.redraw();
      api.panels();
    } catch (e) {
      api.notify(e.message);
    }
  }
  for (const type of ['keydown', 'keyup'])
    window.addEventListener(type, (e) => {
      if (
        String(api.snapModifier?.() || 'ctrl')
          .split('+')
          .includes(keyName(e.key)) &&
        mode === 'turnout' &&
        api.enabled()
      ) {
        synchronize();
        api.redraw();
      }
    });
  api.map.addEventListener('pointermove', (e) => {
    if (mode !== 'turnout' || !api.enabled() || (mobile && touchPress !== e.pointerId)) return;
    pointer = api.coord(e);
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        synchronize();
        api.redraw();
      });
  });
  if (mobile) {
    api.map.addEventListener('pointerup', event => {
      if (touchPress !== event.pointerId || mode !== 'turnout') return;
      touchPress = null;
      event.preventDefault(); event.stopImmediatePropagation();
      pointer = api.coord(event);
      const selected = railAt(pointer);
      if (selected && !selected.feature.extensions?.railwayTurnout) {
        const ids = api.getSelected();
        const additive = api.additiveSelection(event);
        api.select?.(additive
          ? ids.includes(selected.id) ? ids.filter(id => id !== selected.id) : [...ids, selected.id]
          : [selected.id]);
        api.panels();
      }
      redraw();
    }, true);
    api.map.addEventListener('pointercancel', event => {
      if (touchPress !== event.pointerId) return;
      touchPress = pointer = null;
      redraw();
    }, true);
  }
  api.map.addEventListener(
    'pointerdown',
    (e) => {
      if (mode !== 'turnout' || !api.enabled() || e.button !== 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pointer = api.coord(e);
      if (mobile) {
        touchPress = e.pointerId;
        api.map.setPointerCapture(e.pointerId);
        redraw();
        return;
      }
      synchronize();
      const additive = api.additiveSelection(e) || api.autoMultiSelectTurnout?.();
      const scope = result && !additive ? selectedRails() : [];
      const selected = railAt(pointer, scope.length >= 2 ? scope : null);
      if (selected) {
        const ids = api.getSelected(), id = selected.id;
        api.select?.(additive ? (ids.includes(id) ? ids.filter(v => v !== id) : [...ids, id]) : [id]);
        api.redraw();api.panels();return;
      }
      commit();
    },
    true,
  );
  api.map.addEventListener(
    'click',
    (e) => {
      if (mode === 'turnout' && api.enabled()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  return {
    activate,
    commit,
    render(container) {
      synchronize();
      if(root.parentElement!==container)container.append(root);
    },
    close() {
      mode = '';
      previewBar.hidden = true;
      touchPress = null;
      result = null;
      key = '';
      root.remove();
    },
    overlay() {
      if (!result || !api.enabled()) return '';
      const paths = mode === 'double' ? result.flatMap((p) => p.paths) : [result.points];
      return `<g pointer-events="none" data-railway-layout-preview>${paths.map((ps) => `<path d="${ps.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ')}" fill="none" stroke="#16a779" stroke-width="3" vector-effect="non-scaling-stroke"/>`).join('')}</g>`;
    },
    handleKey(e) {
      const shortcuts = api.shortcuts();
      if (matchesKey(e, shortcuts.finish)) {
        e.preventDefault();
        commit();
        return true;
      }
      return false;
    },
    cycleSide() {
      if (mode !== 'double') return false;
      side = ({ left: 'center', center: 'right', right: 'left' })[side] || 'left';
      remember(); renderControls(); redraw();
      return true;
    },
    reverseDirection,
  };
}
