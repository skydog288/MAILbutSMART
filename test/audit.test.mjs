// Audit-Log: wer hat sich wann angemeldet, was haben Admins geändert
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, setupAdmin, createUser, client, PASSWORD } from './lib/harness.mjs';

let srv, admin, user;
before(async () => {
  srv = await startServer();
  ({ admin } = await setupAdmin(srv));
  user = await createUser(srv, admin, 'erika');
});
after(() => srv?.stop());

const entries = async (query = '') => (await admin.get(`/api/admin/audit${query}`)).json.entries;

test('Ersteinrichtung, Anmeldungen und Admin-Änderungen werden protokolliert', async () => {
  const e = await entries();
  const actions = e.map((x) => x.action);
  assert.ok(actions.includes('setup'));
  assert.ok(actions.includes('totp.enable'));
  assert.ok(e.some((x) => x.action === 'admin.user.create' && x.username === 'admin' && /erika/.test(x.detail)));
  assert.ok(e.some((x) => x.action === 'login' && x.username === 'erika' && x.ok && x.ip));
  // neueste zuerst
  assert.ok(e[0].id > e.at(-1).id);
});

test('Fehlgeschlagene Anmeldungen landen mit Grund im Protokoll', async () => {
  const c = client(srv.url);
  await c.post('/api/login', { username: 'erika', password: 'falsch-falsch-falsch' });
  await c.post('/api/login', { username: 'gibtsnicht', password: 'x' });
  const failed = await entries('?failed=1');
  assert.ok(failed.every((x) => !x.ok));
  assert.ok(failed.some((x) => x.username === 'erika' && /falsches Passwort/.test(x.detail)));
  assert.ok(failed.some((x) => x.username === 'gibtsnicht' && /unbekannter Benutzer/.test(x.detail)));
  // Passwörter stehen nie im Protokoll
  assert.ok(!JSON.stringify(await entries()).includes('falsch-falsch-falsch'));
});

test('Passwortänderung, Abmelden und Benutzer löschen', async () => {
  const tmp = await createUser(srv, admin, 'temp');
  await tmp.post('/api/me/password', { current: PASSWORD, password: 'Neues-Passwort-2026!' });
  await tmp.post('/api/logout');
  const id = (await admin.get('/api/admin/users')).json.find((u) => u.username === 'temp').id;
  await admin.put(`/api/admin/users/${id}`, { isAdmin: false, requireTotp: true });
  await admin.del(`/api/admin/users/${id}`);
  const e = await entries('?q=temp');
  const actions = e.map((x) => x.action);
  for (const a of ['password.change', 'logout', 'admin.user.update', 'admin.user.delete']) assert.ok(actions.includes(a), a);
  assert.ok(e.some((x) => x.action === 'admin.user.update' && /2FA verpflichtend/.test(x.detail)));
  // Einträge gelöschter Benutzer bleiben erhalten
  assert.ok(e.some((x) => x.action === 'login' && x.username === 'temp'));
});

test('Suche und Blättern', async () => {
  const page = (await admin.get('/api/admin/audit?limit=2')).json;
  assert.equal(page.entries.length, 2);
  assert.equal(page.more, true);
  const next = (await admin.get(`/api/admin/audit?limit=2&before=${page.entries[1].id}`)).json;
  assert.ok(next.entries[0].id < page.entries[1].id);
  assert.ok((await entries('?q=gibtsnicht')).every((x) => JSON.stringify(x).includes('gibtsnicht')));
});

test('Nur Administratoren sehen das Protokoll', async () => {
  assert.equal((await user.get('/api/admin/audit')).status, 403);
  assert.equal((await client(srv.url).get('/api/admin/audit')).status, 401);
});
