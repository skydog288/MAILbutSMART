// Betrieb: Health-Check, Version, sauberes Herunterfahren, Schlüsselwechsel, CalDAV-Weiterleitungen
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { startServer, setupAdmin, createUser, client, freePort, totpCode, PASSWORD, ROOT } from './lib/harness.mjs';

test('Health-Check prüft Datenbank und Datenverzeichnis', async () => {
  const srv = await startServer();
  try {
    const r = await fetch(`${srv.url}/api/health`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, db: 'ok', data: 'ok' });
  } finally { await srv.stop(); }
});

test('Version: im Log und nur für Admins in der Oberfläche', async () => {
  const srv = await startServer({ APP_VERSION: '9.8.7' });
  try {
    assert.match(srv.log, /MAILbutSMART 9\.8\.7 läuft/);
    const { admin } = await setupAdmin(srv);
    assert.equal((await admin.get('/api/me')).json.version, '9.8.7');
    const user = await createUser(srv, admin);
    assert.equal((await user.get('/api/me')).json.version, undefined);
    assert.equal(JSON.stringify((await fetch(`${srv.url}/api/health`).then((r) => r.json()))).includes('9.8.7'), false);
  } finally { await srv.stop(); }
});

test('SIGTERM: offene Verbindungen werden geschlossen, Datenbank sauber zu, Exit-Code 0', async () => {
  const srv = await startServer();
  const { admin } = await setupAdmin(srv);
  // offene Live-Verbindung darf das Beenden nicht aufhalten
  const r = await fetch(`${srv.url}/api/events`, { headers: { cookie: admin.cookie } });
  const reader = r.body.getReader();
  const started = Date.now();
  const code = await srv.stop({ keepData: true });
  assert.equal(code, 0, srv.log);
  assert.ok(Date.now() - started < 5000, 'Beenden dauert zu lange');
  assert.match(srv.log, /SIGTERM empfangen/);
  assert.match(srv.log, /Beendet\./);
  assert.equal((await reader.read().catch(() => ({ done: true }))).done, true);
  // WAL ist in die Datenbank geschrieben
  const wal = path.join(srv.dataDir, 'mailbutsmart.db-wal');
  assert.ok(!fs.existsSync(wal) || fs.statSync(wal).size === 0);
  fs.rmSync(srv.dataDir, { recursive: true, force: true });
});

