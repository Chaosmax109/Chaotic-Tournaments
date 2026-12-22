// Turnierlogik ohne Server und Datenbank.
// Ein Turnier ist ein einfaches Objekt. Gespeichert werden nur Ergebnisse;
// wer in welchem Folgespiel steht, wird immer neu aus den Ergebnissen berechnet.
import { randomInt, randomUUID } from 'node:crypto';

export class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

const BYE = 'BYE'; // Freilos
export const MODES = ['gruppen', 'ko', 'liga', 'doppelko', 'schweizer', 'punkte', 'lobbys'];
const POINT_MODES = ['punkte', 'lobbys'];
const MAX_POINT_LOG = 20000;
// Technische Obergrenze, auch wenn ein Turnier „kein Limit“ hat (0)
const MAX_PARTICIPANTS = 2048;
const MAX_MATCHES = 5000;

/* ---------- Einstellungen ---------- */

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v, min, max, dflt) => {
  if (v === '' || v === null || v === undefined) return dflt;
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const isDateTime = (s) => /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) && !Number.isNaN(Date.parse(s + 'Z'));
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function newTournament(input) {
  const t = { participants: [], matches: [], started: false };
  applySettings(t, input);
  return t;
}

// Infos, Sichtbarkeit und Punkteregeln sind immer änderbar, der Aufbau nur vor dem Start.
export function applySettings(t, s) {
  const name = text(s.name ?? t.name, 100);
  if (!name) fail('Bitte gib einen Turniernamen ein.');
  t.name = name;
  t.category = (s.category ?? t.category) === 'gaming' ? 'gaming' : 'irl';
  t.game = text(s.game ?? t.game ?? t.sport, 60);
  t.variant = text(s.variant ?? t.variant, 60);
  t.scoreLabel = text(s.scoreLabel ?? t.scoreLabel, 20) || 'Punkte';
  t.teamSize = int(s.teamSize ?? t.teamSize, 1, 50, 1);
  t.place = text(s.place ?? t.place, 120);
  t.description = text(s.description ?? t.description, 3000);
  const entrant = s.entrant ?? t.entrant;
  t.entrant = ['spieler', 'beides'].includes(entrant) ? entrant : 'teams';
  t.visible = Boolean(s.visible ?? t.visible ?? false);
  t.regOpen = Boolean(s.regOpen ?? t.regOpen ?? false);
  // Online-Anmeldungen sofort bestätigen statt auf die Turnierleitung zu warten
  t.autoConfirm = Boolean(s.autoConfirm ?? t.autoConfirm ?? false);
  // Punkte für Aktionen (z. B. Kill, Bett zerstört). Jede Turnierleitung passt sie für ihr Turnier an.
  if (s.pointRules !== undefined) t.pointRules = cleanPointRules(s.pointRules);
  t.pointRules ??= [];
  t.pointsOn = Boolean(s.pointsOn ?? t.pointsOn ?? false);
  const limit = s.maxParticipants !== undefined ? s.maxParticipants : t.maxParticipants;
  t.maxParticipants = limit === 0 || limit === '0' || limit === null ? 0 : int(limit, 2, MAX_PARTICIPANTS, 32);
  t.win = int(s.win ?? t.win, 0, 100, 3);
  t.draw = int(s.draw ?? t.draw, 0, 100, 1);
  t.loss = int(s.loss ?? t.loss, 0, 100, 0);
  t.tiebreak = (s.tiebreak ?? t.tiebreak) === 'direkt' ? 'direkt' : 'diff';

  if (t.started) return t;
  const mode = s.mode ?? t.mode ?? 'gruppen';
  if (!MODES.includes(mode)) fail('Unbekannter Turniermodus.');
  t.mode = mode;
  t.allowDraw = Boolean(s.allowDraw ?? t.allowDraw ?? true);
  t.groups = int(s.groups ?? t.groups, 1, 64, 2);
  t.advance = int(s.advance ?? t.advance, 1, 8, 2);
  t.legs = int(s.legs ?? t.legs, 1, 2, 1);
  t.thirdPlace = Boolean(s.thirdPlace ?? t.thirdPlace ?? true);
  t.reset = Boolean(s.reset ?? t.reset ?? true);
  t.rounds = int(s.rounds ?? t.rounds, 1, 20, 5);
  // Lobby-Runden: so viele spielen gleichzeitig, so viele kommen pro Lobby weiter
  t.lobbySize = int(s.lobbySize ?? t.lobbySize, 2, 100, 8);
  t.lobbyAdvance = int(s.lobbyAdvance ?? t.lobbyAdvance, 1, 99, 4);
  if (t.lobbyAdvance >= t.lobbySize) t.lobbyAdvance = Math.max(1, Math.floor(t.lobbySize / 2));
  t.loserRounds = Boolean(s.loserRounds ?? t.loserRounds ?? true);

  const start = text(s.start ?? t.start, 16);
  if (start && !isDateTime(start)) fail('Der Turnierbeginn ist kein gültiges Datum.');
  t.start = start;
  const dayEnd = text(s.dayEnd ?? t.dayEnd, 5);
  if (dayEnd && !isTime(dayEnd)) fail('Das Tagesende ist keine gültige Uhrzeit.');
  t.dayEnd = dayEnd;
  t.matchMin = int(s.matchMin ?? t.matchMin, 1, 600, 15);
  t.breakMin = int(s.breakMin ?? t.breakMin, 0, 600, 5);
  t.restMin = int(s.restMin ?? t.restMin, 0, 600, 10);
  const fields = (s.fields ?? t.fields ?? ['Feld 1', 'Feld 2']);
  t.fields = [...new Set((Array.isArray(fields) ? fields : []).map((f) => text(f, 40)).filter(Boolean))].slice(0, 50);
  if (!t.fields.length) t.fields = ['Feld 1'];
  if (t.start && t.dayEnd && minuteOfDay(t.dayEnd) - (toMin(t.start) % 1440) < t.matchMin) {
    fail('Zwischen Turnierbeginn und Tagesende passt kein einziges Spiel.');
  }
  return t;
}

/* ---------- Teilnehmer ---------- */

const confirmed = (t) => t.participants.filter((p) => p.status === 'bestaetigt');

export function addParticipant(t, { name, contact = '', discord = '', status = 'bestaetigt', team = null, players = null, by = null }) {
  if (t.started) fail('Das Turnier läuft schon. Neue Teilnehmer sind nicht mehr möglich.');
  const n = text(name, 60);
  if (!n) fail('Bitte gib einen Namen ein.');
  if (t.participants.some((p) => p.name.toLowerCase() === n.toLowerCase())) fail(`„${n}“ ist schon dabei.`);
  if (t.participants.length >= (t.maxParticipants || MAX_PARTICIPANTS)) fail(t.maxParticipants ? 'Alle Plätze sind vergeben.' : `Mehr als ${MAX_PARTICIPANTS} Teilnehmer sind technisch nicht möglich.`);
  const p = { id: randomUUID().slice(0, 8), name: n, contact: text(contact, 200), status, lot: 0 };
  // Anmeldung über ein Team oder ein Konto: Wer spielt mit, wer hat angemeldet
  if (team) p.team = team;
  if (players) p.players = players;
  if (by) p.by = by;
  // Discord-Name nur, wenn die Person ihn bei der Anmeldung freigegeben hat
  if (discord) p.discord = text(discord, 80);
  t.participants.push(p);
  return p;
}

