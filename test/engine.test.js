import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../lib/engine.js';

function make(n, settings = {}) {
  const t = E.newTournament({ name: 'Test', start: '2026-07-04T10:00', maxParticipants: 128, ...settings });
  for (let i = 1; i <= n; i++) E.addParticipant(t, { name: `T${i}` });
  return t;
}

// Spielt alles durch. pick(a, b) liefert die Gewinnerseite.
function playAll(t, pick = () => (Math.random() < 0.5 ? 'a' : 'b')) {
  for (let guard = 0; guard < 10000; guard++) {
    const v = E.view(t);
    const m = v.matches.find((x) => x.ready && x.status !== 'fertig');
    if (m) {
      const side = pick(m.a.name, m.b.name);
      E.setResult(t, m.id, side === 'a' ? { sa: 2, sb: 1 } : { sa: 0, sb: 3 });
    } else if (v.canDrawRound) E.nextSwissRound(t);
    else return v;
  }
  throw new Error('kein Ende');
}
const lower = (a, b) => (Number(a.slice(1)) < Number(b.slice(1)) ? 'a' : 'b');

function checkSchedule(t) {
  const ms = t.matches.filter((m) => m.time);
  const min = (m) => Date.parse(m.time + 'Z') / 60000;
  const R = E.resolve(t);
  const perField = Map.groupBy(ms, (m) => m.field);
  for (const list of perField.values()) {
    list.sort((x, y) => min(x) - min(y));
    for (let i = 1; i < list.length; i++) assert.ok(min(list[i]) - min(list[i - 1]) >= t.matchMin + t.breakMin, 'Feld doppelt belegt');
  }
  const perTeam = new Map();
  for (const m of ms) {
    if (R.get(m.id).skip) continue;
    for (const id of [R.get(m.id).a, R.get(m.id).b]) perTeam.set(id, [...(perTeam.get(id) ?? []), min(m)]);
  }
  for (const times of perTeam.values()) {
    times.sort((x, y) => x - y);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= t.matchMin + t.restMin, 'Pause zu kurz');
  }
}

test('Alle Modi laufen für viele Teilnehmerzahlen bis zum Ende durch', () => {
  for (const mode of E.MODES.filter((m) => m !== 'punkte' && m !== 'lobbys')) for (let n = 3; n <= 33; n++) {
    const opts = { mode, groups: n >= 12 ? 3 : n >= 4 ? 2 : 1, rounds: Math.min(5, n - 1), fields: ['1', '2', '3'] };
    const t = make(n, opts);
    E.startTournament(t);
    const v = playAll(t);
    assert.ok(v.finished, `${mode} ${n}`);
    assert.equal(v.podium.length >= 2, true, `${mode} ${n}`);
    assert.equal(new Set(v.podium).size, v.podium.length);
    const nos = v.matches.filter((m) => !m.bye).map((m) => m.no);
    assert.equal(new Set(nos).size, nos.length);
    assert.ok(nos.every(Boolean));
    checkSchedule(t);
  }
});

test('Der Stärkste gewinnt, Setzliste stimmt', () => {
  for (const mode of E.MODES.filter((m) => m !== 'punkte' && m !== 'lobbys')) for (const n of [4, 7, 8, 13, 16]) {
    const t = make(n, { mode, rounds: Math.ceil(Math.log2(n)) });
    E.startTournament(t);
    const v = playAll(t, lower);
    assert.deepEqual(v.podium.slice(0, 1), ['T1'], `${mode} ${n}`);
    if (mode === 'ko') assert.deepEqual(v.podium, ['T1', 'T2', 'T3']);
  }
});

test('K.-o.: Anzahl der Spiele', () => {
  for (let n = 2; n <= 40; n++) {
    const t = make(n, { mode: 'ko', thirdPlace: false });
    E.startTournament(t);
    assert.equal(E.view(t).total, n - 1);
  }
});

test('Doppel-K.-o.: erst zwei Niederlagen bedeuten das Aus', () => {
  for (let n = 3; n <= 24; n++) for (let run = 0; run < 5; run++) {
    const t = make(n, { mode: 'doppelko' });
    E.startTournament(t);
    const v = playAll(t);
    const losses = new Map(v.participants.map((p) => [p.name, 0]));
    for (const m of v.matches) if (m.status === 'fertig') {
      const loser = m.winner === 'a' ? m.b.name : m.a.name;
      losses.set(loser, losses.get(loser) + 1);
    }
    const champion = v.podium[0];
    for (const [name, l] of losses) assert.ok(name === champion ? l <= 1 : l === 2, `${n}: ${name} ${l}`);
  }
});

