// Nachbau der Supabase-Anmeldung für Tests: nur die Teile, die die Software benutzt.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

export async function fakeSupabase(port = 0) {
  const users = new Map(); // email -> { id, email, password, user_metadata }
  const tokens = new Map(); // access token -> user
  const refresh = new Map(); // refresh token -> user
  const links = new Map(); // Verbinden-Vorgang -> user
  let down = false;
  let discordOn = true;
  let linkingOn = true;
  const discordIdentity = (name) => ({ identity_id: randomUUID(), provider: 'discord', identity_data: { full_name: name.toLowerCase().replace(/\s+/g, ''), custom_claims: { global_name: name } } });

  const issue = (user) => {
    const payload = Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const access = `eyJhbGciOiJub25lIn0.${payload}.${randomUUID().replace(/-/g, '')}`;
    const r = randomUUID();
    tokens.set(access, user);
    refresh.set(r, user);
    return { access_token: access, refresh_token: r, expires_in: 3600, token_type: 'bearer', user };
  };
  const addUser = (email, password, name) => {
    const user = { id: randomUUID(), email, password, user_metadata: { full_name: name }, identities: [{ identity_id: randomUUID(), provider: 'email', identity_data: { email } }] };
    users.set(email, user);
    return user;
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'apikey, authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.end();
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (down) return send(500, { msg: 'kaputt' });
    const url0 = new URL(req.url, 'http://x');
    const back = (u, to) => { const t = issue(u); res.writeHead(302, { Location: `${to}#access_token=${t.access_token}&refresh_token=${t.refresh_token}&expires_in=3600&token_type=bearer` }); res.end(); };
    // Browser-Weiterleitungen (ohne apikey): Discord-Anmeldung und Verbinden, sofort „erlaubt“
    if (url0.pathname === '/auth/v1/authorize') {
      if (!discordOn) { res.writeHead(302, { Location: `${url0.searchParams.get('redirect_to')}#error=bad&error_description=Unsupported+provider%3A+provider+is+not+enabled` }); return res.end(); }
      const email = 'discord-spieler@example.org';
      const u = users.get(email) ?? addUser(email, null, 'Chaos Gamer');
      if (!u.identities.some((i) => i.provider === 'discord')) { u.identities = [discordIdentity('Chaos Gamer')]; u.user_metadata = { full_name: 'chaosgamer', custom_claims: { global_name: 'Chaos Gamer' } }; }
      return back(u, url0.searchParams.get('redirect_to'));
    }
    if (url0.pathname === '/auth/v1/fake-link') {
      const u = links.get(url0.searchParams.get('id'));
      if (!u) { res.writeHead(404); return res.end(); }
      if (!u.identities.some((i) => i.provider === 'discord')) u.identities.push(discordIdentity(`${u.user_metadata.full_name} DC`));
      return back(u, url0.searchParams.get('redirect_to'));
    }
    if (req.headers.apikey !== 'test-key') return send(401, { msg: 'Invalid API key' });
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : {};
    const url = new URL(req.url, 'http://x');
    const bearer = (req.headers.authorization ?? '').replace('Bearer ', '');
    const { password: _, ...publicUser } = tokens.get(bearer) ?? {};

    if (url.pathname === '/auth/v1/user' && req.method === 'GET') return tokens.has(bearer) ? send(200, publicUser) : send(401, { msg: 'invalid JWT' });
    if (url.pathname === '/auth/v1/user' && req.method === 'PUT') {
      if (!tokens.has(bearer)) return send(401, { msg: 'invalid JWT' });
      tokens.get(bearer).password = json.password;
      return send(200, publicUser);
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const u = users.get(json.email);
      return u && u.password === json.password ? send(200, issue(u)) : send(400, { error_description: 'Invalid login credentials' });
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const u = refresh.get(json.refresh_token);
      return u ? send(200, issue(u)) : send(400, { error_description: 'Invalid Refresh Token' });
    }
    if (url.pathname === '/auth/v1/signup') {
      if (users.has(json.email)) return send(422, { msg: 'User already registered' });
      return send(200, issue(addUser(json.email, json.password, json.data?.full_name)));
    }
    if (url.pathname === '/auth/v1/settings') return send(200, { external: { email: true, discord: discordOn, google: false, azure: false } });
    if (url.pathname === '/auth/v1/user/identities/authorize') {
      if (!tokens.has(bearer)) return send(401, { msg: 'invalid JWT' });
      if (!linkingOn) return send(404, { msg: 'Manual linking is disabled' });
      const id = randomUUID();
      links.set(id, tokens.get(bearer));
      return send(200, { url: `http://127.0.0.1:${server.address().port}/auth/v1/fake-link?id=${id}&redirect_to=${encodeURIComponent(url.searchParams.get('redirect_to'))}` });
    }
    const unlink = /^\/auth\/v1\/user\/identities\/([\w-]+)$/.exec(url.pathname);
    if (unlink && req.method === 'DELETE') {
      const u = tokens.get(bearer);
      if (!u) return send(401, { msg: 'invalid JWT' });
      if (u.identities.length < 2) return send(422, { msg: 'User must have at least 2 identities after unlinking' });
      u.identities = u.identities.filter((i) => i.identity_id !== unlink[1]);
      return send(204, {});
    }
    // Datenbankfunktion zum Löschen des eigenen Kontos (siehe supabase/konto-loeschen.sql)
    if (url.pathname === '/rest/v1/rpc/delete_own_account' && req.method === 'POST') {
      const u = tokens.get(bearer);
      if (!u) return send(401, { message: 'JWT expired' });
      users.delete(u.email);
      for (const [k, v] of tokens) if (v === u) tokens.delete(k);
      for (const [k, v] of refresh) if (v === u) refresh.delete(k);
      return send(204, {});
    }
    if (url.pathname === '/auth/v1/logout') { tokens.delete(bearer); return send(204, {}); }
    if (url.pathname === '/auth/v1/recover') return send(200, {});
    send(404, { msg: 'not found' });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    // Meldet ein Testkonto an und gibt den Zugangsschlüssel zurück
    login: (email, name = email.split('@')[0]) => issue(users.get(email) ?? addUser(email, 'test-passwort', name)).access_token,
    addUser,
    setDown: (v) => { down = v; },
    setDiscord: (v) => { discordOn = v; },
    setLinking: (v) => { linkingOn = v; },
    linkDiscord: (email, name) => { const u = users.get(email); u.identities.push(discordIdentity(name)); },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