export function updateParticipant(t, id, patch) {
  const p = t.participants.find((x) => x.id === id) ?? fail('Teilnehmer nicht gefunden.');
  if (patch.name !== undefined) {
    const n = text(patch.name, 60);
    if (!n) fail('Bitte gib einen Namen ein.');
    if (t.participants.some((x) => x !== p && x.name.toLowerCase() === n.toLowerCase())) fail(`„${n}“ ist schon dabei.`);
    p.name = n;
  }
  if (patch.contact !== undefined) p.contact = text(patch.contact, 200);
  if (patch.status !== undefined) {
    if (t.started) fail('Das Turnier läuft schon.');
    p.status = patch.status === 'bestaetigt' ? 'bestaetigt' : 'wartend';
  }
}

export function removeParticipant(t, id) {
  if (t.started && confirmed(t).some((p) => p.id === id)) fail('Das Turnier läuft schon. Trage ausgefallene Spiele als Niederlage ein.');
  t.participants = t.participants.filter((p) => p.id !== id);
}

export function moveParticipant(t, id, dir) {
  if (t.started) fail('Das Turnier läuft schon.');
  const i = t.participants.findIndex((p) => p.id === id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= t.participants.length) return;
  [t.participants[i], t.participants[j]] = [t.participants[j], t.participants[i]];
}

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function shuffleParticipants(t) {
  if (t.started) fail('Das Turnier läuft schon.');
  t.participants = shuffled(t.participants);
}

/* ---------- Spiele erzeugen ---------- */

function adder(t) {
  let n = t.matches.reduce((max, m) => Math.max(max, Number(m.id.slice(1))), 0);
  return (m) => {
    const match = { id: 'm' + ++n, no: null, res: null, live: false, time: null, field: null, ...m };
    t.matches.push(match);
    return match;
  };
}

// Kreisverfahren: jeder gegen jeden, pro Runde spielt jeder höchstens einmal
export function roundRobin(ids, legs = 1) {
  const list = ids.length % 2 ? [...ids, null] : [...ids];
  const n = list.length;
  const rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a !== null && b !== null) pairs.push((i === 0 ? r : i) % 2 ? [b, a] : [a, b]);
    }
    rounds.push(pairs);
    list.splice(1, 0, list.pop());
  }
  return legs === 2 ? [...rounds, ...rounds.map((ps) => ps.map(([a, b]) => [b, a]))] : rounds;
}

// Setzplätze so, dass sich die besten erst spät treffen: 1-8, 4-5, 2-7, 3-6
export function seedOrder(size) {
  let order = [1];
  while (order.length < size) {
    const sum = order.length * 2 + 1;
    order = order.flatMap((s) => [s, sum - s]);
  }
  return order;
}

const bracketSize = (n) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

function koRoundName(count) {
  return { 1: 'Finale', 2: 'Halbfinale', 4: 'Viertelfinale', 8: 'Achtelfinale' }[count] ?? `Runde der ${count * 2}`;
}

function buildTree(add, slots, stage, nameOf) {
  const size = bracketSize(slots.length);
  let current = seedOrder(size).map((s) => slots[s - 1] ?? { bye: true });
  const rounds = [];
  while (current.length > 1) {
    const count = current.length / 2;
    const round = rounds.length + 1;
    const ms = [];
    for (let i = 0; i < count; i++) {
      ms.push(add({ stage, round, pos: i, name: nameOf(count, round), a: current[2 * i], b: current[2 * i + 1] }));
    }
    rounds.push(ms);
    current = ms.map((m) => ({ win: m.id }));
  }
  return rounds;
}

function buildKo(t, slots) {
  const add = adder(t);
  const rounds = buildTree(add, slots, 'ko', koRoundName);
  if (t.thirdPlace && rounds.length >= 2) {
    const [s1, s2] = rounds.at(-2);
    const final = rounds.at(-1)[0];
    const third = add({ stage: 'platz3', round: rounds.length, pos: 0, name: 'Spiel um Platz 3', a: { lose: s1.id }, b: { lose: s2.id } });
    final.after = [third.id];
  }
}

function buildDoubleKo(t, slots) {
  const add = adder(t);
  const wb = buildTree(add, slots, 'wb', (count) => (count === 1 ? 'Finale Siegerrunde' : `Siegerrunde · ${koRoundName(count)}`));
  const lose = (m) => ({ lose: m.id });
  const win = (m) => ({ win: m.id });
  const lbMatch = (round, pos, a, b) => add({ stage: 'lb', round, pos, name: `Verliererrunde ${round}`, a, b });

  let current = wb[0].map(lose);
  let round = 0;
  for (let r = 1; r < wb.length; r++) {
    round++;
    const minor = [];
    for (let i = 0; i < current.length; i += 2) minor.push(lbMatch(round, i / 2, current[i], current[i + 1]));
    round++;
    // Umgekehrte Reihenfolge, damit es nicht sofort zur Wiederholung kommt
    const fresh = [...wb[r]].reverse();
    current = minor.map((m, i) => win(lbMatch(round, i, win(m), lose(fresh[i]))));
  }
  const gf = add({ stage: 'gf', round: 1, pos: 0, name: 'Großes Finale', a: win(wb.at(-1)[0]), b: current[0] });
  if (t.reset) {
    add({ stage: 'gf', round: 2, pos: 0, name: 'Entscheidungsspiel (falls nötig)', a: win(gf), b: lose(gf), onlyIf: gf.id });
  }
  // Runden, die nur aus Freilosen bestehen, nicht mitzählen
  const R = resolve(t);
  const played = [...new Set(t.matches.filter((m) => m.stage === 'lb' && !R.get(m.id).bye).map((m) => m.round))];
  for (const m of t.matches) if (m.stage === 'lb' && played.includes(m.round)) m.name = `Verliererrunde ${played.indexOf(m.round) + 1}`;
}

// A … Z, danach AA, AB …
const groupName = (g) => (g < 26 ? String.fromCharCode(65 + g) : String.fromCharCode(64 + Math.floor(g / 26)) + String.fromCharCode(65 + (g % 26)));