test('Jeder gegen jeden: jede Paarung genau einmal, höchstens ein Spiel pro Runde', () => {
  for (let n = 2; n <= 15; n++) {
    const rounds = E.roundRobin([...Array(n).keys()]);
    const seen = new Set(rounds.flat().map((p) => [...p].sort((a, b) => a - b).join()));
    assert.equal(seen.size, (n * (n - 1)) / 2);
    assert.equal(rounds.flat().length, seen.size);
    for (const r of rounds) assert.equal(new Set(r.flat()).size, r.length * 2);
  }
});

test('Gruppen: in der ersten K.-o.-Runde treffen sich keine Gruppengegner', () => {
  for (const [G, A] of [[2, 2], [4, 2], [8, 2], [2, 4], [4, 4], [3, 2], [6, 2]]) {
    const slots = E.groupQualifiers(G, A);
    assert.equal(new Set(slots.map((s) => `${s.group}/${s.rank}`)).size, G * A);
    const size = 2 ** Math.ceil(Math.log2(slots.length));
    const order = E.seedOrder(size).map((s) => slots[s - 1]);
    for (let i = 0; i < size; i += 2) if (order[i] && order[i + 1]) assert.notEqual(order[i].group, order[i + 1].group);
    if (A === 2) for (let g = 0; g < G; g++) {
      const pos = order.flatMap((s, i) => (s?.group === g ? [i < size / 2] : []));
      assert.notEqual(pos[0], pos[1], `${G} Gruppen: Erster und Zweiter in derselben Hälfte`);
    }
  }
});

test('Schweizer System: keine Wiederholung, höchstens ein Freilos', () => {
  for (const [n, rounds] of [[8, 5], [9, 5], [16, 5], [33, 6], [64, 7]]) {
    const t = make(n, { mode: 'schweizer', rounds });
    E.startTournament(t);
    const v = playAll(t);
    const pairs = v.matches.filter((m) => !m.bye).map((m) => [m.a.name, m.b.name].sort().join());
    assert.equal(new Set(pairs).size, pairs.length, `${n}`);
    const byes = v.matches.filter((m) => m.bye).map((m) => m.a.name);
    assert.equal(new Set(byes).size, byes.length);
    assert.equal(byes.length, n % 2 ? rounds : 0);
  }
});

test('Tabelle: Punkte, Differenz und direkter Vergleich', () => {
  const play = (tiebreak) => {
    const t = make(3, { mode: 'liga', tiebreak });
    E.startTournament(t);
    const score = { 'T1-T2': [1, 0], 'T1-T3': [0, 1], 'T2-T3': [5, 5] };
    for (const m of E.view(t).matches) {
      const s = score[`${m.a.name}-${m.b.name}`] ?? [...score[`${m.b.name}-${m.a.name}`]].reverse();
      E.setResult(t, m.id, { sa: s[0], sb: s[1] });
    }
    return E.view(t).tables[0].rows.map((r) => [r.name, r.pts, r.diff]);
  };
  assert.deepEqual(play('diff'), [['T3', 4, 1], ['T1', 3, 0], ['T2', 1, -1]]);

  // T1 und T2 punktgleich: T2 hat die bessere Differenz, T1 das direkte Duell gewonnen
  const t = make(4, { mode: 'liga', tiebreak: 'direkt' });
  E.startTournament(t);
  const score = { 'T1-T2': [1, 0], 'T1-T3': [0, 1], 'T1-T4': [1, 0], 'T2-T3': [9, 0], 'T2-T4': [9, 0], 'T3-T4': [0, 1] };
  for (const m of E.view(t).matches) {
    const s = score[`${m.a.name}-${m.b.name}`] ?? [...score[`${m.b.name}-${m.a.name}`]].reverse();
    E.setResult(t, m.id, { sa: s[0], sb: s[1] });
  }
  assert.equal(E.view(t).tables[0].rows[0].name, 'T1');
  E.applySettings(t, { tiebreak: 'diff' });
  assert.equal(E.view(t).tables[0].rows[0].name, 'T2');
});

test('Ergebniskorrektur ändert Folgespiele, aber keine schon gespielten', () => {
  const t = make(4, { mode: 'ko', thirdPlace: false });
  E.startTournament(t);
  const [s1, s2, fin] = t.matches.map((m) => m.id);
  E.setResult(t, s1, { sa: 1, sb: 0 });
  E.setResult(t, s1, { sa: 0, sb: 1 });
  E.setResult(t, s2, { sa: 1, sb: 0 });
  assert.equal(E.view(t).matches[2].a.name, 'T4');
  E.setResult(t, fin, { sa: 3, sb: 3, win: 'b' });
  assert.equal(E.view(t).podium[0], 'T2');
  assert.throws(() => E.setResult(t, s1, { sa: 1, sb: 0 }), E.UserError);
  assert.throws(() => E.clearResult(t, s1), E.UserError);
  assert.equal(E.view(t).podium[0], 'T2');
  E.setResult(t, s1, { sa: 2, sb: 5 }); // gleicher Sieger ist erlaubt
});

