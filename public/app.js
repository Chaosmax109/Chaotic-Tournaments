// Zwei Websites aus einem Code: Zuschauerseite unter "/", Verwaltung unter "/verwaltung"
const MANAGE = /^\/verwaltung(\/|$)/.test(location.pathname);
const BASE = MANAGE ? '/verwaltung' : '';
// In der Windows-App gibt es eine Brücke zum Programm; nur dort zeigen wir das Betreiber-Dashboard
const IN_APP = Boolean(window.turnierApp);

/* ---------- Hilfen ---------- */

// Baut Elemente; Text wird immer als Text eingesetzt, nie als HTML
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = v;
    // Über das Style-Objekt statt als Attribut, das erlaubt die Sicherheitsregel (CSP)
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const $ = (s, root = document) => root.querySelector(s);

let toastTimer;
function toast(msg, error = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = error ? 'show error' : 'show';
  // Offene Dialoge liegen über allem, deshalb wandert die Meldung mit hinein
  (document.querySelector('dialog[open]') ?? document.body).append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, error ? 7000 : 3000);
}
// Führt eine Aktion aus und zeigt Fehler an; liefert true bei Erfolg
async function run(fn, done) {
  try { await fn(); if (done) toast(done); return true; } catch (e) { toast(e.message, true); return false; }
}

const fmt = (opts) => new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', ...opts });
const dayFmt = fmt({ weekday: 'short', day: 'numeric', month: 'long' });
const dateFmt = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
const day = (s) => dayFmt.format(new Date(s + 'Z'));
const clock = (s) => s.slice(11, 16);

const MODES = {
  gruppen: ['Gruppenphase + K.-o.', 'Erst Gruppen mit Tabelle, dann Finalrunde'],
  ko: ['K.-o.-System', 'Wer verliert, ist raus'],
  liga: ['Jeder gegen jeden', 'Alle spielen gegeneinander, die Tabelle entscheidet'],
  doppelko: ['Doppel-K.-o.', 'Ausgeschieden ist man erst nach zwei Niederlagen'],
  schweizer: ['Schweizer System', 'Feste Rundenzahl, Gegner mit ähnlichem Punktestand'],
  punkte: ['Nach Punkten (Bestenliste)', 'Kein Spielplan: Alle sammeln Punkte für Aktionen, die Bestenliste entscheidet'],
  lobbys: ['Lobby-Runden mit Verliererrunden', 'Viele spielen gleichzeitig in Lobbys (z. B. Bedwars). Die Besten nach Punkten kommen weiter, die anderen kämpfen in Verliererrunden um den Einzug ins Finale'],
};
const pointMode = (t) => t.mode === 'punkte' || t.mode === 'lobbys';
const KINDS = { irl: ['IRL', 'Vor Ort: Sport, Kneipen- und Brettspiele'], gaming: ['Gaming', 'Online oder auf der LAN'] };
const who = (t) => (t.entrant === 'spieler' ? 'Spieler' : t.entrant === 'beides' ? 'Teilnehmer' : 'Teams');
const ENTRANTS = [['beides', 'Teams und Einzelspieler'], ['teams', 'Nur Teams'], ['spieler', 'Nur einzelne Spieler']];
const statusOf = (t) => (t.finished ? ['Beendet', 'done'] : t.started ? ['Läuft', 'live'] : t.regOpen ? ['Anmeldung offen', 'open'] : ['Geplant', '']);
const badge = (t) => { const [label, cls] = statusOf(t); return h('span', { class: `badge ${cls}` }, label); };

/* ---------- Anmeldung über Supabase ---------- */

let cfg = { siteName: 'Chaotic Tournaments', providers: [], linkKinds: {}, teamPerms: {}, modules: {} };
let me = null;
const AUTH_KEY = 'turnier-anmeldung';
let session = null;
try { session = JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { /* leer */ }

function saveSession(d) {
  session = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Number(d.expires_at) || Math.floor(Date.now() / 1000) + Number(d.expires_in || 3600) };
  localStorage.setItem(AUTH_KEY, JSON.stringify(session));
}
function clearSession() {
  session = null;
  me = null;
  localStorage.removeItem(AUTH_KEY);
}

const AUTH_ERRORS = {
  'Invalid login credentials': 'E-Mail-Adresse oder Passwort ist falsch.',
  'Email not confirmed': 'Bitte bestätige zuerst deine E-Mail-Adresse. Den Link haben wir dir geschickt.',
  'User already registered': 'Mit dieser E-Mail-Adresse gibt es schon ein Konto.',
  'Manual linking is disabled': 'Konten verbinden ist auf diesem Server noch nicht eingeschaltet. Der Betreiber muss es in Supabase erlauben.',
  'Identity is already linked to another user': 'Dieses Discord-Konto gehört schon zu einem anderen Konto.',
  'Identity is already linked': 'Dieses Discord-Konto ist schon verbunden.',
  'A user with this email address has already been registered': 'Mit dieser E-Mail-Adresse gibt es schon ein Konto.',
  'Email address already registered by another user': 'Mit dieser E-Mail-Adresse gibt es schon ein Konto.',
  'User must have at least 2 identities after unlinking': 'Discord ist deine einzige Anmeldung für dieses Konto. Darum kann es nicht getrennt werden.',
};
const authError = (msg) => AUTH_ERRORS[msg] ?? (/provider is not enabled/i.test(msg) ? 'Discord ist auf diesem Server noch nicht eingeschaltet.' : null);
async function gotrue(method, path, body, accessToken) {
  let res;
  try {
    res = await fetch(`${cfg.supabaseUrl}/auth/v1${path}`, {
      method,
      headers: { apikey: cfg.supabaseKey, 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('Die Anmeldung ist gerade nicht erreichbar.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.msg || data.error_description || data.message || 'Die Anmeldung hat nicht geklappt.';
    throw new Error(authError(msg) ?? (/password should be at least/i.test(msg) ? 'Das Passwort ist zu kurz.' : msg));
  }
  return data;
}

// Zugangsschlüssel kurz vor Ablauf erneuern; parallele Aufrufe teilen sich eine Erneuerung
let refreshing = null;
async function accessToken() {
  if (!session) return null;
  if (session.expires_at * 1000 - Date.now() > 60000) return session.access_token;
  refreshing ??= gotrue('POST', '/token?grant_type=refresh_token', { refresh_token: session.refresh_token })
    .then(saveSession, () => clearSession()).finally(() => { refreshing = null; });
  await refreshing;
  return session?.access_token ?? null;
}

const redirectTarget = () => `${location.origin}/verwaltung`;
async function loginWith(provider) {
  // In der Windows-App läuft die Anmeldung über den normalen Browser
  if (window.turnierApp?.login) {
    const tokens = await window.turnierApp.login(provider, cfg.supabaseUrl);
    if (tokens.error) throw new Error(tokens.error);
    saveSession(tokens);
    return render();
  }
  const scopes = provider === 'azure' ? '&scopes=email' : '';
  location.href = `${cfg.supabaseUrl}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(redirectTarget())}${scopes}`;
}

// Rückkehr von Supabase: Schlüssel stehen hinter dem # in der Adresse
let recovery = false;
function readAuthReturn() {
  if (location.hash.includes('message=')) {
    // Rückmeldung von Supabase, z. B. nach dem ersten von zwei Bestätigungslinks beim E-Mail-Wechsel
    const msg = new URLSearchParams(location.hash.slice(1)).get('message') ?? '';
    history.replaceState(null, '', location.pathname + location.search);
    setTimeout(() => toast(/other email/i.test(msg) ? 'Bestätigt. Klick jetzt noch den Link in der E-Mail an die andere Adresse.' : msg.replace(/\+/g, ' ')), 300);
    return;
  }
  if (!location.hash.includes('access_token') && !location.hash.includes('error')) return;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  if (p.get('access_token')) {
    saveSession(Object.fromEntries(p));
    recovery = p.get('type') === 'recovery';
  } else if (p.get('error_description')) {
    const msg = p.get('error_description').replace(/\+/g, ' ');
    setTimeout(() => toast(authError(msg) ?? msg, true), 300);
  }
}

async function api(method, url, body) {
  const token = MANAGE ? await accessToken() : null;
  let res;
  try {
    res = await fetch('/api' + url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch { throw new Error('Keine Verbindung zum Server.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { clearSession(); setTimeout(render); }
  if (!res.ok) throw new Error(data.error ?? 'Da ist etwas schiefgelaufen.');
  return data;
}

/* ---------- Navigation ---------- */

let cleanup = [];
let navId = 0;

function go(url) { history.pushState(null, '', url); render(); }
addEventListener('popstate', () => render());
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (!a || a.target || e.button || e.ctrlKey || e.metaKey || e.shiftKey) return;
  // Wechsel zwischen Zuschauerseite und Verwaltung lädt die andere Website
  if (/^\/verwaltung(\/|$)/.test(a.getAttribute('href')) !== MANAGE) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

async function render(keepScroll = false) {
  const id = ++navId;
  cleanup.forEach((f) => f());
  cleanup = [];
  document.body.className = [MANAGE && 'manage', IN_APP && 'app'].filter(Boolean).join(' ');
  const parts = location.pathname.split('/').filter(Boolean).slice(MANAGE ? 1 : 0);
  let page;
  let title = '';
  try {
    cfg = await api('GET', '/config');
    if (MANAGE && session) me = await api('GET', '/ich').catch(() => null);
    if (id !== navId) return;
    if (parts[0] === 't' && parts[1]) {
      if (MANAGE && !me) page = loginPage();
      else {
        const t = await api('GET', `/turniere/${parts[1]}`);
        if (id !== navId) return;
        title = t.name;
        if (!MANAGE && parts[2] === 'beamer') return beamer(t);
        page = tournamentPage(t, parts[2], parts[3]);
      }
    } else if (parts[0] === 'teams' || (parts[0] === 'team' && parts[1])) {
      page = MANAGE && !me ? loginPage() : parts[0] === 'teams' ? await teamsPage() : await teamPage(parts[1]);
    } else if (MANAGE) page = await managePage(parts);
    else {
      const pages = { 
        impressum: () => textPage('Impressum', cfg.impressum, cfg.kontakt && h('a', { class: 'button primary', href: '/kontakt' }, 'Zum Kontaktformular')),
        datenschutz: () => textPage('Datenschutz', cfg.datenschutz),
        ...(cfg.kontakt ? { kontakt: contactPage } : {}),
      };
      page = !parts.length ? await homePage() : (pages[parts[0]] ?? notFound)();
    }
  } catch (e) {
    page = h('section', { class: 'card' }, h('h1', {}, 'Das hat nicht geklappt'), h('p', {}, e.message), h('p', {}, h('a', { href: BASE || '/' }, 'Zur Startseite')));
  }
  if (id !== navId) return;
  document.title = [title, MANAGE && 'Verwaltung', cfg.siteName].filter(Boolean).join(' · ');
  const y = scrollY;
  $('#app').replaceChildren(header(), h('main', {}, page), footer());
  scrollTo(0, keepScroll ? y : 0);
}
const notFound = () => textPage('Seite nicht gefunden', 'Diese Adresse gibt es nicht.');

function header() {
  const logout = async () => {
    const token = session?.access_token;
    clearSession();
    if (token) gotrue('POST', '/logout', {}, token).catch(() => {});
    go('/verwaltung');
  };
  return h('header', { class: 'top' }, h('div', { class: 'wrap' },
    h('a', { href: BASE || '/', class: 'brand' }, h('img', { src: '/logo.png', alt: '', width: 32, height: 32, class: 'brandlogo' }), h('span', {}, cfg.siteName), MANAGE && h('em', {}, 'Verwaltung')),
    h('nav', {}, MANAGE
      ? [me && h('a', { href: '/verwaltung' }, 'Turniere'),
        me && h('a', { href: '/verwaltung/teams' }, 'Teams'),
        me && h('a', { href: '/verwaltung/code' }, 'Turniercode'),
        !IN_APP && h('a', { href: '/' }, 'Zuschauerseite'),
        me?.modules?.length > 0 && IN_APP && h('a', { href: '/verwaltung/server', class: 'navpill' }, 'Dashboard'),
        me && h('a', { href: '/verwaltung/konto', class: 'avatar', title: 'Mein Konto' }, avatar(me.name, me.avatar), h('b', {}, me.name)),
        me && h('button', { class: 'link', onclick: logout }, 'Abmelden')]
      : [h('a', { href: '/' }, 'Turniere'), h('a', { href: '/teams' }, 'Teams'), h('a', { href: '/verwaltung/code' }, 'Turniercode'), h('a', { href: '/verwaltung', class: 'navpill' }, 'Turniere verwalten')])));
}
function footer() {
  return h('footer', {}, cfg.kontakt && h('a', { href: '/kontakt' }, 'Kontakt'), cfg.impressum && h('a', { href: '/impressum' }, 'Impressum'), cfg.datenschutz && h('a', { href: '/datenschutz' }, 'Datenschutz'));
}
// Kürzel aus dem ersten Teil eines Namens, z. B. „Fußball · Kleinfeld“ → „FU“, „Counter-Strike 2“ → „C2“
function initials(name) {
  const words = String(name).split(' · ')[0].split(/[\s-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return '?';
  if (words.length === 1) return words[0].replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase();
  return words.slice(0, 2).map((w) => w.match(/[\p{L}\p{N}]/u)[0].toUpperCase()).join('');
}
// Bild aus dem Upload oder Kürzel
const avatar = (name, image, cls = '') => (image
  ? h('img', { class: `pic ${cls}`, src: `/bild/${image}`, alt: '' })
  : h('span', { class: `pic ${cls}`, 'aria-hidden': 'true' }, initials(name)));
// Symbol einer Spielart: hochgeladenes Bild, Emoji oder Kürzel
// Bildadresse: eigenes Bild, Steam-Titelbild oder keins
const imgSrc = (v) => (!v || v === 'none' ? null
  : v.startsWith('steam:') ? `/spielbild/steam/${v.slice(6)}`
    : v.startsWith('web:') ? `/spielbild/web/${v.slice(4)}` : `/bild/${v}`);
// Bild eines Spiels; Logos von offiziellen Seiten erscheinen vollständig auf ihrer Markenfarbe
function artImg(v, cls) {
  const web = v?.startsWith('web:') ? cfg.webImages?.[v.slice(4)] : null;
  const img = h('img', { class: `${cls} ${web?.fit === 'contain' ? 'contain' : ''}`, src: imgSrc(v), alt: '', loading: 'lazy' });
  if (web?.bg) img.style.backgroundColor = web.bg;
  return img;
}
const gameIcon = (x, cls = '') => (imgSrc(x.image)
  ? artImg(x.image, `tmark ${cls}`)
  : h('span', { class: `tmark emoji ${cls}`, 'aria-hidden': 'true' }, x.icon || initials(x.sport || x.name || '?')));
const PERM_SHORT = { bearbeiten: 'Bearbeiten', einladen: 'Hinzufügen', entfernen: 'Entfernen', rollen: 'Rollen vergeben', rechte: 'Rechte ändern', anmelden: 'Zu Turnieren anmelden', loeschen: 'Team löschen' };
const LINK_ICONS = { discord: '💬', website: '🌐', stream: '📺', sonstiges: '🔗' };
function linkRow(links) {
  const list = Object.entries(links ?? {}).filter(([, v]) => v);
  if (!list.length) return null;
  return h('div', { class: 'links' }, list.map(([k, url]) => h('a', { class: `linkbtn ${k}`, href: url, target: '_blank', rel: 'noopener noreferrer' },
    h('span', { 'aria-hidden': 'true' }, LINK_ICONS[k] ?? '🔗'), cfg.linkKinds[k] ?? k)));
}
const linkFields = (links) => h('div', { class: 'cols' }, Object.entries(cfg.linkKinds).map(([k, label]) =>
  field(label, h('input', { name: `link_${k}`, value: links?.[k] ?? '', maxlength: 300, placeholder: k === 'discord' ? 'https://discord.gg/…' : 'https://…' }))));
const readLinks = (v) => Object.fromEntries(Object.keys(cfg.linkKinds).map((k) => { const x = v[`link_${k}`] ?? ''; delete v[`link_${k}`]; return [k, x]; }));

// Bild auswählen, im Browser auf 256 Pixel verkleinern und hochladen. Liefert die Bild-ID.
function uploadImage() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    input.addEventListener('cancel', () => resolve(null));
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return resolve(null);
      try {
        const bmp = await createImageBitmap(file).catch(() => { throw new Error('Diese Datei ist kein lesbares Bild.'); });
        const size = 256;
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const side = Math.min(bmp.width, bmp.height);
        c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
        let data = c.toDataURL('image/webp', 0.85);
        if (!data.startsWith('data:image/webp')) data = c.toDataURL('image/png');
        resolve((await api('POST', '/bilder', { data })).id);
      } catch (e) { toast(e.message, true); resolve(null); }
    };
    input.click();
  });
}

const hero = (title, sub, ...extra) => h('section', { class: 'hero' }, h('div', {}, h('h1', {}, title), sub && h('p', {}, sub)), ...extra);
const textPage = (title, body, extra) => h('section', { class: 'card' }, h('h1', {}, title), h('p', { class: 'pre' }, body || 'Noch kein Text hinterlegt.'), extra);

function contactPage() {
  const email = h('input', { name: 'email', type: 'email', maxlength: 200, autocomplete: 'email' });
  const url = h('input', { name: 'url', maxlength: 500, placeholder: 'https://…' });
  const topic = select('topic', Object.entries(cfg.topics), 'frage');
  const urlField = field('Adresse des Inhalts (URL)', url);
  const confirm = h('p', { class: 'muted' }, 'Mit dem Absenden bestätigst du, dass deine Angaben nach bestem Wissen richtig und vollständig sind. '
    + 'Geht es um sexuellen Missbrauch von Kindern, kannst du Name und E-Mail-Adresse weglassen.');
  // Beim Melden kommt die Adresse des Inhalts dazu, dafür ist die E-Mail-Adresse freiwillig
  const adapt = () => {
    const report = topic.value === 'melden';
    urlField.hidden = confirm.hidden = !report;
    url.required = report;
    email.required = !report;
  };
  topic.onchange = adapt;
  const box = h('section', { class: 'card narrow' }, h('h1', {}, 'Kontakt'),
    form(async (f) => {
      if (await run(() => api('POST', '/kontakt', Object.fromEntries(new FormData(f))))) {
        box.replaceChildren(h('h1', {}, 'Nachricht ist da'), h('p', {}, 'Danke! Wenn du eine E-Mail-Adresse angegeben hast, antworten wir dir dorthin.'), h('p', {}, h('a', { href: '/' }, 'Zur Startseite')));
      }
    },
    field('Worum geht es?', topic),
    urlField,
    field('Dein Name', h('input', { name: 'name', maxlength: 100, autocomplete: 'name' })),
    field('Deine E-Mail-Adresse', email, 'Nur für die Antwort. Sie wird nicht veröffentlicht.'),
    field('Nachricht', h('textarea', { name: 'message', rows: 7, required: true, minlength: 10, maxlength: 5000 })),
    h('div', { class: 'hp', 'aria-hidden': 'true' }, h('input', { name: 'website', tabindex: -1, autocomplete: 'off' })),
    confirm,
    submit('Nachricht senden')),
    cfg.datenschutz && h('p', { class: 'muted hint' }, 'Wie wir deine Angaben verarbeiten, steht in der ', h('a', { href: '/datenschutz' }, 'Datenschutzerklärung'), '.'));
  adapt();
  return box;
}

/* ---------- Formulare ---------- */

let fieldId = 0;
function field(label, input, hint) {
  input.id = `f${++fieldId}`;
  return h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint && h('small', {}, hint));
}
const check = (label, name, checked) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked }), label);
const num = (name, value, min, max) => h('input', { type: 'number', name, value, min, max });
function select(name, options, value) {
  const el = h('select', { name }, options.map(([v, l]) => h('option', { value: v }, l)));
  el.value = value;
  return el;
}
function form(onsubmit, ...children) {
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const btn = e.submitter;
      if (btn) btn.disabled = true;
      await onsubmit(e.target);
      if (btn) btn.disabled = false;
    },
  }, ...children);
}
const submit = (label) => h('button', { class: 'primary', type: 'submit' }, label);

