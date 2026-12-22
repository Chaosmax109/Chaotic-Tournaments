import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import * as E from './lib/engine.js';
import { openStore } from './lib/store.js';
import { DEFAULT_CATALOG, normalizeCatalog, IMAGE_ID, STEAM_IMAGE, WEB_IMAGES, RENAMED } from './lib/catalog.js';
import * as T from './lib/teams.js';
import { openMailer } from './lib/mail.js';

const ROOT = import.meta.dirname;
const ENV_FILE = path.join(ROOT, '.env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const DB_FILE = process.env.DB_FILE ?? path.join(ROOT, 'data', 'turnier.db');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Anmeldung läuft immer über das zentrale Supabase-Projekt, auch bei selbst betriebenen Servern
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://iecdxpstijmcettrzgqz.supabase.co').replace(/\/+$/, '');
// Öffentlicher Schlüssel des zentralen Anmeldedienstes (Supabase: Project Settings → API Keys → Publishable key).
// Er darf öffentlich sein. Steht er hier, müssen Betreiber eigener Server ihn nicht selbst eintragen.
const PUBLIC_KEY = 'sb_publishable_72u4Yr3fdjtFQKaKVHGO6A_4cLSfsc2';
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || PUBLIC_KEY;
const PROVIDER_LIST = ['email', 'discord', 'google', 'azure'];
const FIXED_PROVIDERS = process.env.LOGIN_PROVIDERS
  ? process.env.LOGIN_PROVIDERS.split(',').map((p) => p.trim()).filter((p) => PROVIDER_LIST.includes(p)) : null;
// Ohne feste Liste: was in Supabase eingeschaltet ist (alle 5 Minuten neu gefragt)
let providerCache = { list: ['email'], until: 0 };
async function loginProviders() {
  if (FIXED_PROVIDERS) return FIXED_PROVIDERS;
  if (providerCache.until > Date.now()) return providerCache.list;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_KEY }, signal: AbortSignal.timeout(5000) });
    const ext = (await res.json())?.external ?? {};
    providerCache = { list: PROVIDER_LIST.filter((p) => ext[p] === true), until: Date.now() + 300000 };
  } catch { providerCache.until = Date.now() + 30000; }
  return providerCache.list;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const sha = (s) => createHash('sha256').update(s).digest('hex');

let sendMail = null;
try {
  sendMail = openMailer({ url: process.env.SMTP_URL, to: process.env.KONTAKT_MAIL, from: process.env.KONTAKT_VON });
} catch (err) { console.error(`\n  E-Mail-Versand ist aus: ${err.message}\n`); }

/* ---------- Datenbank ---------- */

const store = await openStore({
  url: process.env.DATABASE_URL, file: DB_FILE, caFile: process.env.DB_CA ?? path.join(ROOT, 'supabase-ca.crt'),
}).catch((err) => {
  console.error(`\n  Die Datenbank ist nicht erreichbar: ${err.message || err.code}\n  Bitte prüfe DATABASE_URL in der Datei .env (siehe README).\n`);
  process.exit(1);
});
const all = (sql, ...params) => store.query(sql, params);
const one = async (sql, ...params) => (await store.query(sql, params))[0];
const needsSetup = async () => !(await one("SELECT id FROM turnier.profiles WHERE role = 'betreiber' LIMIT 1"));
const settings = async () => Object.fromEntries((await all('SELECT key, value FROM turnier.settings')).map((r) => [r.key, r.value]));
const setSetting = (key, value) => all('INSERT INTO turnier.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
let catalogCache = null;
async function catalog() {
  if (catalogCache) return catalogCache;
  const raw = (await settings()).katalog;
  catalogCache = normalizeCatalog(raw ? JSON.parse(raw) : DEFAULT_CATALOG);
  return catalogCache;
}
// Symbol oder Bild der Spielart eines Turniers aus der Spieleliste
function iconFor(t, cat) {
  const wanted = String(RENAMED[t.game] ?? t.game ?? '').toLowerCase();
  const game = cat[t.category ?? 'irl']?.find((g) => g.name.toLowerCase() === wanted);
  return { icon: game?.icon || (t.category === 'gaming' ? '🎮' : '🏆'), image: game?.image && game.image !== 'none' ? game.image : '' };
}
async function teamRoles() {
  const raw = (await settings()).teamrollen;
  return raw ? T.normalizeRoles(JSON.parse(raw)) : T.normalizeRoles(T.DEFAULT_ROLES);
}

// Bereiche des Dashboards. Betreiber haben alle, Server-Manager die vom Betreiber freigegebenen.
const MODULES = {
  uebersicht: 'Übersicht mit Zahlen', spiele: 'Spieleliste bearbeiten', nutzer: 'Nutzer sehen und Server-Manager ernennen',
  website: 'Website-Texte', nachrichten: 'Nachrichten aus dem Kontaktformular', teamrollen: 'Team-Rollen und ihre Rechte', turniere: 'Alle Turniere verwalten', teams: 'Alle Teams verwalten',
};
async function managerModules() {
  const raw = (await settings()).managerModule;
  return raw ? JSON.parse(raw).filter((m) => MODULES[m]) : ['uebersicht'];
}
async function modulesFor(role) {
  if (role === 'betreiber') return Object.keys(MODULES);
  if (role === 'manager') return managerModules();
  return [];
}
const DEFAULT_NAME = 'Chaotic Tournaments';
const siteNameOf = (s) => (!s.siteName || s.siteName === 'Turnierplan' ? DEFAULT_NAME : s.siteName);

// Solange kein Betreiber existiert, schützt dieser Code die Einrichtung
const setupCode = process.env.SETUP_CODE || String(randomInt(100000, 1000000));

/* ---------- Turniere laden und speichern ---------- */

const publicCache = new Map(); // slug -> fertige Ansicht für Zuschauer
const listeners = new Map(); // slug -> offene Live-Verbindungen

async function loadRow(slug) {
  const row = await one('SELECT rev, data FROM turnier.tournaments WHERE slug = $1', slug);
  if (!row) throw new HttpError(404, 'Dieses Turnier gibt es nicht.');
  return { rev: row.rev, t: JSON.parse(row.data) };
}
const load = async (slug) => (await loadRow(slug)).t;

let generation = 0; // zählt Änderungen, damit kein veralteter Stand im Cache landet
function changed(slug) {
  generation++;
  publicCache.delete(slug);
  for (const res of listeners.get(slug) ?? []) res.write('data: neu\n\n');
}

async function publicView(slug) {
  if (publicCache.has(slug)) return publicCache.get(slug);
  const before = generation;
  const t = await load(slug);
  const v = { slug, ...E.view(t), owner: await ownerName(t) };
  if (before === generation) publicCache.set(slug, v);
  return v;
}
async function ownerName(t) {
  return t.owner ? (await one('SELECT name FROM turnier.profiles WHERE id = $1', t.owner))?.name ?? '' : '';
}

// Änderungen am selben Turnier laufen nacheinander. Die Versionsnummer verhindert,
// dass eine zweite Serverinstanz Ergebnisse unbemerkt überschreibt.
const queues = new Map();
function mutate(slug, fn) {
  const job = (queues.get(slug) ?? Promise.resolve()).catch(() => {}).then(async () => {
    for (let i = 0; i < 5; i++) {
      const { rev, t } = await loadRow(slug);
      fn(t);
      if (await one('UPDATE turnier.tournaments SET data = $1, rev = rev + 1 WHERE slug = $2 AND rev = $3 RETURNING rev', JSON.stringify(t), slug, rev)) {
        changed(slug);
        return;
      }
    }
    throw new HttpError(409, 'Jemand anderes hat gerade gespeichert. Bitte versuche es noch einmal.');
  });
  queues.set(slug, job);
  const done = () => { if (queues.get(slug) === job) queues.delete(slug); };
  job.then(done, done);
  return job;
}

const slugify = (name, fallback) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || fallback;

async function createTeam(team) {
  const base = slugify(team.name, 'team');
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    const row = await one('INSERT INTO turnier.teams (id, created, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', id, Date.now(), JSON.stringify(team));
    if (row) return row;
  }
}
async function loadTeam(id) {
  const row = await one('SELECT rev, data, created FROM turnier.teams WHERE id = $1', id);
  if (!row) throw new HttpError(404, 'Dieses Team gibt es nicht.');
  return { rev: row.rev, team: { ...JSON.parse(row.data), created: Number(row.created) } };
}
const teamQueues = new Map();
function mutateTeam(id, fn) {
  const job = (teamQueues.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    for (let i = 0; i < 5; i++) {
      const { rev, team } = await loadTeam(id);
      fn(team);
      delete team.created;
      if (await one('UPDATE turnier.teams SET data = $1, rev = rev + 1 WHERE id = $2 AND rev = $3 RETURNING rev', JSON.stringify(team), id, rev)) return;
    }
    throw new HttpError(409, 'Jemand anderes hat gerade gespeichert. Bitte versuche es noch einmal.');
  });
  teamQueues.set(id, job);
  const done = () => { if (teamQueues.get(id) === job) teamQueues.delete(id); };
  job.then(done, done);
  return job;
}