test('Ungültige Ergebnisse werden abgelehnt', () => {
  const ko = make(4, { mode: 'ko' });
  E.startTournament(ko);
  assert.throws(() => E.setResult(ko, 'm1', { sa: 1, sb: 1 }), /Sieger/);
  assert.throws(() => E.setResult(ko, 'm3', { sa: 1, sb: 0 }), /Teilnehmer/);
  for (const bad of [-1, 1.5, '2', null, NaN]) assert.throws(() => E.setResult(ko, 'm1', { sa: bad, sb: 0 }), E.UserError);
  const liga = make(4, { mode: 'liga', allowDraw: false });
  E.startTournament(liga);
  assert.throws(() => E.setResult(liga, 'm1', { sa: 1, sb: 1 }), /Unentschieden/);
});

test('Gleichstand: Los lässt sich von Hand ändern', () => {
  const t = make(4, { mode: 'liga' });
  E.startTournament(t);
  for (const m of t.matches) E.setResult(t, m.id, { sa: 1, sb: 1 });
  const rows = E.view(t).tables[0].rows;
  assert.ok(rows[1].tiedAbove);
  E.swapLot(t, rows[1].id);
  assert.equal(E.view(t).tables[0].rows[0].id, rows[1].id);
});

test('Tagesende verschiebt Spiele auf den nächsten Tag', () => {
  const t = make(8, { mode: 'liga', fields: ['1'], matchMin: 60, breakMin: 0, restMin: 0, dayEnd: '18:00' });
  E.startTournament(t);
  for (const m of t.matches) {
    const h = Number(m.time.slice(11, 13));
    assert.ok(h >= 10 && h <= 17, m.time);
  }
  assert.equal(new Set(t.matches.map((m) => m.time.slice(0, 10))).size, 4);
});

test('Kontaktdaten und offene Anmeldungen sind öffentlich nicht sichtbar', () => {
  const t = make(2);
  E.addParticipant(t, { name: 'Neu', contact: 'geheim@example.org', status: 'wartend' });
  assert.ok(!JSON.stringify(E.view(t)).includes('geheim'));
  assert.ok(!JSON.stringify(E.view(t)).includes('Neu'));
  assert.ok(JSON.stringify(E.view(t, true)).includes('geheim'));
});

test('Großer Spielplan bleibt schnell', () => {
  const t = make(64, { mode: 'liga', fields: ['1', '2', '3', '4'] });
  const start = performance.now();
  E.startTournament(t);
  assert.equal(t.matches.length, 2016);
  assert.ok(performance.now() - start < 3000);
});

test('Kein Teilnehmerlimit (0)', () => {
  const t = E.newTournament({ name: 'Offen', maxParticipants: 0 });
  assert.equal(t.maxParticipants, 0);
  for (let i = 0; i < 200; i++) E.addParticipant(t, { name: `Team ${i}` });
  assert.equal(t.participants.length, 200);
  E.applySettings(t, { name: 'Offen' });
  assert.equal(t.maxParticipants, 0, 'bleibt ohne Limit, wenn nichts mitgeschickt wird');
  E.applySettings(t, { maxParticipants: 300 });
  assert.equal(t.maxParticipants, 300);
  E.applySettings(t, { maxParticipants: 5000 });
  assert.equal(t.maxParticipants, 2048, 'technische Obergrenze');
  const u = E.newTournament({ name: 'Mit Limit', maxParticipants: 2 });
  E.addParticipant(u, { name: 'A' });
  E.addParticipant(u, { name: 'B' });
  assert.throws(() => E.addParticipant(u, { name: 'C' }), /Alle Plätze/);
});

test('Punkte-Turnier: Bestenliste, Gleichstand, Beenden', () => {
  const t = E.newTournament({ name: 'P', mode: 'punkte', pointRules: [{ name: 'Kill', points: 2 }, { name: 'Tod', points: -1 }, { name: 'Kill', points: 9 }] });
  assert.deepEqual(t.pointRules.map((r) => r.id), ['kill', 'tod', 'kill-2']);
  for (const n of ['A', 'B', 'C']) E.addParticipant(t, { name: n });
  E.startTournament(t);
  const id = (n) => t.participants.find((p) => p.name === n).id;
  E.addPoints(t, { participant: id('A'), rule: 'kill', count: 2 });
  E.addPoints(t, { participant: id('B'), rule: 'kill' });
  E.addPoints(t, { participant: id('B'), rule: 'kill' });
  E.addPoints(t, { participant: id('C'), rule: 'tod' });
  const { board } = E.leaderboard(t);
  assert.deepEqual(board.map((r) => [r.total, r.rank]), [[4, 1], [4, 1], [-1, 3]]);
  assert.equal(E.view(t).finished, false);
  E.closePoints(t, true);
  assert.equal(E.view(t).finished, true);
  assert.equal(E.view(t).podium.length, 3);
  E.resetTournament(t);
  assert.equal(t.pointLog.length, 0);
});

