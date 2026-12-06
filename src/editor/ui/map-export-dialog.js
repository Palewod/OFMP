import { exportPreferences, exportLayerTree, exportLayerSelected, exportStroke } from '../render/export-options.js';
import { esc } from '../render/render.js';
const KEY = 'ofmp.export-options.v1';
export function mapExportDialog(getProject, getZoom) {
  const $ = (id) => document.getElementById(id),
    dialog = $('exportDialog');
  let memory, tree;
  const current = () => memory[memory.mode];
  const persist = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(memory));
    } catch {}
  };
  const selected = (id) => exportLayerSelected(getProject(), memory.mode, current(), id);
  const syncChecks = () => {
    for (const input of $('exportLayers').querySelectorAll('[data-export-leaf]'))
      input.checked = selected(input.dataset.exportLeaf);
    for (const input of $('exportLayers').querySelectorAll('[data-export-group]')) {
      const group = tree.find((g) => g.id === input.dataset.exportGroup),
        count = group.layers.filter((l) => selected(l.id)).length;
      input.checked = count === group.layers.length;
      input.indeterminate = count > 0 && count < group.layers.length;
    }
  };
  const renderTree = () => {
    $('exportLayers').innerHTML = tree
      .map(
        (g) =>
          `<details class="export-category" ${g.id === '路网' ? 'open' : ''}><summary><label class="export-check"><input type="checkbox" data-export-group="${esc(g.id)}"><span>${esc(g.name)}</span></label></summary><div class="export-layer-list">${g.layers.map((l) => `<div class="export-layer-row"><label class="export-check"><input type="checkbox" data-export-leaf="${esc(l.id)}"><span>${esc(l.name)}</span></label>${memory.mode === 'line' ? `<label class="export-line-width"><span>线宽 / m</span><input aria-label="${esc(l.name)}线宽 / m" data-export-width="${esc(l.id)}" type="number" min="0.001" step="any" value="${exportStroke(getProject(), current(), l.id)}"></label>` : ''}</div>`).join('')}</div></details>`,
      )
      .join('');
    syncChecks();
  };
  const render = () => {
    $('exportMapMode').value = memory.mode;
    $('exportFormat').value = current().format;
    $('exportZoom').value = current().zoom;
    $('exportWidth').value = memory.shared.width;
    $('exportImageQuality').value = memory.shared.quality;
    $('exportBackground').value = current().background;
    $('exportLineColor').value = current().lineColor;
    $('exportLineColors').hidden = memory.mode !== 'line';
    $('exportImageQuality').disabled = !['jpeg', 'webp', 'pdf'].includes(current().format);
    renderTree();
  };
  for (const [id, key] of [
    ['exportFormat', 'format'],
    ['exportZoom', 'zoom'],
    ['exportBackground', 'background'],
    ['exportLineColor', 'lineColor'],
  ])
    $(id).addEventListener('input', () => {
      if (!memory) return;
      current()[key] = $(id).type === 'number' ? Number($(id).value) : $(id).value;
      persist();
      if (id === 'exportFormat') $('exportImageQuality').disabled = !['jpeg', 'webp', 'pdf'].includes(current().format);
    });
  for (const [id, key] of [
    ['exportWidth', 'width'],
    ['exportImageQuality', 'quality'],
  ])
    $(id).addEventListener('input', () => {
      if (!memory) return;
      memory.shared[key] = Number($(id).value);
      persist();
    });
  $('exportMapMode').addEventListener('change', () => {
    memory.mode = $('exportMapMode').value;
    render();
    persist();
  });
  $('exportLayers').addEventListener('click', (e) => {
    if (e.target.closest('label,input')) e.stopPropagation();
  });
  $('exportLayers').addEventListener('change', (e) => {
    const input = e.target;
    if (input.dataset.exportLeaf) current().layers[input.dataset.exportLeaf] = input.checked;
    if (input.dataset.exportGroup)
      for (const layer of tree.find((g) => g.id === input.dataset.exportGroup).layers)
        current().layers[layer.id] = input.checked;
    if (input.dataset.exportWidth) current().widths[input.dataset.exportWidth] = Number(input.value);
    syncChecks();
    persist();
  });
  for (const [id, value] of [
    ['exportSelectAll', true],
    ['exportSelectNone', false],
  ])
    $(id).addEventListener('click', () => {
      for (const group of tree) for (const layer of group.layers) current().layers[layer.id] = value;
      syncChecks();
      persist();
    });
  return {
    open() {
      let saved = {};
      try {
        saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      } catch {}
      memory = exportPreferences(getProject(), saved, getZoom());
      tree = exportLayerTree(getProject());
      render();
    },
    value() {
      const z = Number($('exportZoom').value);
      if (!Number.isFinite(z) || z < 0 || z > 24) throw Error('显示级别应为 0–24');
      if (memory.mode === 'line' && Object.values(current().widths).some((w) => !(w > 0) || !Number.isFinite(w)))
        throw Error('线宽必须为有效的正数');
      persist();
      return {
        mode: memory.mode,
        options: { ...structuredClone(current()), zoom: z },
      };
    },
  };
}