function buildGroups(t, ids) {
  const G = t.groups;
  if (ids.length < G * 2) fail(`Für ${G} Gruppen brauchst du mindestens ${G * 2} Teilnehmer.`);
  if (G * t.advance < 2) fail('Es müssen insgesamt mindestens zwei Teilnehmer weiterkommen.');
  if (Math.floor(ids.length / G) < t.advance) fail('Es kommen mehr Teilnehmer weiter, als in der kleinsten Gruppe sind.');
  // Schlangenverteilung nach Setzliste
  const groups = Array.from({ length: G }, () => []);
  ids.forEach((id, i) => {
    const row = Math.floor(i / G);
    groups[row % 2 ? G - 1 - (i % G) : i % G].push(id);
  });
  t.groupTeams = groups;
  const add = adder(t);
  const plans = groups.map((g) => roundRobin(g, t.legs));
  for (let r = 0; r < Math.max(...plans.map((p) => p.length)); r++) {
    plans.forEach((plan, g) => (plan[r] ?? []).forEach(([a, b], pos) => {
      add({ stage: 'gruppe', group: g, round: r + 1, pos, name: `Gruppe ${groupName(g)}`, a: { team: a }, b: { team: b } });
    }));
  }
  buildKo(t, groupQualifiers(G, t.advance));
}

// Erste, Zweite ... als Setzliste; innerhalb eines Rangs wird getauscht,
// bis sich Teilnehmer derselben Gruppe möglichst spät wieder treffen.
export function groupQualifiers(G, advance) {
  const slots = [];
  for (let rank = 1; rank <= advance; rank++) for (let g = 0; g < G; g++) slots.push({ group: g, rank });
  const size = bracketSize(slots.length);
  const posOf = [];
  seedOrder(size).forEach((s, i) => { posOf[s - 1] = i; });
  const cost = () => {
    let c = 0;
    for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
      if (slots[i].group !== slots[j].group) continue;
      let x = posOf[i], y = posOf[j], meet = 0;
      while (x !== y) { x >>= 1; y >>= 1; meet++; }
      c += (size / 2 ** (meet - 1)) ** 4;
    }
    return c;
  };
  let best = cost();
  for (let improved = true; improved;) {
    improved = false;
    for (let i = G; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
      if (slots[i].rank !== slots[j].rank) continue;
      [slots[i], slots[j]] = [slots[j], slots[i]];
      const c = cost();
      if (c < best) { best = c; improved = true; } else [slots[i], slots[j]] = [slots[j], slots[i]];
    }
  }
  return slots;
}

export function startTournament(t) {
  if (t.started) fail('Das Turnier läuft schon.');
  const ids = confirmed(t).map((p) => p.id);
  if (t.mode === 'lobbys') {
    if (!t.pointRules?.length) fail('Lege zuerst fest, wofür es Punkte gibt (Einstellungen → Punkte).');
    if (ids.length < 2) fail('Du brauchst mindestens zwei bestätigte Teilnehmer.');
    shuffled(t.participants).forEach((p, i) => { p.lot = i + 1; });
    const lot = new Map(t.participants.map((p) => [p.id, p.lot]));
    t.matches = [];
    t.closed = false;
    t.lobby = { rounds: [], state: { queue: [], surv: null, finalists: null, lowerDone: false }, undo: [] };
    openFirstRound(t.lobby, lobbyCfg(t), [...ids].sort((a, b) => lot.get(a) - lot.get(b)));
    t.started = true;
    t.regOpen = false;
    return;
  }
  if (t.mode === 'punkte') {
    // Ohne Spielplan: Teilnehmer sammeln Punkte, die Bestenliste entscheidet
    if (!t.pointRules?.length) fail('Lege zuerst fest, wofür es Punkte gibt (Einstellungen → Punkte).');
    if (ids.length < 1) fail('Du brauchst mindestens einen bestätigten Teilnehmer.');
    shuffled(t.participants).forEach((p, i) => { p.lot = i + 1; });
    t.matches = [];
    t.closed = false;
    t.started = true;
    t.regOpen = false;
    return;
  }
  const min = t.mode === 'doppelko' ? 3 : 2;
  if (ids.length < min) fail(`Du brauchst mindestens ${min} bestätigte Teilnehmer.`);
  shuffled(t.participants).forEach((p, i) => { p.lot = i + 1; });
  t.matches = [];
  const slots = ids.map((id) => ({ team: id }));
  if (t.mode === 'ko') buildKo(t, slots);
  if (t.mode === 'doppelko') buildDoubleKo(t, slots);
  if (t.mode === 'gruppen') buildGroups(t, ids);
  if (t.mode === 'liga') {
    const add = adder(t);
    roundRobin(ids, t.legs).forEach((ps, r) => ps.forEach(([a, b], pos) => {
      add({ stage: 'liga', round: r + 1, pos, name: `Runde ${r + 1}`, a: { team: a }, b: { team: b } });
    }));
  }
  if (t.mode === 'schweizer') {
    const max = ids.length % 2 ? ids.length : ids.length - 1;
    if (t.rounds > max) fail(`Bei ${ids.length} Teilnehmern sind höchstens ${max} Runden möglich.`);
    swissRound(t, ids);
  }
  if (t.matches.length > MAX_MATCHES) {
    t.matches = [];
    fail(`Das wären mehr als ${MAX_MATCHES} Spiele. Bitte wähle einen anderen Modus oder weniger Teilnehmer.`);
  }
  schedule(t, t.matches);
  t.started = true;
  t.regOpen = false;
}

export function resetTournament(t) {
  t.matches = [];
  t.started = false;
  t.pointLog = [];
  delete t.closed;
  delete t.lobby;
  delete t.groupTeams;
}

/* ---------- Punkte für Aktionen und Bestenliste ---------- */

const ruleId = (name) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'aktion';
export function cleanPointRules(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list.slice(0, 30) : []) {
    const name = text(r?.name, 40);
    if (!name) continue;
    let id = text(r.id, 30) && /^[a-z0-9-]{1,30}$/.test(r.id) ? r.id : ruleId(name);
    while (out.some((x) => x.id === id)) id = `${id.slice(0, 27)}-${out.length}`;
    out.push({ id, name, points: int(r.points, -1000, 1000, 1) });
  }
  return out;
}
export const pointsActive = (t) => POINT_MODES.includes(t.mode) || Boolean(t.pointsOn);

