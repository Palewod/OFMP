import { updateMarkup } from './retained-markup.js';
import { esc } from '../render/render.js';
import { t } from './i18n.js';

let measure;

function fitSidebar(list, categories, overview) {
  const workspace = list.closest('.workspace');
  if (!workspace) return;
  measure ??= document.createElement('canvas').getContext('2d');
  const width = (elements) => Math.max(0, ...Array.from(elements, element => {
    const style = getComputedStyle(element);
    measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const name = element.title || element.textContent.trim();
    return Math.max(measure.measureText(name).width, measure.measureText(t(name)).width);
  }));
  const portraitWidth = Math.min(window.innerWidth, window.innerHeight);
  const categoryWidth = overview ? 0 : document.documentElement.lang === 'en'
    ? Math.min(82, Math.max(72, portraitWidth * .2))
    : Math.min((portraitWidth - 58) * .31, width(categories.children) + 18);
  const actionWidth = Math.min(30, Math.max(20, portraitWidth * .064));
  const gap = Math.min(5, Math.max(2, portraitWidth * .01));
  const rowChrome = overview ? 4 * 30 + 42 : 5 * actionWidth + 6 * gap + 36;
  workspace.style.setProperty('--android-left-content-width',
    `${Math.ceil(categoryWidth + width(list.querySelectorAll('.layer-name')) + rowChrome)}px`);
}

export function refreshAndroidLayerColumns(list) {
  const categories = list.previousElementSibling;
  if (!categories?.classList.contains('android-layer-categories')) return;
  const sections = [...list.querySelectorAll(':scope > .layer-section')];
  if (document.body.classList.contains('planet-overview')) {
    categories.hidden = true;
    sections.forEach(section => { section.hidden = false; });
    list.classList.add('android-planet-layer-list');
    fitSidebar(list, categories, true);
    return;
  }
  categories.hidden = false;
  list.classList.remove('android-planet-layer-list');
  let selected = sections.findIndex(section => section.dataset.layerGroup === categories.dataset.selected);
  if (selected < 0) selected = Math.max(0, sections.findIndex(section => section.querySelector('.layer.current')));
  categories.dataset.selected = sections[selected]?.dataset.layerGroup || '';
  updateMarkup(categories, sections.map((section, index) => {
    const heading = section.querySelector('.android-category-heading, .layer-group > span:first-child');
    const title = heading?.firstChild?.textContent?.trim() || section.dataset.layerGroup;
    return `<button type="button" data-layer-column="${index}">${esc(title)}</button>`;
  }).join(''));
  function select(index) {
    sections.forEach((section, position) => {
      section.hidden = position !== index;
      categories.children[position].setAttribute('aria-pressed', String(position === index));
    });
  }
  select(selected);
  fitSidebar(list, categories, false);
  categories.onclick = event => {
    const button = event.target.closest('[data-layer-column]');
    if (!button) return;
    const index = Number(button.dataset.layerColumn);
    categories.dataset.selected = sections[index].dataset.layerGroup;
    select(index);
    list.scrollTop = 0;
    document.getElementById('layerSearch').blur();
  };
}