function dialog(content, cls = '') {
  const d = h('dialog', { class: cls, onclose: () => { document.body.append($('#toast')); d.remove(); } }, content);
  document.body.append(d);
  d.showModal();
  return d;
}
function ask(title, body, yes) {
  return new Promise((resolve) => {
    const d = dialog(h('div', {}, h('h2', {}, title), h('p', {}, body), h('div', { class: 'row end' },
      h('button', { onclick: () => d.close() }, 'Abbrechen'),
      h('button', { class: 'danger', onclick: () => { resolve(true); d.close(); } }, yes))));
    d.addEventListener('close', () => resolve(false));
  });
}

/* ---------- Zuschauerseite: Startseite ---------- */

// „12 von 16 Plätzen vergeben“ oder „12 angemeldet · kein Limit“
const places = (t) => (t.maxParticipants ? `${t.taken} von ${t.maxParticipants} Plätzen vergeben` : `${t.taken} angemeldet · kein Teilnehmerlimit`);
const full = (t) => Boolean(t.maxParticipants) && t.taken >= t.maxParticipants;

function tournamentCard(t) {
  const progress = t.started && t.total ? Math.round((t.played / t.total) * 100) : t.regOpen && t.maxParticipants ? Math.round((t.taken / t.maxParticipants) * 100) : 0;
  const art = imgSrc(t.image);
  return h('a', { href: `${BASE}/t/${t.slug}`, class: `tcard ${t.category ?? 'irl'} ${art ? 'hasart' : ''}` },
    art ? artImg(t.image, 'tbanner') : gameIcon(t),
    h('div', { class: 'row between' }, h('div', { class: 'row' }, badge(t), h('span', { class: 'badge kind' }, KINDS[t.category ?? 'irl'][0])),
      !t.visible && h('span', { class: 'badge' }, 'Privat')),
    h('h2', {}, t.name),
    h('p', { class: 'muted' }, [t.sport, t.start && dateFmt.format(new Date(t.start + 'Z')), t.place].filter(Boolean).join(' · ')),
    h('p', {}, t.finished ? `Sieger: ${t.winner}` : t.started ? `${t.played} von ${t.total} Spielen gespielt`
      : t.regOpen ? places(t) : MODES[t.mode][0]),
    (t.started || t.regOpen) && !t.finished && h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: `width:${progress}%` })),
    t.waiting > 0 && h('p', { class: 'notice' }, `${t.waiting} offene Anmeldung${t.waiting > 1 ? 'en' : ''}`));
}

// Liste mit Filter IRL / Gaming
function tournamentList(list, empty) {
  let kind = 'alle';
  const grid = h('div', {});
  const draw = () => {
    const shown = list.filter((t) => kind === 'alle' || (t.category ?? 'irl') === kind);
    grid.replaceChildren(shown.length ? h('div', { class: 'grid' }, shown.map(tournamentCard)) : h('section', { class: 'card' }, empty));
  };
  const filter = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Art der Turniere' },
    [['alle', 'Alle'], ['irl', 'IRL'], ['gaming', 'Gaming']].map(([k, l]) => h('button', {
      'aria-pressed': String(k === kind),
      onclick: (e) => { kind = k; filter.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); draw(); },
    }, l)));
  draw();
  return h('div', {}, list.length > 0 && filter, grid);
}

async function homePage() {
  const list = await api('GET', '/turniere');
  const live = list.filter((t) => t.started && !t.finished).length;
  const open = list.filter((t) => t.regOpen).length;
  return h('div', {}, hero('Turniere', 'Alle öffentlichen Turniere auf einen Blick: Spielpläne, Ergebnisse und Tabellen live.',
    list.length > 0 && h('div', { class: 'herostats' }, h('div', {}, h('b', {}, live), h('span', {}, 'laufen gerade')), h('div', {}, h('b', {}, open), h('span', {}, 'mit offener Anmeldung')))),
  tournamentList(list, 'Zurzeit ist kein Turnier veröffentlicht.'));
}

/* ---------- Turnierseite (beide Websites) ---------- */

function liveUpdates(slug, onChange) {
  const es = new EventSource(`/api/turniere/${slug}/live`);
  let opened = false;
  let closed = false;
  const reload = async () => {
    try {
      const t = await api('GET', `/turniere/${slug}`);
      if (!closed) onChange(t);
    } catch { /* nächste Meldung abwarten */ }
  };
  es.onmessage = reload;
  // Nach einer Unterbrechung könnte etwas verpasst worden sein
  es.onopen = () => { if (opened) reload(); opened = true; };
  cleanup.push(() => { closed = true; es.close(); });
}

function tournamentPage(first, tab = '', sub = '') {
  let t = first;
  const tabs = [['', 'Überblick']];
  if (t.started) {
    if (!pointMode(t)) tabs.push(['spielplan', 'Spielplan']);
    if (t.lobbys) tabs.push(['baum', 'Turnierbaum']);
    if (t.tables.length) tabs.push(['tabelle', t.mode === 'gruppen' ? 'Gruppen' : 'Tabelle']);
    if (t.matches.some((m) => !m.table)) tabs.push(['baum', 'Turnierbaum']);
  }
  if (t.points && t.started) tabs.push(['bestenliste', 'Bestenliste']);
  tabs.push(['teilnehmer', who(t)]);
  if (t.regOpen || (MANAGE && t.mine?.length)) tabs.push(['anmelden', 'Anmelden']);
  // Helfer vergeben Punkte auf einer eigenen Seite, die Turnierleitung unter „Verwalten“
  if (MANAGE && t.canScore && !t.canManage && t.points && t.started) tabs.push(['punkte', 'Punkte vergeben']);
  if (MANAGE && t.canManage) tabs.push(['verwalten', 'Verwalten']);
  if (!tabs.some(([k]) => k === tab)) tab = '';

  const head = h('div', { class: 'thead' });
  const body = h('div', {});
  const drawHead0 = () => head.replaceChildren(
    h('div', { class: 'row' }, badge(t), h('span', { class: 'badge kind' }, KINDS[t.category ?? 'irl'][0]),
      ...(t.visible ? [] : [h('span', { class: 'badge' }, 'Privat, nur mit Turniercode')])),
    h('h1', {}, t.name),
    h('p', { class: 'muted' }, [t.sport, t.start && `${day(t.start)}, ${clock(t.start)} Uhr`, t.place, MODES[t.mode][0], t.owner && `von ${t.owner}`].filter(Boolean).join(' · ')));
  const drawHead = () => {
    drawHead0();
    if (imgSrc(t.image)) { head.classList.add('hasart'); head.prepend(artImg(t.image, 'headart')); } else head.prepend(gameIcon(t, 'big'));
    const links = linkRow(t.links);
    if (links) head.append(links);
  };

  const views = {
    '': () => overview(t),
    tabelle: () => h('div', { class: 'tables' }, t.tables.map((x) => table(t, x))),
    baum: () => (t.lobbys ? lobbyTree(t) : bracket(t)),
    bestenliste: () => leaderboardPage(t),
    teilnehmer: () => {
      const list = t.participants.filter((p) => p.status !== 'wartend');
      return list.length ? h('ol', { class: 'people card' }, list.map((p) => h('li', {},
        p.team ? h('a', { href: `${BASE}/team/${p.team}` }, p.name) : p.name,
        p.players?.length > 0 && t.entrant !== 'spieler' && h('small', { class: 'players' }, p.players.join(', ')))))
        : h('section', { class: 'card' }, `Noch keine ${who(t)} bestätigt.`);
    },
  };
  let draw = () => {};
  if (tab === 'spielplan') draw = schedulePage(body, () => t);
  else if (tab === 'anmelden') body.append(MANAGE ? accountRegister(t) : registerForm(t));
  else if (tab === 'verwalten') draw = manage(body, () => t, sub);
  else if (tab === 'punkte') { const desk = pointsDesk(() => t); body.append(desk.el); draw = desk.draw; }
  else draw = () => body.replaceChildren(views[tab]());
  drawHead();
  draw();
  liveUpdates(t.slug, (next) => {
    const structure = next.started !== t.started || next.regOpen !== t.regOpen;
    t = next;
    // Eingaben auf der Verwaltungs- und Anmeldeseite nicht überschreiben
    if (structure && !['verwalten', 'anmelden', 'punkte'].includes(tab)) return render(true);
    drawHead();
    draw();
  });
  return h('div', {}, head,
    h('nav', { class: 'tabs', 'aria-label': 'Turnier' }, tabs.map(([k, label]) => h('a', { href: `${BASE}/t/${t.slug}${k && '/' + k}`, 'aria-current': k === tab ? 'page' : null }, label)),
      t.started && h('a', { href: `/t/${t.slug}/beamer`, target: '_blank' }, 'Beamer ↗'),
      MANAGE && t.visible && h('a', { href: `/t/${t.slug}`, target: '_blank' }, 'Zuschauerseite ↗')),
    body);
}

const byTime = (a, b) => (a.time ?? '').localeCompare(b.time ?? '') || a.no - b.no;
const realMatches = (t) => t.matches.filter((m) => !m.bye && !m.skip).sort(byTime);
const editable = (t, m) => MANAGE && t.canScore && m.ready;

function matchRow(t, m, withDay = false) {
  const canEdit = editable(t, m);
  const side = (s, k) => h('span', { class: `side ${k} ${m.winner === k ? 'won' : ''} ${s.open ? 'open' : ''}` }, s.name);
  const score = m.status === 'fertig' ? `${m.sa} : ${m.sb}` : m.status === 'live' ? 'läuft' : '– : –';
  return h(canEdit ? 'button' : 'div', { class: `match ${m.status}`, onclick: canEdit ? () => resultDialog(t, m) : null },
    h('span', { class: 'when' }, h('b', {}, m.time ? clock(m.time) : `#${m.no}`), withDay && m.time && h('small', {}, day(m.time))),
    h('span', { class: 'meta' }, h('span', {}, [m.time && `Spiel ${m.no}`, m.name].filter(Boolean).join(' · ')), m.field && h('span', {}, m.field)),
    side(m.a, 'a'),
    h('span', { class: 'score' }, score, m.decided && h('small', {}, 'n. Entsch.')),
    side(m.b, 'b'));
}
const matchList = (t, title, ms, withDay) => ms.length > 0 && h('section', { class: 'card flush' }, h('h2', {}, title), ms.map((m) => matchRow(t, m, withDay)));

function overview(t) {
  const ms = realMatches(t);
  const open = ms.filter((m) => m.status === 'offen');
  const multiDay = new Set(ms.map((m) => m.time?.slice(0, 10))).size > 1;
  return h('div', {},
    t.podium.length > 0 && podium(t),
    MANAGE && t.canManage && !t.visible && codeCard(t),
    t.description && h('section', { class: 'card pre' }, t.description),
    t.regOpen && !MANAGE && h('section', { class: 'card row between' },
      h('p', {}, `${places(t)}.`), !full(t) && h('a', { class: 'button primary', href: `/t/${t.slug}/anmelden` }, 'Jetzt anmelden')),
    !t.started && !t.regOpen && h('section', { class: 'card' }, 'Das Turnier hat noch nicht begonnen. Der Spielplan erscheint hier, sobald es losgeht.'),
    t.points && t.started && leaderboardTable(t, 10),
    t.lobbys && lobbyTree(t, true),
    !pointMode(t) && treeSection(t),
    matchList(t, 'Läuft gerade', ms.filter((m) => m.status === 'live'), multiDay),
    matchList(t, 'Als Nächstes', open.slice(0, 6), multiDay),
    matchList(t, 'Letzte Ergebnisse', ms.filter((m) => m.status === 'fertig').reverse().slice(0, 6), multiDay));
}
const podium = (t) => h('section', { class: 'podium' }, t.podium.map((name, i) => h('div', { class: `p${i + 1}` }, h('span', {}, `${i + 1}. Platz`), h('strong', {}, name))));

function schedulePage(root, get) {
  const out = h('div', {});
  let filter = 'alle';
  let query = '';
  const draw = () => {
    const t = get();
    const ms = realMatches(t).filter((m) => (filter === 'alle' || (filter === 'offen') === (m.status !== 'fertig'))
      && (!query || [m.a.name, m.b.name, m.field ?? '', m.name].some((s) => s.toLowerCase().includes(query))));
    const groups = new Map();
    for (const m of ms) {
      const key = m.time ? day(m.time) : m.name;
      groups.set(key, [...(groups.get(key) ?? []), m]);
    }
    out.replaceChildren(...(ms.length ? [...groups].map(([title, list]) => matchList(t, title, list)) : [h('section', { class: 'card' }, 'Keine passenden Spiele.')]));
  };
  root.append(h('div', { class: 'filters' },
    h('input', { type: 'search', placeholder: 'Name, Feld oder Gruppe suchen', 'aria-label': 'Spiele suchen', oninput: (e) => { query = e.target.value.trim().toLowerCase(); draw(); } }),
    h('select', { 'aria-label': 'Anzeigen', onchange: (e) => { filter = e.target.value; draw(); } },
      h('option', { value: 'alle' }, 'Alle Spiele'), h('option', { value: 'offen' }, 'Noch offen'), h('option', { value: 'fertig' }, 'Beendet')),
    h('button', { onclick: () => print() }, 'Drucken')),
  MANAGE && get().canScore ? h('p', { class: 'muted' }, 'Tippe auf ein Spiel, um das Ergebnis einzutragen.') : '', out);
  return draw;
}

function table(t, x) {
  const swiss = t.mode === 'schweizer';
  const admin = MANAGE && t.canManage;
  const tied = x.rows.some((r) => r.tiedAbove);
  const columns = [['Sp', 'Spiele'], ['S', 'Siege'], ['U', 'Unentschieden'], ['N', 'Niederlagen'], ['Erg.', `${t.scoreLabel ?? 'Punkte'}: erzielt : kassiert`], ['Diff', 'Differenz'],
    swiss && ['BH', 'Buchholz: Punkte aller Gegner'], ['Pkt', 'Tabellenpunkte']].filter(Boolean);
  return h('section', { class: 'card flush' }, h('h2', {}, x.name),
    h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', { class: 'name' }, 'Name'), columns.map(([s, l]) => h('th', { title: l }, s)))),
      h('tbody', {}, x.rows.map((r) => h('tr', { class: r.rank <= x.advance ? 'advance' : '' },
        h('td', {}, r.rank),
        h('td', { class: 'name' }, r.name, r.tiedAbove && (admin
          ? h('button', { class: 'tiny', title: 'Völliger Gleichstand: vor den Platz darüber setzen', onclick: () => run(() => api('POST', `/turniere/${t.slug}/los`, { id: r.id }), 'Reihenfolge geändert') }, 'Los ↑')
          : h('small', {}, ' Los'))),
        [r.played, r.won, r.drawn, r.lost, `${r.plus}:${r.minus}`, r.diff > 0 ? `+${r.diff}` : r.diff].map((c) => h('td', {}, c)),
        swiss && h('td', {}, r.buchholz), h('td', { class: 'pts' }, r.pts)))))),
    (x.advance > 0 || tied) && h('p', { class: 'foot' }, [
      x.advance > 0 && (x.advance === 1 ? 'Platz 1 kommt weiter.' : `Platz 1 ${x.advance === 2 ? 'und' : 'bis'} ${x.advance} kommen weiter.`),
      tied && '„Los“: völlig gleichauf mit dem Platz darüber, das Los entscheidet.'].filter(Boolean).join(' ')));
}

/* ---------- Turnierbaum in der Übersicht ---------- */

// Teilnehmer mit Spielern (Team-Anmeldung) lassen sich anklicken und zeigen ihre Spieler
function playersDialog(t, p) {
  const d = dialog(h('div', {}, h('h2', {}, p.name),
    p.players?.length
      ? h('ul', { class: 'plain' }, p.players.map((n) => h('li', { class: 'person' }, avatar(n, ''), h('span', { class: 'grow' }, n))))
      : h('p', { class: 'muted' }, 'Für dieses Team sind keine Spieler eingetragen.'),
    h('div', { class: 'row end' }, p.team && h('a', { class: 'button', href: `${BASE}/team/${p.team}` }, 'Zur Teamseite'),
      h('button', { class: 'primary', onclick: () => d.close() }, 'Schließen'))));
}
const findEntrant = (t, name) => t.participants.find((p) => p.name === name);
function entrant(t, p) {
  if (p?.players?.length > 1 && t.entrant !== 'spieler') {
    return h('button', { class: 'entrant', title: 'Spieler anzeigen', onclick: (e) => { e.stopPropagation(); playersDialog(t, p); } },
      h('span', {}, p.name), h('small', {}, `${p.players.length} 👤`));
  }
  return h('span', {}, p?.name ?? '');
}

const clickHint = (t, list) => (t.entrant !== 'spieler' && list.some((p) => p.players?.length > 1) ? ' Klick auf ein Team zeigt seine Spieler.' : '');

function treeSection(t) {
  if (t.started) {
    return t.matches.some((m) => !m.table) && h('section', { class: 'card treebox' }, h('div', { class: 'row between' }, h('h2', {}, 'Turnierbaum'),
      h('a', { href: `${BASE}/t/${t.slug}/baum` }, 'Groß ansehen')), bracket(t));
  }
  const list = t.participants.filter((p) => p.status !== 'wartend');
  if (t.mode === 'ko' || t.mode === 'doppelko') return previewTree(t, list);
  return fieldPreview(t, list);
}

