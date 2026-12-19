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
const MIN_KEY_LENGTH = 32;
function checkOwnKey(value, source) {
  if (value.length < MIN_KEY_LENGTH) {
    console.error(`[sicherheit] ${source} ist zu kurz (${value.length} Zeichen, mindestens ${MIN_KEY_LENGTH}). ` +
      'Erzeugen z. B. mit: openssl rand -hex 32');
    process.exit(1);
  }
  return crypto.createHash('sha256').update(value).digest();
}
function loadKey() {
  if (process.env.SECRET_KEY_FILE) {
    let value;
    try { value = fs.readFileSync(process.env.SECRET_KEY_FILE, 'utf8').trim(); } catch (e) {
      console.error(`[sicherheit] SECRET_KEY_FILE ${process.env.SECRET_KEY_FILE} ist nicht lesbar: ${e.message}`);
      process.exit(1);
    }
    return checkOwnKey(value, 'SECRET_KEY_FILE');
  }
  if (process.env.SECRET_KEY) return checkOwnKey(process.env.SECRET_KEY, 'SECRET_KEY');
  const keyFile = path.join(DATA_DIR, 'secret.key');
  if (!fs.existsSync(keyFile)) {
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return crypto.createHash('sha256').update(fs.readFileSync(keyFile, 'utf8').trim()).digest();
}
const KEY = loadKey();

export function encrypt(plain) {
  if (plain == null || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
export function decrypt(blob) {
  if (!blob) return '';
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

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
  // Anmeldeversuche dauerhaft speichern, damit ein Neustart die Sperre nicht aufhebt
  db.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT NOT NULL, ts INTEGER NOT NULL)');
  db.exec('CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts (key, ts)');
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
}, 3600_000).unref();
