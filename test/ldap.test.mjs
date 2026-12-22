// Anmeldung über LDAP / Active Directory gegen ein Test-Verzeichnis (test/ldap-server.mjs, Port 1389)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { startServer, setupAdmin, client, ROOT } from './lib/harness.mjs';

let srv, admin, dir;
before(async () => {
  dir = spawn(process.execPath, ['test/ldap-server.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    dir.stdout.on('data', (d) => /LDAP auf 1389/.test(d) && resolve());
    dir.on('exit', (c) => reject(new Error(`LDAP-Testserver beendet (${c})`)));
  });
  srv = await startServer();
  ({ admin } = await setupAdmin(srv));
});
after(async () => { await srv?.stop(); dir?.kill(); });

const CONFIG = {
  enabled: true, url: 'ldap://127.0.0.1:1389', bindDn: 'cn=svc-mail,ou=Dienst,dc=firma,dc=local', bindPassword: 'svcpass',
  baseDn: 'dc=firma,dc=local', nestedGroups: false,
  userGroup: 'cn=GG_Mail,ou=Gruppen,dc=firma,dc=local', adminGroup: 'cn=GG_MailAdmins,ou=Gruppen,dc=firma,dc=local',
};

test('LDAP einrichten, Bind-Passwort wird nicht zurückgegeben', async () => {
  const r = await admin.put('/api/admin/ldap', CONFIG);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.hasBindPassword, true);
  assert.equal(r.json.bindPassword, undefined);
  assert.equal(r.json.bindPasswordEnc, undefined);
  assert.equal((await client(srv.url).get('/api/setup-status')).json.ldap, true);
});

test('Mitglied der Benutzergruppe meldet sich an und wird angelegt', async () => {
  const c = client(srv.url);
  const r = await c.post('/api/login', { username: 'emuster', password: 'Erika!2026' });
  assert.equal(r.status, 200, r.text);
  const me = (await c.get('/api/me')).json;
  assert.equal(me.authSource, 'ldap');
  assert.equal(me.displayName, 'Erika Muster');
  assert.equal(me.isAdmin, false);
  // Passwort wird im Verzeichnis verwaltet
  assert.equal((await c.post('/api/me/password', { current: 'Erika!2026', password: 'Neues-Passwort-2026' })).status, 400);
});

test('Mitglied der Admingruppe wird Administrator', async () => {
  const c = client(srv.url);
  const r = await c.post('/api/login', { username: 'aadmin', password: 'Admin!2026' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.mustSetupTotp, true); // Admins brauchen 2FA
  assert.equal((await c.get('/api/me')).json.isAdmin, true);
});

test('Falsches Passwort, fremde Gruppe und deaktiviertes Konto werden abgewiesen', async () => {
  // Ohne richtiges Passwort verrät die Antwort nichts über das Konto
  for (const [username, password] of [['emuster', 'falsch'], ['ddeak', 'falsch'], ['ofremd', 'falsch'], ['niemand', 'x']]) {
    const r = await client(srv.url).post('/api/login', { username, password });
    assert.equal(r.status, 401, `${username}: ${r.text}`);
    assert.equal(r.json.error, 'Benutzername oder Passwort falsch.');
  }
  // Mit richtigem Passwort: klare Meldung
  const disabled = await client(srv.url).post('/api/login', { username: 'ddeak', password: 'Dora!2026' });
  assert.equal(disabled.status, 403);
  assert.match(disabled.json.error, /deaktiviert/);
  const foreign = await client(srv.url).post('/api/login', { username: 'ofremd', password: 'Otto!2026' });
  assert.equal(foreign.status, 403);
  assert.match(foreign.json.error, /Gruppenmitgliedschaft/);
});

test('Lokale Admins melden sich weiter lokal an', async () => {
  const r = await client(srv.url).post('/api/login', { username: 'admin', password: 'Test-Passwort-2026!' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { needTotp: true });
});

test('Verbindungstest des Admins', async () => {
  const r = await admin.post('/api/admin/ldap/test', { ...CONFIG, testUser: 'emuster' });
  assert.equal(r.status, 200, r.text);
});

test('Gespeichertes Dienstkonto-Passwort geht nicht an einen anderen Server', async () => {
  const other = { ...CONFIG, bindPassword: '', url: 'ldap://127.0.0.1:1390' };
  for (const r of [await admin.post('/api/admin/ldap/test', other), await admin.put('/api/admin/ldap', other)]) {
    assert.equal(r.status, 400, r.text);
    assert.match(r.json.error, /Dienstkontos neu eingeben/);
  }
  // unveränderter Server: weiterhin ohne erneute Eingabe
  const same = await admin.post('/api/admin/ldap/test', { ...CONFIG, bindPassword: '' });
  assert.equal(same.status, 200, same.text);
});
