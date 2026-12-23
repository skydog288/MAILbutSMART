// Ersteinrichtung, Anmeldung, Zwei-Faktor, Schutz gegen Cross-Site-Anfragen
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, setupAdmin, createUser, totpCode, PASSWORD } from './lib/harness.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv?.stop());

test('Ersteinrichtung braucht den Einrichtungscode aus dem Log', async () => {
  const token = srv.setupToken();
  assert.match(token, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const c = client(srv.url);
  assert.equal((await c.get('/api/setup-status')).json.needsSetup, true);

  const wrong = await c.post('/api/setup', { setupToken: 'AAAA-BBBB-CCCC-DDDD', username: 'admin', password: PASSWORD });
  assert.equal(wrong.status, 403);
  assert.match(wrong.json.error, /Einrichtungscode ist falsch/);

  // Kleinschreibung und fehlende Bindestriche werden akzeptiert
  const weak = await c.post('/api/setup', { setupToken: token.toLowerCase().replace(/-/g, ''), username: 'admin', password: 'kurz' });
  assert.equal(weak.status, 400);
  assert.match(weak.json.error, /mindestens 10 Zeichen/);
});

let admin, secret;
test('Admin einrichten, danach ist die Einrichtung geschlossen', async () => {
  ({ admin, secret } = await setupAdmin(srv));
  const me = await admin.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.isAdmin, true);
  assert.equal(me.json.totp, true);
  assert.deepEqual(me.json.limits, { maxAttachmentMb: 25, maxAttachmentFiles: 20 });

  const again = await client(srv.url).post('/api/setup', { setupToken: srv.setupToken(), username: 'x', password: PASSWORD });
  assert.equal(again.status, 409);
  assert.equal((await client(srv.url).get('/api/setup-status')).json.needsSetup, false);
});

test('Sitzungs-Cookie ist HttpOnly und SameSite=Strict', async () => {
  const c = client(srv.url);
  await admin.post('/api/admin/users', { username: 'cookie', password: PASSWORD });
  const r = await c.post('/api/login', { username: 'cookie', password: PASSWORD });
  const set = r.headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  assert.doesNotMatch(set, /Secure/); // per HTTP direkt, nicht über den Proxy
});

test('Anmeldung mit falschem Passwort und unbekanntem Benutzer', async () => {
  const c = client(srv.url);
  assert.equal((await c.post('/api/login', { username: 'admin', password: 'falsch-falsch' })).status, 401);
  assert.equal((await c.post('/api/login', { username: 'gibtsnicht', password: PASSWORD })).status, 401);
  assert.equal((await c.get('/api/me')).status, 401);
});

test('Anmeldung mit Zwei-Faktor-Code, ein Code gilt nur einmal', async () => {
  const c = client(srv.url);
  const step1 = await c.post('/api/login', { username: 'admin', password: PASSWORD });
  assert.deepEqual(step1.json, { needTotp: true });
  assert.equal((await c.get('/api/me')).status, 401);

  assert.equal((await c.post('/api/login', { username: 'admin', password: PASSWORD, totp: '000000' })).status, 401);
  const code = await totpCode(secret);
  const ok = await c.post('/api/login', { username: 'admin', password: PASSWORD, totp: code });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await c.get('/api/me')).status, 200);

  const replay = await client(srv.url).post('/api/login', { username: 'admin', password: PASSWORD, totp: code });
  assert.equal(replay.status, 401);
  assert.match(replay.json.error, /schon verwendet/);
});

test('Pflicht-2FA sperrt alles außer der Einrichtung', async () => {
  await admin.post('/api/admin/users', { username: 'pflicht', password: PASSWORD, requireTotp: true });
  const c = client(srv.url);
  const l = await c.post('/api/login', { username: 'pflicht', password: PASSWORD });
  assert.equal(l.json.mustSetupTotp, true);
  const blocked = await c.get('/api/accounts');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, 'totp_setup_required');
  assert.equal((await c.get('/api/me')).status, 200);
});