// Punkte vergeben: für einen Teilnehmer, bei Teams auf Wunsch für einen bestimmten Spieler
export function addPoints(t, { participant, player = '', rule, count = 1, lobby = '' }, by = '') {
  if (!pointsActive(t)) fail('In diesem Turnier werden keine Punkte für Aktionen vergeben.');
  if (!t.started) fail('Punkte gibt es erst, wenn das Turnier läuft.');
  if (POINT_MODES.includes(t.mode) && t.closed) fail('Das Turnier ist beendet.');
  let room = null;
  if (t.mode === 'lobbys') {
    room = findLobby(t, lobby) ?? fail('Wähle zuerst eine Lobby.');
    if (room.closed) fail('Diese Lobby ist schon abgeschlossen.');
    if (!room.pids.includes(participant)) fail('Dieser Teilnehmer spielt nicht in dieser Lobby.');
  }
  const p = t.participants.find((x) => x.id === participant && x.status === 'bestaetigt') ?? fail('Teilnehmer nicht gefunden.');
  const r = t.pointRules.find((x) => x.id === rule) ?? fail('Diese Aktion gibt es in diesem Turnier nicht.');
  const n = int(count, 1, 100, 1);
  const who = text(player, 60);
  if (who && !p.players?.some((x) => x.name === who)) fail('Diesen Spieler gibt es in diesem Team nicht.');
  t.pointLog ??= [];
  if (t.pointLog.length >= MAX_POINT_LOG) fail('Es wurden zu viele Punkte-Einträge erfasst.');
  const e = { id: randomUUID().slice(0, 8), at: Date.now(), pid: p.id, player: who, rule: r.id, name: r.name, count: n, points: r.points * n, by: text(by, 60), ...(room ? { lobby: room.id } : {}) };
  t.pointLog.push(e);
  return e;
}
export function removePoints(t, id) {
  const e = t.pointLog?.find((x) => x.id === id);
  if (e?.lobby && findLobby(t, e.lobby)?.closed) fail('Die Lobby ist schon abgeschlossen. Mach zuerst den Abschluss rückgängig.');
  const before = t.pointLog?.length ?? 0;
  t.pointLog = (t.pointLog ?? []).filter((e) => e.id !== id);
  if (t.pointLog.length === before) fail('Diesen Eintrag gibt es nicht.');
}
export function closePoints(t, closed) {
  if (t.mode !== 'punkte' || !t.started) fail('Nur ein laufendes Punkte-Turnier lässt sich so beenden.');
  t.closed = Boolean(closed);
}

export function leaderboard(t) {
  const log = t.pointLog ?? [];
  const rows = new Map(confirmed(t).map((p) => [p.id, { id: p.id, name: p.name, total: 0, counts: {} }]));
  const players = new Map();
  for (const e of log) {
    const row = rows.get(e.pid);
    if (!row) continue;
    row.total += e.points;
    row.counts[e.rule] = (row.counts[e.rule] ?? 0) + e.count;
    if (e.player) {
      const key = `${e.pid}\n${e.player}`;
      const pl = players.get(key) ?? { name: e.player, team: row.name, total: 0, counts: {} };
      pl.total += e.points;
      pl.counts[e.rule] = (pl.counts[e.rule] ?? 0) + e.count;
      players.set(key, pl);
    }
  }
  const lot = new Map(t.participants.map((p) => [p.id, p.lot]));
  const rank = (list) => list.map((r, i) => ({ ...r, rank: i > 0 && list[i - 1].total === r.total ? null : i + 1 }))
    .map((r, i, a) => ({ ...r, rank: r.rank ?? a.slice(0, i).reverse().find((x) => x.rank)?.rank }));
  return {
    board: rank([...rows.values()].sort((a, b) => b.total - a.total || (lot.get(a.id) ?? 0) - (lot.get(b.id) ?? 0) || a.name.localeCompare(b.name))),
    players: rank([...players.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))),
  };
}

/* ---------- Lobby-Runden mit Verliererrunden ---------- */
// Viele spielen gleichzeitig in Lobbys (z. B. Bedwars solo). In jeder Lobby kommen die Besten
// nach Punkten weiter, die anderen gehen in die Verliererrunden und können sich dort
// zurück ins Finale spielen. Wie im Doppel-K.-o., nur mit Lobbys statt Zweikämpfen.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const lobbyCfg = (t) => ({ size: t.lobbySize ?? 8, adv: t.lobbyAdvance ?? 4, losers: t.loserRounds !== false });
export const lobbyKeep = (len, cfg) => (len <= 1 ? len : Math.min(len - 1, Math.max(1, Math.round(len * cfg.adv / cfg.size))));
const findLobby = (t, id) => t.lobby?.rounds.flatMap((r) => r.lobbies).find((l) => l.id === id);

// Teilt in möglichst gleich große Lobbys, im Schlangenmuster nach Setzung
function split(pids, size) {
  const k = Math.max(1, Math.ceil(pids.length / size));
  const out = Array.from({ length: k }, () => []);
  pids.forEach((id, i) => { const r = Math.floor(i / k); out[r % 2 ? k - 1 - (i % k) : i % k].push(id); });
  return out;
}
function addRound(L, bracket, pids, cfg) {
  const no = L.rounds.filter((r) => r.bracket === bracket).length + 1;
  const id = bracket === 'final' ? 'F' : `${bracket === 'upper' ? 'R' : 'V'}${no}`;
  const groups = bracket === 'final' ? [pids] : split(pids, cfg.size);
  L.rounds.push({ id, bracket, no, done: false, lobbies: groups.map((g, i) => ({ id: groups.length > 1 ? `${id}-${LETTERS[i] ?? i + 1}` : id, pids: g, closed: false })) });
}
function openFirstRound(L, cfg, pids) {
  // Passen alle in eine Lobby, ist das gleich das Finale
  if (pids.length <= cfg.size) return addRound(L, 'final', pids, cfg);
  addRound(L, 'upper', pids, cfg);
}
// Bringt das Turnier nach abgeschlossenen Lobbys weiter. rank(lobby) liefert die Reihenfolge.
function progress(L, cfg, rank) {
  const S = L.state;
  for (let changed = true; changed;) {
    changed = false;
    for (const r of L.rounds) {
      if (r.done || !r.lobbies.every((l) => l.closed)) continue;
      r.done = true;
      changed = true;
      if (r.bracket === 'final') { L.finished = true; continue; }
      const win = [];
      const lose = [];
      for (const l of r.lobbies) {
        const order = rank(l);
        const keep = lobbyKeep(order.length, cfg);
        win.push(order.slice(0, keep));
        lose.push(order.slice(keep));
      }
      // Reihum zusammenführen, damit Lobbysieger nicht sofort wieder aufeinandertreffen
      const zip = (a) => Array.from({ length: Math.max(0, ...a.map((x) => x.length)) }, (_, i) => a.map((x) => x[i])).flat().filter(Boolean);
      if (r.bracket === 'upper') {
        if (cfg.losers && zip(lose).length) S.queue.push(zip(lose));
        if (r.lobbies.length > 1) {
          const next = zip(win);
          // Ohne Verliererrunden ist die letzte Lobby gleich das Finale
          if (!cfg.losers && next.length <= cfg.size) addRound(L, 'final', next, cfg);
          else addRound(L, 'upper', next, cfg);
        } else S.finalists = zip(win);
      } else S.surv = [...(S.surv ?? []), ...zip(win)];
    }
    if (L.finished || L.rounds.some((r) => r.bracket === 'final')) break;
    if (!cfg.losers) continue;
    const lowerOpen = L.rounds.some((r) => r.bracket === 'lower' && !r.done);
    if (!lowerOpen && !S.lowerDone) {
      const make = (pids) => {
        if (pids.length <= 1) { S.surv = pids; return; }
        S.surv = null;
        addRound(L, 'lower', pids, cfg);
      };
      if (!S.surv && S.queue.length) { make(S.queue.shift()); changed = true; }
      else if (S.surv && S.queue.length) {
        if (S.surv.length > S.queue[0].length && S.surv.length > 1) make(S.surv);
        else make([...S.surv, ...S.queue.shift()]);
        changed = true;
      } else if (S.finalists && !S.queue.length) {
        const surv = S.surv ?? [];
        if (surv.length > 1 && S.finalists.length + surv.length > cfg.size) { make(surv); changed = true; }
        else { S.lowerDone = true; changed = true; }
      }
    }
    if (S.finalists && (S.lowerDone || !cfg.losers) && !L.rounds.some((r) => r.bracket === 'final')) {
      addRound(L, 'final', [...S.finalists, ...(S.surv ?? [])], cfg);
      changed = true;
    }
  }
}

