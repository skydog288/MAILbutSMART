// Datenbank-Sicherung im laufenden Betrieb und Rücksicherung
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startServer, setupAdmin, client, ROOT, PASSWORD } from './lib/harness.mjs';

const backup = (dataDir, env = {}) => execFileSync(process.execPath, ['src/backup.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir, ...env }, encoding: 'utf8' });

test('Sicherung im laufenden Betrieb, Aufräumen alter Sicherungen und Rücksicherung', async () => {
  const srv = await startServer();
  const dataDir = srv.dataDir;
  try {
    const { admin } = await setupAdmin(srv);
    await admin.post('/api/admin/users', { username: 'gesichert', password: PASSWORD });

    const out = backup(dataDir);
    assert.match(out, /Sicherung erstellt/);
    const dir = path.join(dataDir, 'backup');
    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1, files.join(','));
    assert.match(files[0], /^mailbutsmart-\d{8}-\d{6}\.db$/);
    assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o077, 0);

    // eigenständige Datei ohne -wal/-shm, vollständig und lesbar
    const copy = new Database(path.join(dir, files[0]), { readonly: true });
    assert.equal(copy.pragma('journal_mode', { simple: true }), 'delete');
    assert.deepEqual(copy.prepare('SELECT username FROM users ORDER BY username').all().map((u) => u.username), ['admin', 'gesichert']);
    copy.close();

    // BACKUP_KEEP=2: nur die zwei neuesten bleiben
    for (let i = 0; i < 2; i++) { await new Promise((r) => setTimeout(r, 1100)); backup(dataDir, { BACKUP_KEEP: '2' }); }
    const kept = fs.readdirSync(dir).filter((f) => f.endsWith('.db'));
    assert.equal(kept.length, 2, kept.join(','));
    assert.ok(!fs.readdirSync(dir).some((f) => /-wal$|-shm$|\.tmp$/.test(f)));

    // Nach der Sicherung angelegter Benutzer ist nach der Rücksicherung weg
    await admin.post('/api/admin/users', { username: 'spaeter', password: PASSWORD });
    await srv.stop({ keepData: true });

    // Rücksicherung wie im README
    fs.copyFileSync(path.join(dir, kept.at(-1)), path.join(dataDir, 'mailbutsmart.db'));
    for (const f of ['mailbutsmart.db-wal', 'mailbutsmart.db-shm']) fs.rmSync(path.join(dataDir, f), { force: true });

    const restored = await startServer({ DATA_DIR: dataDir });
    try {
      const c = client(restored.url);
      assert.equal((await c.get('/api/setup-status')).json.needsSetup, false);
      assert.equal((await c.post('/api/login', { username: 'gesichert', password: PASSWORD })).status, 200);
      assert.equal((await client(restored.url).post('/api/login', { username: 'spaeter', password: PASSWORD })).status, 401);
    } finally { await restored.stop({ keepData: true }); }
  } finally {
    await srv.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