// AES-256-GCM wie in src/db.js, um die gespeicherten Werte unabhängig zu prüfen
const keyOf = (value) => crypto.createHash('sha256').update(value).digest();
function decryptWith(key, blob) {
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
const account = { email: 'x@example.com', password: 'Postfach-Geheimnis', imap_host: 'imap.example.com', smtp_host: 'smtp.example.com', skipTest: true };

test('Schlüsselwechsel mit rotate-key.js (automatisch erzeugter Schlüssel)', async () => {
  const s1 = await startServer();
  const { admin, secret } = await setupAdmin(s1);
  assert.equal((await admin.post('/api/accounts', account)).status, 200);
  assert.equal((await admin.put('/api/admin/ldap', { bindPassword: 'Dienstkonto-Geheimnis' })).status, 200);
  await s1.stop({ keepData: true });
  const keyFile = path.join(s1.dataDir, 'secret.key');
  const oldKey = fs.readFileSync(keyFile, 'utf8').trim();

  const out = execFileSync(process.execPath, ['src/rotate-key.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: s1.dataDir }, encoding: 'utf8' });
  assert.match(out, /Neuer Schlüssel erzeugt/);
  const newKey = fs.readFileSync(keyFile, 'utf8').trim();
  assert.notEqual(newKey, oldKey);
  assert.equal(fs.readFileSync(path.join(s1.dataDir, 'secret.key.previous'), 'utf8').trim(), oldKey);
  assert.equal((fs.statSync(keyFile).mode & 0o777).toString(8), '600');
  // ein zweiter Lauf vor dem Neustart wird abgelehnt
  assert.throws(() => execFileSync(process.execPath, ['src/rotate-key.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: s1.dataDir }, stdio: 'pipe' }));

  const s2 = await startServer({ DATA_DIR: s1.dataDir });
  try {
    assert.match(s2.log, /Schlüsselwechsel: 3 Werte/);
    const db = new Database(path.join(s1.dataDir, 'mailbutsmart.db'), { readonly: true });
    const pw = db.prepare('SELECT password_enc FROM accounts').get().password_enc;
    const ldapCfg = JSON.parse(db.prepare("SELECT value FROM config WHERE key = 'ldap'").get().value);
    db.close();
    assert.equal(decryptWith(keyOf(newKey), pw), 'Postfach-Geheimnis');
    assert.equal(decryptWith(keyOf(newKey), ldapCfg.bindPasswordEnc), 'Dienstkonto-Geheimnis');
    assert.throws(() => decryptWith(keyOf(oldKey), pw));
    // 2FA-Geheimnis ist ebenfalls umgeschlüsselt: Anmeldung mit Code funktioniert
    const c = client(s2.url);
    assert.equal((await c.post('/api/login', { username: 'admin', password: PASSWORD, totp: await totpCode(secret) })).status, 200);
  } finally { await s2.stop({ keepData: true }); }

  // Ohne alten Schlüssel läuft alles weiter, weil nichts mehr davon abhängt
  fs.rmSync(path.join(s1.dataDir, 'secret.key.previous'));
  const s3 = await startServer({ DATA_DIR: s1.dataDir });
  try {
    assert.doesNotMatch(s3.log, /Schlüsselwechsel/);
    const c = client(s3.url);
    assert.equal((await c.post('/api/login', { username: 'admin', password: PASSWORD, totp: await totpCode(secret) })).status, 200);
  } finally { await s3.stop(); }
});

test('Schlüsselwechsel mit SECRET_KEY und SECRET_KEY_PREVIOUS', async () => {
  const A = 'a'.repeat(40), B = 'b'.repeat(40);
  const s1 = await startServer({ SECRET_KEY: A });
  const { admin } = await setupAdmin(s1);
  await admin.post('/api/accounts', account);
  await s1.stop({ keepData: true });
  // neuer Schlüssel ohne den alten: Wert lässt sich nicht öffnen
  const s2 = await startServer({ DATA_DIR: s1.dataDir, SECRET_KEY: B, SECRET_KEY_PREVIOUS: A });
  await s2.stop({ keepData: true });
  assert.match(s2.log, /Schlüsselwechsel: 2 Werte/);
  const db = new Database(path.join(s1.dataDir, 'mailbutsmart.db'), { readonly: true });
  assert.equal(decryptWith(keyOf(B), db.prepare('SELECT password_enc FROM accounts').get().password_enc), 'Postfach-Geheimnis');
  db.close();
  fs.rmSync(s1.dataDir, { recursive: true, force: true });
});

test('CalDAV: Weiterleitung auf eine gesperrte Adresse wird nicht verfolgt', async () => {
  const port = await freePort();
  const hits = [];
  const dav = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url.startsWith('/intern')) { res.end('geheim'); return; }
    res.writeHead(301, { location: `http://127.0.0.1:${port}/intern${req.url}` }); res.end();
  }).listen(port, '127.0.0.1');
  // „localhost“ ist freigegeben (als Name), 127.0.0.1 als Ziel bleibt gesperrt
  const srv = await startServer({ ALLOWED_INTERNAL_HOSTS: 'localhost', ALLOW_INSECURE_TRANSPORT: '1' });
  try {
    const { admin } = await setupAdmin(srv);
    const r = await admin.post('/api/caldav', { url: `http://localhost:${port}/dav/`, username: 'u', password: 'p' });
    assert.equal(r.status, 400, r.text);
    assert.match(r.json.error, /gesperrte Adresse/);
    assert.ok(hits.length > 0, 'Startadresse wurde nicht abgefragt');
    assert.deepEqual(hits.filter((h) => h.startsWith('/intern')), []);
  } finally { await srv.stop(); dav.close(); }
});