// Vorschau vor dem Start: wächst mit jeder Anmeldung auf die nächste Größe (2, 4, 8, 16 …)
function previewTree(t, list) {
  const intro = h('p', { class: 'muted' }, list.length
    ? `${list.length} ${who(t)} · vorläufige Setzliste. Der Baum wächst mit jeder Anmeldung.${clickHint(t, list)}`
    : `Noch keine ${who(t)}. Sobald sich jemand anmeldet, erscheint hier der Turnierbaum.`);
  if (!list.length) return h('section', { class: 'card treebox' }, h('h2', {}, 'Turnierbaum'), intro);
  let size = 2;
  while (size < list.length) size *= 2;
  const open = t.regOpen && !(t.maxParticipants && list.length >= t.maxParticipants);
  const order = (() => { let o = [1]; while (o.length < size) { const sum = o.length * 2 + 1; o = o.flatMap((x) => [x, sum - x]); } return o; })();
  const slots = order.map((seed) => list[seed - 1] ?? null);
  const names = { 1: 'Finale', 2: 'Halbfinale', 4: 'Viertelfinale', 8: 'Achtelfinale' };
  const rounds = [];
  let no = 0;
  // Erste Runde: echte Teilnehmer, freie Plätze oder Freilose
  let current = slots;
  while (current.length > 1) {
    const count = current.length / 2;
    const ms = [];
    for (let i = 0; i < count; i++) {
      const a = current[2 * i];
      const b = current[2 * i + 1];
      const bye = rounds.length === 0 && (!a || !b) && !open;
      ms.push({ no: bye ? null : ++no, a, b, bye, first: rounds.length === 0 });
    }
    rounds.push({ name: names[count] ?? `Runde der ${count * 2}`, ms });
    // Bei einem Freilos zieht der andere direkt in die nächste Runde ein
    current = ms.map((m) => (m.bye ? (m.a ?? m.b) : { placeholder: `Sieger Spiel ${m.no}` }));
  }
  const side = (x, first) => {
    if (x && !x.placeholder) return h('span', { class: 'line' }, entrant(t, x), h('b', {}, ''));
    return h('span', { class: 'line open' }, h('span', {}, x?.placeholder ?? (first ? (open ? 'Freier Platz' : 'Freilos') : '')), h('b', {}, ''));
  };
  const tree = h('div', { class: 'bracket' }, h('section', { class: 'tree' }, h('div', { class: 'rounds' }, rounds.map((round, i) =>
    h('div', { class: `round ${i < rounds.length - 1 ? 'pair' : ''}` }, h('h3', {}, round.name),
      h('div', { class: 'cells' }, round.ms.map((m) => h('div', { class: `cell ${i > 0 ? 'fed' : ''}` },
        h('div', { class: `node preview ${m.bye ? 'byenode' : ''}` },
          h('small', {}, m.bye ? 'Freilos' : `Spiel ${m.no}`), side(m.a, m.first), side(m.b, m.first))))))))));
  return h('section', { class: 'card treebox' }, h('h2', {}, t.mode === 'doppelko' ? 'Turnierbaum (Siegerrunde)' : 'Turnierbaum'), intro, tree);
}

// Gruppen, Liga, Schweizer System: Teilnehmerfeld statt Baum, ebenfalls mit freien Plätzen
function fieldPreview(t, list) {
  const free = t.regOpen ? (t.maxParticipants ? Math.max(0, t.maxParticipants - list.length) : 1) : 0;
  const shown = Math.min(free, Math.max(0, 24 - list.length));
  return h('section', { class: 'card treebox' }, h('h2', {}, 'Teilnehmerfeld'),
    h('p', { class: 'muted' }, `${places({ ...t, taken: list.length })}. Der Spielplan (${MODES[t.mode][0]}) entsteht beim Start.${clickHint(t, list)}`),
    h('div', { class: 'field-grid' },
      list.map((p, i) => h('div', { class: 'slot' }, h('b', {}, `${i + 1}`), entrant(t, p))),
      Array.from({ length: shown }, (_, i) => h('div', { class: 'slot free' }, h('b', {}, `${list.length + i + 1}`), h('span', {}, t.maxParticipants ? 'Freier Platz' : '+ weitere Plätze frei'))),
      free > shown && h('div', { class: 'slot free' }, h('span', {}, `+ ${free - shown} weitere freie Plätze`))));
}

function bracket(t) {
  const double = t.mode === 'doppelko';
  // Führt aus der vorigen Runde überhaupt ein echtes Spiel hierher?
  const feeds = (prev, r, k) => prev && (prev.length === r.length ? [prev[k]] : prev.slice(2 * k, 2 * k + 2)).some((m) => !m.bye);
  const tree = (title, stage) => {
    const byRound = new Map();
    for (const m of t.matches) if (m.stage === stage && !m.skip) byRound.set(m.round, [...(byRound.get(m.round) ?? []), m]);
    const rounds = [...byRound.values()].filter((r) => r.some((m) => !m.bye));
    if (!rounds.length) return null;
    return h('section', { class: 'tree' }, title && h('h2', {}, title), h('div', { class: 'rounds' }, rounds.map((r, i) => {
      const next = rounds[i + 1];
      const link = !next ? '' : next.length * 2 === r.length ? 'pair' : next.length === r.length ? 'straight' : '';
      return h('div', { class: `round ${link}` }, h('h3', {}, r[0].name.replace('Siegerrunde · ', '')),
        h('div', { class: 'cells' }, r.map((m, k) => h('div', { class: `cell ${m.bye ? 'bye' : ''} ${feeds(rounds[i - 1], r, k) ? 'fed' : ''}` }, node(t, m)))));
    })));
  };
  return h('div', { class: 'bracket' }, double
    ? [tree('Siegerrunde', 'wb'), tree('Verliererrunde', 'lb'), tree('Endspiel', 'gf')]
    : [tree('', 'ko'), tree('', 'platz3')]);
}
function node(t, m) {
  const edit = editable(t, m);
  const label = (s) => (!edit && !s.open && findEntrant(t, s.name)?.players?.length ? entrant(t, findEntrant(t, s.name)) : h('span', {}, s.name));
  const line = (s, k, score) => h('span', { class: `line ${m.winner === k ? 'won' : ''} ${s.open ? 'open' : ''}` }, label(s), h('b', {}, score ?? ''));
  return h(edit ? 'button' : 'div', { class: `node ${m.status}`, onclick: edit ? () => resultDialog(t, m) : null },
    h('small', {}, [`Spiel ${m.no}`, m.status === 'live' ? 'läuft' : m.time && clock(m.time), m.field].filter(Boolean).join(' · ')),
    line(m.a, 'a', m.sa), line(m.b, 'b', m.sb));
}

function registerForm(t) {
  if (full(t)) return h('section', { class: 'card narrow' }, h('h2', {}, 'Alle Plätze sind vergeben'), h('p', {}, 'Eine Anmeldung ist gerade nicht möglich.'));
  const box = h('section', { class: 'card narrow' }, h('h2', {}, 'Anmelden'),
    h('p', { class: 'muted' }, `${places(t)}. ${t.autoConfirm ? 'Deine Anmeldung gilt sofort.' : 'Die Turnierleitung bestätigt deine Anmeldung.'}`),
    form(async (f) => {
      const ok = await run(() => api('POST', `/turniere/${t.slug}/anmelden`, { name: f.name.value, contact: f.contact.value, website: f.website.value }));
      if (ok) box.replaceChildren(h('h2', {}, 'Anmeldung ist da'), h('p', {}, 'Sobald die Turnierleitung sie bestätigt, erscheint der Name in der Teilnehmerliste.'));
    },
    field(t.entrant === 'spieler' ? 'Dein Name' : t.entrant === 'beides' ? 'Dein Name oder Teamname' : 'Teamname', h('input', { name: 'name', required: true, maxlength: 60 }), 'Wird öffentlich angezeigt.'),
    field('E-Mail, Telefon oder Discord', h('input', { name: 'contact', required: true, maxlength: 200 }), 'Sieht nur die Turnierleitung, für Rückfragen zum Turnier.'),
    h('div', { class: 'hp', 'aria-hidden': 'true' }, h('input', { name: 'website', tabindex: -1, autocomplete: 'off' })),
    submit('Anmeldung absenden')),
    h('p', { class: 'muted hint' }, 'Du hast ein Konto oder ein Team? ', h('a', { href: `/verwaltung/t/${t.slug}/anmelden` }, 'Mit Konto oder Team anmelden')));
  return box;
}

/* ---------- Ergebnis eintragen ---------- */

function resultDialog(t, m) {
  const url = `/turniere/${t.slug}/spiele/${m.id}`;
  const scoreInput = (name, v) => h('input', { type: 'number', name, min: 0, max: 99999, value: v ?? '', inputmode: 'numeric', required: true });
  const winner = select('win', [['', 'Bitte wählen'], ['a', m.a.name], ['b', m.b.name]], m.decided ? m.winner : '');
  const winField = field('Gleichstand: Wer kommt weiter?', winner, 'z. B. nach Verlängerung, Entscheidungsspiel oder Overtime');
  const a = scoreInput('sa', m.sa);
  const b = scoreInput('sb', m.sb);
  const update = () => { winField.hidden = m.table || a.value === '' || a.value !== b.value; };
  a.oninput = b.oninput = update;
  update();
  const close = async (fn, msg) => { if (await run(fn, msg)) d.close(); };
  const d = dialog(h('div', {},
    h('p', { class: 'muted' }, [`Spiel ${m.no}`, m.name, m.field, t.scoreLabel].filter(Boolean).join(' · ')),
    form(() => close(() => api('PUT', url + '/ergebnis', { sa: Number(a.value), sb: Number(b.value), win: winField.hidden ? null : winner.value }), 'Ergebnis gespeichert'),
      h('div', { class: 'scores' }, field(m.a.name, a), h('span', {}, ':'), field(m.b.name, b)), winField,
      h('div', { class: 'row end' },
        m.status === 'fertig'
          ? h('button', { type: 'button', class: 'danger', onclick: () => close(() => api('DELETE', url + '/ergebnis'), 'Ergebnis gelöscht') }, 'Ergebnis löschen')
          : h('button', { type: 'button', onclick: () => close(() => api('PUT', url + '/live', { live: m.status !== 'live' })) }, m.status === 'live' ? 'Doch noch nicht gestartet' : 'Spiel läuft jetzt'),
        submit('Speichern'))),
    t.canManage && h('details', {}, h('summary', {}, 'Zeit und Feld ändern'),
      form((f) => close(() => api('PUT', url + '/termin', { time: f.time.value, field: f.field.value }), 'Termin geändert'),
        h('div', { class: 'cols' }, field('Zeit', h('input', { type: 'datetime-local', name: 'time', value: m.time ?? '' })),
          field('Feld', h('input', { name: 'field', value: m.field ?? '', maxlength: 40 }))),
        h('div', { class: 'row end' }, h('button', { type: 'submit' }, 'Termin speichern')))),
    h('div', { class: 'row end' }, h('button', { onclick: () => d.close() }, 'Schließen'))));
  a.select();
}

/* ---------- Verwaltung: Seiten ---------- */

async function managePage(parts) {
  if (!cfg.supabaseKey) {
    return textPage('Anmeldung noch nicht eingerichtet', 'Der Betreiber dieses Servers muss in der Datei .env noch SUPABASE_PUBLISHABLE_KEY eintragen.');
  }
  if (recovery && me) return newPasswordPage();
  if (parts[0] === 'code') return codePage();
  if (!me) return loginPage();
  // Nach Anmeldung oder Registrierung: mit dem gemerkten Turniercode weitermachen
  if (localStorage.getItem(CODE_KEY)) { setTimeout(() => go('/verwaltung/code')); return h('div', {}); }
  if (parts[0] === 'konto') return accountPage();
  if (parts[0] === 'server') return !me.modules?.length ? notFound() : IN_APP ? dashboard(parts[1]) : appOnly();
  if (parts.length) return notFound();
  const [mine, open] = await Promise.all([api('GET', '/meine'), api('GET', '/turniere')]);
  const own = new Set(mine.map((t) => t.slug));
  return h('div', {},
    cfg.setup && setupCard(),
    hero(`Hallo ${me.name.split(' ')[0]}`, 'Hier verwaltest du deine Turniere. Neue legst du über das Plus an.',
      h('div', { class: 'row' }, me.modules?.length > 0 && IN_APP && h('a', { class: 'button', href: '/verwaltung/server' }, 'Dashboard'), h('button', { class: 'primary', onclick: wizard }, '+ Neues Turnier'))),
    h('h2', { class: 'section' }, 'Meine Turniere'),
    tournamentList(mine, 'Du hast noch kein Turnier angelegt. Klick auf das Plus, um zu starten.'),
    h('h2', { class: 'section' }, 'Öffentliche Turniere'),
    tournamentList(open.filter((t) => !own.has(t.slug)), 'Gerade gibt es keine weiteren öffentlichen Turniere.'),
    h('button', { class: 'fab', 'aria-label': 'Neues Turnier anlegen', title: 'Neues Turnier', onclick: wizard }, '+'));
}

const setupCard = () => h('section', { class: 'card notice-card' }, h('h2', {}, 'Dieser Server hat noch keinen Betreiber'),
  h('p', {}, 'Wer den Server eingerichtet hat, gibt hier den Einrichtungscode aus dem Serverfenster ein und wird damit Betreiber.'),
  form(async (f) => { if (await run(() => api('POST', '/einrichten', { code: f.code.value }), 'Du bist jetzt Betreiber dieses Servers')) render(); },
    h('div', { class: 'row' }, field('Einrichtungscode', h('input', { name: 'code', required: true, inputmode: 'numeric', autocomplete: 'off' })), submit('Bestätigen'))));

