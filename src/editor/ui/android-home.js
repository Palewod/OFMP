import { androidButton, androidIcon } from './android-chrome.js';
import { t } from './i18n.js';

function projectLibrary() {
  const ready = new Promise((resolve, reject) => {
    const request = indexedDB.open('ofmp-project-library', 2);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion === 0) {
        db.createObjectStore('catalog', { keyPath: 'id' });
        db.createObjectStore('documents');
      }
      db.createObjectStore('snapshots', { keyPath: ['projectId', 'id'] }).createIndex('project', 'projectId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const access = async (stores, mode, work) => {
    const db = await ready;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      const request = work(transaction);
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  };
  return {
    list: () => access(['catalog'], 'readonly', tx => tx.objectStore('catalog').getAll()),
    read: id => access(['documents'], 'readonly', tx => tx.objectStore('documents').get(id)),
    snapshots: projectId => access(['snapshots'], 'readonly', tx => tx.objectStore('snapshots').index('project').getAll(projectId)),
    readSnapshot: (projectId, id) => access(['snapshots'], 'readonly', tx => tx.objectStore('snapshots').get([projectId, id])),
    removeSnapshot: (projectId, id) => access(['snapshots'], 'readwrite', tx => tx.objectStore('snapshots').delete([projectId, id])),
    saveSnapshot: (projectId, name, data) => access(['snapshots'], 'readwrite', tx =>
      tx.objectStore('snapshots').add({ projectId, id: crypto.randomUUID(), name, data, createdAt: Date.now() })),
    remove: id => access(['catalog', 'documents', 'snapshots'], 'readwrite', tx => {
      tx.objectStore('documents').delete(id);
      tx.objectStore('catalog').delete(id);
      const snapshots = tx.objectStore('snapshots');
      const keys = snapshots.index('project').getAllKeys(id);
      keys.onsuccess = () => { for (const key of keys.result) snapshots.delete(key); };
    }),
    write: (item, data) => access(['catalog', 'documents'], 'readwrite', tx => {
      tx.objectStore('catalog').put(item);
      tx.objectStore('documents').put(data, item.id);
    }),
  };
}

export function installAndroidHome({ createMap, createPlanet, importProject, open, exportFile, settings, about }) {
  const library = projectLibrary();
  Object.assign(window.desktop ??= {}, {
    listSnapshots: async projectId => (await library.snapshots(projectId))
      .map(({ id, name, createdAt }) => ({ id, name, createdAt })).sort((a, b) => b.createdAt - a.createdAt),
    readSnapshot: library.readSnapshot,
    deleteSnapshot: library.removeSnapshot,
    createSnapshot: library.saveSnapshot,
  });
  const root = document.querySelector('.start-screen');
  root.classList.add('android-home');
  root.innerHTML = `
    <div class="android-home-content">
      <header><img src="assets/ofmp.svg" alt="OFMP"><div class="android-home-controls"></div></header>
      <div class="android-home-actions"></div>
      <h2>设备上的存档</h2>
      <div class="android-home-library"></div>
      <p class="android-home-status" role="status"></p>
    </div>`;
  root.querySelector('.android-home-controls').append(
    androidButton('androidHomeSettings', '项目设置', 'settings', settings),
    androidButton('androidHomeAbout', '关于 OFMP', 'info', about),
  );
  const list = root.querySelector('.android-home-library');
  const status = root.querySelector('.android-home-status');
  const actions = root.querySelector('.android-home-actions');
  const run = async action => {
    if (root.dataset.busy !== undefined) return;
    root.dataset.busy = '';
    try { await action(); }
    catch (error) { await show(t('读取或保存项目失败：') + t(error.message)); }
    finally { delete root.dataset.busy; }
  };
  for (const [index, label, icon, action] of [
    [0, '新地图', 'new', createMap], [1, '新星球', 'globe', createPlanet], [2, '导入存档', 'import', importProject],
  ]) {
    const button = androidButton('androidHomeAction' + index, label, icon, () => run(action));
    button.dataset.start = index;
    const text = document.createElement('span');
    text.textContent = label;
    button.append(text);
    actions.append(button);
  }
  const exportName = name => name.replace(/[<>:"/\\|?*]/g, '_') + '.ofmp';
  async function show(message) {
    root.hidden = false;
    document.body.classList.add('welcome-open');
    delete root.dataset.loading;
    status.textContent = message || '';
    try {
      const items = (await library.list()).sort((a,b) => b.modified - a.modified);
      list.replaceChildren(...items.map(card));
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'android-home-empty';
        empty.textContent = '还没有存档';
        list.append(empty);
      }
    } catch (error) {
      status.textContent = t('读取或保存项目失败：') + error.message;
    }
  }
  function card(item) {
    const article = document.createElement('article');
    article.dataset.projectId = item.id;
    const thumbnail = androidButton('androidOpen-' + item.id, '打开项目', item.planet ? 'globe' : 'grid',
      () => run(async () => open(await library.read(item.id))));
    thumbnail.className = 'android-project-thumbnail';
    if (item.thumbnail) {
      const image = new Image();
      image.alt = '';
      image.src = item.thumbnail;
      thumbnail.replaceChildren(image);
    }
    const meta = document.createElement('div');
    const name = document.createElement('input');
    name.value = item.name;
    name.setAttribute('aria-label', '项目名称');
    name.dataset.noTranslate = '';
    name.onkeydown = event => {
      if (event.key === 'Escape') { name.value = item.name; name.blur(); }
      if (event.key === 'Enter') name.blur();
    };
    name.onchange = () => run(async () => {
      const value = name.value.trim();
      if (!value || value === item.name) { name.value = item.name; return; }
      const project = JSON.parse(await library.read(item.id));
      project.name = value;
      await library.write({ ...item, name: value, modified: Date.now() }, JSON.stringify(project));
      await show();
    });
    const time = document.createElement('time');
    time.dateTime = new Date(item.modified).toISOString();
    time.textContent = new Date(item.modified).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
    meta.append(name, time);
    const copy = androidButton('androidDuplicate-' + item.id, '创建副本', 'copy', () => run(async () => {
      const project = JSON.parse(await library.read(item.id));
      project.id = crypto.randomUUID();
      project.name = item.name + t(' 副本');
      await library.write({ ...item, id: project.id, name: project.name, modified: Date.now() }, JSON.stringify(project));
      await show();
    }));
    const exportButton = androidButton('androidExport-' + item.id, '导出存档', 'export',
      () => run(async () => exportFile(exportName(item.name), await library.read(item.id))));
    const removeButton = androidButton('androidDelete-' + item.id, '删除存档', 'trash', () => {
      const dialog = document.createElement('dialog');
      dialog.id = 'androidDeleteProject';
      dialog.className = 'android-exit-dialog';
      dialog.setAttribute('aria-labelledby', 'androidDeleteTitle');
      dialog.innerHTML = `<header class="android-exit-heading">
        <span class="android-exit-mark">${androidIcon('trash')}</span>
        <div><h2 id="androidDeleteTitle">删除存档</h2><p data-project-name></p></div>
      </header><form method="dialog" class="android-exit-actions">
        <button value="cancel" autofocus>取消</button><button value="delete" class="android-delete-confirm">删除</button>
      </form>`;
      const projectName = dialog.querySelector('[data-project-name]');
      projectName.dataset.noTranslate = '';
      projectName.textContent = item.name;
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (dialog.returnValue === 'delete') void run(async () => {
          await library.remove(item.id);
          await show();
        });
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    });
    article.append(thumbnail, meta, copy, exportButton, removeButton);
    return article;
  }
  return {
    active: () => !root.hidden,
    listProjects: library.list,
    readProject: library.read,
    loading(message) { root.dataset.loading = ''; status.textContent = message; },
    show,
    async close() {
      root.hidden = true;
      document.body.classList.remove('welcome-open');
    },
    async save(project, data, thumbnail = '') {
      await library.write({
        id: project.id, name: project.name, modified: Date.now(), thumbnail,
        planet: project.coordinateSystem.type === 'planet',
      }, data);
    },
    async recover(saved) {
      if (!saved?.data) return;
      const project = JSON.parse(saved.data);
      if (project.extensions?.planetOrigin?.editMode === 'full-geometry') return;
      const items = await library.list();
      const previous = items.find(item => item.id === project.id);
      if (!previous || saved.time > previous.modified) {
        project.name += t(' · 恢复草稿');
        project.id = 'recovered-' + project.id.replace(/^recovered-/, '');
        await this.save(project, JSON.stringify(project));
      }
    },
  };
}