// Reihenfolge in einer Lobby: Punkte in dieser Lobby, bei Gleichstand die Setzung
function lobbyRanking(t, lobby) {
  const pts = new Map(lobby.pids.map((id) => [id, 0]));
  for (const e of t.pointLog ?? []) if (e.lobby === lobby.id && pts.has(e.pid)) pts.set(e.pid, pts.get(e.pid) + e.points);
  const lot = new Map(t.participants.map((p) => [p.id, p.lot ?? 0]));
  return lobby.pids.map((id) => ({ id, points: pts.get(id) })).sort((a, b) => b.points - a.points || lot.get(a.id) - lot.get(b.id));
}

export function closeLobby(t, id) {
  if (t.mode !== 'lobbys' || !t.started) fail('Das Turnier hat keine Lobbys.');
  const l = findLobby(t, id) ?? fail('Diese Lobby gibt es nicht.');
  if (l.closed) fail('Diese Lobby ist schon abgeschlossen.');
  const L = t.lobby;
  L.undo = [...L.undo.slice(-49), JSON.stringify({ rounds: L.rounds, state: L.state, finished: L.finished ?? false, lobby: id })];
  l.closed = true;
  progress(L, lobbyCfg(t), (x) => lobbyRanking(t, x).map((r) => r.id));
  t.closed = Boolean(L.finished);
}
export function undoLobby(t) {
  const L = t.lobby;
  if (t.mode !== 'lobbys' || !L?.undo.length) fail('Es gibt nichts rückgängig zu machen.');
  const snap = JSON.parse(L.undo.at(-1));
  const keep = new Set(snap.rounds.flatMap((r) => r.lobbies.map((l) => l.id)));
  const later = L.rounds.flatMap((r) => r.lobbies.map((l) => l.id)).filter((x) => !keep.has(x));
  if ((t.pointLog ?? []).some((e) => later.includes(e.lobby))) fail('In den neuen Lobbys wurden schon Punkte vergeben. Lösche diese Einträge zuerst.');
  L.undo.pop();
  L.rounds = snap.rounds;
  L.state = snap.state;
  L.finished = snap.finished;
  t.closed = false;
  return snap.lobby;
}

// Gesamter Ablauf für die Anzeige: echte Runden und eine Vorschau der kommenden
export function lobbyView(t) {
  const L = t.lobby;
  if (!L) return null;
  const cfg = lobbyCfg(t);
  const names = new Map(t.participants.map((p) => [p.id, p.name]));
  // Vorschau: offene Lobbys gedanklich abschließen und mit Platzhaltern weiterrechnen
  const sim = JSON.parse(JSON.stringify({ rounds: L.rounds, state: L.state, finished: L.finished }));
  const real = new Set(L.rounds.map((r) => r.id));
  const order = (l) => { const x = findLobby(t, l.id); return x ? lobbyRanking(t, x).map((r) => r.id) : l.pids; };
  for (let guard = 0; guard < 200 && !sim.finished; guard++) {
    for (const r of sim.rounds) for (const l of r.lobbies) l.closed = true;
    const before = sim.rounds.length;
    progress(sim, cfg, order);
    if (sim.rounds.length === before) break;
  }
  const label = { upper: 'Runde', lower: 'Verliererrunde', final: 'Finale' };
  const rounds = sim.rounds.map((r) => {
    const isReal = real.has(r.id);
    return {
      id: r.id, bracket: r.bracket, name: r.bracket === 'final' ? 'Finale' : `${label[r.bracket]} ${r.no}`, planned: !isReal,
      lobbies: r.lobbies.map((l, i) => {
        const name = r.lobbies.length > 1 ? `Lobby ${LETTERS[i] ?? i + 1}` : r.bracket === 'final' ? 'Finale' : 'Lobby';
        if (!isReal) return { id: l.id, name, planned: true, slots: l.pids.length, keep: r.bracket === 'final' ? 0 : lobbyKeep(l.pids.length, cfg) };
        const lobby = findLobby(t, l.id);
        const keep = r.bracket === 'final' ? 0 : lobbyKeep(lobby.pids.length, cfg);
        const rows = lobbyRanking(t, lobby).map((x, k) => ({
          id: x.id, name: names.get(x.id) ?? '?', points: x.points, place: k + 1,
          result: !lobby.closed ? null : r.bracket === 'final' ? (k < 3 ? `platz${k + 1}` : 'final')
            : k < keep ? 'weiter' : r.bracket === 'upper' && cfg.losers ? 'runter' : 'raus',
        }));
        return { id: l.id, name, closed: lobby.closed, keep, rows };
      }),
    };
  });
  const final = L.rounds.find((r) => r.bracket === 'final');
  return {
    size: cfg.size, advance: cfg.adv, loserRounds: cfg.losers, rounds, canUndo: L.undo.length > 0,
    podium: L.finished && final ? lobbyRanking(t, final.lobbies[0]).slice(0, 3).map((x) => names.get(x.id)) : [],
  };
}

/* ---------- Schweizer System ---------- */

function swissRound(t, ids) {
  const round = t.matches.reduce((r, m) => Math.max(r, m.round), 0) + 1;
  const met = new Set();
  const hadBye = new Set();
  for (const m of t.matches) {
    if (m.b.bye) hadBye.add(m.a.team);
    else met.add(m.a.team + m.b.team).add(m.b.team + m.a.team);
  }
  let pairs;
  let bye = null;
  if (round === 1) {
    const list = [...ids];
    if (list.length % 2) bye = list.pop();
    const half = list.length / 2;
    pairs = list.slice(0, half).map((a, i) => [a, list[half + i]]);
  } else {
    const order = tables(t)[0].rows.map((r) => r.id);
    const byes = order.length % 2 ? [...order].reverse().filter((id) => !hadBye.has(id)) : [null];
    for (const candidate of byes) {
      pairs = pairUp(order.filter((id) => id !== candidate), met);
      if (pairs) { bye = candidate; break; }
    }
    if (!pairs) {
      // Keine Auslosung ohne Wiederholung gefunden: Nachbarn in der Tabelle spielen
      bye = byes[0] ?? null;
      const list = order.filter((id) => id !== bye);
      pairs = [];
      while (list.length) {
        const a = list.shift();
        const i = Math.max(0, list.findIndex((b) => !met.has(a + b)));
        pairs.push([a, list.splice(i, 1)[0]]);
      }
    }
  }
  const add = adder(t);
  const made = pairs.map(([a, b], pos) => add({ stage: 'schweizer', round, pos, name: `Runde ${round}`, a: { team: a }, b: { team: b } }));
  if (bye) made.push(add({ stage: 'schweizer', round, pos: pairs.length, name: `Runde ${round}`, a: { team: bye }, b: { bye: true } }));
  return made;
}