const PROVIDER_NAMES = { azure: 'Microsoft', google: 'Google', discord: 'Discord' };
function loginPage() {
  let mode = 'login';
  const box = h('section', { class: 'card narrow' });
  const draw = () => {
    const providers = cfg.providers.filter((p) => p !== 'email');
    const email = cfg.providers.includes('email');
    box.replaceChildren(h('div', {}, h('h1', {}, mode === 'signup' ? 'Konto erstellen' : mode === 'reset' ? 'Passwort vergessen' : 'Anmelden'),
      h('p', { class: 'muted' }, 'Mit einem Konto legst du eigene Turniere an. Zum Zuschauen brauchst du keins.'),
      mode !== 'reset' && providers.length > 0 && h('div', { class: 'providers' }, providers.map((p) => h('button', {
        class: `provider ${p}`, onclick: () => run(() => loginWith(p)),
      }, `Weiter mit ${PROVIDER_NAMES[p]}`))),
      email && providers.length > 0 && mode !== 'reset' && h('p', { class: 'or' }, 'oder mit E-Mail'),
      email && form(async (f) => {
        if (mode === 'reset') {
          if (await run(() => gotrue('POST', `/recover?redirect_to=${encodeURIComponent(redirectTarget())}`, { email: f.email.value }))) {
            box.replaceChildren(h('h1', {}, 'Schau in dein Postfach'), h('p', {}, 'Falls es ein Konto mit dieser Adresse gibt, kommt gleich ein Link zum Zurücksetzen.'));
          }
        } else if (mode === 'signup') {
          let data;
          if (await run(async () => { data = await gotrue('POST', `/signup?redirect_to=${encodeURIComponent(redirectTarget())}`, { email: f.email.value, password: f.password.value, data: { full_name: f.name.value } }); })) {
            if (data.access_token) { saveSession(data); render(); } else box.replaceChildren(h('h1', {}, 'Fast geschafft'), h('p', {}, 'Wir haben dir eine E-Mail geschickt. Klick auf den Link darin, dann bist du angemeldet.'));
          }
        } else if (await run(async () => saveSession(await gotrue('POST', '/token?grant_type=password', { email: f.email.value, password: f.password.value })))) render();
      },
      mode === 'signup' && field('Name', h('input', { name: 'name', required: true, minlength: 2, maxlength: 60, autocomplete: 'nickname' }), 'So sehen dich andere, z. B. als Veranstalter.'),
      field('E-Mail', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' })),
      mode !== 'reset' && field('Passwort', h('input', { name: 'password', type: 'password', required: true, minlength: mode === 'signup' ? 10 : 1, autocomplete: mode === 'signup' ? 'new-password' : 'current-password' }), mode === 'signup' ? 'Mindestens 10 Zeichen' : null),
      submit(mode === 'signup' ? 'Konto erstellen' : mode === 'reset' ? 'Link schicken' : 'Anmelden')),
      email && h('div', { class: 'row between switch' },
        mode !== 'login' && h('button', { class: 'link', onclick: () => { mode = 'login'; draw(); } }, 'Zur Anmeldung'),
        mode === 'login' && h('button', { class: 'link', onclick: () => { mode = 'signup'; draw(); } }, 'Noch kein Konto? Registrieren'),
        mode === 'login' && h('button', { class: 'link', onclick: () => { mode = 'reset'; draw(); } }, 'Passwort vergessen?'))));
  };
  draw();
  return box;
}

const newPasswordPage = () => h('section', { class: 'card narrow' }, h('h1', {}, 'Neues Passwort'),
  form(async (f) => {
    if (await run(async () => gotrue('PUT', '/user', { password: f.password.value }, await accessToken()), 'Passwort geändert')) { recovery = false; render(); }
  }, field('Neues Passwort', h('input', { name: 'password', type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'Mindestens 10 Zeichen'), submit('Speichern')));

function accountPage() {
  const setAvatar = async (id) => { if (await run(() => api('PUT', '/ich', { avatar: id }), id ? 'Avatar gespeichert' : 'Avatar entfernt')) render(true); };
  return h('div', {}, hero('Mein Konto', me.email),
    h('section', { class: 'card row' }, avatar(me.name, me.avatar, 'xl'),
      h('div', { class: 'grow' }, h('h2', {}, 'Avatar'), h('p', { class: 'muted' }, 'Erscheint in der Kopfzeile, in Teams und in Nutzerlisten. Am besten ein quadratisches Bild.'),
        h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => { const id = await uploadImage(); if (id) setAvatar(id); } }, 'Bild hochladen'),
          me.avatar && h('button', { onclick: () => setAvatar('') }, 'Entfernen')))),
    discordBox(),
    h('section', { class: 'card' }, h('h2', {}, 'Anzeigename'), h('p', { class: 'muted' }, `Angemeldet als ${me.email || me.name}. Den Namen sehen andere bei deinen Turnieren.`),
      form(async (f) => { if (await run(() => api('PUT', '/ich', { name: f.name.value }), 'Gespeichert')) render(true); },
        h('div', { class: 'row' }, field('Name', h('input', { name: 'name', value: me.name, required: true, minlength: 2, maxlength: 60 })), submit('Speichern')))),
    h('section', { class: 'card' }, h('h2', {}, 'E-Mail-Adresse ändern'), h('p', { class: 'muted' }, `Zurzeit: ${me.email || 'keine'}. Die neue Adresse gilt erst, wenn du den Link in der Bestätigungs-E-Mail anklickst.`),
      form(async (f) => {
        const email = f.email.value.trim();
        if (email.toLowerCase() === (me.email ?? '').toLowerCase()) return toast('Das ist schon deine Adresse.', true);
        if (await run(async () => gotrue('PUT', `/user?redirect_to=${encodeURIComponent(`${location.origin}/verwaltung/konto`)}`, { email }, await accessToken()))) {
          f.reset();
          dialog(h('div', {}, h('h2', {}, 'Schau in dein Postfach'), h('p', {}, `Wir haben einen Bestätigungslink an ${email} geschickt. Je nach Einstellung kommt auch an deine bisherige Adresse ein Link, dann musst du beide anklicken.`)));
        }
      }, h('div', { class: 'row' }, field('Neue E-Mail-Adresse', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' })), submit('Ändern')))),
    h('section', { class: 'card' }, h('h2', {}, 'Passwort ändern'), h('p', { class: 'muted' }, 'Nur für Konten mit E-Mail und Passwort.'),
      form(async (f) => {
        if (await run(async () => gotrue('PUT', '/user', { password: f.password.value }, await accessToken()), 'Passwort geändert')) f.reset();
      }, h('div', { class: 'row' }, field('Neues Passwort', h('input', { name: 'password', type: 'password', required: true, minlength: 10, autocomplete: 'new-password' })), submit('Ändern')))),
    h('section', { class: 'card dangerzone' }, h('h2', {}, 'Konto löschen'),
      h('p', {}, 'Dein Konto wird endgültig gelöscht und gilt dann auf keinem Chaotic-Tournaments-Server mehr. Das lässt sich nicht rückgängig machen.'),
      h('ul', { class: 'muted' },
        h('li', {}, 'Auf diesem Server werden gelöscht: dein Profil, dein Avatar, deine eigenen Turniere und deine Anmeldungen zu Turnieren, die noch nicht begonnen haben.'),
        h('li', {}, 'In laufenden oder beendeten Turnieren bleiben die Ergebnisse stehen, dein Name wird dort durch „Gelöschtes Konto“ ersetzt.'),
        h('li', {}, 'Aus Teams wirst du entfernt. Hast du ein Team gegründet, übernimmt es das nächste Mitglied; ohne weitere Mitglieder wird es gelöscht.'),
        h('li', {}, 'Andere Server, auf denen du warst, löschen ihre Daten erst, wenn du dich dort anmeldest und dein Konto dort löschst. Mach das also zuerst dort.')),
      h('button', { class: 'danger', onclick: deleteAccount }, 'Konto löschen …')));
}

function deleteAccount() {
  const input = h('input', { name: 'confirm', required: true, autocomplete: 'off', placeholder: 'LÖSCHEN' });
  const d = dialog(h('div', {}, h('h2', {}, 'Konto endgültig löschen?'),
    h('p', {}, 'Tippe zur Bestätigung LÖSCHEN ein.'),
    form(async () => {
      if (input.value.trim().toUpperCase() !== 'LÖSCHEN') return toast('Bitte tippe LÖSCHEN ein.', true);
      if (await run(() => api('DELETE', '/ich', { confirm: 'LÖSCHEN' }), 'Dein Konto ist gelöscht')) {
        d.close();
        clearSession();
        go('/verwaltung');
      }
    }, field('Bestätigung', input), h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Abbrechen'), h('button', { class: 'danger' }, 'Endgültig löschen')))));
}

// Discord mit dem Konto verbinden (über Supabase), damit man sich auch mit Discord anmelden kann
function discordBox() {
  const box = h('section', { class: 'card row discordbox' });
  const refresh = async () => { await api('PUT', '/ich', {}); render(true); };
  const link = async () => {
    const back = `${location.origin}/verwaltung/konto`;
    const { url } = await gotrue('GET', `/user/identities/authorize?provider=discord&skip_http_redirect=true&redirect_to=${encodeURIComponent(back)}`, null, await accessToken());
    if (!/^https:\/\/(discord\.com|[^/]+\.supabase\.co)\//.test(url) && !url.startsWith(cfg.supabaseUrl + '/')) throw new Error('Unerwartete Adresse von der Anmeldung.');
    if (!IN_APP) { location.href = url; return; }
    // In der Windows-App öffnet sich Discord im normalen Browser
    window.open(url, '_blank');
    const d = dialog(h('div', {}, h('h2', {}, 'Im Browser bestätigen'),
      h('p', {}, 'Dein Browser hat Discord geöffnet. Erlaube dort den Zugriff. Danach hier auf „Fertig“ klicken.'),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => { d.close(); await run(refresh); } }, 'Fertig'), h('button', { onclick: () => d.close() }, 'Abbrechen'))));
  };
  const unlink = async () => {
    if (!await ask('Discord trennen?', 'Du kannst dich danach nicht mehr mit Discord anmelden, nur noch mit E-Mail und Passwort.', 'Trennen')) return;
    await run(async () => {
      const token = await accessToken();
      const u = await gotrue('GET', '/user', null, token);
      const id = u.identities?.find((i) => i.provider === 'discord')?.identity_id;
      if (!id) throw new Error('Es ist kein Discord-Konto verbunden.');
      await gotrue('DELETE', `/user/identities/${encodeURIComponent(id)}`, null, token);
      await refresh();
    }, 'Discord getrennt');
  };
  box.append(h('span', { class: 'discordlogo', 'aria-hidden': 'true' }),
    h('div', { class: 'grow' }, h('h2', {}, 'Discord'),
      me.discord
        ? h('p', {}, 'Verbunden mit ', h('b', {}, me.discord), '. Du kannst dich auch mit Discord anmelden, und deine Teams sehen deinen Discord-Namen.')
        : h('p', { class: 'muted' }, 'Verbinde dein Discord-Konto. Dann kannst du dich auch mit Discord anmelden, und deine Teamkollegen finden dich auf Discord.'),
      h('div', { class: 'row' }, me.discord
        ? h('button', { onclick: unlink }, 'Trennen')
        : h('button', { class: 'primary discordbtn', onclick: () => run(link) }, 'Discord verbinden'))));
  return box;
}

// Turniercode eines privaten Turniers: weitergeben, damit andere beitreten können
function codeCard(t) {
  const box = h('section', { class: 'card codecard' });
  const copy = (txt, msg) => navigator.clipboard.writeText(txt).then(() => toast(msg), () => toast('Kopieren ging nicht. Bitte abschreiben.', true));
  const draw = (code) => box.replaceChildren(h('div', { class: 'grow' }, h('h2', {}, 'Turniercode'),
    h('p', { class: 'muted' }, `Das Turnier ist privat. Wer diesen Code hat, kann es mit einem Konto sehen und sich anmelden.${t.guests ? ` Schon beigetreten: ${t.guests}.` : ''}`),
    code ? h('div', { class: 'row' }, h('code', { class: 'bigcode' }, fmtCode(code)),
      h('button', { onclick: () => copy(fmtCode(code), 'Code kopiert') }, 'Code kopieren'),
      h('button', { onclick: () => copy(`${location.origin}/verwaltung/code?c=${code}`, 'Einladungslink kopiert') }, 'Link kopieren')) : h('p', {}, 'Noch kein Code vorhanden.'),
    h('div', { class: 'row' }, h('button', { class: 'link', onclick: async () => {
      if (code && !await ask('Neuen Code erstellen?', 'Der alte Code funktioniert danach nicht mehr. Wer schon beigetreten ist, bleibt drin.', 'Neuer Code')) return;
      let res;
      if (await run(async () => { res = await api('POST', `/turniere/${t.slug}/code`); }, 'Neuer Code erstellt')) draw(res.code);
    } }, code ? 'Neuen Code erstellen' : 'Code erstellen'))));
  draw(t.code);
  return box;
}

// Turniercode eingeben: nur mit Konto. Der Code wird gemerkt, falls man sich erst anmelden oder registrieren muss.
const CODE_KEY = 'turnier-code';
function codePage() {
  const given = new URLSearchParams(location.search).get('c') || localStorage.getItem(CODE_KEY) || '';
  const clean = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (!me) {
    if (given) localStorage.setItem(CODE_KEY, clean(given));
    return h('div', {}, hero('Privatem Turnier beitreten', 'Für private Turniere brauchst du ein Konto. Melde dich an oder registriere dich, danach geht es mit deinem Code weiter.'), loginPage());
  }
  localStorage.removeItem(CODE_KEY);
  const redeem = async (code) => {
    let res;
    if (await run(async () => { res = await api('POST', '/turniercode', { code }); }, 'Beigetreten')) go(`/verwaltung/t/${res.slug}/anmelden`);
  };
  const input = h('input', { name: 'code', required: true, value: given ? fmtCode(clean(given)) : '', placeholder: 'ABCD-EFGH', autocomplete: 'off', class: 'codeinput', maxlength: 9 });
  input.oninput = () => { const c = clean(input.value); input.value = c.length > 4 ? fmtCode(c) : c; };
  return h('div', {}, hero('Turniercode eingeben', 'Mit dem Code von der Turnierleitung trittst du einem privaten Turnier bei und kannst dich anmelden.'),
    h('section', { class: 'card narrow' }, form((f) => redeem(clean(f.code.value)),
      field('Turniercode', input, '8 Zeichen, z. B. von der Turnierleitung per Discord geschickt'), submit('Beitreten'))));
}

/* ---------- Neues Turnier: Assistent ---------- */

async function wizard() {
  let cat;
  if (!await run(async () => { cat = await api('GET', '/katalog'); })) return;
  const box = h('div', { class: 'wizard' });
  const d = dialog(box, 'wide');
  const choice = (title, sub, onclick, cls = '', icon = null) => h('button', { class: `choice ${cls}`, onclick }, icon, h('strong', {}, title), sub && h('small', {}, sub));
  const step = (n, title, back, ...content) => box.replaceChildren(h('div', {},
    h('div', { class: 'row between' }, h('p', { class: 'muted' }, `Schritt ${n} von 4`), h('button', { class: 'link', onclick: () => d.close() }, 'Abbrechen')),
    h('h2', {}, title), ...content,
    back && h('div', { class: 'row' }, h('button', { onclick: back }, '← Zurück'))));
  const custom = (label, hint, onok, withEntrant) => form((f) => onok(f.name.value.trim(), f.entrant?.value),
    h('div', { class: 'cols' }, field(label, h('input', { name: 'name', required: true, maxlength: 60 }), hint),
      withEntrant && field('Es treten an', select('entrant', ENTRANTS, 'beides'))),
    h('button', { type: 'submit' }, 'Weiter'));

  const kindStep = () => step(1, 'Was für ein Turnier?', null,
    h('div', { class: 'choices big' }, Object.entries(KINDS).map(([k, [l, sub]]) => choice(l, sub, () => gameStep(k), k))));

  const gameStep = (kind) => {
    const games = cat[kind].filter((g) => !g.hidden);
    step(2, kind === 'irl' ? 'Welche Sportart oder welches Spiel?' : 'Welches Spiel?', kindStep,
      h('div', { class: 'choices' }, games.map((g) => choice(g.name, g.variants.map((x) => x.name).join(', '), () => variantStep(kind, g), imgSrc(g.image) ? 'hasart' : '', imgSrc(g.image) ? artImg(g.image, 'choiceart') : gameIcon(g)))),
      h('details', {}, h('summary', {}, 'Anderes selbst definieren'),
        custom(kind === 'irl' ? 'Sportart oder Spiel' : 'Spiel', 'z. B. Boule, Flunkyball, Minecraft', (name, entrant) => settingsStep(kind, { name, variants: [] }, { name: '', entrant, teamSize: entrant === 'spieler' ? 1 : 2, score: 'Punkte', draw: false, minutes: 15, mode: 'gruppen' }), true)));
  };

  const variantStep = (kind, game) => {
    if (!game.variants.length) return settingsStep(kind, game, { name: '', entrant: 'teams', teamSize: 2, score: 'Punkte', draw: false, minutes: 15, mode: 'gruppen' });
    step(3, `${game.name}: Welche Spielart?`, () => gameStep(kind),
      h('div', { class: 'choices' }, game.variants.map((v) => choice(v.name, [v.entrant === 'spieler' ? 'Einzelspieler' : `Teams à ${v.teamSize}`, `Wertung: ${v.score}`, MODES[v.mode][0]].join(' · '), () => settingsStep(kind, game, v)))),
      h('details', {}, h('summary', {}, 'Andere Spielart selbst definieren'),
        custom('Spielart', 'z. B. Mixed, Senioren, Best of 5', (name, entrant) => settingsStep(kind, game, { ...game.variants[0], name, entrant, teamSize: entrant === 'spieler' ? 1 : game.variants[0].teamSize }), true)));
  };

  const settingsStep = (kind, game, v) => {
    const t = {
      category: kind, game: game.name, variant: v.name, entrant: 'beides', teamSize: Math.max(v.teamSize, v.entrant === 'spieler' ? 2 : 1), scoreLabel: v.score, mode: v.mode,
      name: [game.name, v.name].filter(Boolean).join(' '), maxParticipants: 16, visible: true, pointRules: structuredClone(game.points ?? []),
      settings: { allowDraw: v.draw, matchMin: v.minutes, regOpen: true, autoConfirm: true, fields: kind === 'irl' ? ['Feld 1', 'Feld 2'] : ['Station 1', 'Station 2'] },
    };
    step(4, 'Die wichtigsten Angaben', () => variantStep(kind, game), settingsForm(t, 'Turnier anlegen', async (values) => {
      let made;
      if (await run(async () => { made = await api('POST', '/turniere', values); }, 'Turnier angelegt')) {
        d.close();
        go(`/verwaltung/t/${made.slug}/verwalten`);
      }
    }, true));
  };
  kindStep();
}

/* ---------- Verwaltung eines Turniers ---------- */

// Höchstzahl mit Schalter „Kein Limit“
function limitField(value) {
  const input = num('maxParticipants', value || 32, 2, 2048);
  const box = h('input', { type: 'checkbox', name: 'unlimited', checked: value === 0, onchange: () => { input.disabled = box.checked; } });
  input.disabled = value === 0;
  input.required = true;
  return h('div', { class: 'field' }, h('label', { for: `f${++fieldId}` }, 'Höchstzahl Teilnehmer'), Object.assign(input, { id: `f${fieldId}` }),
    h('label', { class: 'check' }, box, 'Kein Teilnehmerlimit'));
}

function settingsForm(t, label, onsave, compact = false) {
  const s = t.settings ?? {};
  const locked = t.started;
  const modeSel = select('mode', Object.entries(MODES).map(([k, [l]]) => [k, l]), t.mode ?? 'gruppen');
  const hint = h('small', {});
  const modeField = field('Modus', modeSel);
  modeField.append(hint);
  const only = (modes, el) => { el.dataset.modes = modes; return el; };
  const setup = h('fieldset', { disabled: locked }, h('legend', {}, 'Spielsystem'),
    locked && h('p', { class: 'notice' }, 'Spielsystem und Zeitplan stehen fest, solange das Turnier läuft.'),
    modeField,
    h('div', { class: 'cols' },
      only('gruppen', field('Anzahl Gruppen', num('groups', s.groups ?? 2, 1, 64))),
      only('gruppen', field('Weiter pro Gruppe', num('advance', s.advance ?? 2, 1, 8))),
      only('gruppen liga', field('Begegnungen', select('legs', [[1, 'Einmal'], [2, 'Hin- und Rückspiel']], s.legs ?? 1))),
      only('schweizer', field('Anzahl Runden', num('rounds', s.rounds ?? 5, 1, 20))),
      only('lobbys', field('Spieler pro Lobby', num('lobbySize', s.lobbySize ?? 8, 2, 100), 'So viele spielen gleichzeitig, z. B. 8 bei Bedwars solo')),
      only('lobbys', field('Weiter pro Lobby', num('lobbyAdvance', s.lobbyAdvance ?? 4, 1, 99), 'Die mit den meisten Punkten. Bei kleineren Lobbys anteilig'))),
    only('lobbys', check('Verliererrunden: Wer ausscheidet, kann sich über die Verliererrunden noch ins Finale spielen', 'loserRounds', s.loserRounds ?? true)),
    only('gruppen liga schweizer', check('Unentschieden ist erlaubt', 'allowDraw', s.allowDraw ?? true)),
    only('gruppen ko', check('Spiel um Platz 3', 'thirdPlace', s.thirdPlace ?? true)),
    only('doppelko', check('Entscheidungsspiel, falls der Sieger der Verliererrunde das Finale gewinnt', 'reset', s.reset ?? true)));
  const points = h('fieldset', {}, h('legend', {}, 'Punkte und Tabelle'), h('div', { class: 'cols' },
    field('Sieg', num('win', s.win ?? 3, 0, 100)), field('Unentschieden', num('draw', s.draw ?? 1, 0, 100)), field('Niederlage', num('loss', s.loss ?? 0, 0, 100)),
    field('Bei Punktgleichheit', select('tiebreak', [['diff', 'Differenz zuerst'], ['direkt', 'Direkter Vergleich zuerst']], s.tiebreak ?? 'diff'), 'Im Schweizer System zählt zuerst die Buchholz-Wertung.')));
  // Punkte für Aktionen: eine Zeile pro Aktion. Die Kennung (id) bleibt beim Umbenennen erhalten, damit vergebene Punkte zählen.
  const rules = structuredClone(t.pointRules ?? t.points?.rules ?? []);
  const rulesBox = h('div', { class: 'rules' });
  const drawRules = () => rulesBox.replaceChildren(...rules.map((r, i) => h('div', { class: 'rule' },
    h('input', { value: r.name, maxlength: 40, placeholder: 'z. B. Kill', 'aria-label': 'Aktion', oninput: (e) => { r.name = e.target.value; } }),
    h('input', { type: 'number', value: r.points, min: -1000, max: 1000, step: 1, 'aria-label': `Punkte für ${r.name || 'diese Aktion'}`, oninput: (e) => { r.points = Number(e.target.value); } }),
    h('button', { type: 'button', class: 'ghost tiny', 'aria-label': `${r.name || 'Aktion'} entfernen`, onclick: () => { rules.splice(i, 1); drawRules(); } }, 'Entfernen'))),
  h('button', { type: 'button', onclick: () => { rules.push({ name: '', points: 1 }); drawRules(); rulesBox.querySelector('.rule:last-of-type input')?.focus(); } }, '+ Aktion'));
  drawRules();
  const pointsOnBox = check('Punkte für Aktionen vergeben und eine Bestenliste zeigen (zusätzlich zum Spielplan)', 'pointsOn', s.pointsOn ?? false);
  const pointsSet = h('fieldset', {}, h('legend', {}, 'Punkte für Aktionen'), pointsOnBox,
    h('p', { class: 'muted' }, 'Wofür es wie viele Punkte gibt, z. B. Kill, Bett zerstört oder Tor. Negative Zahlen ziehen Punkte ab. Vorgegeben sind die Standard-Punkte des Spiels.'),
    rulesBox);
  const update = () => {
    hint.textContent = MODES[modeSel.value][1];
    setup.querySelectorAll('[data-modes]').forEach((el) => { el.hidden = !el.dataset.modes.split(' ').includes(modeSel.value); });
    points.hidden = !['gruppen', 'liga', 'schweizer'].includes(modeSel.value);
    const onlyPoints = modeSel.value === 'punkte' || modeSel.value === 'lobbys';
    pointsOnBox.hidden = onlyPoints;
    schedule.hidden = onlyPoints;
  };
  modeSel.onchange = update;
  const gaming = (t.category ?? 'irl') === 'gaming';
  const game = h('fieldset', {}, h('legend', {}, 'Spiel'), h('div', { class: 'cols' },
    field('Art', select('category', [['irl', 'IRL'], ['gaming', 'Gaming']], t.category ?? 'irl')),
    field('Sportart oder Spiel', h('input', { name: 'game', value: t.game ?? '', maxlength: 60 })),
    field('Spielart', h('input', { name: 'variant', value: t.variant ?? '', maxlength: 60 })),
    field('Es treten an', select('entrant', ENTRANTS, t.entrant ?? 'beides')),
    field('Spieler pro Team', num('teamSize', t.teamSize ?? 1, 1, 50)),
    field('Gezählt wird in', h('input', { name: 'scoreLabel', value: t.scoreLabel ?? 'Punkte', maxlength: 20 }), 'z. B. Tore, Sätze, Maps, Legs')));
  const schedule = h('fieldset', { disabled: locked }, h('legend', {}, 'Zeitplan'), h('div', { class: 'cols' },
    field('Spätestes Spielende am Tag', h('input', { type: 'time', name: 'dayEnd', value: s.dayEnd ?? '' }), 'Weitere Spiele folgen am nächsten Tag'),
    field('Spieldauer (Minuten)', num('matchMin', s.matchMin ?? 15, 1, 600)),
    field('Wechselzeit pro Feld (Minuten)', num('breakMin', s.breakMin ?? 5, 0, 600)),
    field('Mindestpause pro Teilnehmer (Minuten)', num('restMin', s.restMin ?? 10, 0, 600))),
  field(gaming ? 'Stationen, Server oder Konsolen' : 'Felder, Tische oder Boards', h('textarea', { name: 'fields', rows: 3, value: (s.fields ?? ['Feld 1', 'Feld 2']).join('\n') }), 'Eines pro Zeile'));
  const links = h('fieldset', {}, h('legend', {}, 'Links'), h('p', { class: 'muted' }, 'Erscheinen als Knöpfe oben auf der Turnierseite.'), linkFields(t.links));
  update();
  const more = [game, links, setup, points, pointsSet, schedule];
  return form(async (f) => {
    const v = Object.fromEntries(new FormData(f));
    for (const k of ['visible', 'regOpen', 'autoConfirm', 'pointsOn', 'allowDraw', 'thirdPlace', 'reset', 'loserRounds']) if (!f.elements[k].matches(':disabled')) v[k] = f.elements[k].checked;
    v.pointRules = rules.filter((r) => r.name.trim()).map((r) => ({ ...r, name: r.name.trim() }));
    v.maxParticipants = f.elements.unlimited.checked ? 0 : Number(f.elements.maxParticipants.value);
    delete v.unlimited;
    if (v.fields !== undefined) v.fields = v.fields.split('\n');
    v.links = readLinks(v);
    await onsave(v);
  },
  h('fieldset', {}, h('legend', {}, 'Turnier'),
    field('Name', h('input', { name: 'name', value: t.name ?? '', required: true, maxlength: 100 })),
    h('div', { class: 'cols' },
      field(gaming ? 'Ort oder Plattform' : 'Ort', h('input', { name: 'place', value: t.place ?? '', maxlength: 120, placeholder: gaming ? 'z. B. Online, Discord-Server, LAN im Jugendhaus' : '' })),
      field('Beginn', h('input', { type: 'datetime-local', name: 'start', value: t.start ?? '', disabled: locked }), 'Leer lassen für einen Plan ohne Uhrzeiten'),
      limitField(t.maxParticipants ?? 32),
      compact && modeField),
    field('Beschreibung', h('textarea', { name: 'description', rows: compact ? 2 : 4, maxlength: 3000, value: t.description ?? '' }), 'z. B. Regeln, Startgeld, Anfahrt'),
    check('Öffentlich (für alle sichtbar). Ohne Haken ist es privat: Beitritt nur mit Turniercode.', 'visible', t.visible ?? false),
    check('Online-Anmeldung geöffnet', 'regOpen', s.regOpen ?? false),
    check('Anmeldungen automatisch bestätigen. Ohne Haken bestätigst du jede Anmeldung selbst.', 'autoConfirm', s.autoConfirm ?? false)),
  compact ? h('details', { class: 'more' }, h('summary', {}, 'Weitere Einstellungen'), more) : more,
  h('div', { class: 'row end' }, submit(label)));
}

function manage(root, get, sub = '') {
  const t = get();
  const url = `/turniere/${t.slug}`;
  // Nach jeder Aktion frisch laden, damit auch Reiter und Status stimmen
  const act = async (fn, msg) => { if (await run(fn, msg)) await render(true); };
  const confirmed = t.participants.filter((p) => p.status === 'bestaetigt');
  const waiting = t.participants.filter((p) => p.status === 'wartend');
  const many = waiting.length > 1;
  const subs = [['', 'Übersicht'], ['teilnehmer', `${who(t)}${waiting.length ? ` (${waiting.length} neu)` : ''}`],
    t.points && ['punkte', 'Punkte'], ['helfer', 'Helfer'], ['einstellungen', 'Einstellungen']].filter(Boolean);
  if (!subs.some(([k]) => k === sub)) sub = '';
  const nav = h('nav', { class: 'subtabs', 'aria-label': 'Verwalten' }, subs.map(([k, label]) => h('a', {
    href: `${BASE}/t/${t.slug}/verwalten${k && '/' + k}`, 'aria-current': k === sub ? 'page' : null,
  }, label)));

  const onlyPoints = pointMode(t);
  const lob = t.mode === 'lobbys';
  const lobbyNow = () => {
    const open = (t.lobbys?.rounds ?? []).filter((r) => !r.planned && r.lobbies.some((l) => !l.closed));
    return open.length ? `Gerade läuft: ${open.map((r) => r.name).join(', ')}.` : '';
  };
  const control = !t.started
    ? h('section', { class: 'card' }, h('h2', {}, 'Turnier starten'),
      h('p', {}, `${confirmed.length} ${who(t)} bestätigt. ${onlyPoints ? 'Beim Start schließt die Anmeldung, danach vergibst du Punkte.' : 'Beim Start werden Spielplan und Zeiten erstellt, die Anmeldung schließt.'}`),
      waiting.length > 0 && h('p', { class: 'notice' }, `${waiting.length} Anmeldung${many ? 'en sind' : ' ist'} noch nicht bestätigt und spiel${many ? 'en' : 't'} sonst nicht mit. `,
        h('a', { href: `${BASE}/t/${t.slug}/verwalten/teilnehmer` }, 'Zu den Anmeldungen')),
      h('button', { class: 'primary', onclick: () => act(() => api('POST', url + '/start'), 'Das Turnier läuft') }, onlyPoints ? 'Turnier starten' : 'Spielplan erstellen und starten'))
    : h('section', { class: 'card' }, h('h2', {}, 'Ablauf'),
      lob ? h('p', {}, t.finished ? 'Das Finale ist abgeschlossen, das Turnier ist beendet.' : `${lobbyNow()} Punkte vergibst und Lobbys schließt du unter „Punkte“ ab. Danach geht es automatisch in die nächste Runde.`)
      : onlyPoints
        ? h('p', {}, t.finished ? 'Das Turnier ist beendet. Die Bestenliste steht fest.' : 'Das Turnier läuft. Punkte vergibst du unter „Punkte“, die Bestenliste aktualisiert sich live.')
        : h('p', {}, `${t.played} von ${t.total} Spielen gespielt${t.currentRound ? `, Runde ${t.currentRound} von ${t.rounds}` : ''}. Ergebnisse trägst du im Spielplan ein.`),
      h('div', { class: 'row' },
        lob && t.lobbys?.canUndo && h('button', { onclick: async () => {
          if (await ask('Letzten Lobby-Abschluss rückgängig machen?', 'Die zuletzt abgeschlossene Lobby ist wieder offen. Runden, die dadurch entstanden sind, werden entfernt.', 'Rückgängig')) act(() => api('POST', url + '/lobbys/rueckgaengig'), 'Rückgängig gemacht');
        } }, 'Letzten Lobby-Abschluss rückgängig'),
        t.mode === 'punkte' && !t.finished && h('button', { class: 'primary', onclick: async () => {
          if (await ask('Turnier beenden?', 'Danach lassen sich keine Punkte mehr vergeben. Die ersten drei der Bestenliste stehen auf dem Podium. Du kannst es später wieder öffnen.', 'Beenden')) act(() => api('POST', url + '/beenden'), 'Turnier beendet');
        } }, 'Turnier beenden'),
        t.mode === 'punkte' && t.finished && h('button', { onclick: () => act(() => api('POST', url + '/beenden', { closed: false }), 'Wieder geöffnet') }, 'Wieder öffnen'),
        t.mode === 'schweizer' && !t.finished && h('button', { class: 'primary', disabled: !t.canDrawRound, onclick: () => act(() => api('POST', url + '/runde'), 'Nächste Runde ausgelost') }, 'Nächste Runde auslosen'),
        t.currentRound > 1 && h('button', { onclick: () => act(() => api('DELETE', url + '/runde'), 'Auslosung zurückgenommen') }, 'Letzte Auslosung zurücknehmen'),
        h('button', {
          class: 'danger', onclick: async () => {
            if (await ask('Turnier zurücksetzen?', 'Spielplan, Ergebnisse und alle vergebenen Punkte werden gelöscht. Die Teilnehmer bleiben. Das lässt sich nicht rückgängig machen.', 'Zurücksetzen')) act(() => api('POST', url + '/zuruecksetzen'), 'Turnier zurückgesetzt');
          },
        }, 'Turnier zurücksetzen')),
      t.start && !t.finished && !onlyPoints && form((f) => act(() => api('POST', url + '/verschieben', { minutes: Number(f.minutes.value) }), 'Zeitplan verschoben'),
        h('div', { class: 'row' }, field('Alle offenen Spiele verschieben (Minuten)', num('minutes', 10, -1440, 1440), 'Negative Zahl = früher'), h('button', { type: 'submit' }, 'Verschieben'))));

  const stats = h('section', { class: 'stats' },
    [[confirmed.length, `${who(t)} bestätigt`], [waiting.length, 'Anmeldungen offen'], !onlyPoints && [`${t.played}/${t.total}`, 'Spiele gespielt'],
      t.points && [t.points.board.reduce((n, r) => n + r.total, 0), 'Punkte insgesamt'], [(t.helpers ?? []).length, 'Helfer']]
      .filter(Boolean).map(([n, l]) => h('div', { class: 'stat' }, h('strong', {}, String(n)), h('span', {}, l))));

  const editPerson = (p) => {
    const d = dialog(h('div', {}, h('h2', {}, 'Teilnehmer bearbeiten'), form(async (f) => {
      if (await run(() => api('PUT', `${url}/teilnehmer/${p.id}`, { name: f.name.value, contact: f.contact.value }), 'Gespeichert')) { d.close(); render(true); }
    },
    field('Name', h('input', { name: 'name', value: p.name, required: true, maxlength: 60 })),
    field('Kontakt', h('input', { name: 'contact', value: p.contact, maxlength: 200 })),
    h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Abbrechen'), submit('Speichern')))));
  };
  const remove = async (p) => {
    if (await ask(`„${p.name}“ entfernen?`, 'Der Eintrag wird samt Kontaktdaten gelöscht.', 'Entfernen')) act(() => api('DELETE', `${url}/teilnehmer/${p.id}`));
  };
  const move = (p, dir) => act(() => api('PUT', `${url}/teilnehmer/${p.id}`, { move: dir }));
  const person = (p, i) => h('li', { class: 'person' },
    h('span', { class: 'grow' }, i !== null && h('b', { class: 'muted' }, `${i + 1}. `), p.name, (p.contact || p.discord || p.players?.length > 1) && h('small', {},
      [p.players?.length > 1 && p.players.join(', '), p.contact, p.discord && `Discord: ${p.discord}`].filter(Boolean).join(' · '))),
    i === null && h('button', { class: 'primary', disabled: t.started, onclick: () => act(() => api('PUT', `${url}/teilnehmer/${p.id}`, { status: 'bestaetigt' }), 'Bestätigt') }, 'Bestätigen'),
    i !== null && !t.started && [h('button', { 'aria-label': `${p.name} höher setzen`, onclick: () => move(p, -1) }, '↑'), h('button', { 'aria-label': `${p.name} tiefer setzen`, onclick: () => move(p, 1) }, '↓')],
    h('button', { onclick: () => editPerson(p) }, 'Bearbeiten'),
    (i === null || !t.started) && h('button', { onclick: () => remove(p) }, i === null ? 'Ablehnen' : 'Entfernen'));

  const pages = {
    '': () => [stats, control, !t.visible && codeCard(t)],
    teilnehmer: () => [
      waiting.length ? h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', {}, 'Offene Anmeldungen'),
        many && !t.started && h('button', { class: 'primary', onclick: () => act(async () => { for (const p of waiting) await api('PUT', `${url}/teilnehmer/${p.id}`, { status: 'bestaetigt' }); }, 'Alle bestätigt') }, 'Alle bestätigen')),
      h('ul', { class: 'plain' }, waiting.map((p) => person(p, null)))) : '',
      h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', {}, `${who(t)} (${confirmed.length})`),
        !t.started && confirmed.length > 1 && h('button', { onclick: () => act(() => api('POST', url + '/mischen'), 'Reihenfolge ausgelost') }, 'Reihenfolge auslosen')),
      !t.started && !onlyPoints && h('p', { class: 'muted' }, 'Die Reihenfolge ist die Setzliste: Oben stehen die Stärksten, sie treffen erst spät aufeinander.'),
      h('ul', { class: 'plain' }, confirmed.map(person)),
      !t.started && form((f) => act(() => api('POST', url + '/teilnehmer', { names: f.names.value.split('\n') }), 'Hinzugefügt'),
        field('Hinzufügen', h('textarea', { name: 'names', rows: 4, required: true }), 'Ein Name pro Zeile'), h('button', { type: 'submit' }, 'Hinzufügen')))],
    helfer: () => [h('section', { class: 'card' }, h('h2', {}, 'Helfer'),
      h('p', { class: 'muted' }, `Helfer tragen Ergebnisse ein${t.points ? ' und vergeben Punkte' : ''}. Sie müssen sich vorher einmal hier in der Verwaltung angemeldet haben.`),
      h('ul', { class: 'plain' }, (t.helpers ?? []).map((x) => h('li', { class: 'person' }, h('span', { class: 'grow' }, x.name, h('small', {}, x.email)),
        h('button', { onclick: () => act(() => api('DELETE', `${url}/helfer/${x.id}`), 'Helfer entfernt') }, 'Entfernen')))),
      form((f) => act(() => api('POST', url + '/helfer', { who: f.who.value }), 'Helfer hinzugefügt'),
        h('div', { class: 'row' }, field('E-Mail-Adresse oder Name', h('input', { name: 'who', required: true, maxlength: 200 })), h('button', { type: 'submit' }, 'Hinzufügen'))))],
    einstellungen: () => [
      h('section', { class: 'card' }, h('h2', {}, 'Einstellungen'), settingsForm(t, 'Einstellungen speichern', (v) => act(() => api('PUT', url, v), 'Gespeichert'))),
      h('section', { class: 'card row between' }, h('p', {}, 'Turnier endgültig löschen'), h('button', {
        class: 'danger', onclick: async () => {
          if (await ask(`„${t.name}“ löschen?`, 'Teilnehmer, Spielplan, Ergebnisse und Punkte gehen verloren. Das lässt sich nicht rückgängig machen.', 'Endgültig löschen')
            && await run(() => api('DELETE', url), 'Turnier gelöscht')) go('/verwaltung');
        },
      }, 'Löschen'))],
  };
  if (sub === 'punkte') {
    const desk = pointsDesk(get);
    root.append(nav, desk.el);
    return desk.draw;
  }
  root.append(nav, ...pages[sub]().filter(Boolean));
  return () => {};
}

/* ---------- Punkte für Aktionen und Bestenliste ---------- */

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const timeOf = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

function leaderboardTable(t, limit = 0, title = 'Bestenliste') {
  const { board, rules } = t.points;
  const rows = limit ? board.slice(0, limit) : board;
  return h('section', { class: 'card flush' }, h('div', { class: 'row between pad-h' }, h('h2', {}, title), h('span', { class: 'livedot', title: 'Aktualisiert sich live' }, 'live')),
    rows.length ? h('div', { class: 'scroll' }, h('table', { class: 'board' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', { class: 'name' }, 'Name'),
        rules.map((r) => h('th', { title: `${r.name}: ${signed(r.points)} Punkte` }, r.name)), h('th', {}, 'Punkte'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: r.total > 0 && r.rank <= 3 ? `top top${r.rank}` : '' },
        h('td', {}, r.rank), h('td', { class: 'name' }, r.name),
        rules.map((x) => h('td', {}, r.counts[x.id] ?? '–')), h('td', { class: 'pts' }, r.total))))))
      : h('p', { class: 'pad muted' }, `Noch keine ${who(t)} bestätigt.`),
    limit > 0 && board.length > limit && h('p', { class: 'foot' }, h('a', { href: `${BASE}/t/${t.slug}/bestenliste` }, `Alle ${board.length} ansehen`)));
}
function playersBoard(t, limit = 0) {
  const { players, rules } = t.points;
  const rows = limit ? players.slice(0, limit) : players;
  return h('section', { class: 'card flush' }, h('h2', {}, 'Beste Spieler'),
    h('div', { class: 'scroll' }, h('table', { class: 'board' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', { class: 'name' }, 'Spieler'), h('th', { class: 'name' }, 'Team'),
        rules.map((r) => h('th', { title: `${r.name}: ${signed(r.points)} Punkte` }, r.name)), h('th', {}, 'Punkte'))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.rank), h('td', { class: 'name' }, r.name), h('td', { class: 'name muted' }, r.team),
        rules.map((x) => h('td', {}, r.counts[x.id] ?? '–')), h('td', { class: 'pts' }, r.total)))))));
}
function pointsFeed(t, undo) {
  const list = t.points.recent;
  return h('section', { class: 'card' }, h('h2', {}, 'Zuletzt vergeben'),
    list.length ? h('ul', { class: 'plain feed' }, list.map((e) => h('li', { class: 'person' },
      h('b', { class: `delta ${e.points < 0 ? 'minus' : ''}` }, signed(e.points)),
      h('span', { class: 'grow' }, e.player ? `${e.player} (${e.team})` : e.team, h('small', {}, [`${e.rule}${e.count > 1 ? ` × ${e.count}` : ''}`, timeOf(e.at), e.by && `von ${e.by}`].filter(Boolean).join(' · '))),
      undo && h('button', { class: 'tiny', onclick: () => run(() => api('DELETE', `/turniere/${t.slug}/punkte/${e.id}`), 'Rückgängig gemacht') }, 'Rückgängig'))))
      : h('p', { class: 'muted' }, 'Noch keine Punkte vergeben.'));
}
function rulesLegend(t) {
  return h('section', { class: 'card' }, h('h2', {}, 'So gibt es Punkte'),
    h('ul', { class: 'chips' }, t.points.rules.map((r) => h('li', {}, r.name, h('b', {}, signed(r.points))))));
}
const leaderboardPage = (t) => h('div', {}, leaderboardTable(t), t.points.players.length > 0 && playersBoard(t), rulesLegend(t), pointsFeed(t, false));