async function createTournament(t) {
  const base = t.name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'turnier';
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const row = await one('INSERT INTO turnier.tournaments (slug, created, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING slug', slug, Date.now(), JSON.stringify(t));
    if (row) return row;
  }
}

/* ---------- Anmeldung über Supabase ---------- */

const attempts = new Map();
function limit(key, max, minutes) {
  const now = Date.now();
  const e = attempts.get(key);
  if (!e || e.until < now) attempts.set(key, { n: 1, until: now + minutes * 60000 });
  else if (++e.n > max) throw new HttpError(429, `Zu viele Versuche. Bitte warte ${Math.ceil((e.until - now) / 60000)} Minuten.`);
}
function clientIp(req) {
  const fwd = TRUST_PROXY && req.headers['x-forwarded-for'];
  return fwd ? fwd.split(',').at(-1).trim() : req.socket.remoteAddress;
}

// Supabase bestätigt, wem ein Zugangsschlüssel gehört. Das Ergebnis gilt kurz,
// damit nicht jede Anfrage bis zu Supabase muss.
const tokens = new Map(); // sha(token) -> { profile, until }
function tokenExpiry(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp * 1000; } catch { return 0; }
}
async function currentUser(req) {
  const m = /^Bearer ([\w.-]{20,4096})$/.exec(req.headers.authorization ?? '');
  if (!m) return null;
  const key = sha(m[1]);
  const hit = tokens.get(key);
  if (hit && hit.until > Date.now()) return hit.profile;
  if (!SUPABASE_KEY) throw new HttpError(503, 'Auf diesem Server ist die Anmeldung noch nicht eingerichtet.');
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${m[1]}` }, signal: AbortSignal.timeout(8000) });
  } catch { throw new HttpError(503, 'Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'); }
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new HttpError(503, 'Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.');
  const u = await res.json();
  if (!u?.id) return null;
  const meta = u.user_metadata ?? {};
  const name = text(meta.custom_claims?.global_name || meta.full_name || meta.name || meta.user_name || meta.preferred_username || u.email?.split('@')[0], 60) || 'Unbekannt';
  // Verbundenes Discord-Konto: angezeigter Name und Benutzername
  const dc = u.identities?.find((i) => i.provider === 'discord')?.identity_data;
  const discord = dc ? text([dc.custom_claims?.global_name, dc.full_name || dc.name].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '), 80) || 'Discord' : '';
  const profile = await one(`INSERT INTO turnier.profiles (id, name, email, role, seen, discord) VALUES ($1, $2, $3, 'nutzer', $4, $5)
    ON CONFLICT (id) DO UPDATE SET email = excluded.email, seen = excluded.seen, discord = excluded.discord RETURNING id, name, email, role, avatar, discord`, u.id, name, text(u.email, 200), Date.now(), discord);
  profile.avatar ??= '';
  profile.discord ??= '';
  profile.modules = await modulesFor(profile.role);
  if (tokens.size > 5000) tokens.clear();
  tokens.set(key, { profile, until: Math.min(Date.now() + 60000, tokenExpiry(m[1]) || Date.now() + 60000) });
  return profile;
}
const forgetUser = (id) => { for (const [k, v] of tokens) if (v.profile.id === id) tokens.delete(k); };
setInterval(() => {
  const now = Date.now();
  for (const [k, e] of attempts) if (e.until < now) attempts.delete(k);
  for (const [k, e] of tokens) if (e.until < now) tokens.delete(k);
}, 600000).unref();

const isOperator = (u) => u?.role === 'betreiber';
const hasModule = (u, m) => Boolean(u?.modules?.includes(m));
const canManage = (t, u) => Boolean(u && (t.owner === u.id || hasModule(u, 'turniere')));
const canScore = (t, u) => canManage(t, u) || Boolean(u && t.helpers?.includes(u.id));
// Private Turniere sehen Leitung, Helfer und wer mit dem Turniercode beigetreten ist
const canSee = (t, u) => t.visible || canScore(t, u) || Boolean(u && t.guests?.includes(u.id));
const newTournamentCode = () => Array.from({ length: 8 }, () => T.CODE_CHARS[randomInt(T.CODE_CHARS.length)]).join('');

/* ---------- Schnittstelle ---------- */

const routes = [];
// role: null = öffentlich, 'login' = jedes Konto, 'betreiber' = Betreiber, 'mod:x' = Betreiber oder Server-Manager mit Bereich x
const route = (method, pattern, role, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, role, handler });
};

// Anliegen im Kontaktformular
const TOPICS = { frage: 'Allgemeine Frage', melden: 'Rechtswidrigen Inhalt melden', datenschutz: 'Datenschutz' };

route('GET', '/api/config', null, async () => {
  const s = await settings();
  return {
    siteName: siteNameOf(s), impressum: s.impressum ?? '', datenschutz: s.datenschutz ?? '', kontakt: s.kontakt === '1', topics: TOPICS,
    supabaseUrl: SUPABASE_URL, supabaseKey: SUPABASE_KEY, providers: SUPABASE_KEY ? await loginProviders() : [], setup: await needsSetup(),
    teamPerms: T.TEAM_PERMS, linkKinds: T.LINK_KINDS, modules: MODULES,
    webImages: Object.fromEntries(Object.entries(WEB_IMAGES).map(([k, v]) => [k, { name: v.name, fit: v.fit, bg: v.bg }])),
  };
});

route('GET', '/api/ich', 'login', ({ user }) => user);
// Eigene Bilder: nur wer ein Bild hochgeladen hat, darf es als Avatar oder Logo verwenden
async function ownImage(id, user) {
  if (id === '' || id === null) return '';
  if (!IMAGE_ID.test(String(id)) || !await one('SELECT id FROM turnier.images WHERE id = $1 AND owner = $2', id, user.id)) throw new HttpError(400, 'Dieses Bild gibt es nicht.');
  return id;
}
async function imageInUse(id) {
  const cat = await catalog();
  return [...cat.irl, ...cat.gaming].some((g) => g.image === id) || (await allTeams()).some(({ team }) => team.logo === id);
}
route('PUT', '/api/ich', 'login', async ({ user, body }) => {
  if (body.avatar !== undefined) {
    const next = await ownImage(body.avatar, user);
    const old = (await one('SELECT avatar FROM turnier.profiles WHERE id = $1', user.id))?.avatar;
    await all('UPDATE turnier.profiles SET avatar = $1 WHERE id = $2', next, user.id);
    // Das alte Avatarbild löschen, wenn es nirgends sonst benutzt wird (Team-Logo, Spieleliste)
    if (old && old !== next && !await imageInUse(old)) await all('DELETE FROM turnier.images WHERE id = $1 AND owner = $2', old, user.id);
  }
  if (body.name !== undefined) {
    const name = text(body.name, 60);
    if (name.length < 2) throw new HttpError(400, 'Der Name braucht mindestens 2 Zeichen.');
    await all('UPDATE turnier.profiles SET name = $1 WHERE id = $2', name, user.id);
  }
  forgetUser(user.id);
  publicCache.clear();
});

// Konto löschen: erst das Konto beim Anmeldedienst, dann alle Daten auf diesem Server
route('DELETE', '/api/ich', 'login', async ({ req, user, body }) => {
  if (body?.confirm !== 'LÖSCHEN') throw new HttpError(400, 'Bitte bestätige das Löschen.');
  if (user.role === 'betreiber' && Number((await one("SELECT count(*) AS n FROM turnier.profiles WHERE role = 'betreiber'")).n) < 2) {
    throw new HttpError(400, 'Du bist der einzige Betreiber dieses Servers. Ernenne zuerst jemand anderen zum Betreiber.');
  }
  const token = /^Bearer (.+)$/.exec(req.headers.authorization)[1];
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/delete_own_account`, {
      method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000),
    });
  } catch { throw new HttpError(503, 'Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'); }
  if (!res.ok) throw new HttpError(503, 'Das Konto konnte beim Anmeldedienst nicht gelöscht werden. Bitte versuche es später noch einmal.');
  forgetUser(user.id);
  await deleteUserData(user.id);
});
async function deleteUserData(uid) {
  const GONE = 'Gelöschtes Konto';
  // Turniere: eigene löschen, sonst Anmeldungen entfernen (vor dem Start) oder unkenntlich machen (Ergebnisse bleiben)
  for (const { slug, t } of await allTournaments()) {
    if (t.owner === uid) { await all('DELETE FROM turnier.tournaments WHERE slug = $1', slug); changed(slug); continue; }
    const involved = t.helpers?.includes(uid) || t.guests?.includes(uid) || t.participants.some((x) => x.by === uid || x.players?.some((y) => y.id === uid));
    if (!involved) continue;
    await mutate(slug, (t) => {
      t.helpers = (t.helpers ?? []).filter((id) => id !== uid);
      t.guests = (t.guests ?? []).filter((id) => id !== uid);
      for (const x of [...t.participants]) {
        const solo = !x.team && x.players?.length === 1 && x.players[0].id === uid;
        if (solo && !t.started) { E.removeParticipant(t, x.id); continue; }
        if (solo) {
          let n = 1;
          while (t.participants.some((y) => y !== x && y.name === (n === 1 ? GONE : `${GONE} ${n}`))) n++;
          x.name = n === 1 ? GONE : `${GONE} ${n}`;
        }
        if (x.by === uid || solo) { delete x.by; x.contact = ''; delete x.discord; }
        x.players = x.players?.map((y) => (y.id === uid ? { id: null, name: GONE } : y));
      }
    });
  }
  // Teams: Mitgliedschaft und Anfragen entfernen. Gegründete Teams gehen an das nächste Mitglied, ohne Mitglieder werden sie gelöscht.
  const keepImages = new Map(); // Bild-ID -> neuer Besitzer
  for (const { id, team } of await allTeams()) {
    const involved = team.owner === uid || team.members.some((m) => m.id === uid) || team.requests?.some((x) => x.id === uid);
    if (!involved) continue;
    if (team.owner === uid && !team.members.some((m) => m.id !== uid)) { await all('DELETE FROM turnier.teams WHERE id = $1', id); continue; }
    await mutateTeam(id, (team) => {
      team.members = team.members.filter((m) => m.id !== uid);
      team.requests = (team.requests ?? []).filter((x) => x.id !== uid);
      if (team.owner === uid) {
        const next = team.members.find((m) => m.role === 'captain') ?? team.members[0];
        next.role = 'captain';
        team.owner = next.id;
      }
      if (team.logo) keepImages.set(team.logo, team.owner);
    });
  }
  // Bilder: Avatare und Logos verschwinden. Bilder in der Spieleliste und Logos weiterbestehender Teams bleiben.
  const cat = await catalog();
  for (const g of [...cat.irl, ...cat.gaming]) if (g.image && IMAGE_ID.test(g.image)) keepImages.set(g.image, 'server');
  for (const { id } of await all('SELECT id FROM turnier.images WHERE owner = $1', uid)) {
    if (keepImages.has(id)) await all('UPDATE turnier.images SET owner = $1 WHERE id = $2', keepImages.get(id), id);
    else await all('DELETE FROM turnier.images WHERE id = $1', id);
  }
  await all('DELETE FROM turnier.profiles WHERE id = $1', uid);
  publicCache.clear();
}

