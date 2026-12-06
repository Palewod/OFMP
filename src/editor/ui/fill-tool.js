import { polygonCentroid } from '../../building/src/geometry.mjs';
import { FillClient } from '../fill/client.js';
import {
  fillOptions,
  BUILDING_STYLES,
  defaultIgnoreLowRoads,
  switchBuildingMode,
  rowDefaults,
  singleSizeRequest,
} from '../fill/options.js';
import { category, addFeature, projectCategories, removeFeatures } from '../model/model.js';
import { addGeneratedBuilding, generatedBuildingCategory } from '../fill/result.js';
import { contains, polygon, area } from '../fill/geometry.js';
import { resolvedStyle } from '../model/style-resolver.js';
import { esc } from '../render/render.js';
import { matchesKey } from '../input/bindings.js';
import { SCATTER_TYPES, BUSINESS_TYPES, scatterDescription } from '../scatter/generator.js';
import { containsPoint } from '../geometry/rings.js';
import { osmZoom } from '../state/settings.js';
import { geometryPaintedAtZoom } from '../render/tiles.js';
import { scatterCoverage, recordScatterCoverage } from '../scatter/built-up.js';
import { orderedLayers } from './layer-picker.js';
import { categoryLabel, locale } from './i18n.js';

export function installFillTool(api) {
  const client = new FillClient(),
    root = document.createElement('div');
  root.className = 'smart-editor fill-tool';
  root.dataset.panel = 'fill';
  let mode = 'land',
    lastLand = 'residential',
    lastBuilding = 'building',
    panelKey = '',
    drawing = false,
    preview = null,
    cursor = null,
    timer = null,
    hoverBusy = false,
    pendingPoint = null,
    committing = false,
    lastBatch = null,
    pickerLayer = null,
    options = fillOptions(),
    loadedProject = null,
    loadedProjectObject = null,
    hoverToken = 0,
    opened = false,
    tab = 'fill',
    forceTab = false,
    sketchScheduled = false;
  let scatter = {
    category: 'bench',
    range: 'built',
    rangeVersion: 2,
    density: 1,
    all: false,
  };
  const sketchMode = () =>
    mode === 'scatter'
      ? scatter.range === 'draw'
      : mode === 'building' && ['draw', 'line'].includes(options.buildingMode);
  const active = () => opened && tab === 'fill' && (api.getTool() === 'fill' || drawing);
  function synchronize() {
    const p = api.getProject();
    if (loadedProject !== p.id || loadedProjectObject !== p) {
      client.close();
      loadedProject = p.id;
      loadedProjectObject = p;
      const saved = p.extensions.smartFill || {};
      mode = saved.mode || 'land';
      lastLand = saved.landLayer || 'residential';
      lastBuilding = saved.buildingLayer || 'building';
      scatter = {
        category: 'bench',
        range: 'built',
        density: 1,
        ...saved.facilities,
      };
      if(!SCATTER_TYPES.includes(scatter.category))scatter.category='bench';
      if (scatter.rangeVersion !== 2 || !['built', 'block', 'area', 'draw'].includes(scatter.range))
        scatter.range = 'built';
      scatter.rangeVersion = 2;
      options = fillOptions(saved[mode]);
      panelKey = '';
      pickerLayer = null;
      preview = null;
      lastBatch = null;
    }
    const c = category(api.getActive()),
      next =
        c?.group === '建筑'
          ? 'building'
          : c?.group === '用地'
            ? 'land'
            : SCATTER_TYPES.includes(c?.id)
              ? 'scatter'
              : mode;
    if (next === 'scatter' && SCATTER_TYPES.includes(c?.id)) {
      if (c.id !== scatter.category) {
        lastBatch = null;
      }
      scatter.category = c.id;
    }
    let changed = false;
    if (next !== mode) {
      changed = true;
      mode = next;
      options = fillOptions(
        p.extensions.smartFill?.[mode] || {
          ignoreLowRoads: mode === 'land' || defaultIgnoreLowRoads('japan'),
        },
      );
      panelKey = '';
    }
    if (c?.group === '用地' && lastLand !== c.id) {
      lastLand = c.id;
      changed = true;
    }
    if (c?.group === '建筑' && lastBuilding !== c.id) {
      lastBuilding = c.id;
      changed = true;
    }
    if (changed) remember();
  }
  const layer = () =>
    pickerLayer || (mode === 'land' ? lastLand : mode === 'scatter' ? scatter.category : lastBuilding);
  const scatterAll = () => scatter.all && !pickerLayer;
  const scatterIdentity = () => (scatterAll() ? 'all' : layer());
  const rangeAt = (q) => {
    if (mode !== 'scatter' || scatter.range !== 'area') return null;
    const feature = api
      .getProject()
      .features.filter(
        (f) => f.geometry === 'polygon' && api.visibleFeature?.(f) !== false && containsPoint(api.getProject(), f, q),
      )
      .map((f) => ({
        f,
        area: area([polygon([f.nodes, ...(f.holes || [])].map((r) => r.map((id) => api.getProject().nodes[id])))]),
      }))
      .sort((a, b) => a.area - b.area)[0]?.f;
    return feature
      ? [feature.nodes, ...(feature.holes || [])].map((r) => {
          const points = r.map((id) => ({ ...api.getProject().nodes[id] }));
          return [...points, points[0]];
        })
      : [];
  };
  let scatterInputs;
  const scatterTypes = new Set(SCATTER_TYPES), businessTypes = new Set(BUSINESS_TYPES);
  const scatterPayload = (project, excluded = []) => {
    if (mode !== 'scatter') return {};
    const revision = api.getRevision(), excludedIds = new Set(excluded), id = layer();
    let inputs = !excludedIds.size && scatterInputs?.project === project && scatterInputs.revision === revision
      ? scatterInputs : null;
    if (!inputs) {
      const existing = Object.fromEntries(SCATTER_TYPES.map((kind) => [kind, []]));
      const context = [];
      for (const feature of project.features) {
        if (feature.geometry !== 'point' || excludedIds.has(feature.id)) continue;
        const { category: kind } = feature, point = project.nodes[feature.nodes[0]];
        if (!point) continue;
        if (scatterTypes.has(kind)) existing[kind].push(point);
        if (businessTypes.has(kind)) {
          const { host, layoutSource, sourceUnit } = feature.extensions?.scatter || {};
          context.push({ category: kind, point, host, layoutSource, sourceUnit });
        }
      }
      inputs = { project, revision, existing, context };
      if (!excludedIds.size) scatterInputs = inputs;
    }
    const categories = scatterAll() ? orderedLayers(project, '设施')
      .filter((c) => scatterTypes.has(c.id) && api.canDraw?.(c.id) !== false).map((c) => c.id) : null;
    return {
      facilityCategory: id,
      scatterRange: scatter.range,
      scatterCoverage: scatterCoverage(project, id),
      ...(categories ? {
        scatterCategories: categories,
        scatterCoverageByCategory: Object.fromEntries(categories.map((kind) => [kind, scatterCoverage(project, kind)])),
        scatterExistingByCategory: inputs.existing,
      } : {}),
      scatterDensity: scatter.density,
      scatterContext: inputs.context,
      scatterExisting: inputs.existing[id] || [],
    };
  };
  const canRegenerate = () =>
    lastBatch?.project === api.getProject().id && lastBatch.revision === api.getRevision() && lastBatch.mode === mode;
  function recordCoverage(result, project, id) {
    for (const entry of result.coverages || [
      { category: id, parts: result.parts || [result.rings] },
    ])
      if (entry.parts?.length)
        recordScatterCoverage(project, entry.category, entry.parts, crypto.randomUUID());
  }
  function updateRegenerationButtons() {
    for (const button of root.querySelectorAll('[data-fill-regenerate],[data-fill-larger],[data-fill-smaller]'))
      button.disabled = committing || !canRegenerate();
    if (mode === 'scatter')
      for (const control of root.querySelectorAll(
        '[data-scatter-all],[data-scatter-category],[data-scatter-range],[data-scatter-density],[data-scatter-seed],[data-fill-option]',
      ))
        control.disabled = committing;
    if (mode === 'scatter' && root.querySelector('[data-scatter-category]'))
      root.querySelector('[data-scatter-category]').disabled = committing || scatterAll();
  }
  function regenerate(sizeDirection = 0) {
    if (!canRegenerate()) return;
    if (mode === 'scatter' && !scatterAll() && scatter.category === 'traffic_signals') {
      status('信号灯位置由路口结构确定，重新生成不会改变位置');
      return;
    }
    const size = singleSizeRequest(lastBatch.singleArea, sizeDirection, options.singleSizeStep);
    return commit(lastBatch.point, lastBatch.rings, lastBatch, null, size);
  }
  function remember() {
    const p = api.getProject();
    p.extensions.smartFill = {
      ...p.extensions.smartFill,
      mode,
      landLayer: lastLand,
      buildingLayer: lastBuilding,
      facilities: { ...scatter },
      [mode]: { ...options },
    };
    api.dirty?.();
  }
  function status(text) {
    const el = root.querySelector('[data-fill-status]');
    if (el) el.textContent = text;
    updateRegenerationButtons();
  }
  function clear() {
    opened = false;
    tab = 'fill';
    forceTab = false;
    clearTimeout(timer);
    pendingPoint = null;
    hoverToken++;
    client.cancelPreview();
    hoverBusy = false;
    preview = null;
    cursor = null;
    drawing = false;
    lastBatch = null;
    panelKey = '';
    root.remove();
    if (loadedProjectObject && api.getProject() !== loadedProjectObject) client.close();
    api.button.classList.remove('active');
    api.button.setAttribute('aria-pressed', 'false');
  }
  function toggle() {
    if (active()) {
      clear();
      api.setTool('select');
      return;
    }
    if (api.readOnly?.()) return api.notify('请先截取区域进入平面编辑');
    opened = true;
    tab = 'fill';
    forceTab = true;
    api.setTool('fill', true);
    synchronize();
    remember();
    api.panels();
    api.render();
  }
  function switchMode(next) {
    synchronize();
    remember();
    if (next !== mode) {
      mode = next;
      options = fillOptions(
        api.getProject().extensions.smartFill?.[mode] || {
          ignoreLowRoads: mode === 'land' || defaultIgnoreLowRoads('japan'),
        },
      );
    }
    drawing = false;
    pickerLayer = null;
    client.cancelPreview();
    hoverBusy = false;
    preview = null;
    hoverToken++;
    pendingPoint = null;
    clearTimeout(timer);
    panelKey = '';
    tab = 'fill';
    forceTab = true;
    if (api.getTool() !== 'fill') api.setTool('fill', true, { deferRender: true, preserveFill: true });
    if (api.getActive() !== layer()) api.chooseLayer(layer(), 'fill');
    remember();
    api.panels();
    api.render();
  }
  function tabChanged(next) {
    tab = next;
    preview = null;
    hoverToken++;
    pendingPoint = null;
    clearTimeout(timer);
    const nextTool =
      next === 'fill' ? (drawing ? (options.buildingMode === 'line' ? 'line' : 'polygon') : 'fill') : 'select';
    if (next !== 'fill') drawing = false;
    if (api.getTool() !== nextTool) api.setTool(nextTool, true, { deferRender: true, preserveFill: true });
    api.button.classList.toggle('active', next === 'fill');
    api.button.setAttribute('aria-pressed', String(next === 'fill'));
    if (next === 'fill') api.ensureContext?.();
    api.render();
  }
  function previewAt(q) {
    if (sketchMode()) {
      preview = null;
      pendingPoint = null;
      return;
    }
    if (!active() || drawing || committing) return;
    cursor = q;
    if (mode === 'scatter' && preview?.facilityCategory !== scatterIdentity()) preview = null;
    hoverToken++;
    if (hoverBusy) {
      if (client.cancelPreview()) {
        // Its retained selection token belongs to the interrupted worker.
        // Do not later commit an old preview using a replacement calculator.
        preview = null;
        api.render();
      }
      hoverBusy = false;
    }
    const inside = preview && (preview.parts || [preview.rings]).some((r) => r.length && contains(r, q));
    const sameEdgePoint =
      preview?.kind === 'city-edge' &&
      preview.selectionPoint &&
      Math.hypot(q.x - preview.selectionPoint.x, q.y - preview.selectionPoint.y) * api.getScale() < 1;
    if (
      inside &&
      preview.projectVersion === api.getRevision() &&
      (mode === 'land' ||
        (mode === 'scatter' &&
          (scatter.range !== 'area' || JSON.stringify(rangeAt(q)) === JSON.stringify(preview.rings))) ||
        preview.kind === 'block' ||
        sameEdgePoint)
    ) {
      pendingPoint = null;
      clearTimeout(timer);
      return;
    }
    pendingPoint = q;
    if (preview && !(preview.parts || [preview.rings]).some((r) => r.length && contains(r, q))) {
      preview = null;
      api.render();
    }
    clearTimeout(timer);
    timer = setTimeout(pump, 65);
  }
  async function pump() {
    if (hoverBusy || !pendingPoint || !active() || drawing || committing) return;
    synchronize();
    const q = pendingPoint;
    pendingPoint = null;
    const token = hoverToken,
      project = api.getProject(),
      rev = api.getRevision(),
      destination = mode === 'scatter' ? scatterIdentity() : layer();
    hoverBusy = token;
    status(
      mode === 'scatter'
        ? ['traffic_signals', 'crossing', 'bus_stop'].includes(scatter.category)
          ? '分析道路连接…'
          : '匹配设施分布…'
        : '识别街区…',
    );
    try {
      const rings = rangeAt(q);
      if (rings && !rings.length) {
        preview = null;
        status('该位置没有可用的面');
        api.render();
        return;
      }
      const pending = client.request(
        project,
        rev,
        {
          mode,
          options,
          point: q,
          rings,
          ...scatterPayload(project),
          previewOnly: true,
        },
        api.getScale(),
      );
      if (mode === 'building') api.prepareEdit?.();
      const result = await pending;
      if (token === hoverToken && active() && api.getProject() === project && api.getRevision() === rev) {
        preview = result
          ? { ...result, projectVersion: rev, facilityCategory: mode === 'scatter' ? destination : undefined }
          : null;
        let scatterPreview;
        if (result?.kind === 'scatter') {
          const facility = destination === 'all' ? null : categoryLabel(category(destination));
          scatterPreview = locale().startsWith('en')
            ? `Preview: ${result.scatter.length} · ${facility ?? 'facilities'}`
            : `预览 ${result.scatter.length} 个${facility ?? '设施'} · 点击散布`;
        }
        status(
          result?.complete
            ? '这片建成区已完成本类设施散布，可清除散布记录后重试'
            : result?.kind === 'scatter'
              ? scatterPreview
              : result?.kind === 'single'
                ? '点击生成单个建筑'
                : result
                  ? `${Math.round(result.area).toLocaleString()} m²${mode === 'building' ? ' · 点击生成建筑' : ' · 点击填充用地'}`
                  : mode === 'scatter'
                    ? '该位置尚未识别到已绘制的建成区，可使用已有面或绘制范围'
                    : mode === 'building'
                      ? '点击可尝试生成城市边缘建筑'
                      : '该位置没有可填充的街区',
        );
        api.render();
      }
    } catch (error) {
      if (token === hoverToken && active()) {
        preview = null;
        status(error.message);
        api.render();
      }
    } finally {
      if (hoverBusy === token) {
        hoverBusy = false;
        if (pendingPoint) timer = setTimeout(pump, 0);
      }
    }
  }
  async function commit(q, rings = null, regenerate = null, line = null, sizeChange = null) {
    if (committing) return;
    committing = true;
    if (drawing) {
      drawing = false;
      api.setTool('fill', true, { preserveFill: true });
    }
    hoverToken++;
    clearTimeout(timer);
    pendingPoint = null;
    client.cancelPreview();
    hoverBusy = false;
    synchronize();
    const project = api.getProject(),
      rev = api.getRevision(),
      type = mode,
      id = layer(),
      mapScale = api.getScale(),
      settings = { ...(regenerate?.settings || options) },
      seed = regenerate
        ? crypto.randomUUID()
        : (type === 'scatter' ? preview?.seed : '') || settings.seed || crypto.randomUUID();
    if (type === 'scatter' && !rings) rings = rangeAt(q);
    if (rings && !rings.length) {
      committing = false;
      return api.notify('请点击一个面或改用街区范围');
    }
    if (
      ['land', 'scatter'].includes(type) &&
      !(type === 'scatter' && scatterAll()) &&
      api.canDraw &&
      !api.canDraw(id)
    ) {
      committing = false;
      return api.notify('该图层已锁定');
    }
    status(type === 'building' ? '匹配建筑模板并检查道路间距…' : '计算填充范围…');
    try {
      const pending = client.request(
        project,
        rev,
        {
          mode: type,
          ...scatterPayload(project, regenerate?.ids),
          ...(regenerate && type === 'scatter'
            ? {
                scatterRange: 'explicit',
                scatterParts: regenerate.parts,
                scatterPartsByCategory: regenerate.coverages
                  ? Object.fromEntries(regenerate.coverages.map((c) => [c.category, c.parts]))
                  : undefined,
              }
            : {}),
          options: type === 'land' && regenerate ? { ...settings, seed } : settings,
          point: q,
          rings,
          line: line || regenerate?.line,
          seed,
          requestedBuildingSize: sizeChange,
          previousBuildingSource: regenerate?.singleSource,
          previousBuildingFootprint: regenerate?.singleFootprint,
          avoidGenerationKeys:
            type === 'building' && regenerate && !sizeChange ? regenerate.generationHistory || [] : [],
          avoidTemplateIndexes:
            type === 'building' && regenerate && !sizeChange ? regenerate.sourceHistory || [] : [],
          targetSeed: regenerate?.targetSeed || preview?.targetSeed,
          selectionToken: !regenerate && preview?.projectVersion === rev ? preview.selectionToken : null,
          usedTemplateIndexes:
            type === 'building' && !['single', 'line'].includes(settings.buildingMode)
              ? [
                  ...new Set([
                    ...project.features
                      .filter((f) => f.extensions?.buildingGenerator?.sourceStyle === settings.style)
                      .map((f) => f.extensions.buildingGenerator.sourceTemplateIndex)
                      .filter(Number.isInteger),
                    ...(regenerate?.sourceHistory || []),
                  ]),
                ]
              : [],
          excludeIds: regenerate?.ids,
        },
        mapScale,
        (plan) => {
          if (api.getProject() === project && api.getRevision() === rev) {
            preview = { ...plan, projectVersion: rev };
            api.render();
          }
        },
      );
      // Capture the unchanged undo baseline while the calculator works. It
      // remains cached until edit() records it, and no history entry is added
      // for cancelled or failed generation.
      api.prepareEdit?.();
      const result = await pending;
      if (api.getProject() !== project || api.getRevision() !== rev) throw Error('地图已改变，本次生成未写入，请重试');
      if (!result) return api.notify(type === 'scatter' ? '该位置没有可用的散布范围' : '该位置没有可填充区域');
      if (type === 'scatter' && !result.scatter.length) {
        if (result.complete) {
          status('这片建成区已完成本类设施散布，可清除散布记录后重试');
          preview = null;
          api.render();
          return;
        }
        if (result.parts?.length) {
          api.edit(() => recordCoverage(result, project, id), '记录已检查的散布范围');
          client.reuseAfterPointEdit(project, api.getRevision());
        }
        const message =
          scatter.category === 'bus_stop'
            ? '没有新增公交站：附近干道已覆盖，或没有可用的候车侧位置'
            : scatter.category === 'traffic_signals'
              ? '没有新增信号灯：现有路口已覆盖，或范围内没有符合道路结构条件的地面路口'
              : scatter.category === 'crossing'
                ? '没有新增人行横道：已有横道已覆盖，或范围内没有合适的地面步行过街点'
                : BUSINESS_TYPES.includes(scatter.category)
                  ? '没有新增设施：已有同类设施已充足，或此处建筑的样本分布没有新增位置；可扩大范围或调整密度'
                  : '没有新增设施：现有数量已充足，或范围内没有合适的步道位置';
        status(message);
        api.notify(message);
        return;
      }
      if (type === 'building' && api.canDraw) {
        const locked = [...new Set(result.source.map((source) => generatedBuildingCategory(project, source)))].filter(
          (layer) => !api.canDraw(layer),
        );
        if (locked.length)
          throw Error('生成结果包含已锁定的图层：' + locked.map((id) => category(id)?.name || id).join('、'));
      }
      const created = [];
      const applied = api.edit(
        () => {
          if (regenerate) removeFeatures(project, regenerate.ids);
          if (type === 'scatter') {
            for (const [pointIndex, point] of result.scatter.entries()) {
              const feature = addFeature(
                project,
                point.category || id,
                [{ x: point.x, y: point.y }],
                point.featureId ? { id: point.featureId } : {},
              );
              const metadata = point.scatterMetadata || result.diagnostics.placements?.[pointIndex] || {},
                placement = Object.fromEntries(
                  [
                    'host',
                    'layoutSource',
                    'sourceUnit',
                    'roadId',
                    'group',
                    'direction',
                    'model',
                    'placementBand',
                    'frontage',
                    'frontageDepth',
                    'depthFraction',
                  ]
                    .filter((key) => metadata[key] !== undefined)
                    .map((key) => [key, metadata[key]]),
                );
              feature.extensions.scatter = {
                seed: result.seed,
                profileVersion: result.diagnostics.profileVersion,
                ...placement,
                ...(point.scatterMetadata?.profileVersion
                  ? { profileVersion: point.scatterMetadata.profileVersion }
                  : {}),
                ...(point.scatterMetadata?.occurrenceVersion
                  ? { occurrenceVersion: point.scatterMetadata.occurrenceVersion }
                  : {}),
                ...(point.scatterMetadata?.roadPriorityVersion
                  ? { roadPriorityVersion: point.scatterMetadata.roadPriorityVersion }
                  : {}),
                ...(result.diagnostics.roadPriorityVersion
                  ? { roadPriorityVersion: result.diagnostics.roadPriorityVersion }
                  : {}),
                ...(result.diagnostics.occurrenceVersion
                  ? { occurrenceVersion: result.diagnostics.occurrenceVersion }
                  : {}),
                ...(result.diagnostics.placements?.[pointIndex]?.host
                  ? {
                      host: result.diagnostics.placements[pointIndex].host,
                      layoutSource: result.diagnostics.placements[pointIndex].layoutSource,
                      sourceUnit: result.diagnostics.placements[pointIndex].sourceUnit,
                    }
                  : {}),
              };
              created.push(feature.id);
            }
            recordCoverage(result, project, id);
          } else if (type === 'land') {
            const feature = addFeature(project, id, result.rings[0].slice(0, -1));
            if (result.rings.length > 1)
              feature.holes = result.rings.slice(1).map((r) =>
                r.slice(0, -1).map((point) => {
                  const node = crypto.randomUUID();
                  project.nodes[node] = { ...point };
                  return node;
                }),
              );
            feature.extensions.smartFill = {
              mode: 'land',
              seed: result.seed || settings.seed,
            };
            created.push(feature.id);
          } else
            for (let i = 0; i < result.buildings.length; i++) {
              const feature = addGeneratedBuilding(project, result.buildings[i], result.source[i], result);
              created.push(feature.id);
            }
          // The fill workflow keeps its options visible. Hundreds of node
          // handles would obscure the generated layout until the tool closes.
          api.select([]);
        },
        type === 'scatter' ? '散布设施' : type === 'land' ? '智能填充用地' : regenerate ? '重新生成建筑' : '生成建筑',
        { appendOnly: !regenerate },
      );
      if (applied === false) throw Error('生成结果未写入，请重试');
      if (!regenerate) client.reuseAfterAppend(project, rev, api.getRevision(), mapScale, created);
      if (type === 'scatter' && !scatterAll() && !['bank', 'crossing', 'mall', 'department_store'].includes(id))
        client.reuseAfterPointEdit(project, api.getRevision());
      lastBatch = {
        mode: type,
        project: project.id,
        revision: api.getRevision(),
        ids: created,
        point: { ...(result.selectionPoint || q) },
        rings: rings ? structuredClone(rings) : null,
        parts: result.parts ? structuredClone(result.parts) : result.rings ? [structuredClone(result.rings)] : null,
        coverages: result.coverages ? structuredClone(result.coverages) : null,
        line: line ? structuredClone(line) : regenerate?.line || null,
        settings,
        singleArea: result.kind === 'single' ? result.area : null,
        singleSource: result.kind === 'single' ? result.source?.[0] : null,
        singleFootprint: result.kind === 'single' ? result.buildings?.[0] : null,
        targetSeed: result.targetSeed || regenerate?.targetSeed || preview?.targetSeed,
        generationHistory: [
          ...new Set([...(regenerate?.generationHistory || []), result.generationKey].filter(Boolean)),
        ],
        sourceHistory: [
          ...new Set([
            ...(regenerate?.sourceHistory || []),
            ...(result.source || []).map((s) => s.template).filter(Number.isInteger),
          ]),
        ],
      };
      preview = null;
      const zoomNote =
        type === 'scatter' &&
        !geometryPaintedAtZoom(project, { category: id, geometry: 'point', style: {} }, osmZoom(api.getScale()))
          ? ' · 当前样式需放大后显示设施图标'
          : '';
      const message =
        type === 'scatter'
          ? `已散布 ${created.length} 个设施${zoomNote}`
          : type === 'land'
            ? '已填充用地'
            : `${regenerate ? '已重新生成' : '已生成'} ${created.length} 栋建筑`;
      status(message);
      api.notify(message);
    } catch (error) {
      console.error('Fill:', error.stack);
      api.notify(error.message);
      status(error.message);
    } finally {
      committing = false;
      updateRegenerationButtons();
      if (sketchMode() && active()) beginDrawing(true);
      api.render();
    }
  }
  function beginDrawing(preserveStatus = false) {
    if (!['building', 'scatter'].includes(mode)) return;
    const focused = document.activeElement;
    const keepModeFocus =
      focused?.matches('[data-fill-mode],[data-scatter-range],[data-scatter-category]') && root.contains(focused);
    const focusSelector = focused?.matches('[data-scatter-range]')
      ? '[data-scatter-range]'
      : focused?.matches('[data-scatter-category]')
        ? '[data-scatter-category]'
        : '[data-fill-mode]';
    const drawingLayer = mode === 'scatter' ? scatter.category : lastBuilding;
    if (api.getActive() !== drawingLayer) api.chooseLayer(drawingLayer);
    drawing = true;
    preview = null;
    hoverToken++;
    api.setTool(mode === 'building' && options.buildingMode === 'line' ? 'line' : 'polygon', true, {
      preserveFill: true,
    });
    api.panels();
    api.render();
    if (keepModeFocus) root.querySelector(focusSelector)?.focus({ preventScroll: true });
    if (!preserveStatus) status(options.buildingMode === 'line' ? '绘制沿线生成建筑的引导线' : '绘制生成范围');
  }
  function finishDrawing(ring) {
    const along = mode === 'building' && options.buildingMode === 'line';
    drawing = false;
    api.setTool('fill', true, { preserveFill: true });
    if (ring.length >= (along ? 2 : 3))
      commit(along ? ring[0] : polygonCentroid([...ring, ring[0]]), along ? null : [ring], null, along ? ring : null);
    api.panels();
  }
  const check = (key, label) =>
    `<label class="fill-toggle">${label}<input type="checkbox" data-fill-option="${key}" ${options[key] ? 'checked' : ''}></label>`;
  const number = (key, label, step = 'any') =>
    `<label>${label}<input type="number" data-fill-option="${key}" min="0" step="${step}" value="${options[key]}"></label>`;
  const rowSliderFields = {
    houseGap: { label: '房屋间距 / m', min: 0, max: 200, offset: 0.1, digits: 2 },
    houseArea: { label: '平均占地 / m²', min: 12, max: 10000, offset: 0, digits: 0 },
    houseSimilarity: { label: '房屋形状相似度' },
    houseSizeSimilarity: { label: '房屋大小相似度' },
  };
  const sliderPosition = (field, value) => field.max === undefined ? value * 100 : Math.max(0, Math.min(100,
    100 * Math.log((value + field.offset) / (field.min + field.offset)) /
    Math.log((field.max + field.offset) / (field.min + field.offset))));
  const sliderValue = (field, position) => field.max === undefined ? position / 100 : Number((
    (field.min + field.offset) * Math.pow((field.max + field.offset) / (field.min + field.offset), position / 100) - field.offset
  ).toFixed(field.digits));
  const sliderText = (field, value) => field.max === undefined ? `${Math.round(value * 100)}%` : String(value);
  const rowSliders = () => Object.entries(rowSliderFields).map(([key, field]) => {
    const position = Math.round(sliderPosition(field, options[key])), value = sliderText(field, options[key]);
    return `<label class="fill-building-fit fill-row-slider"><span>${field.label}</span><span data-fill-row-value>${value}</span><input class="opacity-slider" type="range" data-fill-option="${key}" min="0" max="100" step="1" value="${position}" aria-valuetext="${value}" style="--opacity-value:${position}%"></label>`;
  }).join('');
  function renderPanel(host) {
    if (!opened) return false;
    synchronize();
    if (mode === 'scatter') return renderScatterPanel(host);
    if (mode === 'building') client.prepareStyle(api.getProject(), api.getRevision(), options, api.getScale());
    const key = loadedProject + ':' + mode + ':' + layer();
    if (panelKey !== key) {
      panelKey = key;
      const group = mode === 'land' ? '用地' : '建筑',
        layers = projectCategories(api.getProject()).filter((c) => c.group === group && c.geometry === 'polygon');
      root.innerHTML = `<div class="fill-subtabs" role="tablist" aria-label="填充类型"><button type="button" role="tab" data-fill-type="land" aria-selected="${mode === 'land'}">填充用地</button><button type="button" role="tab" data-fill-type="building" aria-selected="${mode === 'building'}">生成建筑</button></div>${mode === 'land' ? `<label>生成图层<select data-fill-layer>${layers.map((c) => `<option value="${c.id}" ${c.id === layer() ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}${mode === 'building' ? `<label>生成方式<select data-fill-mode><option value="block" ${options.buildingMode === 'block' ? 'selected' : ''}>在街区内生成建筑</option><option value="land" ${options.buildingMode === 'land' ? 'selected' : ''}>在用地中生成建筑</option><option value="draw" ${options.buildingMode === 'draw' ? 'selected' : ''}>绘制一个面生成建筑</option><option value="line" ${options.buildingMode === 'line' ? 'selected' : ''}>绘制一条线生成建筑</option><option value="single" ${options.buildingMode === 'single' ? 'selected' : ''}>生成单个建筑</option></select></label><label>建筑风格<select data-fill-style>${BUILDING_STYLES.map(([id, name]) => `<option value="${id}" ${options.style === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>${options.buildingMode === 'line' ? `<label>建筑朝向<select data-fill-option="houseOrientation"><option value="long-perpendicular" ${options.houseOrientation === 'long-perpendicular' ? 'selected' : ''}>长边垂直于线</option><option value="short-perpendicular" ${options.houseOrientation === 'short-perpendicular' ? 'selected' : ''}>短边垂直于线</option><option value="source" ${options.houseOrientation === 'source' ? 'selected' : ''}>按模板原有朝向</option></select></label>${rowSliders()}` : ''}<div class="button-row"><button type="button" data-fill-draw ${sketchMode() ? '' : 'hidden'}>重画生成${options.buildingMode === 'line' ? '线' : '面'}</button></div>` : ''}
      <section class="fill-boundaries">${check('ignoreLowRoads', '忽略低等级道路')}${check('ignoreTunnels', '忽略隧道')}${check('excludeLand', '排除既有用地')}${mode === 'land' ? check('excludeBuildings', '排除建筑') : ''}${check('administrative', '行政区划作为边界')}</section>
      <div class="fill-advanced"><div class="field-row">${mode === 'land' ? number('setback', '道路边缘退让 / m') + number('randomness', '退让随机程度（0–1）', '.05') : number('roadClearance', '道路边缘间距 / m') + number('pathClearance', '步道边缘间距 / m')}</div>${mode === 'building' && options.buildingMode === 'single' ? check('fitGap', '按空地匹配模板') + number('singleBuildingGap', '与既有建筑间距 / m') : options.buildingMode === 'line' && mode === 'building' ? '' : `<div class="field-row">${number('minWidth', '最小地块宽度 / m')}${number('buildingGap', '建筑群缝隙阈值 / m')}</div><div class="field-row">${number('minArea', '最小地块面积 / m²')}${number('simplify', '边缘简化距离 / m')}</div>`}${mode === 'land' ? number('buildingClearance', '建筑群边缘退让 / m') + '<label class="fill-building-fit">贴合建筑程度 <span data-fill-fit-value>' + Math.round(options.buildingFit * 100) + '%</span><input class="opacity-slider" type="range" data-fill-option="buildingFit" min="0" max="1" step="0.05" value="' + options.buildingFit + '"><small>排除建筑时生效。较低：简单直线勾勒；较高：贴合建筑轮廓。</small></label>' : `${['single', 'line'].includes(options.buildingMode) ? '' : `<div class="field-row">${number('alleyClearance', '巷道额外间距 / m')}${number('maxBlockArea', '城市边缘面积阈值 / m²')}</div><div class="field-row">${number('edgeDepth', '城市边缘进深 / m')}${number('edgeLength', '城市边缘长度 / m')}</div>`}${number('sizeRandomness', '房屋大小随机程度（0–1）', '.05')}`}<label>随机种子<input data-fill-seed value="${esc(options.seed)}" placeholder="留空随机"></label></div><div data-fill-status role="status">${mode === 'land' ? '选择要填充的街区' : '选择范围后点击生成建筑'}</div>`;
      root.onchange = (e) => {
        const t = e.target,
          restoreFocus =
            document.activeElement === e.target && e.target.matches('input[type="range"],select')
              ? e.target.hasAttribute('data-fill-mode')
                ? '[data-fill-mode]'
                : e.target.hasAttribute('data-fill-style')
                  ? '[data-fill-style]'
                  : e.target.dataset.fillOption
                    ? `[data-fill-option="${e.target.dataset.fillOption}"]`
                    : null
              : null;
        if (t.hasAttribute('data-fill-layer')) {
          if (mode === 'land') lastLand = t.value;
          else lastBuilding = t.value;
          api.chooseLayer(t.value);
          panelKey = '';
        } else if (t.hasAttribute('data-fill-mode')) {
          options = switchBuildingMode(options, t.value);
          drawing = false;
          api.setTool('fill', true, { preserveFill: true });
          panelKey = '';
        } else if (t.hasAttribute('data-fill-style')) {
          if (options.buildingMode === 'line') {
            const before = rowDefaults(options.style),
              after = rowDefaults(t.value);
            for (const key of Object.keys(after)) if (options[key] === before[key]) options[key] = after[key];
          }
          options.style = t.value;
          options.ignoreLowRoads = defaultIgnoreLowRoads(t.value);
          panelKey = '';
        } else if (t.dataset.fillOption) {
          const field = rowSliderFields[t.dataset.fillOption];
          options[t.dataset.fillOption] = field && t.type === 'range' ? sliderValue(field, Number(t.value)) :
            t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' ? t.value : t.valueAsNumber;
        }
        else if (t.hasAttribute('data-fill-seed')) options.seed = t.value;
        options = fillOptions(options);
        const fitValue = root.querySelector('[data-fill-fit-value]');
        if (fitValue) fitValue.textContent = Math.round(options.buildingFit * 100) + '%';
        const fitInput = root.querySelector('[data-fill-option=buildingFit]');
        if (fitInput) fitInput.disabled = !options.excludeBuildings;
        remember();
        preview = null;
        api.panels();
        if (restoreFocus) root.querySelector(restoreFocus)?.focus({ preventScroll: true });
        if (cursor) previewAt(cursor);
      };
      root.oninput = (e) => {
        const field = rowSliderFields[e.target.dataset.fillOption];
        if (field && e.target.type === 'range') {
          const position = Number(e.target.value), value = sliderText(field, sliderValue(field, position));
          e.target.style.setProperty('--opacity-value', position + '%');
          e.target.setAttribute('aria-valuetext', value);
          e.target.closest('label').querySelector('[data-fill-row-value]').textContent = value;
        }
        if (e.target.dataset.fillOption !== 'buildingFit') return;
        const percent = Math.round(Number(e.target.value) * 100);
        root.style.setProperty('--opacity-value', percent + '%');
        root.querySelector('[data-fill-fit-value]').textContent = percent + '%';
      };
      root.style.setProperty('--opacity-value', Math.round(options.buildingFit * 100) + '%');
      const fit = root.querySelector('[data-fill-option=buildingFit]')?.closest('label');
      if (fit) {
        const caption = document.createElement('span'), controls = document.createElement('span');
        caption.textContent = '贴合建筑程度';
        controls.className = 'fill-fit-controls';
        controls.append(fit.querySelector('input'), fit.querySelector('[data-fill-fit-value]'));
        fit.replaceChildren(caption, controls);
      }
      if (mode === 'land') root.querySelector('[data-fill-option=buildingFit]').disabled = !options.excludeBuildings;
      if (mode === 'building' && options.buildingMode === 'single')
        root
          .querySelector('.fill-advanced')
          .insertAdjacentHTML('beforeend', number('singleSizeStep', '每次调整占地面积 / %', '1'));
      const actions = document.createElement('div');
      actions.className = 'button-row fill-regeneration';
      actions.innerHTML = '<button type="button" data-fill-regenerate>重新生成</button>';
      if (mode === 'building' && options.buildingMode === 'single') {
        const sizes = document.createElement('div');
        sizes.className = 'button-row';
        sizes.innerHTML =
          '<button type="button" data-fill-larger>生成更大建筑</button><button type="button" data-fill-smaller>生成更小建筑</button>';
        root.querySelector('.fill-advanced').before(sizes);
        sizes.querySelector('[data-fill-larger]').onclick = () => regenerate(1);
        sizes.querySelector('[data-fill-smaller]').onclick = () => regenerate(-1);
      }
      actions.querySelector('button').onclick = () => regenerate();
      const anchor=root.querySelector('[data-fill-style]')?.closest('label')||root.querySelector('[data-fill-layer]')?.closest('label');
      if(anchor)anchor.after(actions);else root.querySelector('.fill-subtabs').after(actions);
      root.querySelector('[data-fill-draw]')?.addEventListener('click', () => beginDrawing());
      root.querySelector('.fill-subtabs').classList.add('transform-tabs');
      root
        .querySelector('.fill-subtabs')
        .insertAdjacentHTML('beforeend', '<button type="button" data-fill-type="scatter">散布设施</button>');
      root.querySelectorAll('[data-fill-type]').forEach((button) => {
        button.classList.toggle('active', button.dataset.fillType === mode);
        button.onclick = () => switchMode(button.dataset.fillType);
      });
    }
    host.append(root);
    updateRegenerationButtons();
    if (sketchMode() && tab === 'fill' && !drawing && !committing && !sketchScheduled) {
      sketchScheduled = true;
      queueMicrotask(() => {
        sketchScheduled = false;
        if (sketchMode() && active() && !drawing && !committing) beginDrawing();
      });
    }
    return true;
  }
  function renderScatterPanel(host) {
    const focused = document.activeElement,
      focusSelector = root.contains(focused)
        ? ['data-scatter-category', 'data-scatter-range', 'data-scatter-density', 'data-scatter-seed'].find((key) =>
            focused.hasAttribute(key),
          )
        : null;
    const advancedOpen = root.querySelector('.fill-advanced')?.open;
    const key = `${loadedProject}:scatter`;
    if (panelKey !== key) {
      panelKey = key;
      root.onchange = null;
      root.oninput = null;
      root.innerHTML = `<div class="fill-subtabs transform-tabs"><button type="button" data-fill-type="land">填充用地</button><button type="button" data-fill-type="building">生成建筑</button><button type="button" class="active" data-fill-type="scatter">散布设施</button></div>
        <label class="fill-toggle">散布所有设施<input type="checkbox" data-scatter-all ${scatter.all ? 'checked' : ''}></label>
        <label>设施类型<select data-scatter-category>${orderedLayers(api.getProject(), '设施')
          .filter((c) => SCATTER_TYPES.includes(c.id))
          .map(({ id, name }) => `<option value="${id}" ${id === scatter.category ? 'selected' : ''}>${name}</option>`)
          .join('')}</select></label>
        <label>散布范围<select data-scatter-range><option value="built">在建成区内散布</option><option value="block">选中的街区</option><option value="area">点击已有的面</option><option value="draw">绘制一个范围</option></select></label>
        <section class="fill-boundaries">${check('ignoreLowRoads', '忽略低等级道路')}${check('administrative', '行政区划作为边界')}</section>
        <button type="button" data-fill-draw>绘制散布范围</button>
        <div class="button-row"><button type="button" data-fill-regenerate>重新散布</button></div>
        <div class="fill-advanced"><label>统计密度倍率<input data-scatter-density type="number" min="0" max="10" step="0.1" value="${scatter.density}"></label><label>随机种子<input data-scatter-seed value="${esc(options.seed)}" placeholder="留空随机"></label></div><div data-fill-status role="status">选择散布范围以预览设施位置</div>`;
      root.querySelector('[data-scatter-category]').closest('label').after(root.querySelector('[data-fill-regenerate]').closest('.button-row'));
      root.querySelector('[data-scatter-range]').value = scatter.range;
      root.querySelectorAll('[data-fill-type]').forEach((b) => (b.onclick = () => switchMode(b.dataset.fillType)));
      const refresh = (focus = null) => {
        hoverToken++;
        pendingPoint = null;
        clearTimeout(timer);
        client.cancelPreview();
        hoverBusy = false;
        remember();
        preview = null;
        api.panels();
        api.render();
        if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
        if (cursor && !sketchMode()) previewAt(cursor);
      };
      root.querySelector('[data-scatter-category]').onchange = (e) => {
        scatter.category = e.target.value;
        lastBatch = null;
        if (['traffic_signals', 'crossing', 'bus_stop'].includes(scatter.category) && scatter.range === 'block')
          scatter.range = 'built';
        tab = 'fill';
        forceTab = true;
        api.chooseLayer(scatter.category, 'fill');
        tab = 'fill';
        forceTab = true;
        refresh('[data-scatter-category]');
      };
      root.querySelector('[data-scatter-all]').onchange = (e) => {
        scatter.all = e.target.checked;
        lastBatch = null;
        refresh('[data-scatter-all]');
      };
      root.querySelector('[data-scatter-range]').onchange = (e) => {
        scatter.range = e.target.value;
        drawing = false;
        api.setTool('fill', true, { preserveFill: true });
        refresh('[data-scatter-range]');
      };
      root.querySelector('[data-scatter-density]').onchange = (e) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n >= 0 && n <= 10) {
          scatter.density = n;
          refresh();
        }
      };
      root.querySelector('[data-scatter-seed]').onchange = (e) => {
        options.seed = e.target.value;
        refresh();
      };
      root.querySelectorAll('[data-fill-option]').forEach(
        (el) =>
          (el.onchange = () => {
            options[el.dataset.fillOption] = el.checked;
            refresh();
          }),
      );
      root.querySelector('[data-fill-draw]')?.addEventListener('click', () => beginDrawing());
      root.querySelector('[data-fill-regenerate]').onclick = () => regenerate();
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.dataset.scatterReset = '';
      reset.textContent = scatterAll() ? '清除所有设施的散布范围记录' : '清除本类设施的散布范围记录';
      root.querySelector('.fill-advanced').append(reset);
      reset.onclick = () => {
        api.edit(() => {
          if (api.getProject().extensions.facilityScatter)
            api.getProject().extensions.facilityScatter.areas = api
              .getProject()
              .extensions.facilityScatter.areas.filter((a) => !scatterAll() && a.category !== scatter.category);
        }, '清除散布范围记录');
        lastBatch = null;
        refresh();
        status('已清除本类设施的范围记录，已有设施仍会减少新增量');
      };
    }
    host.append(root);
    root.querySelector('[data-scatter-category]').value = scatter.category;
    root.querySelector('[data-scatter-all]').checked = !!scatter.all;
    root.querySelector('[data-scatter-reset]').textContent = scatterAll()
      ? '清除所有设施的散布范围记录'
      : '清除本类设施的散布范围记录';
    root.querySelector('[data-scatter-range]').value = scatter.range;
    root.querySelector('[data-fill-draw]').hidden = scatter.range !== 'draw';
    root.querySelector('.fill-boundaries').hidden = scatter.range !== 'block';
    const fixedSignals = !scatterAll() && scatter.category === 'traffic_signals';
    root.querySelector('[data-scatter-density]').closest('label').hidden = fixedSignals;
    root.querySelector('[data-scatter-seed]').closest('label').hidden = fixedSignals;
    root.querySelector('[data-fill-regenerate]').hidden = fixedSignals;
    if (advancedOpen) root.querySelector('.fill-advanced').open = true;
    if (focusSelector) root.querySelector(`[${focusSelector}]`)?.focus({ preventScroll: true });
    updateRegenerationButtons();
    if (sketchMode() && tab === 'fill' && !drawing && !committing && !sketchScheduled) {
      sketchScheduled = true;
      queueMicrotask(() => {
        sketchScheduled = false;
        if (sketchMode() && active() && !drawing && !committing) beginDrawing();
      });
    }
    return true;
  }
  function overlay() {
    if (!active() || drawing || !preview || preview.projectVersion !== api.getRevision() || sketchMode()) return '';
    if (preview.kind === 'single')
      return `<circle data-fill-point-preview cx="${preview.point.x}" cy="${preview.point.y}" r="${4 / api.getScale()}" fill="#23876c40" stroke="#1c966c" stroke-width="${1.5 / api.getScale()}" pointer-events="none"/>`;
    const style = resolvedStyle(api.getProject(), {
        category: layer(),
        geometry: 'polygon',
        style: {},
      }),
      d = (preview.parts || [preview.rings])
        .flatMap((rs) => rs.map((r) => r.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ') + 'Z'))
        .join(' ');
    return (
      `<path data-fill-preview="${mode}" d="${d}" fill="${mode === 'land' ? esc(style.color) : '#23876c'}" fill-opacity=".3" fill-rule="evenodd" stroke="#1c966c" stroke-width="${1.5 / api.getScale()}" pointer-events="none"/>` +
      (mode === 'scatter'
        ? (preview.scatter || [])
            .map(
              (p) =>
                `<circle data-scatter-preview cx="${p.x}" cy="${p.y}" r="${3 / api.getScale()}" fill="#176e56" stroke="white" stroke-width="${1 / api.getScale()}" pointer-events="none"/>`,
            )
            .join('')
        : '')
    );
  }
  const consume = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  api.map.addEventListener(
    'pointermove',
    (e) => {
      if (!active() || drawing || e.buttons) return;
      previewAt(api.coord(e));
    },
    true,
  );
  api.map.addEventListener('pointerleave', () => {
    if (!active() || committing || drawing) return;
    clearTimeout(timer);
    pendingPoint = null;
    hoverToken++;
    client.cancelPreview();
    hoverBusy = false;
    preview = null;
    cursor = null;
    api.render();
  });
  for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick'])
    api.map.addEventListener(
      type,
      (e) => {
        if (!active() || drawing || e.button !== 0) return;
        if (type === 'pointerdown' && api.isPickingLayer?.()) {
          if (api.confirmPickedLayer?.() === false) {
            consume(e);
            return;
          }
        }
        if (type === 'click' && api.isPickingLayer?.()) {
          consume(e);
          return;
        }
        consume(e);
        if (type === 'pointerdown') api.map.focus({ preventScroll: true });
        if (type === 'click') sketchMode() ? beginDrawing() : commit(api.coord(e));
      },
      true,
    );
  api.map.addEventListener('editor-tool-change', (e) => {
    if (e.detail.preserveFill) return;
    if (e.detail.tool !== 'fill' && !(drawing && ['polygon', 'line'].includes(e.detail.tool))) clear();
    else {
      api.button.classList.add('active');
      api.button.setAttribute('aria-pressed', 'true');
    }
  });
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.target.matches('input,textarea,select,[contenteditable="true"]')) return;
      if (opened && tab === 'fill') {
        if (matchesKey(e, api.settings().shortcuts.construction)) {
          consume(e);
          api.closeLayerPicker?.();
          switchMode('building');
          return;
        }
        if (matchesKey(e, api.settings().shortcuts.zoning)) {
          consume(e);
          switchMode('land');
          api.openLayerPicker?.('用地');
          return;
        }
        if (matchesKey(e, api.settings().shortcuts.amenity)) {
          consume(e);
          switchMode('scatter');
          api.openLayerPicker?.('设施');
          return;
        }
      }
      if (matchesKey(e, api.settings().shortcuts.fill)) {
        consume(e);
        toggle();
        return;
      }
      if (active() && !drawing && !api.isPickingLayer?.() && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (mode === 'building' && options.buildingMode === 'single' && ['+', '=', '-'].includes(e.key)) {
          consume(e);
          regenerate(e.key === '-' ? -1 : 1);
          return;
        }
        if ([api.settings().shortcuts.finish, api.settings().shortcuts.draw].some(key => matchesKey(e, key))) {
          if (canRegenerate()) {
            consume(e);
            regenerate();
            return;
          }
        }
      }
      if (
        active() &&
        (!drawing || !api.draftSize?.()) &&
        mode === 'building' &&
        matchesKey(e, api.settings().shortcuts.draw)
      ) {
        consume(e);
        if (canRegenerate()) regenerate();
        else if (sketchMode()) beginDrawing();
      }
    },
    true,
  );
  api.button.onclick = toggle;
  return {
    preload: () => {
      const project = api.getProject();
      const prepare = () => {
        if (api.getProject() !== project) return;
        synchronize();
        if (mode === 'building') client.prepareStyle(project, api.getRevision(), options, api.getScale());
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(prepare, { timeout: 1500 });
      else setTimeout(prepare, 100);
    },
    toggle,
    renderPanel,
    overlay,
    isDrawing: () => drawing,
    finishDrawing,
    active,
    close: clear,
    isOpen: () => opened,
    onLayerChange: () => {
      if (pickerLayer && mode === 'scatter') scatter.all = false;
      if (['建筑', '用地'].includes(category(api.getActive())?.group) || SCATTER_TYPES.includes(api.getActive()))
        synchronize();
      else if (active() && mode === 'scatter') clear();
      if (mode === 'building') client.prepareStyle(api.getProject(), api.getRevision(), options, api.getScale());
    },
    tab: () => tab,
    tabChanged,
    takeNavigation: () => {
      const force = forceTab;
      forceTab = false;
      return force;
    },
    pickerChanged: () => {
      pickerLayer = null;
    },
    pickedLayer: (item) => {
      if (active() && mode === 'scatter' && item.group === '设施') {
        scatter.all = false;
        preview = null;
        lastBatch = null;
        remember();
        api.panels();
      }
    },
    acceptsPickedLayer: (item) => mode !== 'scatter' || item.group !== '设施' || SCATTER_TYPES.includes(item.id),
    pickerPreview: (item, pointer) => {
      if (!active() || !item || !(mode === 'scatter' ? item.group === '设施' : item.group === '用地')) return;
      pickerLayer = item.id;
      if (mode === 'scatter' && !SCATTER_TYPES.includes(item.id)) {
        hoverToken++;
        pendingPoint = null;
        clearTimeout(timer);
        client.cancelPreview();
        hoverBusy = false;
        preview = null;
        status('该设施不支持散布，请选择其他设施');
        api.render();
        return;
      }
      previewAt(api.coord({ clientX: pointer.x, clientY: pointer.y }));
    },
  };
}
