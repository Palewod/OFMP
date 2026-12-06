import {
  COUNTRIES,
  nameTypes,
  nameType,
  prepareNameGenerator,
  generatePlaceNames,
  nameResultsMarkup,
} from './place-name-service.js';
import { nameLibrary } from './name-library-store.js';
import { esc } from '../render/render.js';
import { locale } from './i18n.js';

export function createNameLibraryPanel({ notify, saveFile, getCount }) {
  let country = locale().startsWith('en') ? 'EN' : 'CN',
    category = 'admin',
    draft = '',
    generation = 0,
    unsubscribe,
    activeRoot = null,
    localeSeen = locale(),
    countryChosen = false;
  function syncLocale() {
    const current = locale();
    if (current === localeSeen) return;
    localeSeen = current;
    if (!countryChosen) country = current.startsWith('en') ? 'EN' : 'CN';
  }
  function mount(root) {
    syncLocale();
    activeRoot = root;
    const focusedId = root.contains(document.activeElement) ? document.activeElement.id : '';
    unsubscribe?.();
    category = nameType(country, category);
    const types = nameTypes(country);
    root.classList.add('name-library-panel');
    root.innerHTML = `<div class="name-generator-options"><label><span>语言与地区</span><select id="libraryCountry">${COUNTRIES.map((c) => `<option value="${c.id}" ${c.id === country ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label><label ${types.length === 1 ? 'hidden' : ''}><span>名称类型</span><select id="libraryType">${types
      .map(([id, label]) => `<option value="${id}" ${id === category ? 'selected' : ''}>${esc(label)}</option>`)
      .join('')}</select></label></div>
      <div class="library-add"><input id="libraryName" aria-label="添加地名" placeholder="多个地名用空格分隔" value="${esc(draft)}"><button id="libraryAdd" title="添加地名">添加</button></div>
      <div class="name-generator-results-head"><span>生成灵感</span><button data-library-refresh title="换一批" aria-label="换一批">↻</button></div><div class="name-generator-results name-library-generated"></div>
      <div class="library-file-actions"><button id="libraryExport">导出地名库…</button><button id="libraryImport">导入地名库…</button><input id="libraryFile" type="file" accept=".txt,text/plain" hidden></div>
      <div class="library-list-heading">我的地名库 <span id="libraryCount"></span></div><div class="library-list"></div>
      <p class="library-note">保存到软件配置。输入或导入时支持空格、换行等空白分隔，TXT 导出为每行一个地名。</p>`;
    const find = (s) => root.querySelector(s);
    const report = (work) => Promise.resolve(work).catch((e) => notify(e.message));
    const refreshList = () => {
      if (!root.isConnected) return;
      const names = nameLibrary.list(country, category);
      find('#libraryCount').textContent = `${names.length} 个`;
      find('.library-list').innerHTML = names.length
        ? names
            .map(
              (name) =>
                `<div class="library-row"><span data-no-translate title="${esc(name)}">${esc(name)}</span><button data-library-remove="${encodeURIComponent(name)}" title="移除地名" aria-label="移除地名 ${esc(name)}">×</button></div>`,
            )
            .join('')
        : '<p class="name-library-empty">尚无地名，可输入、点击生成结果或导入 TXT。</p>';
    };
    const refreshGenerated = async () => {
      const token = ++generation;
      find('.name-library-generated').textContent = '正在生成…';
      await prepareNameGenerator();
      if (token !== generation || !root.isConnected) return;
      find('.name-library-generated').innerHTML = nameResultsMarkup(
        generatePlaceNames({ country, category, count: getCount() }),
        { attribute: 'data-library-add', title: '添加到地名库' },
      );
    };
    find('#libraryCountry').onchange = (event) => {
      countryChosen = true;
      country = event.target.value;
      mount(root);
    };
    find('#libraryType').onchange = (event) => {
      category = event.target.value;
      mount(root);
    };
    find('#libraryName').oninput = (event) => {
      draft = event.target.value;
    };
    const add = async () => {
      if (!draft.trim()) return;
      await nameLibrary.addText(country, category, draft);
      draft = '';
      find('#libraryName').value = '';
      find('#libraryName').focus();
    };
    find('#libraryName').onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        report(add());
      }
    };
    find('#libraryAdd').onclick = () => report(add());
    find('[data-library-refresh]').onclick = () => report(refreshGenerated());
    root.onclick = (event) => {
      const add = event.target.closest('[data-library-add]'),
        remove = event.target.closest('[data-library-remove]');
      if (add) report(nameLibrary.add(country, category, decodeURIComponent(add.dataset.libraryAdd)));
      if (remove) report(nameLibrary.remove(country, category, decodeURIComponent(remove.dataset.libraryRemove)));
    };
    find('#libraryImport').onclick = () => find('#libraryFile').click();
    find('#libraryFile').onchange = (event) =>
      report(
        (async () => {
          const file = event.target.files[0];
          if (!file) return;
          await nameLibrary.importText(country, category, await file.text());
          event.target.value = '';
          notify('地名库已导入，重复地名已合并');
        })(),
      );
    find('#libraryExport').onclick = () =>
      report(
        saveFile(
          `${locale().startsWith('en') ? 'place-names' : '地名库'}-${country}-${category}.txt`,
          nameLibrary.exportText(country, category),
          'text/plain;charset=utf-8',
        ),
      );
    unsubscribe = nameLibrary.subscribe(refreshList);
    report(nameLibrary.ready.then(refreshList));
    report(refreshGenerated());
    // Changing country/type rebuilds their options. Preserve keyboard focus
    // so the next arrow key still acts on this control, not the map below.
    if (focusedId === 'libraryCountry' || focusedId === 'libraryType') find('#' + focusedId)?.focus({ preventScroll: true });
  }
  document.addEventListener('ofmp:localechange', () => {
    if (!countryChosen && activeRoot?.isConnected) {
      syncLocale();
      mount(activeRoot);
    }
  });
  return mount;
}