route('POST', '/api/einrichten', 'login', async ({ req, user, body }) => {
  limit(`setup:${clientIp(req)}`, 10, 15);
  if (sha(String(body.code ?? '').trim()) !== sha(setupCode)) throw new HttpError(403, 'Der Einrichtungscode stimmt nicht.');
  if (!await needsSetup()) throw new HttpError(403, 'Dieser Server hat schon einen Betreiber.');
  await all("UPDATE turnier.profiles SET role = 'betreiber' WHERE id = $1", user.id);
  forgetUser(user.id);
});

route('GET', '/api/nutzer', 'mod:nutzer', () => all('SELECT id, name, email, role, seen, avatar, discord FROM turnier.profiles ORDER BY role, seen DESC LIMIT 500'));
route('PUT', '/api/nutzer/:id', 'mod:nutzer', async ({ p, user, body }) => {
  if (p.id === user.id) throw new HttpError(400, 'Deine eigene Rolle kannst du nicht ändern.');
  const role = ['betreiber', 'manager'].includes(body.role) ? body.role : 'nutzer';
  const target = await one('SELECT role FROM turnier.profiles WHERE id = $1', p.id);
  if (!target) throw new HttpError(404, 'Nutzer nicht gefunden.');
  // Server-Manager dürfen nur zwischen Nutzer und Server-Manager wechseln
  if (!isOperator(user) && (role === 'betreiber' || target.role === 'betreiber')) throw new HttpError(403, 'Betreiber ernennen oder ändern darf nur ein Betreiber.');
  await all('UPDATE turnier.profiles SET role = $1 WHERE id = $2', role, p.id);
  forgetUser(p.id);
});
route('GET', '/api/managerrechte', 'betreiber', () => managerModules());
route('PUT', '/api/managerrechte', 'betreiber', async ({ body }) => {
  const list = (Array.isArray(body.modules) ? body.modules : []).filter((m) => MODULES[m]);
  await setSetting('managerModule', JSON.stringify([...new Set(list)]));
  tokens.clear();
  return list;
});
route('GET', '/api/teamrollen', null, () => teamRoles());
route('PUT', '/api/teamrollen', 'mod:teamrollen', async ({ body }) => {
  const roles = T.normalizeRoles(body.roles);
  await setSetting('teamrollen', JSON.stringify(roles));
  return roles;
});