function pairUp(order, met) {
  let steps = 0;
  const rec = (list) => {
    if (!list.length) return [];
    if (++steps > 50000) return null;
    const [a, ...rest] = list;
    for (let i = 0; i < rest.length; i++) {
      if (met.has(a + rest[i])) continue;
      const tail = rec(rest.filter((_, k) => k !== i));
      if (tail) return [[a, rest[i]], ...tail];
      if (steps > 50000) return null;
    }
    return null;
  };
  return rec(order);
}

export function nextSwissRound(t) {
  if (t.mode !== 'schweizer' || !t.started) fail('Das geht nur im laufenden Schweizer System.');
  const R = resolve(t);
  if (t.matches.some((m) => !R.get(m.id).done)) fail('Erst müssen alle Spiele der aktuellen Runde eingetragen sein.');
  if (Math.max(...t.matches.map((m) => m.round)) >= t.rounds) fail('Alle Runden sind gespielt.');
  schedule(t, swissRound(t, confirmed(t).map((p) => p.id)));
}

export function undoSwissRound(t) {
  if (t.mode !== 'schweizer' || !t.started) fail('Das geht nur im laufenden Schweizer System.');
  const last = Math.max(...t.matches.map((m) => m.round));
  if (last < 2) fail('Die erste Runde kannst du nur über „Turnier zurücksetzen“ neu auslosen.');
  if (t.matches.some((m) => m.round === last && m.res)) fail('In dieser Runde sind schon Ergebnisse eingetragen.');
  t.matches = t.matches.filter((m) => m.round !== last);
}

/* ---------- Auswertung ---------- */

export function resolve(t) {
  const R = new Map();
  const ranks = new Map();
  const groupRank = (g, rank) => {
    if (!ranks.has(g)) {
      const ms = t.matches.filter((m) => m.stage === 'gruppe' && m.group === g);
      ranks.set(g, ms.every((m) => m.res) ? standings(t, ms, t.groupTeams[g], R).map((r) => r.id) : null);
    }
    return ranks.get(g)?.[rank - 1] ?? null;
  };
  const slot = (s) => {
    if (s.bye) return BYE;
    if (s.team) return s.team;
    if (s.win) return R.get(s.win).winner;
    if (s.lose) return R.get(s.lose).loser;
    return groupRank(s.group, s.rank);
  };
  for (const m of t.matches) {
    const r = { a: slot(m.a), b: slot(m.b), bye: false, skip: false, winner: null, loser: null, done: false };
    r.bye = r.a === BYE || r.b === BYE;
    if (m.onlyIf) {
      const first = R.get(m.onlyIf);
      r.skip = first.winner !== null && first.winner === first.a;
    }
    if (r.skip) {
      Object.assign(r, { winner: r.a, loser: r.b, done: true });
    } else if (r.bye) {
      Object.assign(r, { winner: r.a === BYE ? r.b : r.a, loser: BYE, done: true });
    } else if (m.res) {
      r.done = true;
      const side = m.res.sa > m.res.sb ? 'a' : m.res.sa < m.res.sb ? 'b' : m.res.win;
      if (side) Object.assign(r, side === 'a' ? { winner: r.a, loser: r.b } : { winner: r.b, loser: r.a });
    }
    R.set(m.id, r);
  }
  return R;
}

function standings(t, matches, ids, R) {
  const lot = new Map(t.participants.map((p) => [p.id, p.lot]));
  const swiss = t.mode === 'schweizer';
  const collect = (only) => {
    const rows = new Map(ids.map((id) => [id, { id, played: 0, won: 0, drawn: 0, lost: 0, plus: 0, minus: 0, pts: 0, opponents: [] }]));
    for (const m of matches) {
      const r = R.get(m.id);
      if (r.bye) {
        const row = rows.get(r.winner);
        if (row && !only) { row.played++; row.won++; row.pts += t.win; }
        continue;
      }
      if (!m.res || (only && !(only.has(r.a) && only.has(r.b)))) continue;
      const A = rows.get(r.a), B = rows.get(r.b);
      const { sa, sb } = m.res;
      for (const [x, y, p, q] of [[A, B, sa, sb], [B, A, sb, sa]]) {
        x.played++; x.plus += p; x.minus += q; x.opponents.push(y.id);
        if (p > q) { x.won++; x.pts += t.win; } else if (p < q) { x.lost++; x.pts += t.loss; } else { x.drawn++; x.pts += t.draw; }
      }
    }
    return rows;
  };
  const rows = collect();
  for (const row of rows.values()) {
    row.diff = row.plus - row.minus;
    row.buchholz = row.opponents.reduce((s, id) => s + rows.get(id).pts, 0);
  }
  const keys = new Map();
  for (const row of rows.values()) {
    let direct = [];
    if (t.tiebreak === 'direkt' && !swiss) {
      const tied = new Set([...rows.values()].filter((r) => r.pts === row.pts).map((r) => r.id));
      if (tied.size > 1) {
        const mini = collect(tied).get(row.id);
        direct = [mini.pts, mini.plus - mini.minus];
      } else direct = [0, 0];
    }
    keys.set(row.id, [row.pts, ...(swiss ? [row.buchholz] : []), ...direct, row.diff, row.plus]);
  }
  const compare = (x, y) => {
    const k = keys.get(x.id), l = keys.get(y.id);
    for (let i = 0; i < k.length; i++) if (k[i] !== l[i]) return l[i] - k[i];
    return 0;
  };
  const sorted = [...rows.values()].sort((x, y) => compare(x, y) || lot.get(x.id) - lot.get(y.id));
  return sorted.map((row, i) => {
    const { opponents, ...rest } = row;
    // tiedAbove: nur das Los trennt diese Zeile von der darüber
    return { ...rest, rank: i + 1, tiedAbove: i > 0 && row.played > 0 && compare(sorted[i - 1], row) === 0 };
  });
}

export function tables(t, R = resolve(t)) {
  if (!t.started && !t.matches.length) return [];
  if (t.mode === 'gruppen') {
    return t.groupTeams.map((ids, g) => ({
      name: `Gruppe ${groupName(g)}`, advance: t.advance,
      rows: standings(t, t.matches.filter((m) => m.stage === 'gruppe' && m.group === g), ids, R),
    }));
  }
  if (t.mode === 'liga' || t.mode === 'schweizer') {
    return [{ name: 'Tabelle', advance: 0, rows: standings(t, t.matches, confirmed(t).map((p) => p.id), R) }];
  }
  return [];
}

/* ---------- Ergebnisse ---------- */