// Punkte vergeben: Teilnehmer (und bei Teams den Spieler) wählen, dann auf die Aktion tippen
/* ---------- Lobby-Runden ---------- */

const RESULT = { weiter: 'kommt weiter', runter: 'in die Verliererrunde', raus: 'ausgeschieden', platz1: '1. Platz', platz2: '2. Platz', platz3: '3. Platz', final: '' };
function lobbyBox(t, l, title = true) {
  if (l.planned) {
    return h('div', { class: 'lobby planned' }, title && h('h4', {}, l.name),
      h('p', { class: 'muted' }, `${l.slots} Plätze${l.keep ? `, ${l.keep} kommen weiter` : ''}`));
  }
  return h('div', { class: `lobby ${l.closed ? 'closed' : 'open'}` },
    title && h('h4', { class: 'row between' }, h('span', {}, l.name), h('small', {}, l.closed ? 'abgeschlossen' : 'läuft')),
    h('ol', {}, l.rows.map((r, i) => h('li', { class: `${r.result ?? ''} ${!l.closed && l.keep && i === l.keep - 1 ? 'cut' : ''}`, title: RESULT[r.result] ?? '' },
      h('span', { class: 'place' }, r.place), h('span', { class: 'grow' }, r.name), h('b', {}, r.points)))));
}
// Turnierbaum für Lobby-Runden: oben die Hauptrunden und das Finale, darunter die Verliererrunden
function lobbyTree(t, compact = false) {
  const L = t.lobbys;
  const col = (r) => h('div', { class: `lcol ${r.bracket}` }, h('h3', {}, r.name, r.planned && h('small', {}, ' folgt')),
    r.lobbies.map((l) => lobbyBox(t, l)));
  const upper = L.rounds.filter((r) => r.bracket !== 'lower');
  const lower = L.rounds.filter((r) => r.bracket === 'lower');
  return h('section', { class: 'card ltree' },
    h('div', { class: 'row between' }, h('h2', {}, 'Turnierbaum'), compact && h('a', { href: `${BASE}/t/${t.slug}/baum` }, 'Groß ansehen')),
    h('p', { class: 'muted' }, `Je Lobby ${L.size} Plätze, die ${L.advance} mit den meisten Punkten kommen weiter.${L.loserRounds ? ' Wer verliert, spielt in den Verliererrunden um den Einzug ins Finale.' : ''}`),
    h('div', { class: 'legend' }, h('span', { class: 'weiter' }, 'kommt weiter'), L.loserRounds && h('span', { class: 'runter' }, 'Verliererrunde'), h('span', { class: 'raus' }, 'ausgeschieden')),
    h('h3', { class: 'lhead' }, 'Hauptrunden'),
    h('div', { class: 'lrow' }, upper.map(col)),
    lower.length > 0 && h('h3', { class: 'lhead' }, 'Verliererrunden'),
    lower.length > 0 && h('div', { class: 'lrow' }, lower.map(col)));
}