route('PUT', '/api/website', 'mod:website', async ({ body }) => {
  const name = text(body.siteName, 60);
  if (!name) throw new HttpError(400, 'Bitte gib einen Namen für die Website ein.');
  await setSetting('siteName', name);
  for (const k of ['impressum', 'datenschutz']) await setSetting(k, text(body[k], 30000));
  await setSetting('kontakt', body.kontakt ? '1' : '');
});

route('POST', '/api/kontakt', null, async ({ req, body }) => {
  if ((await settings()).kontakt !== '1') throw new HttpError(404, 'Auf diesem Server gibt es kein Kontaktformular.');
  if (body.website) return; // unsichtbares Feld, das nur Spam-Bots ausfüllen
  const topic = Object.hasOwn(TOPICS, body.topic) ? body.topic : 'frage';
  const msg = { topic, name: text(body.name, 100).replace(/\s+/g, ' '), email: text(body.email, 200), url: topic === 'melden' ? text(body.url, 500) : '', message: text(body.message, 5000) };
  // Meldungen rechtswidriger Inhalte gehen auch ohne E-Mail-Adresse
  if (!msg.email && topic !== 'melden') throw new HttpError(400, 'Bitte gib deine E-Mail-Adresse an, damit wir antworten können.');
  if (msg.email && !/^[^\s@<>,;:"()]+@[^\s@<>,;:"()]+\.[^\s@<>,;:"()]+$/.test(msg.email)) throw new HttpError(400, 'Diese E-Mail-Adresse ist ungültig.');
  if (topic === 'melden' && !msg.url) throw new HttpError(400, 'Bitte gib die Adresse des Inhalts an.');
  if (msg.message.length < 10) throw new HttpError(400, 'Bitte beschreibe dein Anliegen etwas genauer.');
  limit(`kontakt:${clientIp(req)}`, 5, 60);
  limit('kontakt', 200, 60); // Schutz vor Massennachrichten von vielen Adressen
  await all('INSERT INTO turnier.messages (id, created, data) VALUES ($1, $2, $3)', randomUUID(), Date.now(), JSON.stringify(msg));
  // Die Nachricht ist gespeichert. Ob der Versand klappt, soll niemanden warten lassen.
  sendMail?.({
    subject: `${TOPICS[topic]} (Kontaktformular)`, replyTo: msg.email,
    text: [`Anliegen: ${TOPICS[topic]}`, `Name: ${msg.name || '–'}`, `E-Mail: ${msg.email || '–'}`, ...(msg.url ? [`Inhalt: ${msg.url}`] : []), '', msg.message].join('\n'),
  }).catch((err) => console.error('Kontaktformular: E-Mail nicht verschickt:', err.message));
});
route('GET', '/api/nachrichten', 'mod:nachrichten', async () => (await all('SELECT id, created, data FROM turnier.messages ORDER BY created DESC, id LIMIT 500'))
  .map(({ id, created, data }) => ({ ...JSON.parse(data), id, created: Number(created) })));
route('DELETE', '/api/nachrichten/:id', 'mod:nachrichten', async ({ p }) => { await all('DELETE FROM turnier.messages WHERE id = $1', p.id); });

route('GET', '/api/katalog', null, () => catalog());
route('GET', '/api/katalog/standard', null, () => normalizeCatalog(DEFAULT_CATALOG));
route('PUT', '/api/katalog', 'mod:spiele', async ({ body }) => {
  const c = normalizeCatalog(body);
  await setSetting('katalog', JSON.stringify(c));
  catalogCache = null;
  publicCache.clear();
  return c;
});
route('DELETE', '/api/katalog', 'mod:spiele', async () => {
  await all("DELETE FROM turnier.settings WHERE key = 'katalog'");
  catalogCache = null;
  return catalog();
});

function summary(slug, t, user, cat) {
  const v = E.view(t);
  return {
    ...iconFor(t, cat),
    slug, name: v.name, sport: v.sport, category: v.category, place: v.place, start: v.start, mode: v.mode, entrant: v.entrant,
    visible: v.visible, started: v.started, finished: v.finished, regOpen: v.regOpen, taken: v.taken, maxParticipants: v.maxParticipants,
    played: v.played, total: v.total, winner: v.podium[0] ?? null,
    mine: Boolean(user && t.owner === user.id), helping: Boolean(user && t.helpers?.includes(user.id)),
    waiting: canManage(t, user) ? t.participants.filter((x) => x.status === 'wartend').length : 0,
  };
}
const allTournaments = async () => (await all('SELECT slug, data FROM turnier.tournaments ORDER BY created DESC, slug'))
  .map(({ slug, data }) => ({ slug, t: JSON.parse(data) }));
route('GET', '/api/turniere', null, async () => {
  const cat = await catalog();
  return (await allTournaments()).filter(({ t }) => t.visible).map(({ slug, t }) => summary(slug, t, null, cat));
});
// Eigene, betreute und mit dem eigenen Team gespielte Turniere
route('GET', '/api/meine', 'login', async ({ user }) => {
  const cat = await catalog();
  return (await allTournaments())
    .filter(({ t }) => canScore(t, user) || t.guests?.includes(user.id) || t.participants.some((x) => x.by === user.id || x.players?.some((y) => y.id === user.id)))
    .map(({ slug, t }) => summary(slug, t, user, cat));
});
// Zahlen für das Betreiber-Dashboard
route('GET', '/api/statistik', 'mod:uebersicht', async () => {
  const cat = await catalog();
  const list = (await allTournaments()).map(({ slug, t }) => ({ ...summary(slug, t, null, cat), game: t.game || t.sport || 'Ohne Angabe', created: t.created }));
  const teams = Number((await one('SELECT count(*) AS n FROM turnier.teams')).n);
  const users = await all('SELECT role, seen FROM turnier.profiles');
  const games = new Map();
  for (const t of list) games.set(t.game, (games.get(t.game) ?? 0) + 1);
  const weekAgo = Date.now() - 7 * 86400000;
  return {
    tournaments: list.length,
    running: list.filter((t) => t.started && !t.finished).length,
    finished: list.filter((t) => t.finished).length,
    planned: list.filter((t) => !t.started).length,
    hidden: list.filter((t) => !t.visible).length,
    participants: list.reduce((n, t) => n + t.taken, 0),
    matches: list.reduce((n, t) => n + t.played, 0),
    irl: list.filter((t) => (t.category ?? 'irl') === 'irl').length,
    gaming: list.filter((t) => t.category === 'gaming').length,
    users: users.length,
    operators: users.filter((u) => u.role === 'betreiber').length,
    managers: users.filter((u) => u.role === 'manager').length,
    teams,
    activeUsers: users.filter((u) => Number(u.seen) > weekAgo).length,
    topGames: [...games].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count })),
    recent: list.slice(0, 6).map(({ slug, name, sport, started, finished, regOpen, visible, category, icon, image }) => ({ slug, name, sport, started, finished, regOpen, visible, category, icon, image })),
  };
});
route('POST', '/api/turniere', 'login', async ({ user, body }) => {
  limit(`neu:${user.id}`, 30, 60);
  // Ohne eigene Punkte-Liste: die Standard-Punkte des Spiels aus der Spieleliste
  if (!Array.isArray(body.pointRules)) {
    const cat = await catalog();
    const wanted = String(body.game ?? '').toLowerCase();
    body.pointRules = cat[body.category === 'gaming' ? 'gaming' : 'irl']?.find((g) => g.name.toLowerCase() === wanted)?.points ?? [];
  }
  const t = E.newTournament(body);
  t.links = T.cleanLinks(body.links);
  t.owner = user.id;
  t.helpers = [];
  t.guests = [];
  t.code = newTournamentCode();
  return createTournament(t);
});

