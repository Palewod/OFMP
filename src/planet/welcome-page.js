import { welcome } from './setup.js';
import { initI18n, locale, setLocale } from '../editor/ui/i18n.js';

initI18n();
const api = window.ofmpWelcome;
let opening = false;
const panel = welcome({
  load: async project => {
    panel.loading('正在整理地图数据…');
    try { await api.create(project); }
    catch (error) { await panel.show(error.message); }
  },
  open: async () => {
    if (opening) return;
    opening = true;
    try { await api.open(); }
    catch (error) { await panel.show(error.message); }
    finally { opening = false; }
  },
});
const version = document.querySelector('[data-welcome-version]');
const apply = state => {
  if (!state) return;
  if (version.textContent !== state.version) version.textContent = state.version;
  if (state.locale && locale() !== state.locale) setLocale(state.locale);
  if (state.step === 'loading') panel.loading(state.message);
  else panel.show(state.message);
};
api.onState(apply);
apply(await api.state());