function pointsDesk(get) {
  const t0 = get();
  let pid = '';
  let player = '';
  let lid = '';
  const out = h('div', {});
  const lob = t0.mode === 'lobbys';
  // Lobby-Runden: nur offene Lobbys, Punkte gibt es pro Lobby
  const openLobbies = () => (get().lobbys?.rounds ?? []).filter((r) => !r.planned)
    .flatMap((r) => r.lobbies.filter((l) => !l.closed).map((l) => ({ ...l, label: r.lobbies.length > 1 ? `${r.name} · ${l.name}` : r.name, final: r.bracket === 'final' })));
  const current = () => openLobbies().find((l) => l.id === lid);
  const lobbySel = h('select', { 'aria-label': 'Lobby' });
  const fillLobbies = () => {
    const list = openLobbies();
    if (!list.some((l) => l.id === lid)) lid = list[0]?.id ?? '';
    lobbySel.replaceChildren(...list.map((l) => h('option', { value: l.id }, l.label)));
    lobbySel.value = lid;
  };
  lobbySel.onchange = () => { lid = lobbySel.value; pid = ''; draw(); };
  const people = () => {
    const all = get().participants.filter((p) => p.status !== 'wartend');
    if (!lob) return all;
    const ids = (current()?.rows ?? []).map((r) => r.id);
    return ids.map((id) => all.find((p) => p.id === id)).filter(Boolean);
  };
  const who0 = h('select', { 'aria-label': 'Teilnehmer' });
  const playerSel = h('select', { 'aria-label': 'Spieler' });
  const countIn = h('input', { type: 'number', min: 1, max: 100, value: 1, class: 'count', 'aria-label': 'Anzahl' });
  const playerField = field('Spieler (optional)', playerSel);
  const fillPeople = () => {
    const list = people();
    if (!list.some((p) => p.id === pid)) pid = list[0]?.id ?? '';
    who0.replaceChildren(...list.map((p) => h('option', { value: p.id }, p.name)));
    who0.value = pid;
    const sel = list.find((p) => p.id === pid);
    const names = sel?.players?.length > 1 ? sel.players : [];
    if (!names.includes(player)) player = '';
    playerSel.replaceChildren(h('option', { value: '' }, 'Ganzes Team'), ...names.map((n) => h('option', { value: n }, n)));
    playerSel.value = player;
    playerField.hidden = !names.length;
  };
  who0.onchange = () => { pid = who0.value; player = ''; fillPeople(); };
  playerSel.onchange = () => { player = playerSel.value; };
  const give = async (r) => {
    const count = Math.max(1, Math.min(100, Number(countIn.value) || 1));
    const name = player || who0.selectedOptions[0]?.textContent;
    if (await run(() => api('POST', `/turniere/${t0.slug}/punkte`, { participant: pid, player, rule: r.id, count, ...(lob ? { lobby: lid } : {}) }), `${signed(r.points * count)} für ${name}`)) countIn.value = 1;
  };
  const closed = () => !get().started || (pointMode(get()) && get().finished) || (lob && !current());
  const finish = async () => {
    const l = current();
    if (!l) return;
    const ahead = l.rows.slice(0, l.keep).map((r) => r.name).join(', ');
    const msg = l.final ? `Die Platzierung im Finale steht dann fest: ${l.rows.slice(0, 3).map((r, i) => `${i + 1}. ${r.name}`).join(', ')}.`
      : `Weiter kommen: ${ahead}. ${get().lobbys.loserRounds && !l.id.startsWith('V') ? 'Die anderen gehen in die Verliererrunde.' : 'Die anderen scheiden aus.'} Bei Gleichstand zählt die Setzung.`;
    if (await ask(`${l.label} abschließen?`, msg, 'Abschließen')) run(() => api('POST', `/turniere/${t0.slug}/lobbys/${encodeURIComponent(l.id)}/abschliessen`), `${l.label} abgeschlossen`);
  };
  const buttons = h('div', { class: 'pointbtns' });
  const drawButtons = () => buttons.replaceChildren(...get().points.rules.map((r) => h('button', { class: `pointbtn ${r.points < 0 ? 'minus' : ''}`, disabled: closed(), onclick: () => give(r) },
    h('span', {}, r.name), h('b', {}, signed(r.points)))));
  const desk = h('section', { class: 'card desk' }, h('h2', {}, 'Punkte vergeben'),
    h('p', { class: 'muted' }, 'Wähle, wer die Punkte bekommt, und tippe auf die Aktion. Die Bestenliste aktualisiert sich bei allen sofort.'),
    h('div', { class: 'row wrap' }, lob && field('Lobby', lobbySel), field(t0.entrant === 'spieler' ? 'Spieler' : 'Teilnehmer', who0), playerField, field('Anzahl', countIn)),
    buttons,
    lob && h('div', { class: 'row end' }, h('button', { class: 'primary', onclick: finish, 'data-close': '' }, 'Lobby abschließen')));
  const draw = () => {
    const t = get();
    if (lob) fillLobbies();
    fillPeople();
    drawButtons();
    const closeBtn = desk.querySelector('[data-close]');
    if (closeBtn) closeBtn.disabled = closed();
    if (lob) {
      const l = current();
      const note = !t.started ? 'Punkte vergibst du, sobald das Turnier läuft.' : t.finished ? 'Das Finale ist abgeschlossen, das Turnier ist beendet.' : !l ? 'Gerade ist keine Lobby offen.' : '';
      out.replaceChildren(...[note && h('p', { class: 'notice' }, note), l && h('section', { class: 'card' }, h('h2', {}, `Stand ${l.label}`), lobbyBox(t, l, false)),
        t.lobbys && lobbyTree(t, true), pointsFeed(t, t.canScore)].filter(Boolean));
      return;
    }
    const note = !t.started ? 'Punkte vergibst du, sobald das Turnier läuft.' : closed() ? 'Das Turnier ist beendet. Zum Weitermachen unter „Übersicht“ wieder öffnen.' : '';
    out.replaceChildren(...[note && h('p', { class: 'notice' }, note), leaderboardTable(t), t.points.players.length > 0 && playersBoard(t), pointsFeed(t, t.canScore)].filter(Boolean));
  };
  draw();
  return { el: h('div', {}, desk, out), draw };
}

/* ---------- Teams ---------- */

async function teamsPage() {
  const [list, roles, mine] = await Promise.all([api('GET', '/teams'), api('GET', '/teamrollen'), MANAGE ? api('GET', '/meineteams') : []]);
  const own = new Set(mine.map((x) => x.id));
  const roleName = (id) => roles.find((r) => r.id === id)?.name ?? id;
  const full = new Map(list.map((x) => [x.id, x]));
  const card = (x) => h('a', { href: `${BASE}/team/${x.id}`, class: 'teamcard' }, avatar(x.name, x.logo, 'logo'),
    h('div', { class: 'grow' }, h('h3', {}, x.name, x.tag && h('span', { class: 'tag' }, x.tag)),
      h('small', {}, [`${x.members} Mitglied${x.members === 1 ? '' : 'er'}`, x.role ? roleName(x.role) : full.get(x.id)?.requestsOpen && 'nimmt Anfragen an'].filter(Boolean).join(' · ')),
      full.get(x.id)?.description && h('p', { class: 'teamdesc' }, full.get(x.id).description)));
  const rest = list.filter((x) => !own.has(x.id));
  const results = h('div', {});
  const match = (x, q) => !q || `${x.name} ${x.tag} ${full.get(x.id)?.description ?? ''}`.toLowerCase().includes(q);
  const draw = (q = '') => {
    const a = mine.filter((x) => match(x, q));
    const b = rest.filter((x) => match(x, q));
    results.replaceChildren(h('div', {},
      MANAGE && h('h2', { class: 'section' }, 'Meine Teams'),
      MANAGE && (a.length ? h('div', { class: 'grid' }, a.map(card))
        : h('section', { class: 'card' }, q ? 'Keins deiner Teams passt zur Suche.' : 'Du bist noch in keinem Team. Erstelle eins, stelle eine Beitrittsanfrage oder gib einen Beitrittscode ein.')),
      MANAGE && h('h2', { class: 'section' }, MANAGE ? 'Andere Teams' : 'Alle Teams'),
      b.length ? h('div', { class: 'grid' }, b.map(card)) : h('section', { class: 'card' }, q ? `Kein Team gefunden für „${q}“.` : 'Noch keine Teams.')));
  };
  draw();
  const codeBox = MANAGE && h('section', { class: 'card row between codebox' },
    h('div', {}, h('h2', {}, 'Beitrittscode'), h('p', { class: 'muted' }, 'Hast du einen Code von einem Team bekommen? Damit trittst du direkt bei.')),
    form(async (f) => {
      let res;
      if (await run(async () => { res = await api('POST', '/beitreten', { code: f.code.value }); }, 'Willkommen im Team!')) go(`/verwaltung/team/${res.id}`);
    }, h('div', { class: 'row' }, h('input', { name: 'code', required: true, maxlength: 12, placeholder: 'ABCD-EF23', 'aria-label': 'Beitrittscode', class: 'codeinput', autocomplete: 'off' }), submit('Beitreten'))));
  return h('div', {},
    hero('Teams', MANAGE ? 'Erstelle ein Team, finde eins zum Mitspielen oder tritt mit einem Code bei.' : 'Alle Teams auf diesem Server.',
      MANAGE && h('button', { class: 'primary', onclick: newTeamDialog }, '+ Team erstellen')),
    codeBox,
    h('input', { type: 'search', class: 'teamsearch', placeholder: 'Teams durchsuchen: Name, Kürzel oder Beschreibung', 'aria-label': 'Teams durchsuchen', oninput: (e) => draw(e.target.value.trim().toLowerCase()) }),
    results);
}