route('GET', '/api/turniere/:slug', null, async ({ p, user }) => {
  const t = await load(p.slug);
  const icon = iconFor(t, await catalog());
  // Eigene Anmeldung (als Spieler oder über ein Team), damit man sie wieder zurückziehen kann
  const mine = user ? t.participants.filter((x) => x.by === user.id || x.players?.some((y) => y.id === user.id)).map((x) => ({ id: x.id, name: x.name, status: x.status, own: x.by === user.id })) : [];
  if (canManage(t, user)) {
    const helpers = t.helpers?.length
      ? await all(`SELECT id, name, email FROM turnier.profiles WHERE id IN (${t.helpers.map((_, i) => `$${i + 1}`).join(', ')})`, ...t.helpers) : [];
    return { slug: p.slug, ...E.view(t, true), ...icon, owner: await ownerName(t), helpers, mine, canManage: true, canScore: true, code: t.code ?? '', guests: t.guests?.length ?? 0 };
  }
  const score = canScore(t, user);
  if (!canSee(t, user)) throw new HttpError(404, 'Dieses Turnier gibt es nicht.');
  return { ...await publicView(p.slug), ...icon, mine, canManage: false, canScore: score };
});

// Anmeldung mit Konto: als Team (Spieler aus dem Team wählen) oder als einzelner Spieler.
// E-Mail-Adresse und Discord-Name bekommt die Turnierleitung nur, wenn man sie ausdrücklich freigibt.
const regStatus = (t) => (t.autoConfirm ? 'bestaetigt' : 'wartend');
const sharedContact = (user, body) => ({
  contact: body?.shareEmail === true ? user.email : '',
  discord: body?.shareDiscord === true ? user.discord : '',
});
route('POST', '/api/turniere/:slug/teamanmeldung', 'login', async ({ p, user, body }) => {
  const teamId = text(body.team, 80);
  const { team } = await loadTeam(teamId);
  const roles = await teamRoles();
  if (!T.permsOf(team, roles, user.id, { admin: hasModule(user, 'teams') }).includes('anmelden')) throw new HttpError(403, 'Dir fehlt im Team das Recht, es zu Turnieren anzumelden.');
  const ids = [...new Set((Array.isArray(body.players) ? body.players : []).map(String))];
  if (ids.some((id) => !team.members.some((m) => m.id === id))) throw new HttpError(400, 'Nur Mitglieder des Teams können mitspielen.');
  const names = new Map(ids.length ? (await all(`SELECT id, name FROM turnier.profiles WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`, ...ids)).map((x) => [x.id, x.name]) : []);
  await mutate(p.slug, (t) => {
    if (!canSee(t, user)) throw new HttpError(404, 'Dieses Turnier gibt es nicht.');
    if (!t.regOpen || t.started) throw new HttpError(400, 'Die Anmeldung ist geschlossen.');
    if (t.entrant === 'spieler') throw new HttpError(400, 'In diesem Turnier treten einzelne Spieler an.');
    if (ids.length < 1 || ids.length > t.teamSize) throw new HttpError(400, `Wähle 1 bis ${t.teamSize} Spieler aus.`);
    if (t.participants.some((x) => x.team === teamId)) throw new HttpError(400, 'Dieses Team ist schon angemeldet.');
    const busy = new Set(t.participants.flatMap((x) => (x.players ?? []).map((y) => y.id)));
    const clash = ids.find((id) => busy.has(id));
    if (clash) throw new HttpError(400, `${names.get(clash)} spielt in diesem Turnier schon mit.`);
    E.addParticipant(t, { name: team.name, ...sharedContact(user, body), status: regStatus(t), team: teamId, players: ids.map((id) => ({ id, name: names.get(id) ?? '?' })), by: user.id });
  });
});
route('POST', '/api/turniere/:slug/selbstanmeldung', 'login', async ({ p, user, body }) => {
  await mutate(p.slug, (t) => {
    if (!canSee(t, user)) throw new HttpError(404, 'Dieses Turnier gibt es nicht.');
    if (!t.regOpen || t.started) throw new HttpError(400, 'Die Anmeldung ist geschlossen.');
    if (t.entrant === 'teams') throw new HttpError(400, 'In diesem Turnier treten Teams an. Melde dein Team an.');
    if (t.participants.some((x) => x.players?.some((y) => y.id === user.id))) throw new HttpError(400, 'Du bist schon angemeldet.');
    E.addParticipant(t, { name: user.name, ...sharedContact(user, body), status: regStatus(t), players: [{ id: user.id, name: user.name }], by: user.id });
  });
});
// Turniercode: Wer ihn eingibt (nur mit Konto), darf das private Turnier sehen und sich anmelden
route('POST', '/api/turniercode', 'login', async ({ user, body }) => {
  limit(`tcode:${user.id}`, 20, 10);
  const code = String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hit = T.CODE_FORMAT.test(code) && (await allTournaments()).find(({ t }) => t.code === code);
  if (!hit) throw new HttpError(404, 'Diesen Turniercode gibt es nicht. Prüf ihn bitte noch einmal.');
  await mutate(hit.slug, (t) => {
    if (t.code !== code) throw new HttpError(404, 'Diesen Turniercode gibt es nicht. Prüf ihn bitte noch einmal.');
    t.guests ??= [];
    if (!t.guests.includes(user.id) && !canScore(t, user)) t.guests.push(user.id);
  });
  return { slug: hit.slug, name: hit.t.name };
});
route('DELETE', '/api/turniere/:slug/anmeldung/:id', 'login', async ({ p, user }) => {
  await mutate(p.slug, (t) => {
    const x = t.participants.find((y) => y.id === p.id && y.by === user.id) ?? (() => { throw new HttpError(404, 'Diese Anmeldung gibt es nicht.'); })();
    if (t.started) throw new HttpError(400, 'Das Turnier läuft schon. Bitte wende dich an die Turnierleitung.');
    E.removeParticipant(t, x.id);
  });
});
route('DELETE', '/api/turniere/:slug', 'login', async ({ p, user }) => {
  if (!canManage(await load(p.slug), user)) throw new HttpError(403, 'Nur wer das Turnier angelegt hat, darf es löschen.');
  await all('DELETE FROM turnier.tournaments WHERE slug = $1', p.slug);
  changed(p.slug);
});

route('POST', '/api/turniere/:slug/anmelden', null, async ({ req, p, body }) => {
  limit(`anmelden:${clientIp(req)}`, 20, 60);
  if (body.website) return; // unsichtbares Feld, das nur Spam-Bots ausfüllen
  await mutate(p.slug, (t) => {
    if (!t.visible) throw new HttpError(404, 'Dieses Turnier gibt es nicht.');
    if (!t.regOpen || t.started) throw new HttpError(400, 'Die Anmeldung ist geschlossen.');
    if (!text(body.contact, 200)) throw new HttpError(400, 'Bitte gib an, wie wir dich erreichen.');
    E.addParticipant(t, { name: body.name, contact: body.contact, status: regStatus(t) });
  });
});

