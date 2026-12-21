// Brücke zwischen Fenster und App. Server-Seiten bekommen nur die Anmeldung,
// die eigene Startseite zusätzlich die Serverliste.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('turnierApp', {
  login: (provider, supabaseUrl) => ipcRenderer.invoke('auth:login', provider, supabaseUrl),
});
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('serverWahl', {
    list: () => ipcRenderer.invoke('servers:list'),
    connect: (url) => ipcRenderer.invoke('servers:connect', url),
    remove: (url) => ipcRenderer.invoke('servers:remove', url),
    forget: () => ipcRenderer.invoke('servers:forget'),
  });
}