const matchOf = (t, id) => t.matches.find((m) => m.id === id) ?? fail('Spiel nicht gefunden.');
const isTableStage = (m) => ['liga', 'gruppe', 'schweizer'].includes(m.stage);

// Führt eine Änderung aus und lehnt sie ab, wenn dadurch in einem
// schon gespielten Folgespiel plötzlich andere Teilnehmer stünden.
function guarded(t, change) {
  const snapshot = structuredClone({ matches: t.matches, participants: t.participants });
  const before = resolve(t);
  change();
  const after = resolve(t);
  for (const m of t.matches) {
    if (!m.res) continue;
    const x = before.get(m.id), y = after.get(m.id);
    if (x.a !== y.a || x.b !== y.b || y.skip) {
      Object.assign(t, snapshot);
      fail(`Das würde Spiel ${m.no} (${m.name}) verändern, das schon ein Ergebnis hat. Lösche zuerst dort das Ergebnis.`);
    }
  }
}

export function setResult(t, id, { sa, sb, win = null }) {
  const m = matchOf(t, id);
  const r = resolve(t).get(id);
  if (r.bye || r.skip || !r.a || !r.b) fail('Für dieses Spiel stehen die Teilnehmer noch nicht fest.');
  for (const s of [sa, sb]) if (!Number.isInteger(s) || s < 0 || s > 99999) fail('Bitte gib für beide Seiten eine ganze Zahl ab 0 ein.');
  let side = null;
  if (sa === sb) {
    if (isTableStage(m)) {
      if (!t.allowDraw) fail('Unentschieden ist in diesem Turnier nicht erlaubt.');
    } else {
      if (win !== 'a' && win !== 'b') fail('In der K.-o.-Runde muss es einen Sieger geben. Wähle aus, wer weiterkommt.');
      side = win;
    }
  }
  guarded(t, () => { m.res = { sa, sb, win: side }; m.live = false; });
}

export function clearResult(t, id) {
  const m = matchOf(t, id);
  guarded(t, () => { m.res = null; });
}

export function setLive(t, id, live) {
  const m = matchOf(t, id);
  const r = resolve(t).get(id);
  if (m.res) fail('Das Spiel ist schon beendet.');
  if (live && (r.bye || r.skip || !r.a || !r.b)) fail('Für dieses Spiel stehen die Teilnehmer noch nicht fest.');
  m.live = Boolean(live);
}

// Bei völligem Gleichstand: tauscht das Los mit der Zeile darüber (z. B. nach Stechen)
export function swapLot(t, id) {
  const table = tables(t).find((x) => x.rows.some((r) => r.id === id)) ?? fail('Teilnehmer nicht gefunden.');
  const i = table.rows.findIndex((r) => r.id === id);
  if (!table.rows[i].tiedAbove) fail('Hier besteht kein Gleichstand.');
  guarded(t, () => {
    const p = t.participants.find((x) => x.id === id);
    const q = t.participants.find((x) => x.id === table.rows[i - 1].id);
    [p.lot, q.lot] = [q.lot, p.lot];
  });
}

/* ---------- Zeitplan ---------- */

const minuteOfDay = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const toMin = (s) => Date.parse(s + 'Z') / 60000; // Ortszeit, bewusst ohne Zeitzone
const fromMin = (m) => new Date(m * 60000).toISOString().slice(0, 16);

const depIds = (m) => [m.a.win, m.a.lose, m.b.win, m.b.lose, m.onlyIf, ...(m.after ?? [])].filter(Boolean);

function schedule(t, list) {
  const R = resolve(t);
  const listed = new Set(list.map((m) => m.id));
  const byId = new Map(t.matches.map((m) => [m.id, m]));
  const groupMatches = list.filter((m) => m.stage === 'gruppe');
  const needsGroups = (m) => m.a.group !== undefined || m.b.group !== undefined;

  // Tiefe = frühestmögliche Runde; bestimmt die Reihenfolge
  const depth = new Map();
  const groupDepth = Math.max(0, ...groupMatches.map((m) => m.round));
  const depthOf = (m) => {
    if (!depth.has(m.id)) {
      depth.set(m.id, isTableStage(m) ? m.round
        : 1 + Math.max(needsGroups(m) ? groupDepth : 0, 0, ...depIds(m).map((d) => depthOf(byId.get(d)))));
    }
    return depth.get(m.id);
  };
  const index = new Map(t.matches.map((m, i) => [m.id, i]));
  const order = list.filter((m) => !R.get(m.id).bye).sort((x, y) => depthOf(x) - depthOf(y) || index.get(x.id) - index.get(y.id));

  if (t.start) {
    const first = toMin(t.start);
    const dayStart = first % 1440;
    const dayEnd = t.dayEnd ? minuteOfDay(t.dayEnd) : null;
    const fit = (x) => {
      if (dayEnd === null) return x;
      const day = x - (x % 1440);
      if (x % 1440 < dayStart) return day + dayStart;
      return (x % 1440) + t.matchMin > dayEnd ? day + 1440 + dayStart : x;
    };
    const earlier = t.matches.filter((m) => !listed.has(m.id) && m.time).map((m) => toMin(m.time));
    const begin = earlier.length ? Math.max(...earlier) + t.matchMin + Math.max(t.breakMin, t.restMin) : first;
    const fieldFree = t.fields.map(() => begin);
    const teamFree = new Map();
    const end = new Map();
    let groupsLeft = groupMatches.length;
    let groupsEnd = begin;
    // Ende eines Spiels; Freilose reichen die Zeit ihrer Vorgänger durch
    const endOf = (id) => {
      if (end.has(id)) return end.get(id);
      const m = byId.get(id);
      return R.get(id).bye ? readyAt(m) : Infinity;
    };
    const readyAt = (m) => {
      let x = begin;
      if (needsGroups(m)) x = Math.max(x, groupsLeft ? Infinity : groupsEnd + t.restMin);
      for (const d of depIds(m)) x = Math.max(x, endOf(d) + (R.get(d).bye ? 0 : t.restMin));
      for (const s of [m.a, m.b]) if (s.team) x = Math.max(x, teamFree.get(s.team) ?? begin);
      return x;
    };
    const open = [...order];
    while (open.length) {
      const free = Math.min(...fieldFree);
      let best = 0;
      let bestStart = Infinity;
      for (let i = 0; i < open.length; i++) {
        const x = Math.max(readyAt(open[i]), free);
        const start = x === Infinity ? x : fit(x);
        if (start < bestStart) { best = i; bestStart = start; }
        if (bestStart === fit(free)) break;
      }
      const [m] = open.splice(best, 1);
      const f = fieldFree.findIndex((x) => x <= bestStart);
      m.time = fromMin(bestStart);
      m.field = t.fields[f];
      const done = bestStart + t.matchMin;
      fieldFree[f] = done + t.breakMin;
      end.set(m.id, done);
      for (const s of [m.a, m.b]) if (s.team) teamFree.set(s.team, done + t.restMin);
      if (m.stage === 'gruppe') { groupsLeft--; groupsEnd = Math.max(groupsEnd, done); }
    }
  }
  let no = t.matches.reduce((n, m) => Math.max(n, listed.has(m.id) ? 0 : m.no ?? 0), 0);
  const rank = new Map(order.map((m, i) => [m.id, i]));
  [...order]
    .sort((x, y) => (x.time ?? '').localeCompare(y.time ?? '') || t.fields.indexOf(x.field) - t.fields.indexOf(y.field) || rank.get(x.id) - rank.get(y.id))
    .forEach((m) => { m.no = ++no; });
}

