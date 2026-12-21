// Sitzungsübersicht, „überall abmelden“, gehashte Tokens und Live-Verbindungen nach dem Abmelden
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startServer, setupAdmin, createUser, client, PASSWORD } from './lib/harness.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rawToken = (c) => c.cookie.replace(/^mbs=/, '');

let srv, admin;
before(async () => {
  srv = await startServer({ SSE_PING_MS: '300' });
  ({ admin } = await setupAdmin(srv));
});
after(() => srv?.stop());

async function login(username, ua) {
  const c = client(srv.url);
  const r = await c.post('/api/login', { username, password: PASSWORD }, { 'user-agent': ua });
  assert.equal(r.status, 200, r.text);
  return c;
}

// Öffnet /api/events und liefert ein Promise, das sich erfüllt, sobald der Server die Verbindung schließt
async function openStream(c) {
  const ac = new AbortController();
  const r = await fetch(`${srv.url}/api/events`, { headers: { cookie: c.cookie }, signal: ac.signal });
  assert.equal(r.status, 200);
  const reader = r.body.getReader();
  const closed = (async () => { try { while (!(await reader.read()).done); return true; } catch { return false; } })();
  return { closed, abort: () => ac.abort() };
}
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), ms))]);

test('Sitzungs-Tokens stehen nur als Hash in der Datenbank', async () => {
  const u = await createUser(srv, admin, 'hashprobe');
  const db = new Database(path.join(srv.dataDir, 'mailbutsmart.db'), { readonly: true });
  const tokens = db.prepare('SELECT token FROM sessions').all().map((r) => r.token);
  db.close();
  assert.ok(!tokens.includes(rawToken(u)), 'Klartext-Token in der Datenbank');
  assert.ok(tokens.includes(sha256(rawToken(u))));
});

test('Eigene Sitzungen anzeigen und einzeln beenden', async () => {
  await admin.post('/api/admin/users', { username: 'max', password: PASSWORD });
  const pc = await login('max', 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36');
  const phone = await login('max', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
  const list = (await pc.get('/api/me/sessions')).json;
  assert.equal(list.length, 2);
  const mine = list.find((s) => s.current);
  const other = list.find((s) => !s.current);
  assert.match(mine.userAgent, /Windows/);
  assert.match(other.userAgent, /iPhone/);
  assert.match(other.id, /^[0-9a-f]{16}$/);
  assert.ok(mine.created > 0 && mine.ip);
  // kein Token und kein vollständiger Hash in der Antwort
  assert.ok(!JSON.stringify(list).includes(sha256(rawToken(pc))));

  // fremde Sitzungen sind tabu
  const eve = await createUser(srv, admin, 'eve');
  assert.equal((await eve.del(`/api/me/sessions/${other.id}`)).status, 404);
  assert.equal((await phone.get('/api/me')).status, 200);

  const r = await pc.del(`/api/me/sessions/${other.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.current, false);
  assert.equal((await phone.get('/api/me')).status, 401);
  assert.equal((await pc.get('/api/me')).status, 200);
});

test('Auf allen anderen Geräten abmelden', async () => {
  await admin.post('/api/admin/users', { username: 'lena', password: PASSWORD });
  const a = await login('lena', 'A'), b = await login('lena', 'B'), c = await login('lena', 'C');
  const r = await a.post('/api/me/sessions/logout-others');
  assert.equal(r.json.ended, 2);
  assert.equal((await b.get('/api/me')).status, 401);
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await a.get('/api/me')).status, 200);
});

test('Admin meldet einen Benutzer überall ab', async () => {
  await admin.post('/api/admin/users', { username: 'tom', password: PASSWORD });
  const t = await login('tom', 'X');
  const id = (await admin.get('/api/admin/users')).json.find((u) => u.username === 'tom').id;
  assert.equal((await admin.get('/api/admin/users')).json.find((u) => u.username === 'tom').sessions, 1);
  assert.equal((await admin.put(`/api/admin/users/${id}`, { logoutAll: true })).status, 200);
  assert.equal((await t.get('/api/me')).status, 401);
});

test('Live-Verbindung endet beim Abmelden sofort', async () => {
  await admin.post('/api/admin/users', { username: 'sse1', password: PASSWORD });
  const c = await login('sse1', 'X');
  const s = await openStream(c);
  await c.post('/api/logout');
  assert.equal(await within(s.closed, 2000), true);
});

test('Live-Verbindung endet, wenn die Sitzung anderswo beendet wird', async () => {
  await admin.post('/api/admin/users', { username: 'sse2', password: PASSWORD });
  const a = await login('sse2', 'A'), b = await login('sse2', 'B');
  const s = await openStream(b);
  await a.post('/api/me/sessions/logout-others');
  assert.equal(await within(s.closed, 2000), true);
});

test('Live-Verbindung endet, wenn die Sitzung direkt aus der Datenbank verschwindet', async () => {
  await admin.post('/api/admin/users', { username: 'sse3', password: PASSWORD });
  const c = await login('sse3', 'X');
  const s = await openStream(c);
  assert.equal(await within(s.closed, 700), 'timeout', 'Verbindung darf ohne Grund nicht enden');
  const db = new Database(path.join(srv.dataDir, 'mailbutsmart.db'));
  db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(rawToken(c)));
  db.close();
  assert.equal(await within(s.closed, 2000), true);
});

test('Bestehende Klartext-Sitzungen werden beim Update übernommen', async () => {
  const s2 = await startServer();
  try {
    const { admin: a } = await setupAdmin(s2);
    const raw = rawToken(a);
    await s2.stop({ keepData: true });
    // Zustand vor dem Update nachbauen: Token im Klartext, Umstellung noch nicht gelaufen
    const db = new Database(path.join(s2.dataDir, 'mailbutsmart.db'));
    db.prepare('UPDATE sessions SET token = ? WHERE token = ?').run(raw, sha256(raw));
    db.prepare("DELETE FROM config WHERE key = 'session_tokens_hashed'").run();
    db.close();
    const s3 = await startServer({ DATA_DIR: s2.dataDir });
    try {
      const c = client(s3.url); c.cookie = `mbs=${raw}`;
      assert.equal((await c.get('/api/me')).status, 200);
      const db2 = new Database(path.join(s2.dataDir, 'mailbutsmart.db'), { readonly: true });
      assert.equal(db2.prepare('SELECT COUNT(*) n FROM sessions WHERE token = ?').get(raw).n, 0);
      db2.close();
    } finally { await s3.stop(); }
  } finally { await s2.stop(); }
});