test('Ändernde Aufrufe brauchen den x-mbs-Header und die eigene Herkunft', async () => {
  const c = client(srv.url);
  const noHeader = await c.call('POST', '/api/login', { username: 'admin', password: PASSWORD }, { 'x-mbs': '' });
  assert.equal(noHeader.status, 403);
  const foreign = await c.call('POST', '/api/login', { username: 'admin', password: PASSWORD }, { origin: 'https://boese.example' });
  assert.equal(foreign.status, 403);
  assert.match(foreign.json.error, /fremde Herkunft/);
  const own = await c.call('POST', '/api/login', { username: 'gibtsnicht', password: 'x' }, { origin: srv.url });
  assert.equal(own.status, 401); // Header-Prüfung bestanden, nur die Anmeldung schlägt fehl
});

test('Normale Benutzer kommen nicht an die Admin-Funktionen', async () => {
  const user = await createUser(srv, admin);
  assert.equal((await user.get('/api/admin/users')).status, 403);
  assert.equal((await user.put('/api/admin/limits', { maxAttachmentMb: 100 })).status, 403);
  assert.equal((await user.get('/api/me')).json.isAdmin, false);
});

test('Passwort ändern beendet andere Sitzungen', async () => {
  await admin.post('/api/admin/users', { username: 'wechsel', password: PASSWORD });
  const a = client(srv.url), b = client(srv.url);
  await a.post('/api/login', { username: 'wechsel', password: PASSWORD });
  await b.post('/api/login', { username: 'wechsel', password: PASSWORD });
  assert.equal((await a.post('/api/me/password', { current: 'falsch', password: 'Neues-Passwort-2026' })).status, 401);
  assert.equal((await a.post('/api/me/password', { current: PASSWORD, password: 'Neues-Passwort-2026' })).status, 200);
  assert.equal((await a.get('/api/me')).status, 200);
  assert.equal((await b.get('/api/me')).status, 401);
});

test('Abmelden löscht die Sitzung', async () => {
  const c = await createUser(srv, admin, 'abmelden');
  const cookie = c.cookie;
  assert.equal((await c.post('/api/logout')).status, 200);
  const old = client(srv.url); old.cookie = cookie;
  assert.equal((await old.get('/api/me')).status, 401);
});

test('Zu viele Fehlversuche werden gebremst', async () => {
  const c = client(srv.url);
  let last;
  for (let i = 0; i < 11; i++) last = await c.post('/api/login', { username: 'bremse', password: 'falsch-' + i });
  assert.equal(last.status, 429);
});

test('Sicherheits-Header sind gesetzt', async () => {
  const r = await fetch(srv.url + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(r.headers.get('strict-transport-security'), null);
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('Ungültig kodiertes Cookie einer anderen Anwendung und falsche Datentypen führen nicht zu Serverfehlern', async () => {
  const own = await startServer();
  try {
    const { admin } = await setupAdmin(own);
    const r = await fetch(`${own.url}/api/me`, { headers: { cookie: `fremd=100%; ${admin.cookie}` } });
    assert.equal(r.status, 200);
    const login = await fetch(`${own.url}/api/login`, { method: 'POST', headers: { 'x-mbs': '1', 'content-type': 'application/json' }, body: '{"username":5,"password":{"a":1}}' });
    assert.equal(login.status, 401);
  } finally { await own.stop(); }
});

test('2FA-Einrichtung ist an die Sitzung gebunden; alte Sitzungen werden beendet', async () => {
  const a = await createUser(srv, admin, 'totp-session');
  const b = client(srv.url);
  await b.post('/api/login', { username: 'totp-session', password: PASSWORD });
  const setup = await a.post('/api/me/totp/setup');
  const code = await totpCode(setup.json.secret);
  assert.equal((await b.post('/api/me/totp/enable', { token: code })).status, 400);
  assert.equal((await a.post('/api/me/totp/enable', { token: code })).status, 200);
  assert.equal((await b.get('/api/me')).status, 401);
  assert.equal((await a.get('/api/me')).json.totp, true);
});

test('Fehlversuche bei TOTP-Einrichtung werden pro Benutzer begrenzt', async () => {
  const a = await createUser(srv, admin, 'totp-limit');
  await a.post('/api/me/totp/setup');
  for (let i = 0; i < 10; i++) assert.equal((await a.post('/api/me/totp/enable', { token: 'ungültig' })).status, 400);
  assert.equal((await a.post('/api/me/totp/enable', { token: 'ungültig' })).status, 429);
});