// Änderungen an einem Turnier: 'manage' = Besitzer oder Betreiber, 'score' = auch Helfer
const edit = (method, pattern, need, fn) => route(method, `/api/turniere/:slug${pattern}`, 'login', async (c) => {
  const extra = fn.prepare ? await fn.prepare(c) : undefined;
  await mutate(c.p.slug, (t) => {
    if (!(need === 'score' ? canScore : canManage)(t, c.user)) {
      throw new HttpError(403, need === 'score' ? 'Du bist für dieses Turnier nicht als Helfer eingetragen.' : 'Das darf nur, wer das Turnier angelegt hat.');
    }
    fn(t, c, extra);
  });
});
edit('PUT', '', 'manage', (t, { body }) => {
  E.applySettings(t, body);
  if (body.links !== undefined) t.links = T.cleanLinks(body.links);
});
edit('POST', '/start', 'manage', (t) => E.startTournament(t));
// Neuer Turniercode; der alte gilt danach nicht mehr (wer schon beigetreten ist, bleibt drin)
const setCode = (t, c, code) => { t.code = code; };
setCode.prepare = () => newTournamentCode();
edit('POST', '/code', 'manage', setCode);
const codeEdit = routes.at(-1);
codeEdit.handler = ((inner) => async (c) => { await inner(c); return { code: (await load(c.p.slug)).code }; })(codeEdit.handler);
edit('POST', '/zuruecksetzen', 'manage', (t) => E.resetTournament(t));
edit('POST', '/runde', 'manage', (t) => E.nextSwissRound(t));
edit('DELETE', '/runde', 'manage', (t) => E.undoSwissRound(t));
edit('POST', '/verschieben', 'manage', (t, { body }) => E.shiftSchedule(t, body.minutes));
edit('POST', '/los', 'manage', (t, { body }) => E.swapLot(t, body.id));
edit('POST', '/mischen', 'manage', (t) => E.shuffleParticipants(t));
edit('POST', '/teilnehmer', 'manage', (t, { body }) => {
  const names = (Array.isArray(body.names) ? body.names : []).map(String).filter((n) => n.trim());
  if (!names.length) throw new HttpError(400, 'Bitte gib mindestens einen Namen ein.');
  for (const name of names) E.addParticipant(t, { name });
});
edit('PUT', '/teilnehmer/:id', 'manage', (t, { p, body }) => {
  if (body.move) E.moveParticipant(t, p.id, Number(body.move));
  else E.updateParticipant(t, p.id, body);
});
edit('DELETE', '/teilnehmer/:id', 'manage', (t, { p }) => E.removeParticipant(t, p.id));
edit('PUT', '/spiele/:id/ergebnis', 'score', (t, { p, body }) => E.setResult(t, p.id, body));
edit('DELETE', '/spiele/:id/ergebnis', 'score', (t, { p }) => E.clearResult(t, p.id));
edit('PUT', '/spiele/:id/live', 'score', (t, { p, body }) => E.setLive(t, p.id, body.live));
// Punkte für Aktionen: Turnierleitung und Helfer vergeben sie, die Bestenliste aktualisiert sich live
edit('POST', '/punkte', 'score', (t, { body, user }) => { E.addPoints(t, body, user.name); });
edit('DELETE', '/punkte/:id', 'score', (t, { p }) => E.removePoints(t, p.id));
edit('POST', '/beenden', 'manage', (t, { body }) => E.closePoints(t, body.closed !== false));
edit('POST', '/lobbys/:id/abschliessen', 'score', (t, { p }) => E.closeLobby(t, p.id));
edit('POST', '/lobbys/rueckgaengig', 'manage', (t) => { E.undoLobby(t); });
edit('PUT', '/spiele/:id/termin', 'manage', (t, { p, body }) => E.setSlot(t, p.id, body));

// Helfer müssen sich einmal auf diesem Server angemeldet haben, damit man sie findet
const addHelper = (t, c, helper) => {
  t.helpers ??= [];
  if (helper.id === t.owner) throw new HttpError(400, 'Das ist das Konto, das das Turnier angelegt hat.');
  if (t.helpers.includes(helper.id)) throw new HttpError(400, `${helper.name} ist schon Helfer.`);
  if (t.helpers.length >= 50) throw new HttpError(400, 'Mehr als 50 Helfer sind nicht möglich.');
  t.helpers.push(helper.id);
};
async function findProfile(input) {
  const who = text(input, 200);
  if (!who) throw new HttpError(400, 'Bitte gib eine E-Mail-Adresse oder einen Namen ein.');
  const found = await all('SELECT id, name FROM turnier.profiles WHERE lower(email) = lower($1) OR lower(name) = lower($1) LIMIT 2', who);
  if (!found.length) throw new HttpError(404, 'Niemand mit dieser E-Mail-Adresse oder diesem Namen hat sich hier schon einmal angemeldet.');
  if (found.length > 1) throw new HttpError(400, 'Diesen Namen gibt es mehrmals. Bitte gib die E-Mail-Adresse ein.');
  return found[0];
}
addHelper.prepare = ({ body }) => findProfile(body.who);
edit('POST', '/helfer', 'manage', addHelper);
edit('DELETE', '/helfer/:id', 'manage', (t, { p }) => { t.helpers = (t.helpers ?? []).filter((id) => id !== p.id); });

/* ---------- Teams ---------- */

async function teamView(id, team, user) {
  const roles = await teamRoles();
  const myPerms = user ? T.permsOf(team, roles, user.id, { admin: hasModule(user, 'teams') }) : [];
  const requests = myPerms.includes('einladen') ? team.requests ?? [] : [];
  const ids = [...team.members.map((m) => m.id), ...requests.map((x) => x.id)];
  const profiles = new Map(ids.length ? (await all(`SELECT id, name, avatar, discord FROM turnier.profiles WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`, ...ids)).map((x) => [x.id, x]) : []);
  // Discord-Namen sehen nur Teammitglieder (zum Finden im Discord), nicht die Öffentlichkeit
  const insider = Boolean(user && (team.members.some((m) => m.id === user.id) || hasModule(user, 'teams')));
  return {
    id, name: team.name, tag: team.tag, description: team.description, links: team.links ?? {}, logo: team.logo ?? '', owner: team.owner, created: team.created,
    members: team.members.map((m) => ({ id: m.id, name: profiles.get(m.id)?.name ?? 'Unbekannt', avatar: profiles.get(m.id)?.avatar ?? '', role: m.role, discord: insider ? profiles.get(m.id)?.discord || undefined : undefined })),
    roles: roles.map((r) => ({ id: r.id, name: r.name, perms: T.rolePerms(team, roles, r.id), custom: Boolean(team.perms?.[r.id]) })),
    myPerms,
    member: Boolean(user && team.members.some((m) => m.id === user.id)),
    requestsOpen: team.requestsOpen !== false,
    myRequest: Boolean(user && team.requests?.some((x) => x.id === user.id)),
    requests: requests.map((x) => ({ id: x.id, name: profiles.get(x.id)?.name ?? 'Unbekannt', avatar: profiles.get(x.id)?.avatar ?? '', message: x.message, at: x.at })),
    codes: myPerms.includes('codes') ? (team.codes ?? []).filter((c) => !c.expires || c.expires > Date.now()) : undefined,
  };
}
const teamSummary = (id, team, user) => ({
  id, name: team.name, tag: team.tag, logo: team.logo ?? '', members: team.members.length,
  description: (team.description ?? '').slice(0, 160), requestsOpen: team.requestsOpen !== false,
  role: user ? team.members.find((m) => m.id === user.id)?.role ?? null : null,
});
const allTeams = async () => (await all('SELECT id, data FROM turnier.teams ORDER BY created DESC')).map((x) => ({ id: x.id, team: JSON.parse(x.data) }));

