// MAILbutSMART – Datenbank & Verschlüsselung
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- Schlüssel für die Verschlüsselung der Postfach-Passwörter ----------
// Reihenfolge: SECRET_KEY_FILE (z. B. Docker-Secret) → SECRET_KEY → data/secret.key (wird automatisch erzeugt).
// Ein selbst gewählter Schlüssel muss mindestens 32 Zeichen lang sein, sonst startet der Container nicht.
// Schlüsselwechsel: Der alte Schlüssel steht in SECRET_KEY_PREVIOUS_FILE, SECRET_KEY_PREVIOUS oder data/secret.key.previous
// (legt `node src/rotate-key.js` an). Beim Start wird alles, was noch mit dem alten Schlüssel verschlüsselt ist, neu verschlüsselt.
const MIN_KEY_LENGTH = 32;
const derive = (value) => crypto.createHash('sha256').update(value).digest();
function checkOwnKey(value, source) {
  if (value.length < MIN_KEY_LENGTH) {
    console.error(`[sicherheit] ${source} ist zu kurz (${value.length} Zeichen, mindestens ${MIN_KEY_LENGTH}). ` +
      'Erzeugen z. B. mit: openssl rand -hex 32');
    process.exit(1);
  }
  return derive(value);
}
function readKeyFile(file, source) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) {
    console.error(`[sicherheit] ${source} ${file} ist nicht lesbar: ${e.message}`);
    process.exit(1);
  }
}
export const KEY_FILE = path.join(DATA_DIR, 'secret.key');
export const PREVIOUS_KEY_FILE = path.join(DATA_DIR, 'secret.key.previous');
function loadKey() {
  if (process.env.SECRET_KEY_FILE) return checkOwnKey(readKeyFile(process.env.SECRET_KEY_FILE, 'SECRET_KEY_FILE'), 'SECRET_KEY_FILE');
  if (process.env.SECRET_KEY) return checkOwnKey(process.env.SECRET_KEY, 'SECRET_KEY');
  if (!fs.existsSync(KEY_FILE)) {
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return derive(fs.readFileSync(KEY_FILE, 'utf8').trim());
}
function loadPreviousKeys() {
  const keys = [];
  if (process.env.SECRET_KEY_PREVIOUS_FILE) keys.push(derive(readKeyFile(process.env.SECRET_KEY_PREVIOUS_FILE, 'SECRET_KEY_PREVIOUS_FILE')));
  if (process.env.SECRET_KEY_PREVIOUS) keys.push(derive(process.env.SECRET_KEY_PREVIOUS));
  if (fs.existsSync(PREVIOUS_KEY_FILE)) keys.push(derive(fs.readFileSync(PREVIOUS_KEY_FILE, 'utf8').trim()));
  return keys.filter((k) => !k.equals(KEY));
}
const KEY = loadKey();
const PREVIOUS_KEYS = loadPreviousKeys();

function encryptWith(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function decryptWith(key, blob) {
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
export function encrypt(plain) {
  if (plain == null || plain === '') return null;
  return encryptWith(KEY, plain);
}
export function decrypt(blob) {
  if (!blob) return '';
  try { return decryptWith(KEY, blob); } catch (e) {
    for (const k of PREVIOUS_KEYS) { try { return decryptWith(k, blob); } catch { /* nächster Schlüssel */ } }
    throw e;
  }
}

// Sitzungs-Tokens liegen nur als SHA-256-Hash in der Datenbank – wer eine Kopie der Datenbank hat, kann damit keine Sitzung übernehmen
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// ---------- Schema ----------
export const db = new Database(path.join(DATA_DIR, 'mailbutsmart.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL DEFAULT 993, imap_secure INTEGER NOT NULL DEFAULT 1,
  smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL DEFAULT 587, smtp_secure INTEGER NOT NULL DEFAULT 0,
  username TEXT NOT NULL,
  password_enc TEXT,
  sig_new INTEGER, sig_reply INTEGER,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS signatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  html TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS autoreply (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  start_at TEXT, end_at TEXT,
  subject TEXT NOT NULL DEFAULT 'Abwesenheitsnotiz',
  html TEXT NOT NULL DEFAULT '',
  last_uid INTEGER NOT NULL DEFAULT 0,
  uidvalidity TEXT,
  replied TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS caldav (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  username TEXT NOT NULL,
  password_enc TEXT
);
CREATE TABLE IF NOT EXISTS local_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  ics TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recipients (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  used INTEGER NOT NULL DEFAULT 1,
  last_used INTEGER NOT NULL,
  PRIMARY KEY (user_id, address)
);
`);

CREATE_EXTRA();
function CREATE_EXTRA() {
  db.exec("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('auth_source')) db.exec("ALTER TABLE users ADD COLUMN auth_source TEXT NOT NULL DEFAULT 'local'");
  if (!cols.includes('require_totp')) db.exec('ALTER TABLE users ADD COLUMN require_totp INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('ldap_dn')) db.exec('ALTER TABLE users ADD COLUMN ldap_dn TEXT');
  if (!cols.includes('last_login')) db.exec('ALTER TABLE users ADD COLUMN last_login TEXT');
  // Sitzungen: letzte Aktivität (Ablauf bei Inaktivität) und letzte Prüfung gegen LDAP/AD
  const scols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  if (!scols.includes('last_seen')) {
    db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0');
    db.prepare('UPDATE sessions SET last_seen = ?').run(Date.now()); // bestehende Sitzungen nicht sofort beenden
  }
  if (!scols.includes('ldap_checked')) db.exec('ALTER TABLE sessions ADD COLUMN ldap_checked INTEGER NOT NULL DEFAULT 0');
  // Abwesenheitsnotiz: Zähler für das Tageslimit
  const acols = db.prepare('PRAGMA table_info(autoreply)').all().map((c) => c.name);
  if (!acols.includes('sent_day')) db.exec('ALTER TABLE autoreply ADD COLUMN sent_day TEXT');
  if (!acols.includes('sent_count')) db.exec('ALTER TABLE autoreply ADD COLUMN sent_count INTEGER NOT NULL DEFAULT 0');
  if (!acols.includes('enabled_at')) db.exec('ALTER TABLE autoreply ADD COLUMN enabled_at TEXT'); // ab wann beantwortet wird
  // Anmeldeversuche dauerhaft speichern, damit ein Neustart die Sperre nicht aufhebt
  db.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT NOT NULL, ts INTEGER NOT NULL)');
  db.exec('CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts (key, ts)');
  // Sitzungsübersicht: wann, von wo und mit welchem Browser angemeldet
  if (!scols.includes('created')) db.exec('ALTER TABLE sessions ADD COLUMN created INTEGER NOT NULL DEFAULT 0');
  if (!scols.includes('ip')) db.exec("ALTER TABLE sessions ADD COLUMN ip TEXT NOT NULL DEFAULT ''");
  if (!scols.includes('user_agent')) db.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''");
  // Bestehende Sitzungen einmalig auf gehashte Tokens umstellen (angemeldete Benutzer bleiben angemeldet)
  if (!db.prepare("SELECT 1 FROM config WHERE key = 'session_tokens_hashed'").get()) {
    db.transaction(() => {
      const up = db.prepare('UPDATE sessions SET token = ? WHERE token = ?');
      for (const { token } of db.prepare('SELECT token FROM sessions').all()) up.run(hashToken(token), token);
      db.prepare("INSERT INTO config (key, value) VALUES ('session_tokens_hashed', '1')").run();
    })();
  }
  // Audit-Log: sicherheitsrelevante Ereignisse (Anmeldungen, Admin-Änderungen …). Ohne Fremdschlüssel,
  // damit Einträge gelöschter Benutzer erhalten bleiben.
  db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id INTEGER, username TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1)`);
  db.exec('CREATE INDEX IF NOT EXISTS audit_log_ts ON audit_log (ts)');
  db.exec(`CREATE TABLE IF NOT EXISTS send_operations (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, created INTEGER NOT NULL,
    result TEXT, PRIMARY KEY (user_id, request_id))`);
}

// ---------- Schlüsselwechsel ----------
// Alle verschlüsselten Werte, die sich mit dem aktuellen Schlüssel nicht öffnen lassen, mit einem alten Schlüssel
// entschlüsseln und mit dem aktuellen neu verschlüsseln.
export function reencryptAll() {
  const result = { updated: 0, failed: 0 };
  const fix = (blob) => {
    if (!blob) return null;
    try { decryptWith(KEY, blob); return null; } catch { /* alter Schlüssel? */ }
    for (const k of PREVIOUS_KEYS) { try { return encryptWith(KEY, decryptWith(k, blob)); } catch { /* nächster */ } }
    result.failed++;
    return null;
  };
  db.transaction(() => {
    for (const [table, idCol, col] of [['accounts', 'id', 'password_enc'], ['caldav', 'id', 'password_enc'], ['users', 'id', 'totp_secret']]) {
      const up = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${idCol} = ?`);
      for (const row of db.prepare(`SELECT ${idCol} AS id, ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL`).all()) {
        const next = fix(row.v);
        if (next) { up.run(next, row.id); result.updated++; }
      }
    }
    const ldapRow = db.prepare("SELECT value FROM config WHERE key = 'ldap'").get();
    if (ldapRow) {
      const c = JSON.parse(ldapRow.value);
      const next = fix(c.bindPasswordEnc);
      if (next) { c.bindPasswordEnc = next; db.prepare("UPDATE config SET value = ? WHERE key = 'ldap'").run(JSON.stringify(c)); result.updated++; }
    }
  })();
  return result;
}
if (PREVIOUS_KEYS.length) {
  const r = reencryptAll();
  console.log(`[sicherheit] Schlüsselwechsel: ${r.updated} Werte mit dem neuen Schlüssel verschlüsselt.`);
  if (r.failed) console.error(`[sicherheit] Schlüsselwechsel: ${r.failed} Werte ließen sich mit keinem Schlüssel öffnen – diese Passwörter müssen neu eingegeben werden.`);
  else console.log('[sicherheit] Der alte Schlüssel wird nicht mehr gebraucht. Aufheben, solange es ältere Sicherungen gibt, die damit verschlüsselt sind.');
}

// ---------- Audit-Log ----------
const AUDIT_DAYS = Number(process.env.AUDIT_DAYS || 365);
const auditInsert = db.prepare('INSERT INTO audit_log (ts, user_id, username, ip, action, detail, ok) VALUES (?, ?, ?, ?, ?, ?, ?)');
export function audit({ user, userId, username, ip = '', action, detail = '', ok = true }) {
  try { auditInsert.run(Date.now(), user?.id ?? userId ?? null, user?.username ?? username ?? '', ip || '', action, String(detail || '').slice(0, 500), ok ? 1 : 0); }
  catch (e) { console.error('[audit] Eintrag nicht gespeichert:', e.message); }
}

// 2FA ist Pflicht für Administratoren und für Benutzer, bei denen der Admin es verlangt
export const totpRequired = (u) => !!(u.is_admin || u.require_totp);

export function userSettings(user) {
  try { return JSON.parse(user.settings || '{}'); } catch { return {}; }
}

// Abgelaufene Sitzungen regelmäßig entfernen
setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('DELETE FROM login_attempts WHERE ts < ?').run(Date.now() - 3600_000);
  db.prepare('DELETE FROM send_operations WHERE created < ?').run(Date.now() - 30 * 86400_000);
  if (AUDIT_DAYS > 0) db.prepare('DELETE FROM audit_log WHERE ts < ?').run(Date.now() - AUDIT_DAYS * 86400_000);
}, 3600_000).unref();
