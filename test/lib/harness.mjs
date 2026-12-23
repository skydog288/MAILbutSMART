// Test-Hilfe: startet MAILbutSMART als eigenen Prozess mit leerer Datenbank in einem Temp-Verzeichnis
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as otp from 'otplib';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PASSWORD = 'Test-Passwort-2026!';

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

// Startet den Server; env ergänzt bzw. überschreibt die Standardwerte (undefined entfernt eine Variable)
export async function startServer(env = {}, { expectExit = false } = {}) {
  const dataDir = env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-test-'));
  const port = await freePort();
  const base = { ...process.env, PORT: String(port), HIBP_CHECK: '0', TRUST_PROXY: '10.255.255.1', NODE_ENV: 'test' };
  for (const k of ['ACCESS_MODE', 'HTTPS_PORT', 'LOCAL_NETWORKS', 'SETUP_TOKEN', 'SECRET_KEY', 'SECRET_KEY_FILE', 'SECRET_KEY_PREVIOUS', 'SECRET_KEY_PREVIOUS_FILE', 'ALLOWED_INTERNAL_HOSTS', 'BACKUP_KEEP', 'AUDIT_DAYS', 'APP_VERSION', 'ALLOW_INSECURE_TRANSPORT']) delete base[k];
  const fullEnv = { ...base, ...env, DATA_DIR: dataDir };
  for (const [k, v] of Object.entries(fullEnv)) if (v === undefined) delete fullEnv[k];

  const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: fullEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  const srv = {
    port, dataDir, child, url: `http://127.0.0.1:${port}`, get log() { return log; },
    // Beendet den Server wie `docker stop` (SIGTERM) und liefert den Exit-Code
    async stop({ keepData = false } = {}) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const code = await exited;
      if (!keepData) fs.rmSync(dataDir, { recursive: true, force: true });
      return code;
    },
    setupToken() { return log.match(/Einrichtungscode: ([A-Z0-9-]+)/)?.[1]; },
  };
  if (expectExit) {
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 10000))]);
    fs.rmSync(dataDir, { recursive: true, force: true });
    return { code, log };
  }
  // warten, bis der Server antwortet und der Einrichtungscode im Log steht
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Server beendet (Code ${child.exitCode}):\n${log}`);
    try {
      const r = await fetch(`${srv.url}/api/health`);
      if (r.ok && /läuft auf Port/.test(log)) return srv;
    } catch { /* noch nicht bereit */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  await srv.stop();
  throw new Error(`Server startet nicht:\n${log}`);
}

// Kleiner API-Client mit Cookie und dem Schutz-Header x-mbs
export function client(url) {
  let cookie = '';
  async function call(method, p, body, headers = {}) {
    const h = { 'x-mbs': '1', ...headers };
    if (cookie) h.cookie = cookie;
    let payload = body;
    if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(url + p, { method, headers: h, body: payload, redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = /mbs=;/.test(set) ? '' : set.split(';')[0];
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, headers: r.headers, json, text };
  }
  return {
    call, get cookie() { return cookie; }, set cookie(v) { cookie = v; },
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b, h) => call('POST', p, b ?? {}, h),
    put: (p, b, h) => call('PUT', p, b ?? {}, h),
    del: (p, b, h) => call('DELETE', p, b ?? {}, h),
  };
}

export const totpCode = (secret) => otp.generate({ secret });

// Ersteinrichtung + Pflicht-2FA für den Admin; liefert den angemeldeten Client und das TOTP-Geheimnis
export async function setupAdmin(srv, username = 'admin') {
  const c = client(srv.url);
  const r = await c.post('/api/setup', { setupToken: srv.setupToken(), username, password: PASSWORD, displayName: 'Test Admin' });
  if (r.status !== 200) throw new Error(`Einrichtung fehlgeschlagen: ${r.status} ${r.text}`);
  const s = await c.post('/api/me/totp/setup');
  const e = await c.post('/api/me/totp/enable', { token: await totpCode(s.json.secret) });
  if (e.status !== 200) throw new Error(`2FA fehlgeschlagen: ${e.text}`);
  return { admin: c, secret: s.json.secret };
}

// Normalen Benutzer anlegen und anmelden
export async function createUser(srv, admin, username = 'erika') {
  const r = await admin.post('/api/admin/users', { username, password: PASSWORD, displayName: username });
  if (r.status !== 200) throw new Error(`Benutzer anlegen fehlgeschlagen: ${r.text}`);
  const c = client(srv.url);
  const l = await c.post('/api/login', { username, password: PASSWORD });
  if (l.status !== 200) throw new Error(`Anmeldung fehlgeschlagen: ${l.text}`);
  return c;
}