route('GET', '/api/teams', null, async () => (await allTeams()).map(({ id, team }) => teamSummary(id, team, null)));
route('GET', '/api/meineteams', 'login', async ({ user }) => {
  const roles = await teamRoles();
  return (await allTeams()).filter(({ team }) => team.members.some((m) => m.id === user.id))
    .map(({ id, team }) => ({ ...teamSummary(id, team, user), myPerms: T.permsOf(team, roles, user.id), memberList: team.members.map((m) => m.id) }));
});
route('GET', '/api/teams/:id', null, async ({ p, user }) => teamView(p.id, (await loadTeam(p.id)).team, user));
route('POST', '/api/teams', 'login', async ({ user, body }) => {
  limit(`team:${user.id}`, 20, 60);
  const team = T.newTeam({ ...body, logo: undefined }, user.id);
  return createTeam(team);
});

// Änderungen an einem Team mit dem nötigen Recht (null = jedes Mitglied, Prüfung im Einzelfall)
const teamEdit = (method, pattern, perm, fn) => route(method, `/api/teams/:id${pattern}`, 'login', async (c) => {
  const extra = fn.prepare ? await fn.prepare(c) : undefined;
  const roles = await teamRoles();
  await mutateTeam(c.p.id, (team) => {
    const admin = hasModule(c.user, 'teams');
    const perms = T.permsOf(team, roles, c.user.id, { admin });
    if (perm && !perms.includes(perm)) throw new HttpError(403, `Dafür fehlt dir im Team das Recht „${T.TEAM_PERMS[perm]}“.`);
    fn(team, c, { id: c.user.id, perms, admin }, roles, extra);
  });
});
const saveTeam = (team, { body }, actor, roles, logo) => T.editTeam(team, { ...body, logo });
saveTeam.prepare = async ({ body, user }) => (body.logo === undefined ? undefined : ownImage(body.logo, user));
teamEdit('PUT', '', 'bearbeiten', saveTeam);
const addTeamMember = (team, { body }, actor, roles, found) => T.addMember(team, roles, actor, found, text(body.role, 30) || 'member');
addTeamMember.prepare = ({ body }) => findProfile(body.who);
teamEdit('POST', '/mitglieder', 'einladen', addTeamMember);
teamEdit('PUT', '/mitglieder/:uid', 'rollen', (team, { p, body }, actor, roles) => T.setMemberRole(team, roles, actor, p.uid, text(body.role, 30)));
teamEdit('DELETE', '/mitglieder/:uid', null, (team, { p }, actor, roles) => {
  if (p.uid !== actor.id && !actor.perms.includes('entfernen')) throw new HttpError(403, 'Dafür fehlt dir im Team das Recht „Mitglieder entfernen“.');
  T.removeMember(team, roles, actor, p.uid);
});
// Beitrittsanfragen
route('POST', '/api/teams/:id/anfrage', 'login', async ({ p, user, body }) => {
  limit(`anfrage:${user.id}`, 20, 60);
  await mutateTeam(p.id, (team) => T.requestJoin(team, user.id, body.message));
});
route('DELETE', '/api/teams/:id/anfrage', 'login', async ({ p, user }) => {
  await mutateTeam(p.id, (team) => T.withdrawRequest(team, user.id));
});
teamEdit('POST', '/anfragen/:uid', 'einladen', (team, { p, body }, actor, roles) => T.answerRequest(team, roles, actor, p.uid, body.accept === true, text(body.role, 30) || 'member'));

// Beitrittscodes: wer einen Code hat, tritt direkt bei
const newCode = (team, { body }, actor, roles, code) => T.createCode(team, roles, actor, code, { role: text(body.role, 30) || 'member', uses: body.uses, days: body.days });
newCode.prepare = () => Array.from({ length: 8 }, () => T.CODE_CHARS[randomInt(T.CODE_CHARS.length)]).join('');
teamEdit('POST', '/codes', 'codes', newCode);
teamEdit('DELETE', '/codes/:code', 'codes', (team, { p }) => T.deleteCode(team, T.normCode(p.code)));
route('POST', '/api/beitreten', 'login', async ({ user, body }) => {
  limit(`code:${user.id}`, 20, 10);
  const code = T.normCode(body.code);
  if (!T.CODE_FORMAT.test(code)) throw new HttpError(400, 'Ein Beitrittscode hat 8 Zeichen, z. B. ABCD-EF23.');
  const found = (await allTeams()).find(({ team }) => team.codes?.some((c) => c.code === code));
  if (!found) throw new HttpError(400, 'Dieser Code ist ungültig oder abgelaufen.');
  await mutateTeam(found.id, (team) => T.redeemCode(team, user.id, code));
  return { id: found.id, name: found.team.name };
});

teamEdit('PUT', '/rechte', 'rechte', (team, { body }, actor, roles) => T.setTeamPerms(team, roles, actor, body.perms));
route('DELETE', '/api/teams/:id', 'login', async ({ p, user }) => {
  const { team } = await loadTeam(p.id);
  if (!T.permsOf(team, await teamRoles(), user.id, { admin: hasModule(user, 'teams') }).includes('loeschen')) throw new HttpError(403, 'Dafür fehlt dir im Team das Recht „Team löschen“.');
  await all('DELETE FROM turnier.teams WHERE id = $1', p.id);
});

/* ---------- Bilder ---------- */

