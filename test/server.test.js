import { before, after, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { fakeSupabase } from '../testing/fake-supabase.js';
import { fakeSmtp } from '../testing/fake-smtp.js';

for (const kind of ['SQLite', 'Postgres']) describe(kind, () => {
  let pglite, socket, proc, base, auth, smtp;
  const mails = [];

  before(async () => {
    auth = await fakeSupabase();
    smtp = await fakeSmtp(mails);
    let url = '';
    if (kind === 'Postgres') {
      pglite = await PGlite.create();
      socket = new PGLiteSocketServer({ db: pglite, port: 54329, host: '127.0.0.1', maxConnections: 10 });
      await socket.start();
      url = 'postgresql://postgres:postgres@127.0.0.1:54329/postgres';
    }
    proc = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DB_FILE: ':memory:', DATABASE_URL: url, SETUP_CODE: '424242', SUPABASE_URL: auth.url, SUPABASE_PUBLISHABLE_KEY: 'test-key',
        SMTP_URL: `smtp://127.0.0.1:${smtp.address().port}`, KONTAKT_MAIL: 'team@example.org', KONTAKT_VON: '' },
    });
    base = await new Promise((resolve, reject) => {
      proc.stdout.on('data', (d) => { const m = /http:\/\/localhost:\d+/.exec(d); if (m) resolve(m[0].replace('localhost', '127.0.0.1')); });
      proc.stderr.on('data', (d) => process.stderr.write(d));
      proc.on('exit', () => reject(new Error('Server beendet')));
    });
  });
  after(async () => {
    const gone = new Promise((r) => proc.once('exit', r));
    proc.kill();
    await gone;
    await auth.close();
    smtp.close();
    await socket?.stop();
    await pglite?.close();
  });

  const client = (email) => async (method, url, body, headers = {}) => {
    const token = email && auth.login(email);
    const res = await fetch(base + url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    return { status: res.status, data: await res.json() };
  };
  const guest = client(null);
  const boss = client('boss@example.org');
  const anna = client('anna@example.org');
  const ben = client('ben@example.org');
  const T = '/api/turniere/sommer-cup-oe';

  test('Ohne Konto nur lesen, erster Betreiber per Code', async () => {
    const cfg = (await guest('GET', '/api/config')).data;
    assert.equal(cfg.setup, true);
    assert.equal(cfg.supabaseUrl, auth.url);
    assert.deepEqual(cfg.providers, ['email', 'discord'], 'Discord ist im Test-Supabase eingeschaltet');
    assert.equal((await guest('POST', '/api/turniere', { name: 'X' })).status, 401);
    assert.equal((await guest('GET', '/api/ich', null, { Authorization: 'Bearer erfunden-und-ungueltig-123' })).status, 401);
    assert.equal((await boss('POST', '/api/einrichten', { code: '000000' })).status, 403);
    assert.equal((await boss('POST', '/api/einrichten', { code: '424242' })).status, 200);
    assert.equal((await anna('POST', '/api/einrichten', { code: '424242' })).status, 403);
    assert.equal((await boss('GET', '/api/ich')).data.role, 'betreiber');
    assert.equal((await anna('GET', '/api/ich')).data.role, 'nutzer');
    assert.equal((await guest('GET', '/api/config')).data.setup, false);
  });

  test('Jeder mit Konto legt an, nur der Besitzer verwaltet', async () => {
    const r = await anna('POST', '/api/turniere', { name: 'Sommer-Cup Ö', mode: 'ko', category: 'gaming', game: 'Rocket League', variant: '2 gegen 2', scoreLabel: 'Tore', teamSize: 2, maxParticipants: 4 });
    assert.equal(r.data.slug, 'sommer-cup-oe');
    assert.equal((await guest('GET', T)).status, 404, 'Entwurf ist unsichtbar');
    assert.equal((await ben('GET', T)).status, 404);
    assert.deepEqual((await guest('GET', '/api/turniere')).data, []);
    const own = (await anna('GET', T)).data;
    assert.equal(own.canManage, true);
    assert.equal(own.sport, 'Rocket League · 2 gegen 2');
    assert.equal(own.category, 'gaming');
    assert.equal(own.owner, 'anna');
    assert.equal((await ben('PUT', T, { name: 'Gekapert' })).status, 403);
    assert.equal((await ben('DELETE', T)).status, 403);
    assert.equal((await boss('PUT', T, { visible: true, regOpen: true })).status, 200, 'Betreiber darf alles');
    assert.equal((await guest('GET', T)).data.name, 'Sommer-Cup Ö');
    assert.equal((await guest('GET', '/api/turniere')).data[0].category, 'gaming');
    assert.deepEqual((await anna('GET', '/api/meine')).data.map((t) => t.slug), ['sommer-cup-oe']);
    assert.deepEqual((await ben('GET', '/api/meine')).data, []);
  });

  test('Anmeldung und Kontaktdaten', async () => {
    assert.equal((await guest('POST', T + '/anmelden', { name: 'Adler' })).status, 400);
    assert.equal((await guest('POST', T + '/anmelden', { name: 'Adler', contact: 'a@example.org' })).status, 200);
    const pub = JSON.stringify((await guest('GET', T)).data);
    assert.ok(!pub.includes('a@example.org') && !pub.includes('Adler'));
    const p = (await anna('GET', T)).data.participants[0];
    assert.equal(p.contact, 'a@example.org');
    await anna('PUT', `${T}/teilnehmer/${p.id}`, { status: 'bestaetigt' });
    assert.equal((await anna('POST', T + '/teilnehmer', { names: ['B', 'C', 'D', 'E'] })).status, 400);
    assert.equal((await anna('GET', T)).data.participants.length, 1, 'abgelehnte Liste wird nicht halb gespeichert');
    assert.equal((await anna('POST', T + '/teilnehmer', { names: ['B', 'C', 'D'] })).status, 200);
  });

  test('Helfer tragen nur Ergebnisse ein', async () => {
    assert.equal((await anna('POST', T + '/helfer', { who: 'niemand@example.org' })).status, 404);
    assert.equal((await anna('POST', T + '/helfer', { who: 'BEN@example.org' })).status, 200);
    assert.equal((await anna('POST', T + '/helfer', { who: 'ben' })).status, 400, 'schon eingetragen');
    assert.equal((await anna('POST', T + '/start')).status, 200);
    const url = `${T}/spiele/m1/ergebnis`;
    assert.equal((await guest('PUT', url, { sa: 1, sb: 0 })).status, 401);
    assert.equal((await ben('PUT', url, { sa: 1, sb: 1 })).status, 400);
    assert.equal((await ben('PUT', url, { sa: 2, sb: 0 })).status, 200);
    assert.equal((await guest('GET', T)).data.matches[0].sa, 2);
    assert.equal((await ben('POST', T + '/zuruecksetzen')).status, 403);
    assert.equal((await ben('PUT', `${T}/spiele/m1/termin`, { field: 'X' })).status, 403);
    const view = (await ben('GET', T)).data;
    assert.equal(view.canScore, true);
    assert.equal(view.canManage, false);
    assert.ok(!JSON.stringify(view).includes('a@example.org'), 'Helfer sehen keine Kontaktdaten');
    assert.equal((await ben('GET', '/api/meine')).data[0].helping, true);
    const benId = (await anna('GET', T)).data.helpers[0].id;
    await anna('DELETE', `${T}/helfer/${benId}`);
    assert.equal((await ben('PUT', url, { sa: 3, sb: 0 })).status, 403);
  });

  test('Spieleliste: lesen für alle, ändern nur Betreiber', async () => {
    const cat = (await guest('GET', '/api/katalog')).data;
    assert.ok(cat.irl.some((g) => g.name === 'Fußball'));
    assert.ok(cat.gaming.some((g) => g.name === 'Counter-Strike 2'));
    assert.equal((await anna('PUT', '/api/katalog', cat)).status, 403);
    const changed = { irl: [{ name: 'Boule', variants: [{ name: 'Triplette', entrant: 'teams', teamSize: 3, score: 'Punkte', mode: 'unsinn', minutes: 9999 }] }, { name: 'boule' }], gaming: 'kaputt' };
    const saved = (await boss('PUT', '/api/katalog', changed)).data;
    assert.deepEqual(saved, { irl: [{ name: 'Boule', hidden: false, icon: '🏆', image: '', variants: [{ name: 'Triplette', entrant: 'teams', teamSize: 3, score: 'Punkte', draw: false, minutes: 600, mode: 'gruppen' }], points: [{ id: 'sieg', name: 'Sieg', points: 3 }, { id: 'unentschieden', name: 'Unentschieden', points: 1 }, { id: 'teilnahme', name: 'Teilnahme', points: 1 }] }], gaming: [] });
    assert.deepEqual((await guest('GET', '/api/katalog')).data, saved);
    assert.ok((await boss('DELETE', '/api/katalog')).data.irl.length > 5);
    const std = (await guest('GET', '/api/katalog/standard')).data;
    for (const name of ['Minecraft', 'Bopl Battle', 'One-Armed Robber', 'Shred a Billion', 'theHunter: Call of the Wild', 'Ghillie Wars', 'Lethal Company']) {
      assert.ok(std.gaming.some((g) => g.name === name && g.variants.length > 0), name);
    }
    assert.equal((await anna('GET', '/api/statistik')).status, 403);
    const st = (await boss('GET', '/api/statistik')).data;
    assert.equal(st.tournaments, 1);
    assert.equal(st.running, 1);
    assert.equal(st.users, 3);
    assert.deepEqual(st.topGames, [{ name: 'Rocket League', count: 1 }]);
  });

  test('Betreiber verwalten Rollen und Website', async () => {
    const users = (await boss('GET', '/api/nutzer')).data;
    assert.equal(users.length, 3);
    assert.equal((await anna('GET', '/api/nutzer')).status, 403);
    const benId = users.find((u) => u.email === 'ben@example.org').id;
    assert.equal((await boss('PUT', `/api/nutzer/${benId}`, { role: 'betreiber' })).status, 200);
    assert.equal((await ben('GET', '/api/ich')).data.role, 'betreiber');
    const bossId = users.find((u) => u.email === 'boss@example.org').id;
    assert.equal((await boss('PUT', `/api/nutzer/${bossId}`, { role: 'nutzer' })).status, 400);
    assert.equal((await ben('PUT', `/api/nutzer/${benId}`, { role: 'nutzer' })).status, 400);
    assert.equal((await boss('PUT', `/api/nutzer/${benId}`, { role: 'nutzer' })).status, 200);
    assert.equal((await boss('PUT', '/api/website', { siteName: 'Mein Cup', impressum: 'Zeile\u0000 1' })).status, 200);
    assert.equal((await guest('GET', '/api/config')).data.siteName, 'Mein Cup');
    assert.equal((await anna('PUT', '/api/ich', { name: 'Anna B.' })).status, 200);
    assert.equal((await guest('GET', T)).data.owner, 'Anna B.');
  });

  test('Fremde Websites können nichts auslösen', async () => {
    assert.equal((await anna('POST', T + '/zuruecksetzen', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await anna('POST', T + '/zuruecksetzen', {}, { 'Content-Type': 'text/plain' })).status, 415);
  });

  test('Live-Verbindung meldet Änderungen', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}${T}/live`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    await reader.read();
    await anna('PUT', T, { place: 'Halle' });
    assert.match(new TextDecoder().decode((await reader.read()).value), /neu/);
    ctrl.abort();
  });

  test('Keine Dateien außerhalb von public', async () => {
    for (const u of ['/%2e%2e/server.js', '/..%2fserver.js', '/..%5cserver.js', '/../package.json', '/verwaltung/../../.env']) {
      const body = await (await fetch(base + u)).text();
      assert.ok(!body.includes('DatabaseSync') && !body.includes('"scripts"') && !body.includes('DATABASE_URL'), u);
    }
  });

  test('Gleichzeitige Anmeldungen gehen nicht verloren', async () => {
    await anna('POST', '/api/turniere', { name: 'Andrang', visible: true, regOpen: true, maxParticipants: 10 });
    const all = await Promise.all(Array.from({ length: 15 }, (_, i) => guest('POST', '/api/turniere/andrang/anmelden', { name: 'N' + i, contact: 'x' })));
    assert.equal(all.filter((r) => r.status === 200).length, 10);
    assert.equal((await anna('GET', '/api/turniere/andrang')).data.participants.length, 10);
    assert.equal((await ben('POST', '/api/turniere', { name: 'Andrang' })).data.slug, 'andrang-2');
    assert.equal((await anna('DELETE', '/api/turniere/andrang')).status, 200);
    assert.equal((await anna('DELETE', '/api/turniere/andrang')).status, 404);
  });

  test('Fällt Supabase aus, bleibt die Zuschauerseite erreichbar', async () => {
    const token = auth.login('neu@example.org');
    auth.setDown(true);
    try {
      const res = await fetch(base + T, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 200);
      const res2 = await fetch(base + '/api/meine', { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(res2.status, 503);
    } finally { auth.setDown(false); }
  });

  test('Discord verbinden: Name im Konto, nur für Teammitglieder sichtbar', async () => {
    const dora = client('dora@example.org');
    let me = (await dora('GET', '/api/ich')).data;
    assert.equal(me.discord, '');
    auth.linkDiscord('dora@example.org', 'Dora Daring');
    await dora('PUT', '/api/ich', {});
    me = (await dora('GET', '/api/ich')).data;
    assert.equal(me.discord, 'Dora Daring · doradaring');
    await dora('POST', '/api/teams', { name: 'Discordia' });
    assert.equal((await dora('GET', '/api/teams/discordia')).data.members[0].discord, 'Dora Daring · doradaring');
    assert.equal((await guest('GET', '/api/teams/discordia')).data.members[0].discord, undefined, 'Öffentlichkeit sieht keinen Discord-Namen');
    assert.equal((await ben('GET', '/api/teams/discordia')).data.members[0].discord, undefined);
  });

  test('Private Turniere: Beitritt nur mit Turniercode und Konto, Teams und Einzelspieler', async () => {
    const { slug } = (await anna('POST', '/api/turniere', { name: 'Geheimrunde', entrant: 'beides', teamSize: 2, visible: false, regOpen: true })).data;
    const U = `/api/turniere/${slug}`;
    const view = (await anna('GET', U)).data;
    assert.equal(view.entrant, 'beides');
    assert.match(view.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal((await guest('GET', U)).status, 404);
    assert.equal((await ben('GET', U)).status, 404, 'ohne Code unsichtbar');
    assert.equal((await ben('POST', U + '/selbstanmeldung')).status, 404);
    assert.equal((await guest('POST', '/api/turniercode', { code: view.code })).status, 401, 'nur mit Konto');
    assert.equal((await ben('POST', '/api/turniercode', { code: 'AAAA-AAAA' })).status, 404);
    const joined = await ben('POST', '/api/turniercode', { code: `${view.code.slice(0, 4)}-${view.code.slice(4).toLowerCase()}` });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.slug, slug);
    assert.equal((await ben('GET', U)).status, 200);
    assert.ok((await ben('GET', '/api/meine')).data.some((t) => t.slug === slug));
    assert.equal((await ben('POST', U + '/selbstanmeldung')).status, 200, 'Einzelspieler erlaubt');
    assert.equal((await guest('GET', '/api/turniere')).data.some((t) => t.slug === slug), false);
    // Neuer Code: alter gilt nicht mehr, Beigetretene bleiben drin
    const fresh = (await anna('POST', U + '/code')).data.code;
    assert.notEqual(fresh, view.code);
    assert.equal((await client('carl@example.org')('POST', '/api/turniercode', { code: view.code })).status, 404);
    assert.equal((await ben('GET', U)).status, 200);
    assert.equal((await ben('POST', U + '/code')).status, 403);
  });

  test('Teams: Rollen, Rechte und Mitglieder', async () => {
    const carl = client('carl@example.org');
    await carl('GET', '/api/ich');
    const created = await anna('POST', '/api/teams', { name: 'Nordlichter', tag: 'nl', links: { discord: 'discord.gg/abc', website: 'javascript:alert(1)' } });
    assert.equal(created.status, 400, 'ungültiger Link');
    const team = (await anna('POST', '/api/teams', { name: 'Nordlichter', tag: 'nl', links: { discord: 'discord.gg/abc' } })).data;
    assert.equal(team.id, 'nordlichter');
    const U = '/api/teams/nordlichter';
    let v = (await guest('GET', U)).data;
    assert.equal(v.tag, 'NL');
    assert.equal(v.links.discord, 'https://discord.gg/abc');
    assert.equal(v.members[0].role, 'captain');
    assert.deepEqual(v.roles.map((r) => r.id), ['captain', 'manager', 'sponsor', 'member']);
    assert.equal((await ben('PUT', U, { name: 'Gekapert' })).status, 403);
    assert.equal((await anna('POST', U + '/mitglieder', { who: 'ben@example.org', role: 'manager' })).status, 200);
    assert.equal((await anna('POST', U + '/mitglieder', { who: 'carl@example.org' })).status, 200);
    v = (await ben('GET', U)).data;
    assert.ok(v.myPerms.includes('einladen') && !v.myPerms.includes('rechte'));
    const carlId = v.members.find((m) => m.name === 'carl').id;
    const benId = v.members.find((m) => m.name === 'ben').id;
    // Manager darf niemanden zum Captain machen (Captain darf mehr)
    assert.equal((await ben('PUT', `${U}/mitglieder/${carlId}`, { role: 'captain' })).status, 400);
    assert.equal((await ben('PUT', `${U}/mitglieder/${carlId}`, { role: 'sponsor' })).status, 200);
    assert.equal((await carl('PUT', U, { name: 'X' })).status, 403);
    // Captain gibt Sponsoren in diesem Team das Recht zum Bearbeiten
    assert.equal((await ben('PUT', U + '/rechte', { perms: { sponsor: ['bearbeiten'] } })).status, 403, 'Manager hat kein Rechte-Recht');
    assert.equal((await anna('PUT', U + '/rechte', { perms: { sponsor: ['bearbeiten'] } })).status, 200);
    assert.equal((await carl('PUT', U, { description: 'Wir sind laut' })).status, 200);
    // Betreiber ändert die Vorgaben des Servers: neue Rolle "Coach"
    const roles = (await guest('GET', '/api/teamrollen')).data;
    assert.equal((await anna('PUT', '/api/teamrollen', { roles })).status, 403);
    const next = (await boss('PUT', '/api/teamrollen', { roles: [...roles, { name: 'Coach', perms: ['anmelden', 'unsinn'] }] })).data;
    assert.deepEqual(next.at(-1), { id: 'coach', name: 'Coach', perms: ['anmelden'] });
    assert.equal((await carl('DELETE', `${U}/mitglieder/${benId}`)).status, 403);
    assert.equal((await carl('DELETE', `${U}/mitglieder/${carlId}`)).status, 200, 'selbst austreten');
    assert.equal((await anna('DELETE', `${U}/mitglieder/${(await anna('GET', '/api/ich')).data.id}`)).status, 400, 'Gründer bleibt');
    assert.equal((await ben('DELETE', U)).status, 403);
    assert.equal((await anna('GET', '/api/meineteams')).data[0].role, 'captain');
  });

  test('Beitrittsanfragen und Beitrittscodes', async () => {
    const dana = client('dana@example.org');
    const danaId = (await dana('GET', '/api/ich')).data.id;
    await anna('POST', '/api/teams', { name: 'Codeknacker' });
    const U = '/api/teams/codeknacker';
    // Anfrage stellen, sehen, annehmen
    assert.equal((await dana('POST', U + '/anfrage', { message: 'Ich spiele gern mit!' })).status, 200);
    assert.equal((await dana('POST', U + '/anfrage', {})).status, 400, 'doppelt');
    assert.equal((await dana('GET', U)).data.myRequest, true);
    assert.deepEqual((await guest('GET', U)).data.requests, [], 'Fremde sehen keine Anfragen');
    const req = (await anna('GET', U)).data.requests;
    assert.equal(req[0].message, 'Ich spiele gern mit!');
    assert.equal((await dana('POST', `${U}/anfragen/${danaId}`, { accept: true })).status, 403);
    assert.equal((await anna('POST', `${U}/anfragen/${danaId}`, { accept: true })).status, 200);
    assert.ok((await anna('GET', U)).data.members.some((m) => m.id === danaId && m.role === 'member'));
    assert.equal((await dana('POST', U + '/anfrage', {})).status, 400, 'schon Mitglied');
    // Anfragen schließen
    await anna('PUT', U, { requestsOpen: false });
    assert.equal((await ben('POST', U + '/anfrage', {})).status, 400);
    // Codes: Member darf keine erstellen, Captain schon
    assert.equal((await dana('POST', U + '/codes', {})).status, 403);
    const code = (await anna('POST', U + '/codes', { role: 'sponsor', uses: 1, days: 3 })).status;
    assert.equal(code, 200);
    const c = (await anna('GET', U)).data.codes[0];
    assert.match(c.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(c.left, 1);
    assert.equal((await dana('GET', U)).data.codes, undefined, 'Member sieht keine Codes');
    assert.equal((await ben('POST', '/api/beitreten', { code: 'falsch' })).status, 400);
    const joined = await ben('POST', '/api/beitreten', { code: `${c.code.slice(0, 4)}-${c.code.slice(4).toLowerCase()}` });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.id, 'codeknacker');
    const benId = (await ben('GET', '/api/ich')).data.id;
    assert.equal((await anna('GET', U)).data.members.find((m) => m.id === benId).role, 'sponsor');
    assert.equal((await anna('GET', U)).data.codes.length, 0, 'einmaliger Code ist verbraucht');
    // Unbegrenzter Code, wieder löschen
    await anna('POST', U + '/codes', {});
    const c2 = (await anna('GET', U)).data.codes[0];
    assert.equal(c2.left, null);
    assert.equal((await anna('DELETE', `${U}/codes/${c2.code}`)).status, 200);
    assert.equal((await ben('POST', '/api/beitreten', { code: c2.code })).status, 400);
    // Teamliste enthält Beschreibung und Anfrage-Status für die Suche
    const list = (await guest('GET', '/api/teams')).data;
    assert.equal(list.find((x) => x.id === 'codeknacker').requestsOpen, false);
  });

  test('Mit Team zum Turnier anmelden', async () => {
    const ids = { anna: (await anna('GET', '/api/ich')).data.id, ben: (await ben('GET', '/api/ich')).data.id };
    await anna('POST', '/api/turniere', { name: 'Team Cup', visible: true, regOpen: true, teamSize: 2, maxParticipants: 8 });
    const C = '/api/turniere/team-cup';
    assert.equal((await anna('POST', C + '/teamanmeldung', { team: 'nordlichter', players: [ids.anna, ids.ben, 'fremd'] })).status, 400);
    assert.equal((await anna('POST', C + '/teamanmeldung', { team: 'nordlichter', players: [] })).status, 400);
    assert.equal((await anna('POST', C + '/teamanmeldung', { team: 'nordlichter', players: [ids.anna, ids.ben] })).status, 200);
    assert.equal((await ben('POST', C + '/teamanmeldung', { team: 'nordlichter', players: [ids.ben] })).status, 400, 'schon angemeldet');
    const pub = (await guest('GET', C)).data;
    assert.equal(pub.participants.length, 0, 'wartet auf Bestätigung');
    const own = (await anna('GET', C)).data;
    assert.equal(own.participants[0].team, 'nordlichter');
    assert.deepEqual(own.participants[0].players, ['Anna B.', 'ben']);
    assert.equal(own.mine.length, 1);
    assert.equal((await ben('GET', C)).data.mine[0].own, false);
    assert.equal((await anna('POST', C + '/selbstanmeldung')).status, 400, 'Teamturnier');
    assert.equal((await anna('DELETE', `${C}/anmeldung/${own.mine[0].id}`)).status, 200);
    await anna('POST', '/api/turniere', { name: 'Solo Cup', visible: true, regOpen: true, entrant: 'spieler' });
    assert.equal((await ben('POST', '/api/turniere/solo-cup/selbstanmeldung')).status, 200);
    assert.equal((await ben('POST', '/api/turniere/solo-cup/selbstanmeldung')).status, 400);
    assert.ok((await ben('GET', '/api/meine')).data.some((t) => t.slug === 'solo-cup'));
  });

  test('Server-Manager bekommen nur freigegebene Bereiche', async () => {
    const benId = (await ben('GET', '/api/ich')).data.id;
    const annaId = (await anna('GET', '/api/ich')).data.id;
    await boss('PUT', `/api/nutzer/${benId}`, { role: 'manager' });
    let me = (await ben('GET', '/api/ich')).data;
    assert.equal(me.role, 'manager');
    assert.deepEqual(me.modules, ['uebersicht']);
    assert.equal((await ben('GET', '/api/statistik')).status, 200);
    assert.equal((await ben('PUT', '/api/katalog', {})).status, 403);
    assert.equal((await ben('GET', '/api/managerrechte')).status, 403);
    await boss('PUT', '/api/managerrechte', { modules: ['uebersicht', 'nutzer', 'turniere', 'quatsch'] });
    me = (await ben('GET', '/api/ich')).data;
    assert.deepEqual(me.modules, ['uebersicht', 'nutzer', 'turniere']);
    assert.equal((await ben('PUT', '/api/turniere/solo-cup', { place: 'Halle 2' })).status, 200, 'Turniere anderer verwalten');
    assert.equal((await ben('PUT', `/api/nutzer/${annaId}`, { role: 'betreiber' })).status, 403);
    assert.equal((await ben('PUT', `/api/nutzer/${annaId}`, { role: 'manager' })).status, 200);
    assert.equal((await ben('PUT', `/api/nutzer/${annaId}`, { role: 'nutzer' })).status, 200);
    await boss('PUT', `/api/nutzer/${benId}`, { role: 'nutzer' });
    assert.equal((await ben('GET', '/api/statistik')).status, 403);
  });

  test('Bilder hochladen, Avatar und Spiel-Symbole', async () => {
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5b5a5e00000000049454e44ae426082', 'hex').toString('base64');
    assert.equal((await anna('POST', '/api/bilder', { data: 'data:image/png;base64,' + Buffer.from('<svg/>').toString('base64') })).status, 400);
    assert.equal((await anna('POST', '/api/bilder', { data: 'data:image/svg+xml;base64,PHN2Zy8+' })).status, 400);
    const { id } = (await anna('POST', '/api/bilder', { data: png })).data;
    assert.match(id, /^[a-f0-9]{32}$/);
    const res = await fetch(`${base}/bild/${id}`);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`${base}/bild/../server.js`)).status !== 200 || !(await (await fetch(`${base}/bild/../server.js`)).text()).includes('DatabaseSync'), true);
    assert.equal((await ben('PUT', '/api/ich', { avatar: id })).status, 400, 'fremdes Bild');
    assert.equal((await anna('PUT', '/api/ich', { avatar: id })).status, 200);
    assert.equal((await anna('GET', '/api/ich')).data.avatar, id);
    assert.equal((await anna('PUT', '/api/teams/nordlichter', { logo: id })).status, 200);
    assert.equal((await guest('GET', '/api/teams')).data.find((x) => x.id === 'nordlichter').logo, id);
    const list = (await guest('GET', '/api/turniere')).data;
    assert.ok(list.every((t) => t.icon));
    // Steam-Bilder nur für Spiele aus der Liste
    assert.equal((await fetch(`${base}/spielbild/steam/123`)).status, 404);
    assert.equal((await fetch(`${base}/spielbild/web/unbekannt`)).status, 404);
    const cat = (await guest('GET', '/api/katalog')).data;
    assert.ok(cat.gaming.some((g) => g.name === 'Schach (Chess.com)' && g.image === 'web:chesscom'));
    assert.ok(!cat.gaming.some((g) => g.name === 'Schach online'));
    assert.equal(cat.gaming.find((g) => g.name === 'Lethal Company')?.image ?? 'steam:1966720', 'steam:1966720');
  });

  test('E-Mail und Discord bekommt die Turnierleitung nur mit Freigabe', async () => {
    const carl = client('carl@example.org');
    const dora = client('dora@example.org');
    if (!(await dora('GET', '/api/ich')).data.discord) auth.linkDiscord('dora@example.org', 'Dora DC');
    const doraDiscord = (await dora('GET', '/api/ich')).data.discord;
    assert.ok(doraDiscord);
    await anna('POST', '/api/turniere', { name: 'Freigabe Cup', visible: true, regOpen: true, entrant: 'spieler' });
    const F = '/api/turniere/freigabe-cup';
    assert.equal((await ben('POST', F + '/selbstanmeldung')).status, 200);
    assert.equal((await carl('POST', F + '/selbstanmeldung', { shareEmail: true })).status, 200);
    assert.equal((await dora('POST', F + '/selbstanmeldung', { shareEmail: 'ja', shareDiscord: true })).status, 200);
    const list = (await anna('GET', F)).data.participants;
    const by = (n) => list.find((x) => x.name === n);
    assert.equal(by('ben').contact, '', 'Standard: nichts weitergeben');
    assert.equal(by('ben').discord, undefined);
    assert.equal(by('carl').contact, 'carl@example.org');
    assert.equal(by('dora').contact, '', 'nur true zählt als Freigabe');
    assert.equal(by('dora').discord, doraDiscord);
    const pub = JSON.stringify((await guest('GET', F)).data);
    assert.ok(!pub.includes('carl@example.org') && !pub.includes(doraDiscord));
  });

  test('Automatische Bestätigung', async () => {
    await anna('POST', '/api/turniere', { name: 'Auto Cup', visible: true, regOpen: true, autoConfirm: true, entrant: 'beides' });
    const A = '/api/turniere/auto-cup';
    assert.equal((await guest('GET', A)).data.autoConfirm, true);
    assert.equal((await guest('POST', A + '/anmelden', { name: 'Gast', contact: 'g@example.org' })).status, 200);
    assert.equal((await ben('POST', A + '/selbstanmeldung')).status, 200);
    assert.deepEqual((await guest('GET', A)).data.participants.map((x) => x.name).sort(), ['Gast', 'ben'], 'sofort öffentlich sichtbar');
    assert.equal((await anna('PUT', A, { autoConfirm: false })).status, 200);
    assert.equal((await client('carl@example.org')('POST', A + '/selbstanmeldung')).status, 200);
    const list = (await anna('GET', A)).data.participants;
    assert.equal(list.find((x) => x.name === 'carl').status, 'wartend');
    assert.equal(list.find((x) => x.name === 'ben').status, 'bestaetigt');
  });

  test('Lobby-Runden: Punkte pro Lobby, Abschließen und Rückgängig', async () => {
    await anna('POST', '/api/turniere', { name: 'Bedwars Solo', category: 'gaming', game: 'Minecraft', mode: 'lobbys', lobbySize: 4, lobbyAdvance: 2, visible: true, maxParticipants: 0 });
    const B = '/api/turniere/bedwars-solo';
    assert.equal((await anna('POST', B + '/teilnehmer', { names: Array.from({ length: 8 }, (_, i) => `S${i + 1}`) })).status, 200);
    assert.equal((await anna('POST', B + '/start')).status, 200);
    let t = (await guest('GET', B)).data;
    assert.deepEqual(t.lobbys.rounds.map((r) => r.name), ['Runde 1', 'Runde 2', 'Verliererrunde 1', 'Verliererrunde 2', 'Finale']);
    const [a] = t.lobbys.rounds[0].lobbies;
    const top = a.rows[3].id;
    assert.equal((await anna('POST', B + '/punkte', { participant: top, rule: 'kill', count: 2 })).status, 400, 'ohne Lobby geht es nicht');
    const dora = client('dora@example.org');
    await dora('GET', '/api/ich');
    assert.equal((await anna('POST', B + '/helfer', { who: 'dora@example.org' })).status, 200);
    assert.equal((await dora('POST', B + '/punkte', { participant: top, rule: 'kill', count: 2, lobby: a.id })).status, 200);
    assert.equal((await dora('POST', `${B}/lobbys/${a.id}/abschliessen`)).status, 200, 'Helfer schließen Lobbys ab');
    t = (await guest('GET', B)).data;
    assert.equal(t.lobbys.rounds[0].lobbies[0].rows[0].id, top);
    assert.equal(t.lobbys.rounds[0].lobbies[0].rows[0].result, 'weiter');
    assert.equal((await dora('POST', B + '/lobbys/rueckgaengig')).status, 403, 'Rückgängig nur für die Leitung');
    assert.equal((await anna('POST', B + '/lobbys/rueckgaengig')).status, 200);
    t = (await guest('GET', B)).data;
    assert.equal(t.lobbys.rounds[0].lobbies[0].closed, false);
  });

  test('Punkte für Aktionen und Bestenliste', async () => {
    const cat = (await guest('GET', '/api/katalog')).data;
    const mc = cat.gaming.find((g) => g.name === 'Minecraft').points;
    assert.ok(mc.some((r) => r.name === 'Bett zerstört' && r.points === 5));
    assert.ok(cat.irl.every((g) => g.points.length > 0), 'jedes Spiel hat Standard-Punkte');
    // Ohne eigene Liste übernimmt das Turnier die Standard-Punkte des Spiels
    await anna('POST', '/api/turniere', { name: 'Bedwars Nacht', category: 'gaming', game: 'Minecraft', mode: 'punkte', visible: true, regOpen: true, autoConfirm: true, entrant: 'beides' });
    const B = '/api/turniere/bedwars-nacht';
    let t = (await anna('GET', B)).data;
    assert.deepEqual(t.pointRules.map((r) => r.name), mc.map((r) => r.name));
    // Eigene Punkte pro Turnier
    const rules = t.pointRules.map((r) => (r.id === 'kill' ? { ...r, points: 2 } : r));
    assert.equal((await anna('PUT', B, { pointRules: rules })).status, 200);
    assert.equal((await anna('POST', B + '/punkte', { participant: 'x', rule: 'kill' })).status, 400, 'erst nach dem Start');
    await ben('POST', B + '/selbstanmeldung');
    await client('carl@example.org')('POST', B + '/selbstanmeldung');
    assert.equal((await anna('POST', B + '/start')).status, 200);
    t = (await anna('GET', B)).data;
    assert.equal(t.matches.length, 0);
    const id = (n) => t.participants.find((x) => x.name === n).id;
    assert.equal((await ben('POST', B + '/punkte', { participant: id('ben'), rule: 'kill' })).status, 403, 'nur Leitung und Helfer');
    const dora = client('dora@example.org');
    assert.equal((await anna('POST', B + '/helfer', { who: 'dora@example.org' })).status, 200);
    assert.equal((await dora('POST', B + '/punkte', { participant: id('ben'), rule: 'kill', count: 3 })).status, 200);
    assert.equal((await anna('POST', B + '/punkte', { participant: id('carl'), rule: 'bett-zerstoert' })).status, 200);
    assert.equal((await anna('POST', B + '/punkte', { participant: id('carl'), rule: 'gibts-nicht' })).status, 400);
    let pub = (await guest('GET', B)).data.points;
    assert.deepEqual(pub.board.map((r) => [r.name, r.total, r.rank]), [['ben', 6, 1], ['carl', 5, 2]]);
    assert.equal(pub.board[0].counts.kill, 3);
    assert.equal(pub.recent[0].by, undefined, 'Zuschauer sehen nicht, wer eingetragen hat');
    assert.equal((await anna('GET', B)).data.points.recent[0].by, (await anna('GET', '/api/ich')).data.name);
    // Rückgängig machen
    assert.equal((await anna('DELETE', `${B}/punkte/${pub.recent[1].id}`)).status, 200);
    pub = (await guest('GET', B)).data.points;
    assert.deepEqual(pub.board.map((r) => [r.name, r.total]), [['carl', 5], ['ben', 0]]);
    // Beenden: Podium aus der Bestenliste
    assert.equal((await dora('POST', B + '/beenden')).status, 403, 'nur die Leitung beendet');
    assert.equal((await anna('POST', B + '/beenden')).status, 200);
    t = (await guest('GET', B)).data;
    assert.equal(t.finished, true);
    assert.deepEqual(t.podium, ['carl', 'ben']);
    assert.equal((await anna('POST', B + '/punkte', { participant: id('ben'), rule: 'kill' })).status, 400, 'beendet');
  });

  test('Punkte in Teamturnieren mit Spielplan, pro Spieler', async () => {
    await anna('POST', '/api/turniere', { name: 'CS Abend', category: 'gaming', game: 'Counter-Strike 2', mode: 'ko', visible: true, regOpen: true, autoConfirm: true, pointsOn: true, teamSize: 2 });
    const C = '/api/turniere/cs-abend';
    const ids = { anna: (await anna('GET', '/api/ich')).data.id, ben: (await ben('GET', '/api/ich')).data.id };
    assert.equal((await anna('POST', C + '/teamanmeldung', { team: 'nordlichter', players: [ids.anna, ids.ben] })).status, 200);
    await anna('POST', C + '/teilnehmer', { names: ['Gegner'] });
    await anna('POST', C + '/start');
    const t = (await anna('GET', C)).data;
    assert.ok(t.matches.length > 0, 'Spielplan bleibt');
    const team = t.participants.find((x) => x.team === 'nordlichter');
    assert.equal((await anna('POST', C + '/punkte', { participant: team.id, player: 'ben', rule: 'kill', count: 2 })).status, 200);
    assert.equal((await anna('POST', C + '/punkte', { participant: team.id, player: 'Fremder', rule: 'kill' })).status, 400);
    const pts = (await guest('GET', C)).data.points;
    assert.equal(pts.board.find((r) => r.id === team.id).total, 4);
    assert.deepEqual(pts.players.map((r) => [r.name, r.team, r.total]), [['ben', team.name, 4]]);
  });

  test('Konto löschen', async () => {
    const eve = client('eve@example.org');
    const eveId = (await eve('GET', '/api/ich')).data.id;
    const benId = (await ben('GET', '/api/ich')).data.id;
    await eve('POST', '/api/turniere', { name: 'Eves Cup', visible: true });
    assert.equal((await eve('POST', '/api/turniere/freigabe-cup/selbstanmeldung', { shareEmail: true })).status, 200);
    await eve('POST', '/api/teams', { name: 'Eves Team', tag: 'EVE' });
    assert.equal((await eve('POST', '/api/teams/eves-team/mitglieder', { who: 'ben@example.org' })).status, 200);
    await eve('POST', '/api/teams', { name: 'Eve allein' });
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5b5a5e00000000049454e44ae426082', 'hex').toString('base64');
    const avatarId = (await eve('POST', '/api/bilder', { data: png })).data.id;
    const logoId = (await eve('POST', '/api/bilder', { data: png })).data.id;
    await eve('PUT', '/api/ich', { avatar: avatarId });
    await eve('PUT', '/api/teams/eves-team', { logo: logoId });

    assert.equal((await eve('DELETE', '/api/ich', {})).status, 400, 'ohne Bestätigung');
    assert.equal((await boss('DELETE', '/api/ich', { confirm: 'LÖSCHEN' })).status, 400, 'einziger Betreiber');
    assert.equal((await eve('DELETE', '/api/ich', { confirm: 'LÖSCHEN' })).status, 200);

    assert.equal((await guest('GET', '/api/turniere/eves-cup')).status, 404, 'eigene Turniere sind weg');
    assert.ok(!(await anna('GET', '/api/turniere/freigabe-cup')).data.participants.some((x) => x.contact === 'eve@example.org'));
    const team = (await guest('GET', '/api/teams/eves-team')).data;
    assert.equal(team.owner, benId, 'Team geht an das nächste Mitglied');
    assert.deepEqual(team.members.map((m) => [m.id, m.role]), [[benId, 'captain']]);
    assert.equal(team.logo, logoId);
    assert.equal((await fetch(`${base}/bild/${logoId}`)).status, 200, 'Logo des Teams bleibt');
    assert.equal((await fetch(`${base}/bild/${avatarId}`)).status, 404, 'Avatar ist gelöscht');
    assert.equal((await guest('GET', '/api/teams/eve-allein')).status, 404, 'Team ohne weitere Mitglieder ist gelöscht');
    assert.ok(!(await boss('GET', '/api/nutzer')).data.some((u) => u.id === eveId), 'Profil ist gelöscht');
    assert.notEqual((await eve('GET', '/api/ich')).data.id, eveId, 'beim Anmeldedienst gelöscht: gleiche Adresse ist ein neues Konto');
  });

  test('Konto löschen in laufenden Turnieren: Ergebnisse bleiben, Name wird ersetzt', async () => {
    const fred = client('fred@example.org');
    await anna('POST', '/api/turniere', { name: 'Lauf Cup', visible: true, regOpen: true, entrant: 'spieler', mode: 'ko' });
    const L = '/api/turniere/lauf-cup';
    await fred('POST', L + '/selbstanmeldung', { shareEmail: true });
    await anna('POST', L + '/teilnehmer', { names: ['Gegner'] });
    for (const x of (await anna('GET', L)).data.participants) await anna('PUT', `${L}/teilnehmer/${x.id}`, { status: 'bestaetigt' });
    assert.equal((await anna('POST', L + '/start')).status, 200);
    assert.equal((await fred('DELETE', '/api/ich', { confirm: 'LÖSCHEN' })).status, 200);
    const t = (await anna('GET', L)).data;
    assert.deepEqual(t.participants.map((x) => x.name).sort(), ['Gegner', 'Gelöschtes Konto']);
    assert.ok(!JSON.stringify(t).includes('fred'));
  });

  test('Kontaktformular: erst nach dem Einschalten, Nachricht im Dashboard und per E-Mail', async () => {
    const msg = { topic: 'frage', name: 'Gast\nBcc: x@example.org', email: 'gast@example.org', message: 'Wann startet das nächste Turnier?' };
    assert.equal((await guest('POST', '/api/kontakt', msg)).status, 404);
    await boss('PUT', '/api/website', { siteName: 'Mein Cup', kontakt: 'on' });
    assert.equal((await guest('GET', '/api/config')).data.kontakt, true);
    assert.equal((await guest('POST', '/api/kontakt', { ...msg, email: '' })).status, 400);
    assert.equal((await guest('POST', '/api/kontakt', { ...msg, email: 'a@b.de, c@d.de' })).status, 400);
    assert.equal((await guest('POST', '/api/kontakt', { ...msg, topic: 'melden' })).status, 400, 'Meldung braucht eine Adresse');
    assert.equal((await guest('POST', '/api/kontakt', { ...msg, website: 'spam' })).status, 200);
    assert.equal((await guest('POST', '/api/kontakt', msg)).status, 200);
    assert.equal((await guest('POST', '/api/kontakt', { topic: 'melden', url: 'https://example.org/t/x', message: 'Dieses Bild ist verboten.' })).status, 200, 'Meldung ohne E-Mail');
    assert.equal((await guest('GET', '/api/nachrichten')).status, 401);
    assert.equal((await anna('GET', '/api/nachrichten')).status, 403);
    const list = (await boss('GET', '/api/nachrichten')).data;
    assert.deepEqual(list.map((m) => m.topic).sort(), ['frage', 'melden'], 'Spam wird verworfen');
    for (let i = 0; i < 50 && mails.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(mails.length, 2);
    const mail = mails.find((m) => /Reply-To: gast@example\.org/.test(m));
    assert.match(mail, /^To: team@example\.org\r$/m);
    assert.doesNotMatch(mail, /^Bcc:/m);
    for (const m of list) assert.equal((await boss('DELETE', `/api/nachrichten/${m.id}`)).status, 200);
    assert.deepEqual((await boss('GET', '/api/nachrichten')).data, []);
    for (let i = 0; i < 3; i++) await guest('POST', '/api/kontakt', msg);
    assert.equal((await guest('POST', '/api/kontakt', msg)).status, 429);
  });

  if (kind === 'Postgres') test('Tabellen sind für die öffentliche Supabase-API gesperrt', async () => {
    const { rows } = await pglite.query("SELECT relname, relrowsecurity FROM pg_class JOIN pg_namespace n ON n.oid = relnamespace WHERE nspname = 'turnier' AND relkind = 'r'");
    assert.equal(rows.length, 6);
    assert.ok(rows.every((r) => r.relrowsecurity));
  });
});
