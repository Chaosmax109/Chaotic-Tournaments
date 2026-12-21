// Windows-App: wählt einen Turnier-Server und zeigt dessen Verwaltung in einem eigenen Fenster.
const { app, BrowserWindow, ipcMain, shell, Menu, net } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Öffentlicher Server: steht in der Liste immer oben, und die App verbindet sich beim Start automatisch mit ihm,
// solange man nicht zuletzt einen anderen Server gewählt hat.
const GLOBAL_SERVER = { name: 'Chaotic Tournaments', url: 'https://tournaments.chaotic-fun.de' };
// Rückkehradresse der Anmeldung. Muss in Supabase unter "Redirect URLs" eingetragen sein.
const LOGIN_PORT = 53682;
const LOGIN_RETURN = `http://127.0.0.1:${LOGIN_PORT}/rueckmeldung`;

const store = path.join(app.getPath('userData'), 'server.json');
// Serverliste aus der Zeit, als die App noch „Turnierplan“ hieß, übernehmen
try {
  const old = path.join(app.getPath('appData'), 'Turnierplan', 'server.json');
  if (!fs.existsSync(store) && fs.existsSync(old)) {
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.copyFileSync(old, store);
  }
} catch { /* dann eben mit leerer Liste */ }
const readServers = () => { try { return JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return { servers: [], last: null }; } };
const writeServers = (s) => fs.writeFileSync(store, JSON.stringify(s, null, 2));
const listServers = () => {
  const s = readServers();
  const all = GLOBAL_SERVER.url ? [{ ...GLOBAL_SERVER, global: true }, ...s.servers.filter((x) => x.url !== GLOBAL_SERVER.url)] : s.servers;
  return { servers: all, last: s.last };
};

let win;
let current = null; // Adresse des verbundenen Servers
const startPage = path.join(__dirname, 'start', 'index.html');

// Ohne http:// oder https:// probieren wir erst https, dann http (z. B. für localhost oder das Heimnetz)
function candidates(input) {
  const raw = String(input).trim();
  const explicit = /^https?:\/\//i.test(raw);
  const list = explicit ? [raw] : [`https://${raw}`, `http://${raw}`];
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(raw);
  if (!explicit && local) list.reverse();
  return list.map((u) => {
    let url;
    try { url = new URL(u); } catch { throw new Error('Das ist keine gültige Adresse.'); }
    return url.origin;
  });
}

async function probe(origin) {
  try {
    const res = await net.fetch(`${origin}/api/config`, { signal: AbortSignal.timeout(8000) });
    const cfg = await res.json();
    return typeof cfg?.siteName === 'string' ? cfg : null;
  } catch { return null; }
}

async function connect(input) {
  let origin, cfg;
  for (const o of candidates(input)) {
    cfg = await probe(o);
    if (cfg) { origin = o; break; }
  }
  if (!cfg) throw new Error('Unter dieser Adresse antwortet kein Turnier-Server. Läuft der Server, und stimmt die Adresse (z. B. localhost:3000)?');
  if (typeof cfg?.siteName !== 'string') throw new Error('Unter dieser Adresse antwortet kein Turnier-Server.');
  const s = readServers();
  s.servers = [{ name: cfg.siteName, url: origin }, ...s.servers.filter((x) => x.url !== origin)].slice(0, 20);
  s.last = origin;
  writeServers(s);
  current = origin;
  await win.loadURL(`${origin}/verwaltung`);
}

function showStart() {
  current = null;
  const s = readServers();
  s.last = null;
  writeServers(s);
  win.loadFile(startPage);
}