// Der Browser rechnet Bilder vorher klein (256 Pixel), hier wird nur noch geprüft
const MAGIC = { 'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47', 'image/jpeg': (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff',
  'image/webp': (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' };
route('POST', '/api/bilder', 'login', async ({ user, body }) => {
  limit(`bild:${user.id}`, 60, 60);
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data ?? ''));
  if (!m) throw new HttpError(400, 'Bitte wähle ein Bild (PNG, JPG oder WebP).');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 250000) throw new HttpError(413, 'Das Bild ist zu groß.');
  if (!MAGIC[m[1]](buf)) throw new HttpError(400, 'Das ist kein gültiges Bild.');
  const id = randomUUID().replace(/-/g, '');
  await all('INSERT INTO turnier.images (id, owner, mime, data, created) VALUES ($1, $2, $3, $4, $5)', id, user.id, m[1], buf.toString('base64'), Date.now());
  return { id };
});
// Steam-Titelbilder: nur für Spiele aus der Spieleliste, einmal geladen und dann aus der eigenen Datenbank
const steamLoading = new Map();
const steamFailed = new Map();
async function loadSteamImage(appid) {
  const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appid}&filters=basic`, { signal: AbortSignal.timeout(10000) });
  const info = (await res.json())?.[appid];
  const url = new URL(info?.data?.header_image ?? 'about:blank');
  if (url.protocol !== 'https:' || !/(^|\.)steamstatic\.com$/.test(url.hostname)) throw new Error('kein Steam-Bild');
  const img = await fetch(url, { signal: AbortSignal.timeout(10000) });
  const buf = Buffer.from(await img.arrayBuffer());
  if (!img.ok || buf.length > 2_000_000 || buf.subarray(0, 3).toString('hex') !== 'ffd8ff') throw new Error('ungültiges Bild');
  await all('INSERT INTO turnier.images (id, owner, mime, data, created) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING', `steam${appid}`, 'steam', 'image/jpeg', buf.toString('base64'), Date.now());
}
async function serveSteamImage(req, res, appid) {
  const cat = await catalog();
  if (![...cat.irl, ...cat.gaming].some((g) => g.image === `steam:${appid}`)) throw new HttpError(404, 'Bild nicht gefunden.');
  const id = `steam${appid}`;
  let row = await one('SELECT mime, data FROM turnier.images WHERE id = $1', id);
  if (!row) {
    if (steamFailed.get(appid) > Date.now()) throw new HttpError(404, 'Bild gerade nicht verfügbar.');
    if (!steamLoading.has(appid)) steamLoading.set(appid, loadSteamImage(appid).finally(() => steamLoading.delete(appid)));
    try { await steamLoading.get(appid); } catch { steamFailed.set(appid, Date.now() + 300000); throw new HttpError(404, 'Bild gerade nicht verfügbar.'); }
    row = await one('SELECT mime, data FROM turnier.images WHERE id = $1', id);
  }
  const buf = Buffer.from(row.data, 'base64');
  res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

// Bilder von den offiziellen Seiten (feste Adressen in lib/catalog.js), einmal geladen, dann aus der eigenen Datenbank
const webLoading = new Map();
const webFailed = new Map();
async function loadWebImage(key) {
  const res = await fetch(WEB_IMAGES[key].url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ChaoticTournaments' } });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.length > 3_000_000) throw new Error('nicht geladen');
  const head = buf.subarray(0, 300).toString('utf8').trimStart();
  let mime = null;
  if (buf.subarray(0, 4).toString('hex') === '89504e47') mime = 'image/png';
  else if (buf.subarray(0, 3).toString('hex') === 'ffd8ff') mime = 'image/jpeg';
  else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') mime = 'image/webp';
  else if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) {
    // SVG nur ohne Skripte, Ereignisse oder fremde Verweise
    const svg = buf.toString('utf8');
    if (/<script|<foreignObject|\son\w+\s*=|javascript:|xlink:href\s*=\s*["'](?!#)|\shref\s*=\s*["'](?!#)/i.test(svg)) throw new Error('unsicheres SVG');
    mime = 'image/svg+xml';
  }
  if (!mime) throw new Error('kein Bild');
  await all('INSERT INTO turnier.images (id, owner, mime, data, created) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING', `web-${key}`, 'web', mime, buf.toString('base64'), Date.now());
}
async function serveWebImage(req, res, key) {
  const cat = await catalog();
  if (!WEB_IMAGES[key] || ![...cat.irl, ...cat.gaming].some((g) => g.image === `web:${key}`)) throw new HttpError(404, 'Bild nicht gefunden.');
  let row = await one('SELECT mime, data FROM turnier.images WHERE id = $1', `web-${key}`);
  if (!row) {
    if (webFailed.get(key) > Date.now()) throw new HttpError(404, 'Bild gerade nicht verfügbar.');
    if (!webLoading.has(key)) webLoading.set(key, loadWebImage(key).finally(() => webLoading.delete(key)));
    try { await webLoading.get(key); } catch { webFailed.set(key, Date.now() + 300000); throw new HttpError(404, 'Bild gerade nicht verfügbar.'); }
    row = await one('SELECT mime, data FROM turnier.images WHERE id = $1', `web-${key}`);
  }
  const buf = Buffer.from(row.data, 'base64');
  // SVG-Dateien dürfen beim direkten Öffnen nichts ausführen
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

async function serveImage(req, res, id) {
  const row = IMAGE_ID.test(id) && await one('SELECT mime, data FROM turnier.images WHERE id = $1', id);
  if (!row) throw new HttpError(404, 'Bild nicht gefunden.');
  const buf = Buffer.from(row.data, 'base64');
  res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

/* ---------- HTTP ---------- */

async function live(req, res, slug) {
  await load(slug);
  if (res.destroyed) return;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  if (!listeners.has(slug)) listeners.set(slug, new Set());
  const set = listeners.get(slug);
  set.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
    if (!set.size && listeners.get(slug) === set) listeners.delete(slug);
  });
}

async function readBody(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Es wird JSON erwartet.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 400000) throw new HttpError(413, 'Die Anfrage ist zu groß.');
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* unten */ }
  throw new HttpError(400, 'Die Anfrage ist ungültig.');
}

async function api(req, res, pathname) {
  // Schreibzugriffe nur von der eigenen Website oder der App aus
  const from = req.headers['sec-fetch-site'];
  if (req.method !== 'GET' && from && from !== 'same-origin' && from !== 'none') throw new HttpError(403, 'Zugriff verweigert.');
  const liveSlug = req.method === 'GET' && /^\/api\/turniere\/([^/]+)\/live$/.exec(pathname);
  if (liveSlug) return await live(req, res, liveSlug[1]);
  for (const r of routes) {
    const m = r.method === req.method && r.re.exec(pathname);
    if (!m) continue;
    // Öffentliche Seiten bleiben erreichbar, auch wenn Supabase gerade hakt
    const user = await currentUser(req).catch((err) => { if (r.role) throw err; return null; });
    if (r.role && !user) throw new HttpError(401, 'Bitte melde dich an.');
    if (r.role === 'betreiber' && !isOperator(user)) throw new HttpError(403, 'Das darf nur der Betreiber dieses Servers.');
    if (r.role?.startsWith('mod:') && !hasModule(user, r.role.slice(4))) throw new HttpError(403, 'Dafür fehlt dir die Berechtigung.');
    const p = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    const body = req.method === 'GET' ? {} : await readBody(req);
    const out = await r.handler({ req, res, p, body, user });
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, out ?? { ok: true });
  }
  throw new HttpError(404, 'Nicht gefunden.');
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PUBLIC = path.join(ROOT, 'public');
function serveFile(req, res, pathname) {
  let file = path.join(PUBLIC, pathname);
  if (!file.startsWith(PUBLIC + path.sep) || !TYPES[path.extname(file)]) file = path.join(PUBLIC, 'index.html');
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) throw new HttpError(404, 'Nicht gefunden.');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Content-Length': stat.size, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

const CSP = `default-src 'self'; img-src 'self' data:; connect-src 'self' ${SUPABASE_URL}; frame-ancestors 'self'; base-uri 'none'; form-action 'self'`;
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP);
  try {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { throw new HttpError(400, 'Ungültige Adresse.'); }
    if (pathname.includes('\0')) throw new HttpError(400, 'Ungültige Adresse.');
    const img = /^\/bild\/([^/]+)$/.exec(pathname);
    const steam = /^\/spielbild\/steam\/(\d{1,10})$/.exec(pathname);
    const web = /^\/spielbild\/web\/([a-z0-9]{1,20})$/.exec(pathname);
    if (pathname.startsWith('/api/')) await api(req, res, pathname);
    else if (img && (req.method === 'GET' || req.method === 'HEAD')) await serveImage(req, res, img[1]);
    else if (steam && (req.method === 'GET' || req.method === 'HEAD')) await serveSteamImage(req, res, steam[1]);
    else if (web && (req.method === 'GET' || req.method === 'HEAD')) await serveWebImage(req, res, web[1]);
    else if (req.method === 'GET' || req.method === 'HEAD') serveFile(req, res, pathname);
    else throw new HttpError(405, 'Nicht erlaubt.');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof E.UserError ? 400 : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) res.end();
    else send(res, status, { error: status === 500 ? 'Da ist etwas schiefgelaufen. Bitte versuche es noch einmal.' : err.message });
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} ist schon belegt. Läuft die Software bereits?` : err);
  process.exit(1);
});
const setupNeeded = await needsSetup();
server.listen(PORT, HOST, () => {
  const port = server.address().port;
  console.log(`\n  Chaotic Tournaments läuft.\n\n  Zuschauerseite:         http://localhost:${port}\n  Verwaltung:             http://localhost:${port}/verwaltung\n  Datenspeicher:          ${store.kind}\n`);
  if (!SUPABASE_KEY) console.log('  Hinweis: SUPABASE_PUBLISHABLE_KEY fehlt in .env. Bis dahin kann sich niemand anmelden.\n');
  if (setupNeeded) console.log(`  Einrichtungscode:       ${setupCode}\n  (Mit deinem Konto anmelden, dann unter Verwaltung eingeben.)\n`);
});
