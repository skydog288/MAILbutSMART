// Schutz vor Verbindungen ins interne Netz (SSRF) über eigene IMAP-, SMTP- und CalDAV-Server
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, setupAdmin, createUser, client, totpCode, PASSWORD } from './lib/harness.mjs';

let srv, admin, user;
before(async () => {
  srv = await startServer({ ALLOWED_INTERNAL_HOSTS: 'mail.intern.example, 10.20.0.0/16' });
  ({ admin } = await setupAdmin(srv));
  user = await createUser(srv, admin);
});
after(() => srv?.stop());

// skipTest: ohne Verbindungsversuch speichern – geprüft wird nur das Ziel
const account = (host) => ({ email: 'x@example.com', password: 'egal', imap_host: host, smtp_host: 'smtp.example.com', skipTest: true });

test('Container selbst und Link-Local sind für alle gesperrt', async () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '169.254.169.254', '0.0.0.0']) {
    for (const c of [user, admin]) {
      const r = await c.post('/api/accounts', account(host));
      assert.equal(r.status, 400, `${host}: ${r.text}`);
      assert.match(r.json.error, /gesperrte Adresse/);
    }
  }
});

test('Private Netze nur für Administratoren', async () => {
  const r = await user.post('/api/accounts', account('192.168.111.48'));
  assert.equal(r.status, 400);
  assert.match(r.json.error, /internen Netz/);
  const a = await admin.post('/api/accounts', account('192.168.111.48'));
  assert.equal(a.status, 200, a.text);
});

test('ALLOWED_INTERNAL_HOSTS gibt Netze und Namen für alle frei', async () => {
  assert.equal((await user.post('/api/accounts', account('10.20.1.5'))).status, 200);
  assert.equal((await user.post('/api/accounts', account('10.21.1.5'))).status, 400);
  // Name ist freigegeben, auch wenn er nicht auflösbar ist
  assert.equal((await user.post('/api/accounts', account('mail.intern.example'))).status, 200);
});

test('Auch der SMTP-Server wird geprüft', async () => {
  const r = await user.post('/api/accounts', { ...account('imap.example.com'), smtp_host: '127.0.0.1' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /SMTP-Server/);
});

test('CalDAV: nur http(s) und keine gesperrten Ziele', async () => {
  const file = await user.post('/api/caldav', { url: 'file:///etc/passwd', username: 'a', password: 'b' });
  assert.equal(file.status, 400);
  const local = await user.post('/api/caldav', { url: 'http://127.0.0.1:5232/', username: 'a', password: 'b' });
  assert.equal(local.status, 400);
  assert.match(local.json.error, /CalDAV-Server/);
  const meta = await admin.post('/api/caldav', { url: 'http://169.254.169.254/latest/', username: 'a', password: 'b' });
  assert.equal(meta.status, 400);
});

test('Gespeichertes Konto mit internem Ziel verbindet sich nicht', async () => {
  // Admin legt ein Konto im internen Netz an und verliert danach die Admin-Rechte → Verbindung wird verweigert
  await admin.post('/api/admin/users', { username: 'exadmin', password: PASSWORD, isAdmin: true });
  const ex = client(srv.url);
  await ex.post('/api/login', { username: 'exadmin', password: PASSWORD });
  const s = await ex.post('/api/me/totp/setup');
  await ex.post('/api/me/totp/enable', { token: await totpCode(s.json.secret) });
  const acc = await ex.post('/api/accounts', account('192.168.50.50'));
  assert.equal(acc.status, 200, acc.text);

  const users = (await admin.get('/api/admin/users')).json;
  const id = users.find((u) => u.username === 'exadmin').id;
  assert.equal((await admin.put(`/api/admin/users/${id}`, { isAdmin: false })).status, 200);

  const r = await ex.get(`/api/accounts/${acc.json.id}/folders`);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /internen Netz/);
});