function teamFields(tm = {}) {
  return [
    h('div', { class: 'cols' },
      field('Teamname', h('input', { name: 'name', value: tm.name ?? '', required: true, minlength: 2, maxlength: 50 })),
      field('Kürzel', h('input', { name: 'tag', value: tm.tag ?? '', maxlength: 6, placeholder: 'z. B. NL' }), 'Bis zu 6 Zeichen')),
    field('Beschreibung', h('textarea', { name: 'description', rows: 3, maxlength: 2000, value: tm.description ?? '' })),
    h('fieldset', {}, h('legend', {}, 'Links'), linkFields(tm.links)),
    check('Beitrittsanfragen erlauben (andere können fragen, ob sie mitmachen dürfen)', 'requestsOpen', tm.requestsOpen !== false),
  ];
}
const readTeamForm = (f) => {
  const v = Object.fromEntries(new FormData(f));
  v.links = readLinks(v);
  v.requestsOpen = f.requestsOpen.checked;
  return v;
};
const fmtCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
function newTeamDialog() {
  const d = dialog(h('div', {}, h('h2', {}, 'Neues Team'),
    form(async (f) => {
      const v = readTeamForm(f);
      let made;
      if (await run(async () => { made = await api('POST', '/teams', v); }, 'Team erstellt')) { d.close(); go(`/verwaltung/team/${made.id}`); }
    }, ...teamFields(), h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Abbrechen'), submit('Team erstellen')))), 'wide');
}

async function teamPage(id) {
  const tm = await api('GET', `/teams/${id}`);
  const can = (p) => MANAGE && tm.myPerms.includes(p);
  const url = `/teams/${id}`;
  const act = async (fn, msg) => { if (await run(fn, msg)) render(true); };
  const roleName = (rid) => tm.roles.find((r) => r.id === rid)?.name ?? rid;
  const roleOptions = tm.roles.map((r) => [r.id, r.name]);

  const head = h('section', { class: 'thead teamhead' }, avatar(tm.name, tm.logo, 'logo big'),
    h('div', { class: 'grow' }, h('p', { class: 'eyebrow' }, 'Team'), h('h1', {}, tm.name, tm.tag && h('span', { class: 'tag' }, tm.tag)),
      tm.description && h('p', { class: 'pre muted' }, tm.description), linkRow(tm.links)),
    can('bearbeiten') && h('div', { class: 'row' },
      h('button', { onclick: async () => { const img = await uploadImage(); if (img) act(() => api('PUT', url, { logo: img }), 'Logo gespeichert'); } }, 'Logo hochladen'),
      tm.logo && h('button', { onclick: () => act(() => api('PUT', url, { logo: '' }), 'Logo entfernt') }, 'Entfernen')));

  const memberRow = (m) => {
    const self = m.id === me?.id;
    const roleCtl = can('rollen') && m.id !== tm.owner
      ? (() => { const sel = select('', roleOptions, m.role); sel.setAttribute('aria-label', `Rolle von ${m.name}`); sel.className = 'compact'; sel.onchange = () => act(() => api('PUT', `${url}/mitglieder/${m.id}`, { role: sel.value }), 'Rolle geändert'); return sel; })()
      : h('span', { class: `badge ${m.role === 'captain' ? 'open' : ''}` }, roleName(m.role));
    const leave = MANAGE && m.id !== tm.owner && (self || can('entfernen')) && h('button', {
      onclick: async () => {
        if (!await ask(self ? 'Team verlassen?' : `${m.name} entfernen?`, self ? 'Danach kann dich nur jemand aus dem Team wieder hinzufügen.' : 'Das Mitglied gehört danach nicht mehr zum Team.', self ? 'Verlassen' : 'Entfernen')) return;
        if (await run(() => api('DELETE', `${url}/mitglieder/${m.id}`), self ? 'Team verlassen' : 'Entfernt')) self ? go('/verwaltung/teams') : render(true);
      },
    }, self ? 'Verlassen' : 'Entfernen');
    return h('li', { class: 'person' }, avatar(m.name, m.avatar), h('span', { class: 'grow' }, m.name, (m.id === tm.owner || m.discord) && h('small', {}, [m.id === tm.owner && 'hat das Team gegründet', m.discord && `Discord: ${m.discord}`].filter(Boolean).join(' · '))), roleCtl, leave);
  };
  const members = h('section', { class: 'card' }, h('h2', {}, `Mitglieder (${tm.members.length})`),
    h('ul', { class: 'plain' }, tm.members.map(memberRow)),
    can('einladen') && form((f) => act(() => api('POST', `${url}/mitglieder`, { who: f.who.value, role: f.role.value }), 'Mitglied hinzugefügt'),
      h('div', { class: 'cols' }, field('E-Mail-Adresse oder Name', h('input', { name: 'who', required: true, maxlength: 200 }), 'Die Person muss sich vorher einmal hier angemeldet haben.'),
        field('Rolle', select('role', roleOptions, 'member'))),
      h('button', { type: 'submit' }, 'Hinzufügen')));

  const editBox = can('bearbeiten') && h('section', { class: 'card' }, h('h2', {}, 'Team bearbeiten'),
    form((f) => act(() => api('PUT', url, readTeamForm(f)), 'Gespeichert'),
      ...teamFields(tm), h('div', { class: 'row end' }, submit('Speichern'))));

  // Rechte der Rollen in diesem Team: eigene Anpassung oder Vorgabe des Servers
  let rightsBox = null;
  if (can('rechte')) {
    const state = Object.fromEntries(tm.roles.map((r) => [r.id, r.custom ? [...r.perms] : null]));
    const defaults = Object.fromEntries(tm.roles.map((r) => [r.id, r.custom ? null : [...r.perms]]));
    const serverRoles = await api('GET', '/teamrollen');
    const base = (rid) => serverRoles.find((r) => r.id === rid)?.perms ?? defaults[rid] ?? [];
    const table = h('div', { class: 'scroll' });
    const draw = () => table.replaceChildren(h('table', { class: 'rights' },
      h('thead', {}, h('tr', {}, h('th', { class: 'name' }, 'Rolle'), Object.entries(cfg.teamPerms).map(([p, l]) => h('th', { title: l }, PERM_SHORT[p] ?? l)), h('th', {}, ''))),
      h('tbody', {}, tm.roles.map((r) => {
        const cur = state[r.id] ?? base(r.id);
        return h('tr', {}, h('td', { class: 'name' }, r.name, h('small', {}, state[r.id] ? 'eigene Rechte' : 'Vorgabe des Servers')),
          Object.keys(cfg.teamPerms).map((p) => h('td', {}, h('input', {
            type: 'checkbox', checked: cur.includes(p), 'aria-label': `${r.name}: ${cfg.teamPerms[p]}`,
            onchange: (e) => { const next = new Set(cur); e.target.checked ? next.add(p) : next.delete(p); state[r.id] = [...next]; draw(); },
          }))),
          h('td', {}, state[r.id] && h('button', { class: 'tiny', onclick: () => { state[r.id] = null; draw(); } }, 'Vorgabe')));
      }))));
    draw();
    rightsBox = h('section', { class: 'card flush' }, h('h2', {}, 'Rechte der Rollen'),
      h('p', { class: 'muted pad0' }, 'Hier passt du an, was jede Rolle in diesem Team darf. Wer das Team gegründet hat, darf immer alles.'),
      table, h('div', { class: 'row end pad0' }, h('button', { class: 'primary', onclick: () => act(() => api('PUT', `${url}/rechte`, { perms: state }), 'Rechte gespeichert') }, 'Rechte speichern')));
  }

  // Wer nicht im Team ist, kann fragen, ob er mitmachen darf
  let joinBox = null;
  if (!tm.member && tm.requestsOpen) {
    if (!MANAGE) joinBox = h('section', { class: 'card row between' }, h('p', {}, 'Du willst mitmachen?'), h('a', { class: 'button primary', href: `/verwaltung/team/${id}` }, 'Beitritt anfragen'));
    else if (tm.myRequest) {
      joinBox = h('section', { class: 'card row between' }, h('p', {}, h('strong', {}, 'Anfrage gestellt. '), 'Jemand aus dem Team entscheidet darüber.'),
        h('button', { onclick: () => act(() => api('DELETE', `${url}/anfrage`), 'Anfrage zurückgezogen') }, 'Zurückziehen'));
    } else {
      joinBox = h('section', { class: 'card' }, h('h2', {}, 'Beitritt anfragen'),
        form((f) => act(() => api('POST', `${url}/anfrage`, { message: f.message.value }), 'Anfrage gesendet'),
          field('Nachricht an das Team (freiwillig)', h('textarea', { name: 'message', rows: 2, maxlength: 300, placeholder: 'z. B. was du spielst und wann du Zeit hast' })),
          h('div', { class: 'row end' }, submit('Anfrage senden'))));
    }
  } else if (!tm.member && MANAGE) joinBox = h('p', { class: 'muted center' }, 'Dieses Team nimmt gerade keine Anfragen an. Mit einem Beitrittscode kannst du trotzdem beitreten.');

  const requestBox = tm.requests?.length > 0 && h('section', { class: 'card highlight' }, h('h2', {}, `Beitrittsanfragen (${tm.requests.length})`),
    h('ul', { class: 'plain' }, tm.requests.map((x) => h('li', { class: 'person' }, avatar(x.name, x.avatar),
      h('span', { class: 'grow' }, x.name, h('small', {}, [x.message && `„${x.message}“`, dateFmt.format(new Date(x.at))].filter(Boolean).join(' · '))),
      h('button', { class: 'primary', onclick: () => act(() => api('POST', `${url}/anfragen/${x.id}`, { accept: true }), `${x.name} ist jetzt im Team`) }, 'Annehmen'),
      h('button', { onclick: () => act(() => api('POST', `${url}/anfragen/${x.id}`, { accept: false }), 'Anfrage abgelehnt') }, 'Ablehnen')))));

  const codeBox = tm.codes && h('section', { class: 'card' }, h('h2', {}, 'Beitrittscodes'),
    h('p', { class: 'muted' }, 'Gib einen Code weiter: Wer ihn unter „Teams → Beitrittscode“ eingibt, ist sofort im Team, mit der gewählten Rolle.'),
    tm.codes.length ? h('ul', { class: 'plain' }, tm.codes.map((c) => h('li', { class: 'person' },
      h('code', { class: 'joincode' }, fmtCode(c.code)),
      h('span', { class: 'grow' }, roleName(c.role), h('small', {}, [c.left === null ? 'beliebig oft' : `noch ${c.left}× nutzbar`, c.expires ? `gültig bis ${dateFmt.format(new Date(c.expires))}` : 'ohne Ablauf'].join(' · '))),
      h('button', { onclick: async () => { await navigator.clipboard.writeText(fmtCode(c.code)).then(() => toast('Code kopiert'), () => toast('Kopieren ging nicht. Bitte abschreiben.', true)); } }, 'Kopieren'),
      h('button', { class: 'ghost', 'aria-label': `Code ${fmtCode(c.code)} löschen`, onclick: () => act(() => api('DELETE', `${url}/codes/${c.code}`), 'Code gelöscht') }, 'Löschen')))) : '',
    form((f) => act(() => api('POST', `${url}/codes`, { role: f.role.value, uses: Number(f.uses.value), days: Number(f.days.value) }), 'Code erstellt'),
      h('div', { class: 'cols three' },
        field('Rolle', select('role', roleOptions, 'member')),
        field('Wie oft nutzbar', select('uses', [['1', '1 Mal'], ['5', '5 Mal'], ['10', '10 Mal'], ['0', 'Beliebig oft']], '1')),
        field('Gültig', select('days', [['1', '1 Tag'], ['7', '7 Tage'], ['30', '30 Tage'], ['0', 'Ohne Ablauf']], '7'))),
      h('div', { class: 'row end' }, h('button', { type: 'submit' }, '+ Code erstellen'))));

  const danger = can('loeschen') && h('section', { class: 'card row between' }, h('p', {}, 'Team endgültig löschen'), h('button', {
    class: 'danger', onclick: async () => {
      if (await ask(`„${tm.name}“ löschen?`, 'Das Team und seine Mitgliederliste werden gelöscht. Bestehende Turnieranmeldungen bleiben unter dem Namen erhalten.', 'Endgültig löschen')
        && await run(() => api('DELETE', url), 'Team gelöscht')) go('/verwaltung/teams');
    },
  }, 'Löschen'));
  return h('div', {}, head, joinBox, requestBox, h('div', { class: 'split' }, members, editBox || h('div', {})), codeBox, rightsBox, danger,
    !MANAGE && !joinBox && h('p', { class: 'muted center' }, h('a', { href: `/verwaltung/team/${id}` }, 'Team verwalten')));
}

// Was die Turnierleitung von mir sehen darf. Standard: nichts.
function shareBox() {
  const email = h('input', { type: 'checkbox' });
  const discord = h('input', { type: 'checkbox' });
  const el = h('fieldset', { class: 'share' }, h('legend', {}, 'An die Turnierleitung weitergeben'),
    h('label', { class: 'check' }, email, `Meine E-Mail-Adresse (${me.email || 'keine'})`),
    me.discord && h('label', { class: 'check' }, discord, `Meinen Discord-Namen (${me.discord})`),
    h('small', { class: 'muted' }, 'Freiwillig. Ohne Haken sieht die Turnierleitung nur deinen Namen.'));
  return { el, value: () => ({ shareEmail: email.checked, shareDiscord: Boolean(me.discord) && discord.checked }) };
}

// Anmeldung in der Verwaltung: mit eigenem Konto oder als Team
function accountRegister(t) {
  const box = h('div', {});
  const mine = t.mine?.length ? h('section', { class: 'card' }, h('h2', {}, 'Deine Anmeldungen'), h('ul', { class: 'plain' }, t.mine.map((x) => h('li', { class: 'person' },
    h('span', { class: 'grow' }, x.name, h('small', {}, x.status === 'wartend' ? 'wartet auf Bestätigung' : 'bestätigt')),
    x.own && !t.started && h('button', {
      onclick: async () => {
        if (await ask('Anmeldung zurückziehen?', `„${x.name}“ wird aus dem Turnier entfernt.`, 'Zurückziehen')
          && await run(() => api('DELETE', `/turniere/${t.slug}/anmeldung/${x.id}`), 'Anmeldung zurückgezogen')) render(true);
      },
    }, 'Zurückziehen'))))) : '';
  box.append(mine);
  if (!t.regOpen) return box;
  if (t.entrant !== 'teams') {
    const done = t.mine?.some((x) => x.own && x.name === me.name) || (t.entrant === 'spieler' && t.mine?.length > 0);
    const share = shareBox();
    box.append(h('section', { class: 'card narrow' }, h('h2', {}, 'Selbst anmelden'),
      h('p', { class: 'muted' }, `Du wirst als „${me.name}“ angemeldet. ${t.autoConfirm ? 'Die Anmeldung gilt sofort.' : 'Die Turnierleitung bestätigt die Anmeldung.'}`),
      !done && share.el,
      h('button', { class: 'primary', disabled: done, onclick: async () => { if (await run(() => api('POST', `/turniere/${t.slug}/selbstanmeldung`, share.value()), 'Angemeldet')) render(true); } },
        done ? 'Du bist angemeldet' : 'Jetzt anmelden')));
    if (t.entrant === 'spieler') return box;
  }
  const sec = h('section', { class: 'card' }, h('h2', {}, 'Mit Team anmelden'), h('p', { class: 'muted' }, 'Lade deine Teams …'));
  box.append(sec);
  (async () => {
    const teams = (await api('GET', '/meineteams')).filter((x) => x.myPerms.includes('anmelden'));
    if (!teams.length) {
      return sec.replaceChildren(h('h2', {}, 'Mit Team anmelden'),
        h('p', {}, 'Du hast kein Team, das du anmelden darfst. Erstelle ein Team oder frag deinen Captain.'), h('a', { class: 'button primary', href: '/verwaltung/teams' }, 'Zu den Teams'));
    }
    let teamId = teams[0].id;
    const pickers = h('div', { class: 'pickers' });
    const count = h('small', {});
    const update = () => { const n = pickers.querySelectorAll('input:checked').length; count.textContent = `${n} von höchstens ${t.teamSize} ausgewählt`; count.className = n > t.teamSize ? 'error' : ''; };
    const drawPlayers = async () => {
      const team = await api('GET', `/teams/${teamId}`);
      pickers.replaceChildren(...team.members.map((m) => h('label', { class: 'pick' }, h('input', { type: 'checkbox', value: m.id, onchange: update }), avatar(m.name, m.avatar),
        h('span', {}, m.name, h('small', {}, team.roles.find((r) => r.id === m.role)?.name ?? '')))));
      update();
    };
    const sel = select('team', teams.map((x) => [x.id, x.name]), teamId);
    sel.onchange = () => { teamId = sel.value; drawPlayers(); };
    await drawPlayers();
    const share = shareBox();
    sec.replaceChildren(h('h2', {}, 'Mit Team anmelden'),
      h('p', { class: 'muted' }, `Wähle dein Team und wer mitspielt. ${t.autoConfirm ? 'Die Anmeldung gilt sofort.' : 'Die Turnierleitung bestätigt die Anmeldung.'}`),
      form(async (f) => {
        const players = [...f.querySelectorAll('.pick input:checked')].map((x) => x.value);
        if (await run(() => api('POST', `/turniere/${t.slug}/teamanmeldung`, { team: teamId, players, ...share.value() }), 'Team angemeldet')) render(true);
      }, field('Team', sel), h('div', { class: 'row between' }, h('strong', {}, 'Wer spielt mit?'), count), pickers, share.el, h('div', { class: 'row end' }, submit('Team anmelden'))));
  })().catch((e) => sec.replaceChildren(h('p', {}, e.message)));
  return box;
}

/* ---------- Dashboard für Betreiber und Server-Manager (nur in der Windows-App) ---------- */

const appOnly = () => h('section', { class: 'card narrow center' }, h('div', { class: 'bigicon', 'aria-hidden': 'true' }, '🖥️'),
  h('h1', {}, 'Nur in der Windows-App'),
  h('p', {}, 'Das Dashboard für Betreiber und Server-Manager öffnest du in der Chaotic-Tournaments-App für Windows.'),
  h('p', { class: 'muted' }, 'Dort im Menü „Chaotic Tournaments → Dashboard“ wählen.'));

// [Adresse, Name, Symbol, nötiger Bereich (null = nur Betreiber)]
const DASH = [['', 'Übersicht', '◧', 'uebersicht'], ['spiele', 'Spiele', '🎮', 'spiele'], ['nutzer', 'Nutzer', '👥', 'nutzer'],
  ['teamrollen', 'Team-Rollen', '🛡️', 'teamrollen'], ['website', 'Website', '🌐', 'website'], ['nachrichten', 'Nachrichten', '✉️', 'nachrichten'], ['rechte', 'Server-Manager', '🔑', null]];
const ROLE_NAMES = { nutzer: 'Nutzer', manager: 'Server-Manager', betreiber: 'Betreiber' };

async function dashboard(section = '') {
  const allowed = DASH.filter(([, , , mod]) => (mod ? me.modules.includes(mod) : me.role === 'betreiber'));
  if (!allowed.length) return notFound();
  if (!allowed.some(([k]) => k === section)) section = allowed[0][0];
  const pages = { '': dashOverview, spiele: dashGames, nutzer: dashUsers, teamrollen: dashTeamRoles, website: dashWebsite, nachrichten: dashMessages, rechte: dashRights };
  const content = await pages[section]();
  const open = me.modules.includes('nachrichten') ? (await api('GET', '/nachrichten')).length : 0;
  return h('div', { class: 'dash' },
    h('aside', { class: 'dashnav' }, h('p', { class: 'eyebrow' }, ROLE_NAMES[me.role]),
      h('nav', { 'aria-label': 'Dashboard' }, allowed.map(([k, label, icon]) => h('a', { href: `/verwaltung/server${k && '/' + k}`, 'aria-current': k === section ? 'page' : null },
        h('span', { class: 'ico', 'aria-hidden': 'true' }, icon), label, k === 'nachrichten' && open > 0 && h('span', { class: 'badge open', title: 'Offene Nachrichten' }, open))))),
    h('div', { class: 'dashmain' }, content));
}

async function dashOverview() {
  const s = await api('GET', '/statistik');
  const tile = (value, label, sub, cls = '') => h('div', { class: `tile ${cls}` }, h('span', {}, label), h('b', {}, value), sub && h('small', {}, sub));
  const max = Math.max(1, ...s.topGames.map((g) => g.count));
  const share = s.tournaments ? Math.round((s.gaming / s.tournaments) * 100) : 0;
  return h('div', {},
    hero('Übersicht', `${cfg.siteName}: alles Wichtige zu deinem Server.`,
      h('div', { class: 'row' }, h('a', { class: 'button', href: '/verwaltung/server/spiele' }, 'Spiele bearbeiten'), h('button', { class: 'primary', onclick: wizard }, '+ Neues Turnier'))),
    h('div', { class: 'tiles' },
      tile(s.tournaments, 'Turniere', `${s.planned} geplant · ${s.finished} beendet`),
      tile(s.running, 'Laufen gerade', s.hidden ? `${s.hidden} noch nicht öffentlich` : 'alle öffentlich', 'live'),
      tile(s.participants, 'Teilnehmer', `${s.matches} Spiele gespielt`),
      tile(s.teams, 'Teams', 'auf diesem Server'),
      tile(s.users, 'Nutzer', `${s.activeUsers} aktiv in 7 Tagen · ${s.operators} Betreiber · ${s.managers} Manager`)),
    h('div', { class: 'split' },
      h('section', { class: 'card' }, h('h2', {}, 'Beliebteste Spiele'),
        s.topGames.length ? h('ul', { class: 'bars' }, s.topGames.map((g) => h('li', {}, h('span', {}, g.name), h('b', {}, g.count),
          h('i', { style: `width:${Math.round((g.count / max) * 100)}%`, 'aria-hidden': 'true' })))) : h('p', { class: 'muted' }, 'Noch keine Turniere.'),
        s.tournaments > 0 && h('div', { class: 'ratio' }, h('div', { class: 'ratiobar', 'aria-hidden': 'true' }, h('i', { style: `width:${100 - share}%` })),
          h('small', {}, `IRL ${s.irl} · Gaming ${s.gaming}`))),
      h('section', { class: 'card' }, h('h2', {}, 'Zuletzt angelegt'),
        s.recent.length ? h('ul', { class: 'plain' }, s.recent.map((t) => h('li', { class: 'person' },
          gameIcon(t), h('span', { class: 'grow' }, h('a', { href: `/verwaltung/t/${t.slug}` }, t.name), h('small', {}, t.sport || KINDS[t.category ?? 'irl'][0])), badge(t)))) : h('p', { class: 'muted' }, 'Noch keine Turniere.'))));
}

async function dashUsers() {
  const users = await api('GET', '/nutzer');
  const setRole = (u, role) => run(() => api('PUT', `/nutzer/${u.id}`, { role }), 'Gespeichert').then((ok) => ok && render(true));
  const list = h('ul', { class: 'plain' });
  const draw = (q = '') => list.replaceChildren(...users.filter((u) => !q || `${u.name} ${u.email} ${u.discord ?? ''}`.toLowerCase().includes(q)).map((u) => h('li', { class: 'person' },
    avatar(u.name, u.avatar),
    h('span', { class: 'grow' }, u.name, h('small', {}, [u.email, u.discord && `Discord: ${u.discord}`, u.seen && `zuletzt ${dateFmt.format(new Date(Number(u.seen)))}`].filter(Boolean).join(' · '))),
    u.id === me.id || (u.role === 'betreiber' && me.role !== 'betreiber')
      ? h('span', { class: `badge ${u.role !== 'nutzer' ? 'open' : ''}` }, ROLE_NAMES[u.role] ?? u.role)
      : (() => {
        const opts = Object.entries(ROLE_NAMES).filter(([k]) => k !== 'betreiber' || me.role === 'betreiber');
        const sel = select('', opts, u.role);
        sel.className = 'compact';
        sel.setAttribute('aria-label', `Rolle von ${u.name}`);
        sel.onchange = () => setRole(u, sel.value);
        return sel;
      })())));
  draw();
  return h('div', {}, hero('Nutzer', 'Alle, die sich auf diesem Server schon angemeldet haben. Server-Manager nutzen die Bereiche des Dashboards, die der Betreiber freigibt.'),
    h('section', { class: 'card' }, h('input', { type: 'search', placeholder: 'Name oder E-Mail suchen', 'aria-label': 'Nutzer suchen', oninput: (e) => draw(e.target.value.trim().toLowerCase()) }), list));
}

async function dashTeamRoles() {
  let roles = await api('GET', '/teamrollen');
  const box = h('div', {});
  const perms = Object.entries(cfg.teamPerms);
  const draw = () => box.replaceChildren(h('div', { class: 'scroll' }, h('table', { class: 'rights' },
    h('thead', {}, h('tr', {}, h('th', { class: 'name' }, 'Rolle'), perms.map(([p, l]) => h('th', { title: l }, PERM_SHORT[p] ?? l)), h('th', {}, ''))),
    h('tbody', {}, roles.map((r, i) => h('tr', {},
      h('td', { class: 'name' }, h('input', { value: r.name, maxlength: 30, 'aria-label': 'Name der Rolle', oninput: (e) => { r.name = e.target.value; } })),
      perms.map(([p, l]) => h('td', {}, h('input', { type: 'checkbox', checked: r.perms.includes(p), 'aria-label': `${r.name}: ${l}`,
        onchange: (e) => { r.perms = e.target.checked ? [...r.perms, p] : r.perms.filter((x) => x !== p); } }))),
      h('td', {}, !['captain', 'member'].includes(r.id) && h('button', { class: 'tiny', 'aria-label': `Rolle ${r.name} löschen`, onclick: () => { roles.splice(i, 1); draw(); } }, 'Löschen'))))))),
  h('div', { class: 'row between pad0' },
    h('button', { onclick: () => { roles.push({ id: '', name: 'Neue Rolle', perms: [] }); draw(); } }, '+ Rolle'),
    h('button', { class: 'primary', onclick: async () => { let next; if (await run(async () => { next = await api('PUT', '/teamrollen', { roles }); }, 'Team-Rollen gespeichert')) { roles = next; draw(); } } }, 'Speichern')));
  draw();
  return h('div', {}, hero('Team-Rollen', 'Diese Rollen gibt es in allen Teams. Die Rechte hier sind die Vorgabe. Captains können sie für ihr eigenes Team anpassen.'),
    h('section', { class: 'card flush' }, box),
    h('p', { class: 'muted' }, 'Captain und Member gibt es immer. Wer ein Team gegründet hat, darf darin immer alles.'));
}

async function dashRights() {
  let mods = await api('GET', '/managerrechte');
  const form1 = form(async (f) => {
    const modules = [...f.querySelectorAll('input:checked')].map((x) => x.value);
    if (await run(async () => { mods = await api('PUT', '/managerrechte', { modules }); }, 'Gespeichert')) render(true);
  }, h('div', { class: 'modgrid' }, Object.entries(cfg.modules).map(([k, label]) => h('label', { class: 'modcard' },
    h('input', { type: 'checkbox', value: k, checked: mods.includes(k) }), h('span', {}, h('strong', {}, label))))),
  h('div', { class: 'row end' }, submit('Speichern')));
  return h('div', {}, hero('Server-Manager', 'Wähle, auf welche Bereiche Server-Manager in der App zugreifen dürfen. Server-Manager ernennst du unter „Nutzer“.'),
    h('section', { class: 'card' }, form1),
    h('p', { class: 'muted' }, 'Betreiber haben immer alle Bereiche. Server-Manager können keine Betreiber ernennen.'));
}

async function dashMessages() {
  const list = await api('GET', '/nachrichten');
  const when = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  const done = async (m) => {
    if (await ask('Nachricht löschen?', 'Lösche sie, sobald das Anliegen erledigt ist. Das lässt sich nicht rückgängig machen.', 'Löschen')
      && await run(() => api('DELETE', `/nachrichten/${m.id}`), 'Gelöscht')) render(true);
  };
  return h('div', {}, hero('Nachrichten', 'Offene Nachrichten aus dem Kontaktformular. Antworte per E-Mail und lösche sie, wenn sie erledigt sind.'),
    !cfg.kontakt && h('p', { class: 'muted' }, 'Das Kontaktformular ist aus. Einschalten kannst du es unter „Website“.'),
    list.length ? list.map((m) => h('section', { class: 'card' },
      h('h2', {}, cfg.topics[m.topic] ?? m.topic),
      h('small', { class: 'muted' }, when.format(new Date(m.created))),
      h('p', { class: 'pre' }, [m.name || 'Ohne Namen', m.email || 'ohne E-Mail-Adresse', m.url && `Inhalt: ${m.url}`].filter(Boolean).join('\n')),
      h('p', { class: 'pre' }, m.message),
      h('div', { class: 'row end' },
        m.email && h('button', { onclick: () => run(() => navigator.clipboard.writeText(m.email), 'E-Mail-Adresse kopiert') }, 'E-Mail-Adresse kopieren'),
        h('button', { class: 'danger', onclick: () => done(m) }, 'Erledigt, löschen')))) : h('section', { class: 'card' }, h('p', { class: 'muted' }, 'Keine offenen Nachrichten.')));
}

async function dashWebsite() {
  return h('div', {}, hero('Website', 'Name, Impressum und Datenschutzerklärung der Zuschauerseite.'),
    h('section', { class: 'card' }, form(async (f) => { if (await run(() => api('PUT', '/website', Object.fromEntries(new FormData(f))), 'Gespeichert')) render(true); },
      field('Name der Website', h('input', { name: 'siteName', value: cfg.siteName, required: true, maxlength: 60 })),
      field('Impressum', h('textarea', { name: 'impressum', rows: 6, value: cfg.impressum })),
      field('Datenschutzerklärung', h('textarea', { name: 'datenschutz', rows: 8, value: cfg.datenschutz }), 'Beide Texte erscheinen als Link am Seitenende, sobald sie ausgefüllt sind.'),
      check('Kontaktformular anzeigen (Nachrichten erscheinen im Dashboard unter „Nachrichten“)', 'kontakt', cfg.kontakt),
      h('div', { class: 'row end' }, submit('Speichern')))));
}

// Spieleliste: links die Spiele, rechts das gewählte Spiel mit seinen Spielarten
async function dashGames() {
  const saved = await api('GET', '/katalog');
  let cat = structuredClone(saved);
  let kind = 'gaming';
  let pick = 0;
  let query = '';
  let dirty = false;
  const listBox = h('div', { class: 'gamelist' });
  const detail = h('div', { class: 'gamedetail' });
  const savebar = h('div', { class: 'savebar' });
  const kindSwitch = h('div', { class: 'segmented' });
  const changed = () => { dirty = true; drawBar(); };
  const blank = () => ({ name: '', entrant: 'teams', teamSize: 2, score: 'Punkte', draw: false, minutes: 15, mode: 'gruppen' });

  const drawBar = () => {
    savebar.className = `savebar ${dirty ? 'dirty' : ''}`;
    savebar.replaceChildren(h('span', {}, dirty ? 'Ungespeicherte Änderungen' : 'Alles gespeichert'),
      h('div', { class: 'row' },
        dirty && h('button', { onclick: () => { cat = structuredClone(saved); dirty = false; drawAll(); } }, 'Verwerfen'),
        h('button', { class: 'primary', disabled: !dirty, onclick: async () => {
          let fresh;
          if (await run(async () => { fresh = await api('PUT', '/katalog', cat); }, 'Spieleliste gespeichert')) {
            Object.assign(saved, structuredClone(fresh));
            cat = structuredClone(fresh);
            dirty = false;
            drawAll();
          }
        } }, 'Speichern')));
  };
  const drawKind = () => kindSwitch.replaceChildren(...Object.entries(KINDS).map(([k, [l]]) => h('button', {
    'aria-pressed': String(k === kind), onclick: () => { kind = k; pick = 0; drawAll(); },
  }, `${l} (${cat[k].length})`)));
  const drawList = () => {
    const games = cat[kind].map((g, i) => [g, i]).filter(([g]) => !query || g.name.toLowerCase().includes(query));
    listBox.replaceChildren(...games.map(([g, i]) => h('button', {
      class: `gameitem ${i === pick ? 'on' : ''} ${g.hidden ? 'off' : ''}`, onclick: () => { pick = i; drawList(); drawDetail(); },
    }, gameIcon(g),
    h('span', { class: 'grow' }, g.name || 'Ohne Namen', h('small', {}, g.hidden ? 'ausgeblendet' : `${g.variants.length} Spielart${g.variants.length === 1 ? '' : 'en'}`)))),
    games.length ? '' : h('p', { class: 'muted pad' }, 'Nichts gefunden.'));
  };
  const drawDetail = () => {
    const g = cat[kind][pick];
    if (!g) return detail.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'Kein Spiel ausgewählt.'), h('button', { class: 'primary', onclick: addGame }, '+ Neues Spiel')));
    const bind = (obj, key, el, numeric) => {
      el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
        obj[key] = el.type === 'checkbox' ? el.checked : numeric ? Number(el.value) : el.value;
        if (key === 'name' && obj === g) drawList();
        changed();
      });
      return el;
    };
    const name = bind(g, 'name', h('input', { value: g.name, maxlength: 60, placeholder: 'Name des Spiels', class: 'title-input', 'aria-label': 'Name des Spiels' }));
    const variant = (v, vi) => h('div', { class: 'variant' },
      h('div', { class: 'row between' }, h('strong', {}, v.name || 'Neue Spielart'),
        h('button', { class: 'tiny ghost', 'aria-label': 'Spielart löschen', onclick: () => { g.variants.splice(vi, 1); changed(); drawDetail(); drawList(); } }, 'Entfernen')),
      h('div', { class: 'vgrid' },
        field('Spielart', bind(v, 'name', h('input', { value: v.name, maxlength: 60, placeholder: 'z. B. 2 gegen 2' }))),
        field('Es treten an', bind(v, 'entrant', select('', ENTRANTS, v.entrant))),
        field('Pro Team', bind(v, 'teamSize', h('input', { type: 'number', min: 1, max: 50, value: v.teamSize }), true)),
        field('Gezählt in', bind(v, 'score', h('input', { value: v.score, maxlength: 20, placeholder: 'Tore, Runden …' }))),
        field('Minuten pro Spiel', bind(v, 'minutes', h('input', { type: 'number', min: 1, max: 600, value: v.minutes }), true)),
        field('Modus', bind(v, 'mode', select('', Object.entries(MODES).map(([k, [l]]) => [k, l]), v.mode)))),
      h('label', { class: 'check' }, bind(v, 'draw', h('input', { type: 'checkbox', checked: v.draw })), 'Unentschieden erlaubt'));
    const iconInput = bind(g, 'icon', h('input', { value: g.icon ?? '', maxlength: 8, class: 'iconinput', 'aria-label': 'Symbol (Emoji)', title: 'Symbol: ein Emoji, z. B. ⚽' }));
    let preview = gameIcon(g, 'big');
    iconInput.addEventListener('input', () => { const next = gameIcon(g, 'big'); preview.replaceWith(next); preview = next; drawList(); });
    detail.replaceChildren(
      h('div', { class: 'row gamehead2' }, preview,
        h('div', { class: 'grow' }, h('div', { class: 'row' }, h('label', { class: 'mini' }, 'Symbol', iconInput),
          h('button', { onclick: async () => { const id = await uploadImage(); if (id) { g.image = id; changed(); drawDetail(); drawList(); } } }, imgSrc(g.image) ? 'Anderes Bild' : 'Bild hochladen'),
          imgSrc(g.image) && h('button', { class: 'ghost', onclick: () => { g.image = 'none'; changed(); drawDetail(); drawList(); } }, 'Bild entfernen')),
        h('div', { class: 'row' }, h('input', { class: 'steaminput', placeholder: 'Steam-Link oder App-Nummer für das offizielle Bild', 'aria-label': 'Steam-Link oder App-Nummer', value: g.image?.startsWith('steam:') ? g.image.slice(6) : '',
          onchange: (e) => {
            const v = e.target.value.trim();
            const id = /store\.steampowered\.com\/app\/(\d+)/.exec(v)?.[1] ?? (/^\d{1,10}$/.test(v) ? v : null);
            if (v && !id) return toast('Bitte einen Link wie store.steampowered.com/app/1966720 oder nur die Nummer eingeben.', true);
            g.image = id ? `steam:${id}` : 'none';
            changed(); drawDetail(); drawList();
          } })),
        g.image?.startsWith('steam:') && h('small', { class: 'muted' }, 'Das Bild erscheint, sobald die Spieleliste gespeichert ist.'))),
      h('div', { class: 'row between' }, name,
        h('div', { class: 'row' },
          h('label', { class: 'toggle' }, bind(g, 'hidden', h('input', { type: 'checkbox', checked: g.hidden })), h('span', {}, 'Ausblenden')),
          h('button', { class: 'danger', onclick: async () => {
            if (await ask(`„${g.name || 'Ohne Namen'}“ löschen?`, 'Das Spiel verschwindet aus der Auswahl. Bestehende Turniere bleiben unverändert. Wirksam erst nach dem Speichern.', 'Löschen')) {
              cat[kind].splice(pick, 1); pick = Math.max(0, pick - 1); changed(); drawAll();
            }
          } }, 'Löschen'))),
      h('p', { class: 'muted' }, 'Spielarten geben die Vorgaben für neue Turniere. Beim Anlegen lässt sich alles noch ändern.'),
      ...g.variants.map(variant),
      h('button', { class: 'addvariant', onclick: () => { g.variants.push(blank()); changed(); drawDetail(); drawList(); detail.querySelector('.variant:last-of-type input')?.focus(); } }, '+ Spielart hinzufügen'),
      h('h3', {}, 'Standard-Punkte'),
      h('p', { class: 'muted' }, 'Wofür es in Turnieren mit Punkten wie viele Punkte gibt. Neue Turniere übernehmen diese Liste, die Turnierleitung kann sie anpassen.'),
      h('div', { class: 'rules' }, (g.points ??= []).map((r, ri) => h('div', { class: 'rule' },
        bind(r, 'name', h('input', { value: r.name, maxlength: 40, placeholder: 'z. B. Kill', 'aria-label': 'Aktion' })),
        bind(r, 'points', h('input', { type: 'number', min: -1000, max: 1000, value: r.points, 'aria-label': `Punkte für ${r.name}` }), true),
        h('button', { class: 'tiny ghost', onclick: () => { g.points.splice(ri, 1); changed(); drawDetail(); } }, 'Entfernen'))),
      h('button', { onclick: () => { g.points.push({ name: '', points: 1 }); changed(); drawDetail(); detail.querySelector('.rules .rule:last-of-type input')?.focus(); } }, '+ Aktion')));
  };
  function addGame() {
    cat[kind].unshift({ name: '', hidden: false, variants: [blank()] });
    pick = 0; query = ''; search.value = ''; changed(); drawAll();
    detail.querySelector('.title-input')?.focus();
  }
  const drawAll = () => { drawKind(); drawList(); drawDetail(); drawBar(); };
  const search = h('input', { type: 'search', placeholder: 'Spiel suchen', 'aria-label': 'Spiel suchen', oninput: (e) => { query = e.target.value.trim().toLowerCase(); drawList(); } });

  const addDefaults = async () => {
    const std = await api('GET', '/katalog/standard');
    let added = 0;
    for (const k of ['irl', 'gaming']) {
      const have = new Set(cat[k].map((g) => g.name.toLowerCase()));
      for (const g of std[k]) if (!have.has(g.name.toLowerCase())) { cat[k].push(structuredClone(g)); added++; }
    }
    if (added) { changed(); drawAll(); }
    toast(added ? `${added} Standardspiel${added === 1 ? '' : 'e'} ergänzt. Zum Übernehmen speichern.` : 'Alle Standardspiele sind schon in der Liste.');
  };
  // Beim Verlassen mit ungespeicherten Änderungen nachfragen
  const leave = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', leave);
  cleanup.push(() => removeEventListener('beforeunload', leave));

  drawAll();
  return h('div', {}, hero('Spiele', 'Diese Spiele und Sportarten erscheinen beim Anlegen eines Turniers.',
    h('div', { class: 'row' },
      h('button', { onclick: () => run(addDefaults) }, 'Fehlende Standardspiele ergänzen'),
      h('button', { onclick: async () => { if (await ask('Auf Standard zurücksetzen?', 'Alle eigenen Spiele und Änderungen gehen verloren.', 'Zurücksetzen') && await run(() => api('DELETE', '/katalog'), 'Zurückgesetzt')) render(true); } }, 'Zurücksetzen'))),
  h('div', { class: 'gameeditor' },
    h('div', { class: 'gameside card flush' }, h('div', { class: 'gamehead' }, kindSwitch, search, h('button', { class: 'primary', onclick: addGame }, '+ Neues Spiel')), listBox),
    h('section', { class: 'card' }, detail)),
  savebar);
}

