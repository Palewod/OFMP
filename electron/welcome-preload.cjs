const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ofmpWelcome', {
  systemLanguage: ipcRenderer.sendSync('system-language'),
  state: () => ipcRenderer.invoke('welcome-state'),
  onState: callback => ipcRenderer.on('welcome-state', (_, state) => callback(state)),
  create: project => ipcRenderer.invoke('welcome-create', project),
  open: () => ipcRenderer.invoke('welcome-open'),
  close: () => ipcRenderer.send('welcome-close'),
});