test('Lobby-Runden mit Verliererrunden', () => {
  const t = E.newTournament({ name: 'BW', mode: 'lobbys', maxParticipants: 0, pointRules: [{ name: 'Kill', points: 1 }] });
  for (let i = 1; i <= 32; i++) E.addParticipant(t, { name: `P${i}` });
  assert.throws(() => E.closeLobby(t, 'R1-A'), E.UserError);
  E.startTournament(t);
  let v = E.view(t, true).lobbys;
  // Der ganze Ablauf ist von Anfang an sichtbar
  assert.deepEqual(v.rounds.map((r) => [r.name, r.planned, r.lobbies.length]), [
    ['Runde 1', false, 4], ['Runde 2', true, 2], ['Verliererrunde 1', true, 2], ['Runde 3', true, 1],
    ['Verliererrunde 2', true, 2], ['Verliererrunde 3', true, 1], ['Verliererrunde 4', true, 1], ['Finale', true, 1]]);
  assert.ok(v.rounds[0].lobbies.every((l) => l.rows.length === 8));
  const lobbyA = t.lobby.rounds[0].lobbies[0];
  const last = lobbyA.pids.at(-1);
  // Punkte nur in der eigenen, offenen Lobby
  assert.throws(() => E.addPoints(t, { participant: last, rule: 'kill' }), E.UserError);
  assert.throws(() => E.addPoints(t, { participant: t.lobby.rounds[0].lobbies[1].pids[0], rule: 'kill', lobby: lobbyA.id }), E.UserError);
  E.addPoints(t, { participant: last, rule: 'kill', count: 5, lobby: lobbyA.id });
  E.closeLobby(t, lobbyA.id);
  assert.throws(() => E.addPoints(t, { participant: last, rule: 'kill', lobby: lobbyA.id }), E.UserError);
  v = E.view(t, true).lobbys;
  const rows = v.rounds[0].lobbies[0].rows;
  assert.equal(rows[0].id, last, 'meiste Punkte vorne');
  assert.deepEqual(rows.map((r) => r.result), ['weiter', 'weiter', 'weiter', 'weiter', 'runter', 'runter', 'runter', 'runter']);
  // Rückgängig öffnet die Lobby wieder
  E.undoLobby(t);
  assert.equal(t.lobby.rounds[0].lobbies[0].closed, false);
  // Alles durchspielen: Verlierer aus Runde 1 können über die Verliererrunden ins Finale
  const winners = new Set();
  for (let guard = 0; !t.closed && guard < 40; guard++) {
    for (const r of t.lobby.rounds) for (const l of r.lobbies) if (!l.closed) {
      E.addPoints(t, { participant: l.pids.at(-1), rule: 'kill', lobby: l.id });
      if (r.id === 'R1') winners.add(l.pids.at(-1));
      E.closeLobby(t, l.id);
    }
  }
  const out = E.view(t, true);
  assert.equal(out.finished, true);
  assert.equal(out.podium.length, 3);
  const final = t.lobby.rounds.find((r) => r.bracket === 'final').lobbies[0].pids;
  assert.equal(final.length, 8);
  const lowerIn = new Set(t.lobby.rounds.filter((r) => r.bracket === 'lower').flatMap((r) => r.lobbies.flatMap((l) => l.pids)));
  assert.ok(final.some((id) => lowerIn.has(id)), 'aus den Verliererrunden kommt jemand ins Finale');
  assert.throws(() => E.undoLobby({ ...t, lobby: { ...t.lobby, undo: [] } }), E.UserError);
});

test('Lobby-Runden ohne Verliererrunden und kleine Felder', () => {
  const small = E.newTournament({ name: 'S', mode: 'lobbys', pointRules: [{ name: 'Kill', points: 1 }] });
  for (let i = 1; i <= 6; i++) E.addParticipant(small, { name: `P${i}` });
  E.startTournament(small);
  assert.deepEqual(E.view(small).lobbys.rounds.map((r) => r.name), ['Finale'], 'passt alles in eine Lobby, ist es gleich das Finale');
  const t = E.newTournament({ name: 'O', mode: 'lobbys', lobbySize: 4, lobbyAdvance: 2, loserRounds: false, pointRules: [{ name: 'Kill', points: 1 }] });
  for (let i = 1; i <= 16; i++) E.addParticipant(t, { name: `P${i}` });
  E.startTournament(t);
  assert.deepEqual(E.view(t).lobbys.rounds.map((r) => [r.name, r.lobbies.length]), [['Runde 1', 4], ['Runde 2', 2], ['Finale', 1]]);
});
