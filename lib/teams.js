// Teams, Team-Rollen und ihre Rechte. Reine Logik ohne Datenbank.
import { UserError } from './engine.js';

const fail = (msg) => { throw new UserError(msg); };
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/* ---------- Links (Discord, Website …) für Teams und Turniere ---------- */

export const LINK_KINDS = { discord: 'Discord', website: 'Website', stream: 'Stream', sonstiges: 'Sonstiges' };
export function cleanLinks(input) {
  const out = {};
  for (const k of Object.keys(LINK_KINDS)) {
    let v = text(input?.[k], 300);
    if (!v) continue;
    if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
    let url;
    try { url = new URL(v); } catch { fail(`Der Link bei „${LINK_KINDS[k]}“ ist keine gültige Adresse.`); }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) fail(`Der Link bei „${LINK_KINDS[k]}“ ist keine gültige Adresse.`);
    out[k] = url.href;
  }
  return out;
}

/* ---------- Rollen und Rechte ---------- */

export const TEAM_PERMS = {
  bearbeiten: 'Name, Beschreibung, Links und Logo ändern',
  einladen: 'Mitglieder hinzufügen und Beitrittsanfragen beantworten',
  codes: 'Beitrittscodes erstellen',
  entfernen: 'Mitglieder entfernen',
  rollen: 'Rollen an Mitglieder vergeben',
  rechte: 'Rechte der Rollen in diesem Team anpassen',
  anmelden: 'Team zu Turnieren anmelden',
  loeschen: 'Team löschen',
};
const ALL = Object.keys(TEAM_PERMS);

export const DEFAULT_ROLES = [
  { id: 'captain', name: 'Captain', perms: ALL },
  { id: 'manager', name: 'Manager', perms: ['bearbeiten', 'einladen', 'codes', 'entfernen', 'rollen', 'anmelden'] },
  { id: 'sponsor', name: 'Sponsor', perms: [] },
  { id: 'member', name: 'Member', perms: [] },
];

const cleanPerms = (list) => [...new Set((Array.isArray(list) ? list : []).filter((p) => ALL.includes(p)))];

// Vom Betreiber gepflegte Rollenliste. Captain und Member gibt es immer.
export function normalizeRoles(input) {
  const roles = [];
  const seen = new Set();
  for (const r of (Array.isArray(input) ? input : []).slice(0, 12)) {
    const name = text(r?.name, 30);
    if (!name) continue;
    let id = text(r.id, 30).toLowerCase().replace(/[^a-z0-9]/g, '') || name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').slice(0, 20) || 'rolle';
    while (seen.has(id)) id += '2';
    seen.add(id);
    roles.push({ id, name, perms: cleanPerms(r.perms) });
  }
  for (const base of [DEFAULT_ROLES[0], DEFAULT_ROLES[3]]) if (!seen.has(base.id)) roles[base.id === 'captain' ? 'unshift' : 'push']({ ...base });
  return roles;
}

// Rechte eines Mitglieds: Team-eigene Anpassung vor Server-Vorgabe. Wer das Team gegründet hat, darf immer alles.
export function permsOf(team, roles, uid, { admin = false } = {}) {
  if (admin || team.owner === uid) return ALL;
  const m = team.members.find((x) => x.id === uid);
  if (!m) return [];
  return rolePerms(team, roles, m.role);
}
export function rolePerms(team, roles, roleId) {
  if (team.perms?.[roleId]) return team.perms[roleId];
  return roles.find((r) => r.id === roleId)?.perms ?? [];
}
const subset = (a, b) => a.every((p) => b.includes(p));

export function newTeam(input, owner) {
  const team = { owner, members: [{ id: owner, role: 'captain' }], perms: {}, logo: '' };
  editTeam(team, input);
  return team;
}

export function editTeam(team, s) {
  const name = text(s.name ?? team.name, 50);
  if (name.length < 2) fail('Der Teamname braucht mindestens 2 Zeichen.');
  team.name = name;
  team.tag = text(s.tag ?? team.tag, 6).toUpperCase();
  team.description = text(s.description ?? team.description, 2000);
  if (s.links !== undefined) team.links = cleanLinks(s.links);
  team.links ??= {};
  if (s.requestsOpen !== undefined) team.requestsOpen = Boolean(s.requestsOpen);
  team.requestsOpen ??= true;
  if (s.logo !== undefined) team.logo = s.logo;
}

export function addMember(team, roles, actor, user, roleId = 'member') {
  if (team.members.some((m) => m.id === user.id)) fail(`${user.name} ist schon im Team.`);
  if (team.members.length >= 100) fail('Mehr als 100 Mitglieder sind nicht möglich.');
  checkRoleAllowed(roles, actor, roleId, team);
  team.members.push({ id: user.id, role: roleId });
}

function checkRoleAllowed(roles, actor, roleId, team) {
  const role = roles.find((r) => r.id === roleId) ?? fail('Diese Rolle gibt es nicht.');
  // Niemand vergibt eine Rolle, die mehr darf als er selbst
  if (!subset(rolePerms(team, roles, role.id), actor.perms)) fail(`Die Rolle „${role.name}“ darf mehr als du. Die kann nur jemand mit mehr Rechten vergeben.`);
}