/* ---------- Beamer ---------- */

function beamer(first) {
  let t = first;
  let index = 0;
  let paused = false;
  document.title = `${t.name} · Beamer`;
  document.body.className = 'beamer';
  const stage = h('div', { class: 'stage' });
  const time = h('time', {});
  const pause = h('button', { onclick: () => { paused = !paused; pause.textContent = paused ? 'Weiter' : 'Anhalten'; } }, 'Anhalten');
  $('#app').replaceChildren(h('header', { class: 'bhead' }, h('h1', {}, t.name), h('div', { class: 'controls' }, pause,
    h('button', { onclick: () => show(index + 1) }, 'Nächste Ansicht'),
    h('button', { onclick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) }, 'Vollbild')), time), stage);

  const scenes = () => {
    if (!t.started) return [() => h('p', { class: 'wait' }, 'Gleich geht es los.')];
    const ms = realMatches(t);
    const now = ms.filter((m) => m.status === 'live');
    const open = ms.filter((m) => m.status === 'offen');
    const done = ms.filter((m) => m.status === 'fertig').reverse();
    const list = [];
    if (t.podium.length) list.push(() => podium(t));
    if (t.points) {
      list.push(() => leaderboardTable(t, 12));
      if (t.points.players.length) list.push(() => playersBoard(t, 12));
    }
    if (t.lobbys) list.push(() => lobbyTree(t, true));
    if (t.podium.length || pointMode(t)) { /* kein Spielplan */ } else {
      list.push(() => h('div', { class: 'duo' },
        h('div', {}, matchList(t, 'Läuft gerade', now.slice(0, 6)), matchList(t, 'Als Nächstes', open.slice(0, Math.max(2, 6 - now.length)))),
        h('div', {}, matchList(t, 'Letzte Ergebnisse', done.slice(0, 6)))));
    }
    for (let i = 0; i < t.tables.length; i += 4) list.push(() => h('div', { class: 'tables' }, t.tables.slice(i, i + 4).map((x) => table(t, x))));
    if (t.matches.some((m) => !m.table)) list.push(() => bracket(t));
    return list;
  };
  // Inhalt so skalieren, dass alles auf den Schirm passt
  const fit = () => {
    const el = stage.firstElementChild;
    if (!el) return;
    const tree = el.classList.contains('bracket');
    el.style.transform = '';
    el.style.marginLeft = '0';
    el.style.width = tree ? 'max-content' : '100%';
    const scale = Math.min(stage.clientWidth / el.offsetWidth, stage.clientHeight / el.offsetHeight, tree ? 2 : 1);
    el.style.transform = `scale(${scale})`;
    el.style.marginLeft = `${Math.max(0, (stage.clientWidth - el.offsetWidth * scale) / 2)}px`;
  };
  function show(i) {
    const list = scenes();
    index = i % list.length;
    stage.replaceChildren(list[index]());
    fit();
  }
  const tick = () => { time.textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); };
  tick();
  show(0);
  const timers = [setInterval(() => { if (!paused) show(index + 1); }, 12000), setInterval(tick, 5000)];
  addEventListener('resize', fit);
  cleanup.push(() => { timers.forEach(clearInterval); removeEventListener('resize', fit); });
  liveUpdates(t.slug, (next) => { t = next; show(index); });
}

if (MANAGE) readAuthReturn();
render();