export function setSlot(t, id, { time, field }) {
  const m = matchOf(t, id);
  if (time !== undefined) {
    if (time && !isDateTime(time)) fail('Das ist keine gültige Uhrzeit.');
    m.time = time || null;
  }
  if (field !== undefined) m.field = text(field, 40) || null;
}

// Verspätung: alle noch offenen, nicht laufenden Spiele verschieben
export function shiftSchedule(t, minutes) {
  if (!Number.isInteger(minutes) || minutes === 0 || Math.abs(minutes) > 10080) fail('Bitte gib die Verschiebung in ganzen Minuten an.');
  for (const m of t.matches) if (m.time && !m.res && !m.live) m.time = fromMin(toMin(m.time) + minutes);
}

/* ---------- Ansicht für die Website ---------- */

export function view(t, admin = false) {
  const R = resolve(t);
  const names = new Map(t.participants.map((p) => [p.id, p.name]));
  const byId = new Map(t.matches.map((m) => [m.id, m]));
  const label = (s) => {
    if (s.bye) return 'Freilos';
    if (s.win || s.lose) {
      const from = byId.get(s.win ?? s.lose);
      // Über Freilose hinweg auf das echte Vorgängerspiel zeigen
      if (R.get(from.id).bye) return label(from.a.bye || R.get(from.id).a === BYE ? from.b : from.a);
      return `${s.win ? 'Sieger' : 'Verlierer'} Spiel ${from.no}`;
    }
    if (s.group !== undefined) return `${s.rank}. Gruppe ${groupName(s.group)}`;
    return names.get(s.team) ?? '?';
  };
  const side = (id, s) => (id === BYE ? { name: 'Freilos', bye: true }
    : id ? { id, name: names.get(id) } : { name: label(s), open: true });

  const matches = t.matches.map((m) => {
    const r = R.get(m.id);
    return {
      id: m.id, no: m.no, stage: m.stage, group: m.group, round: m.round, pos: m.pos, name: m.name,
      a: side(r.a, m.a), b: side(r.b, m.b),
      sa: m.res?.sa ?? null, sb: m.res?.sb ?? null, decided: Boolean(m.res?.win),
      winner: !r.winner || r.winner === BYE ? null : r.winner === r.a ? 'a' : 'b',
      status: m.res ? 'fertig' : m.live ? 'live' : 'offen',
      ready: !r.bye && !r.skip && Boolean(r.a && r.b),
      table: isTableStage(m), bye: r.bye, skip: r.skip, time: m.time, field: m.field,
    };
  });
  const real = matches.filter((m) => !m.bye && !m.skip);
  const playedRounds = t.matches.reduce((n, m) => Math.max(n, m.round), 0);
  const roundDone = t.started && real.every((m) => m.status === 'fertig');
  const lv = t.mode === 'lobbys' && t.started ? lobbyView(t) : null;
  const finished = POINT_MODES.includes(t.mode) ? Boolean(t.started && t.closed) : roundDone && (t.mode !== 'schweizer' || playedRounds >= t.rounds);
  const tabs = t.started ? tables(t, R) : [];
  const lb = pointsActive(t) ? leaderboard(t) : null;
  const out = {
    name: t.name, sport: [t.game, t.variant].filter(Boolean).join(' · '), category: t.category, game: t.game, variant: t.variant,
    scoreLabel: t.scoreLabel, teamSize: t.teamSize, place: t.place, description: t.description, entrant: t.entrant, links: t.links ?? {},
    visible: t.visible, mode: t.mode, start: t.start, started: t.started, finished,
    regOpen: t.regOpen && !t.started, autoConfirm: Boolean(t.autoConfirm), maxParticipants: t.maxParticipants, taken: t.participants.length,
    rounds: t.rounds, currentRound: t.mode === 'schweizer' ? playedRounds : null,
    canDrawRound: t.mode === 'schweizer' && roundDone && !finished,
    total: real.length, played: real.filter((m) => m.status === 'fertig').length,
    participants: t.participants.filter((p) => admin || p.status === 'bestaetigt')
      .map((p) => ({ id: p.id, name: p.name, team: p.team, players: p.players?.map((x) => x.name), ...(admin ? { contact: p.contact, discord: p.discord || undefined, status: p.status } : {}) })),
    matches,
    tables: tabs.map((x) => ({ ...x, rows: x.rows.map((r) => ({ ...r, name: names.get(r.id) })) })),
    lobbys: lv,
    podium: finished ? (t.mode === 'lobbys' ? lv.podium : t.mode === 'punkte' ? lb.board.slice(0, 3).map((r) => r.name) : podium(t, R, tabs).map((id) => names.get(id))) : [],
    points: lb && {
      rules: t.pointRules, board: lb.board, players: lb.players,
      recent: (t.pointLog ?? []).slice(-30).reverse().map((e) => ({ id: e.id, at: e.at, team: names.get(e.pid) ?? '?', player: e.player, rule: e.name, count: e.count, points: e.points, ...(admin ? { by: e.by } : {}) })),
    },
  };
  if (admin) {
    const keys = ['tiebreak', 'win', 'draw', 'loss', 'allowDraw', 'groups', 'advance', 'legs', 'thirdPlace', 'reset',
      'dayEnd', 'matchMin', 'breakMin', 'restMin', 'fields', 'lobbySize', 'lobbyAdvance', 'loserRounds'];
    out.settings = Object.fromEntries(keys.map((k) => [k, t[k]]));
    out.settings.regOpen = t.regOpen;
    out.settings.autoConfirm = Boolean(t.autoConfirm);
    out.settings.pointsOn = Boolean(t.pointsOn);
    out.pointRules = t.pointRules ?? [];
  }
  return out;
}

function podium(t, R, tabs) {
  if (t.mode === 'liga' || t.mode === 'schweizer') return tabs[0].rows.slice(0, 3).map((r) => r.id);
  const real = (id) => id && id !== BYE;
  if (t.mode === 'doppelko') {
    const last = R.get(t.matches.at(-1).id);
    const lb = t.matches.filter((m) => m.stage === 'lb').at(-1);
    return [last.winner, last.loser, lb && R.get(lb.id).loser].filter(real);
  }
  const final = R.get(t.matches.filter((m) => m.stage === 'ko').at(-1).id);
  const third = t.matches.find((m) => m.stage === 'platz3');
  return [final.winner, final.loser, third && R.get(third.id).winner].filter(real);
}