export function setMemberRole(team, roles, actor, uid, roleId) {
  const m = team.members.find((x) => x.id === uid) ?? fail('Dieses Mitglied gibt es nicht.');
  if (uid === team.owner && !actor.admin) fail('Die Rolle der Person, die das Team gegründet hat, lässt sich nicht ändern.');
  if (!subset(rolePerms(team, roles, m.role), actor.perms)) fail('Dieses Mitglied hat mehr Rechte als du.');
  checkRoleAllowed(roles, actor, roleId, team);
  m.role = roleId;
}

export function removeMember(team, roles, actor, uid) {
  if (uid === team.owner) fail('Wer das Team gegründet hat, kann es nicht verlassen. Lösche das Team stattdessen.');
  const m = team.members.find((x) => x.id === uid) ?? fail('Dieses Mitglied gibt es nicht.');
  if (uid !== actor.id && !subset(rolePerms(team, roles, m.role), actor.perms)) fail('Dieses Mitglied hat mehr Rechte als du.');
  team.members = team.members.filter((x) => x.id !== uid);
}

// Captains passen die Rechte der Rollen für ihr Team an. null = Vorgabe des Servers.
export function setTeamPerms(team, roles, actor, input) {
  const next = {};
  for (const r of roles) {
    const v = input?.[r.id];
    if (v === null || v === undefined) continue;
    const list = cleanPerms(v);
    const before = rolePerms(team, roles, r.id);
    if (String(before.slice().sort()) !== String(list.slice().sort()) && !subset(before, actor.perms)) fail(`Die Rolle „${r.name}“ hat mehr Rechte als du. Ihre Rechte kannst du nicht ändern.`);
    if (!subset(list, actor.perms)) fail(`Du kannst der Rolle „${r.name}“ keine Rechte geben, die du selbst nicht hast.`);
    next[r.id] = list;
  }
  team.perms = next;
}

/* ---------- Beitrittsanfragen ---------- */

export function requestJoin(team, uid, message) {
  if (team.members.some((m) => m.id === uid)) fail('Du bist schon in diesem Team.');
  if (team.requestsOpen === false) fail('Dieses Team nimmt gerade keine Beitrittsanfragen an.');
  team.requests ??= [];
  if (team.requests.some((x) => x.id === uid)) fail('Du hast schon eine Anfrage gestellt. Warte auf die Antwort.');
  if (team.requests.length >= 50) fail('Dieses Team hat gerade zu viele offene Anfragen. Versuche es später noch einmal.');
  team.requests.push({ id: uid, message: text(message, 300), at: Date.now() });
}
export function withdrawRequest(team, uid) {
  if (!team.requests?.some((x) => x.id === uid)) fail('Du hast keine offene Anfrage bei diesem Team.');
  team.requests = team.requests.filter((x) => x.id !== uid);
}
export function answerRequest(team, roles, actor, uid, accept, roleId = 'member') {
  if (!team.requests?.some((x) => x.id === uid)) fail('Diese Anfrage gibt es nicht mehr.');
  if (accept) addMember(team, roles, actor, { id: uid, name: 'Diese Person' }, roleId);
  team.requests = team.requests.filter((x) => x.id !== uid);
}

/* ---------- Beitrittscodes ---------- */

// Ohne leicht verwechselbare Zeichen wie 0/O und 1/I/L
export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_FORMAT = /^[A-HJ-NP-Z2-9]{8}$/;
export const normCode = (input) => String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createCode(team, roles, actor, code, { role = 'member', uses = 0, days = 7 } = {}) {
  team.codes ??= [];
  team.codes = team.codes.filter((c) => !c.expires || c.expires > Date.now());
  if (team.codes.length >= 20) fail('Mehr als 20 Beitrittscodes gleichzeitig sind nicht möglich. Lösche erst alte Codes.');
  checkRoleAllowed(roles, actor, role, team);
  const max = Math.max(0, Math.min(1000, Math.floor(Number(uses) || 0)));
  const d = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
  const entry = { code, role, left: max || null, expires: d ? Date.now() + d * 86400000 : null, by: actor.id, created: Date.now() };
  team.codes.push(entry);
  return entry;
}
export function deleteCode(team, code) {
  if (!team.codes?.some((c) => c.code === code)) fail('Diesen Code gibt es nicht.');
  team.codes = team.codes.filter((c) => c.code !== code);
}
export function redeemCode(team, uid, code) {
  const c = team.codes?.find((x) => x.code === code);
  if (!c || (c.expires && c.expires < Date.now())) fail('Dieser Code ist ungültig oder abgelaufen.');
  if (team.members.some((m) => m.id === uid)) fail('Du bist schon in diesem Team.');
  if (team.members.length >= 100) fail('Das Team ist voll.');
  team.members.push({ id: uid, role: c.role });
  if (team.requests) team.requests = team.requests.filter((x) => x.id !== uid);
  if (c.left !== null) {
    c.left -= 1;
    if (c.left <= 0) team.codes = team.codes.filter((x) => x !== c);
  }
}