// Anmeldung im normalen Browser: Google und Microsoft lassen keine Anmeldung in eingebetteten Fenstern zu.
let pendingLogin = null;
function browserLogin(provider, supabaseUrl) {
  if (!['azure', 'google', 'discord'].includes(provider)) return Promise.resolve({ error: 'Unbekannter Anbieter.' });
  let base;
  try { base = new URL(supabaseUrl); } catch { return Promise.resolve({ error: 'Ungültige Anmeldeadresse.' }); }
  if (base.protocol !== 'https:') return Promise.resolve({ error: 'Die Anmeldung muss über https laufen.' });
  pendingLogin?.finish({ error: 'Abgebrochen, weil eine neue Anmeldung gestartet wurde.' });
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.startsWith('/rueckmeldung')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(`<!doctype html><meta charset="utf-8"><title>Chaotic Tournaments</title><body style="font:18px system-ui;text-align:center;padding:4rem">
<p id="m">Einen Moment …</p><script>
fetch('/fertig', { method: 'POST', body: (location.hash || location.search).slice(1) })
  .then(() => { document.getElementById('m').textContent = 'Fertig! Du kannst dieses Fenster schließen und zur Chaotic-Tournaments-App zurückkehren.'; });
</script>`);
      }
      if (req.method === 'POST' && req.url === '/fertig') {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 20000) req.destroy(); });
        req.on('end', () => {
          res.end('ok');
          const p = new URLSearchParams(body);
          if (p.get('access_token')) finish(Object.fromEntries(['access_token', 'refresh_token', 'expires_at', 'expires_in'].map((k) => [k, p.get(k)])));
          else finish({ error: (p.get('error_description') || 'Die Anmeldung wurde abgebrochen.').replace(/\+/g, ' ') });
        });
        return;
      }
      res.writeHead(404).end();
    });
    const timer = setTimeout(() => finish({ error: 'Die Anmeldung hat zu lange gedauert. Bitte versuche es noch einmal.' }), 5 * 60000);
    function finish(result) {
      clearTimeout(timer);
      server.close();
      pendingLogin = null;
      if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
      resolve(result);
    }
    pendingLogin = { finish };
    server.on('error', () => finish({ error: `Port ${LOGIN_PORT} ist belegt. Bitte schließe andere Chaotic-Tournaments-Fenster.` }));
    server.listen(LOGIN_PORT, '127.0.0.1', () => {
      const scopes = provider === 'azure' ? '&scopes=email' : '';
      shell.openExternal(`${base.origin}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(LOGIN_RETURN)}${scopes}`);
    });
  });
}

const fromStartPage = (e) => e.senderFrame?.url.startsWith('file:');
const fromServer = (e) => current && e.senderFrame && new URL(e.senderFrame.url).origin === current;
ipcMain.handle('servers:list', (e) => (fromStartPage(e) ? listServers() : null));
ipcMain.handle('servers:forget', (e) => {
  if (!fromStartPage(e)) return null;
  const s = readServers();
  s.last = null;
  writeServers(s);
  return listServers();
});
ipcMain.handle('servers:connect', async (e, url) => {
  if (!fromStartPage(e)) return { error: 'Nicht erlaubt.' };
  try { await connect(String(url)); return { ok: true }; } catch (err) { return { error: err.message }; }
});
ipcMain.handle('servers:remove', (e, url) => {
  if (!fromStartPage(e)) return null;
  const s = readServers();
  s.servers = s.servers.filter((x) => x.url !== url);
  writeServers(s);
  return listServers();
});
ipcMain.handle('auth:login', (e, provider, supabaseUrl) => (fromServer(e) ? browserLogin(provider, supabaseUrl) : { error: 'Nicht erlaubt.' }));

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 380, minHeight: 500, backgroundColor: '#090c17', title: 'Chaotic Tournaments',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // Nur der gewählte Server darf im Fenster laufen; alles andere öffnet der normale Browser
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') || (current && new URL(url).origin === current)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (current && url.startsWith(current + '/')) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#0b1424', webPreferences: { sandbox: true, contextIsolation: true } } };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-fail-load', (e, code, desc, url, mainFrame) => {
    if (mainFrame && current && url.startsWith(current)) {
      win.loadFile(startPage, { query: { fehler: `Der Server ${current} ist gerade nicht erreichbar.`, verbinde: current } });
      current = null;
    }
  });
  const s = readServers();
  // Beim Öffnen automatisch verbinden: mit dem zuletzt genutzten Server, sonst mit dem öffentlichen.
  const ziel = s.last || GLOBAL_SERVER.url;
  win.loadFile(startPage, ziel ? { query: { verbinde: ziel } } : {});
}

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'Chaotic Tournaments', submenu: [
    { label: 'Server wechseln', accelerator: 'CmdOrCtrl+Shift+S', click: showStart },
    { label: 'Dashboard', accelerator: 'CmdOrCtrl+D', click: () => current && win.loadURL(current + '/verwaltung/server') },
    { label: 'Meine Turniere', accelerator: 'CmdOrCtrl+H', click: () => current && win.loadURL(current + '/verwaltung') },
    { label: 'Zuschauerseite im Browser öffnen', click: () => current && shell.openExternal(current) },
    { type: 'separator' },
    { role: 'quit', label: 'Beenden' },
  ] },
  { label: 'Ansicht', submenu: [
    { role: 'reload', label: 'Neu laden' },
    { role: 'togglefullscreen', label: 'Vollbild' },
    { role: 'zoomIn', label: 'Größer' }, { role: 'zoomOut', label: 'Kleiner' }, { role: 'resetZoom', label: 'Normale Größe' },
    { type: 'separator' },
    { role: 'toggleDevTools', label: 'Entwicklerwerkzeuge' },
  ] },
]));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
