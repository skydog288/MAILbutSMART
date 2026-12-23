// MAILbutSMART – Webserver & API
import express from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import * as otp from 'otplib';
import { db, DATA_DIR, encrypt, decrypt, userSettings, totpRequired, hashToken, audit } from './db.js';
import * as ldap from './ldap.js';
import * as imap from './imap.js';
import * as smtp from './smtp.js';
import { sendOnce } from './sendguard.js';
import * as cal from './calendar.js';
import { startAutoreply, isActive } from './autoreply.js';
import { startBackups } from './backup.js';
import * as netguard from './netguard.js';
import * as access from './access.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8080);
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 14);          // feste Obergrenze einer Sitzung
const SESSION_IDLE_HOURS = Number(process.env.SESSION_IDLE_HOURS || 12); // Abmeldung nach so langer Inaktivität
const LDAP_RECHECK_MINUTES = Number(process.env.LDAP_RECHECK_MINUTES || 60); // LDAP/AD-Konten regelmäßig neu prüfen
// Version: beim Docker-Build aus dem Git-Tag (APP_VERSION), sonst aus package.json
const VERSION = process.env.APP_VERSION || JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const app = express();
// TRUST_PROXY: Adresse des Reverse Proxys (Node64), damit nur er die echte Client-IP mitteilen darf.
// Ohne Angabe wird jedem Rechner mit privater IP vertraut – dann kann ein Gerät im LAN seine IP vortäuschen.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
if (!process.env.TRUST_PROXY) console.warn('[sicherheit] TRUST_PROXY ist nicht gesetzt – bitte die IP des Reverse Proxys (Node64) eintragen.');
if (process.env.TLS_INSECURE === '1') {
  console.warn('[sicherheit] ==================================================================');
  console.warn('[sicherheit] TLS_INSECURE=1: Zertifikate von IMAP- und SMTP-Servern werden NICHT geprüft!');
  console.warn('[sicherheit] Verbindungen können abgehört und manipuliert werden. Nur zum Testen verwenden.');
  console.warn('[sicherheit] ==================================================================');
}
if (process.env.ALLOW_INSECURE_TRANSPORT === '1') console.warn('[sicherheit] ALLOW_INSECURE_TRANSPORT=1: unverschlüsselte Mail-/CalDAV-Verbindungen sind erlaubt. Nur für Testumgebungen.');
app.disable('x-powered-by');

// Zugriffsmodus (ACCESS_MODE: open/local/proxy) und lokaler HTTPS-Port – siehe src/access.js
access.checkConfig();
app.use(access.middleware(app));
// Größengrenzen: JSON standardmäßig klein (auch für Anfragen ohne Anmeldung wie /api/login),
// größer nur dort, wo HTML mit eingebetteten Bildern gespeichert wird (Signaturen, Abwesenheitsnotiz).
const MB = 1024 * 1024;
// Anhang-Grenzen: Der Admin stellt sie in den Einstellungen ein (Tabelle config, Schlüssel mail_limits).
// Solange er nichts gespeichert hat, gelten MAX_ATTACHMENT_MB und MAX_ATTACHMENT_FILES aus der Umgebung.
const LIMIT_DEFAULTS = { maxAttachmentMb: Number(process.env.MAX_ATTACHMENT_MB || 25), maxAttachmentFiles: Number(process.env.MAX_ATTACHMENT_FILES || 20) };
const LIMIT_RANGE = { maxAttachmentMb: [1, 200], maxAttachmentFiles: [1, 100] };
function mailLimits() {
  let saved = {};
  const row = db.prepare("SELECT value FROM config WHERE key = 'mail_limits'").get();
  try { saved = row ? JSON.parse(row.value) : {}; } catch { /* ungültig → Standard */ }
  return { maxAttachmentMb: saved.maxAttachmentMb ?? LIMIT_DEFAULTS.maxAttachmentMb, maxAttachmentFiles: saved.maxAttachmentFiles ?? LIMIT_DEFAULTS.maxAttachmentFiles, custom: !!row };
}
const jsonSmall = express.json({ limit: '100kb' });
const jsonLarge = express.json({ limit: '5mb' });
const LARGE_JSON = /^\/api\/(signatures(\/\d+)?|accounts\/\d+\/autoreply)$/;
// Die großen Routen lesen ihren Inhalt erst nach der Anmeldeprüfung (jsonLarge direkt an der Route)
app.use((req, res, next) => (LARGE_JSON.test(req.path) ? next() : jsonSmall(req, res, next)));
// Uploads liegen im Arbeitsspeicher. Darum: Anzahl der Dateien begrenzen und die Gesamtgröße schon
// vor dem Einlesen am Content-Length-Header prüfen (Anhänge insgesamt + 10 MB für den Text mit eingebetteten Bildern).
// defParamCharset utf8: Browser schicken Dateinamen in UTF-8 – sonst würde aus „Prüfbericht.pdf“ „PrÃ¼fbericht.pdf“.
const imageUpload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: 300 * 1024, files: 1, fields: 0 } });
function limitUpload(maxBytes, tooLarge) {
  return (req, res, next) => {
    const len = Number(req.headers['content-length']);
    if (!req.headers['content-length'] || !Number.isFinite(len)) return res.status(411).json({ error: 'Die Größe der Anfrage fehlt.' });
    if (len > maxBytes) { res.setHeader('Connection', 'close'); return res.status(413).json({ error: tooLarge }); }
    next();
  };
}
// Grenzen bei jeder Anfrage neu lesen, damit Änderungen des Admins sofort gelten
function mailUpload(req, res, next) {
  const L = req.mailLimits = mailLimits();
  limitUpload((L.maxAttachmentMb + 10) * MB, `Die Anhänge sind zusammen zu groß (höchstens ${L.maxAttachmentMb} MB).`)(req, res, () => {
    multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: L.maxAttachmentMb * MB, files: L.maxAttachmentFiles, fields: 5, fieldSize: 10 * MB, parts: L.maxAttachmentFiles + 5 } })
      .array('files', L.maxAttachmentFiles)(req, res, next);
  });
}

// ---------- Sicherheits-Header ----------
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // HSTS nur, wenn die Anfrage per HTTPS über den Reverse Proxy kam (X-Forwarded-Proto). Nicht beim lokalen HTTPS-Port:
  // Mit selbst signiertem Zertifikat ließe sich die Warnung des Browsers sonst nicht mehr wegklicken.
  if (req.secure && !req.socket.encrypted) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'");
  next();
});

// ---------- Hilfsfunktionen ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const verifyTotp = async (secret, token) => /^\d{6}$/.test(token) && !!(await otp.verify({ secret, token, epochTolerance: 30 }))?.valid;

function parseCookies(req) {
  // Cookies anderer Anwendungen auf derselben Domain können ungültig kodiert sein – die dürfen hier nichts auslösen
  const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
  return Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decode(v.join('='))]));
}
function setSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token, user_id, expires, last_seen, ldap_checked, created, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(hashToken(token), userId, now + SESSION_DAYS * 86400_000, now, now, now, req.ip || '', String(req.headers['user-agent'] || '').slice(0, 300));
  res.setHeader('Set-Cookie', `mbs=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${req.secure ? '; Secure' : ''}`);
}
// Passwortprüfung: Mindestlänge + Abgleich mit geleakten Passwörtern (Have I Been Pwned, k-Anonymität:
// es werden nur die ersten 5 Zeichen des SHA-1-Hashs übertragen). HIBP_CHECK=0 schaltet den Abgleich ab.
async function checkPassword(password, label = 'Das Passwort') {
  if (!password || password.length < 10) throw bad(`${label} braucht mindestens 10 Zeichen.`);
  if (process.env.HIBP_CHECK === '0') return;
  const hash = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  try {
    const r = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, { headers: { 'Add-Padding': 'true', 'User-Agent': 'MAILbutSMART' }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const hit = (await r.text()).split('\n').find((l) => l.startsWith(hash.slice(5)));
    const count = hit ? Number(hit.split(':')[1]) : 0;
    if (count > 0) throw bad(`${label} ist in bekannten Datenlecks aufgetaucht (${count.toLocaleString('de-DE')}-mal) – bitte ein anderes wählen.`);
  } catch (e) {
    if (e.status) throw e;
    console.warn(`[sicherheit] Passwort-Abgleich mit Have I Been Pwned nicht möglich (${e.message}) – Passwort wird ohne Abgleich angenommen.`);
  }
}
function publicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.display_name, isAdmin: !!u.is_admin, totp: !!u.totp_secret,
    totpRequired: totpRequired(u), mustSetupTotp: totpRequired(u) && !u.totp_secret, authSource: u.auth_source, settings: userSettings(u),
    limits: (({ maxAttachmentMb, maxAttachmentFiles }) => ({ maxAttachmentMb, maxAttachmentFiles }))(mailLimits()),
    ...(u.is_admin ? { version: VERSION } : {}),
  };
}

// Schutz gegen Cross-Site-Anfragen: ändernde Aufrufe brauchen unseren Header
// Zusätzlich: Browser schicken bei ändernden Aufrufen den Origin mit – er muss zu unserer eigenen Adresse passen.
// ALLOWED_ORIGINS (kommagetrennt, z. B. https://mail.itbutsmart.de) erlaubt weitere Adressen, falls der Proxy den Host umschreibt.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim().toLowerCase()).filter(Boolean);
function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // kein Browser oder sehr alter Browser – der Header-Schutz oben greift trotzdem
  if (origin === 'null') return false;
  let host;
  try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
  if (ALLOWED_ORIGINS.includes(origin.toLowerCase())) return true;
  const own = [req.headers['x-forwarded-host'], req.headers.host].filter(Boolean).flatMap((h) => String(h).split(',')).map((h) => h.trim().toLowerCase());
  return own.includes(host);
}
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.headers['x-mbs'] !== '1') return res.status(403).json({ error: 'Ungültige Anfrage' });
  if (req.method !== 'GET' && !originOk(req)) {
    console.warn(`[sicherheit] Anfrage mit fremdem Origin abgewiesen: ${req.headers.origin} (Host: ${req.headers.host})`);
    return res.status(403).json({ error: 'Ungültige Anfrage (fremde Herkunft)' });
  }
  next();
});

// ---------- Sitzungen beenden ----------
// Offene Live-Verbindungen (Server-Sent Events) gehören zu einer Sitzung. Endet die Sitzung, wird auch die
// Verbindung getrennt – sonst kämen nach dem Abmelden weiter Benachrichtigungen über neue Mails an.
const streams = new Set(); // { res, token, userId }
function closeStreams(match) {
  for (const st of streams) if (match(st)) { streams.delete(st); st.res.end(); }
}
// Löscht die passenden Sitzungen (WHERE-Bedingung mit Parametern) und trennt ihre Live-Verbindungen
function endSessions(where, ...params) {
  const tokens = new Set(db.prepare(`SELECT token FROM sessions WHERE ${where}`).all(...params).map((r) => r.token));
  if (tokens.size) db.prepare(`DELETE FROM sessions WHERE ${where}`).run(...params);
  closeStreams((st) => tokens.has(st.token));
  return tokens.size;
}
const sessionAlive = db.prepare('SELECT 1 FROM sessions WHERE token = ? AND expires > ? AND last_seen > ?');
const isAlive = (token) => !!sessionAlive.get(token, Date.now(), Date.now() - SESSION_IDLE_HOURS * 3600_000);

const ldapChecks = new Map(); // user_id -> laufende Prüfung (parallele Anfragen warten auf dieselbe)
async function checkLdapSession(row) {
  if (!ldapChecks.has(row.id)) {
    ldapChecks.set(row.id, (async () => {
      const r = await ldap.recheck(row.username);
      if (r && !r.ok) {
        endSessions('user_id = ?', row.id);
        console.log(`[ldap] Sitzungen von ${row.username} beendet: ${r.reason}`);
        audit({ user: row, action: 'ldap.revoked', detail: r.reason, ok: false });
        return false;
      }
      // r === null: Domänencontroller nicht erreichbar → Sitzung bleibt, nächster Versuch nach dem Prüfintervall
      if (r?.adminManaged) {
        db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(r.isAdmin ? 1 : 0, row.id);
        if (row.is_admin && !r.isAdmin) for (const a of db.prepare('SELECT id FROM accounts WHERE user_id = ?').all(row.id)) imap.dropClient(a.id);
      }
      db.prepare('UPDATE sessions SET ldap_checked = ? WHERE user_id = ?').run(Date.now(), row.id);
      return true;
    })().finally(() => ldapChecks.delete(row.id)));
  }
  return ldapChecks.get(row.id);
}

async function auth(req, res, next) {
  const cookie = parseCookies(req).mbs;
  const token = cookie && hashToken(cookie);
  const now = Date.now();
  const s = token && db.prepare('SELECT * FROM sessions WHERE token = ? AND expires > ? AND last_seen > ?').get(token, now, now - SESSION_IDLE_HOURS * 3600_000);
  if (!s) {
    if (token) endSessions('token = ?', token);
    return res.status(401).json({ error: 'Nicht angemeldet' });
  }
  let row = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  if (!row) return res.status(401).json({ error: 'Nicht angemeldet' });
  if (row.auth_source === 'ldap' && now - s.ldap_checked > LDAP_RECHECK_MINUTES * 60_000) {
    if (!(await checkLdapSession(row))) return res.status(401).json({ error: 'Nicht angemeldet' });
    row = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  }
  // Aktivität höchstens einmal pro Minute speichern
  if (now - s.last_seen > 60_000) db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(now, token);
  req.user = row; req.token = token; // req.token = Hash des Tokens (so steht er in der Datenbank)
  // Pflicht-2FA: bis zur Einrichtung sind nur Profil, 2FA-Einrichtung und Abmelden erlaubt
  if (totpRequired(row) && !row.totp_secret && !TOTP_SETUP_PATHS.has(req.originalUrl.split('?')[0])) {
    return res.status(403).json({ error: 'Bitte zuerst die Zwei-Faktor-Anmeldung einrichten.', code: 'totp_setup_required' });
  }
  next();
}
const TOTP_SETUP_PATHS = new Set(['/api/me', '/api/me/totp/setup', '/api/me/totp/enable', '/api/logout']);
const admin = (req, res, next) => (req.user.is_admin ? next() : res.status(403).json({ error: 'Nur für Administratoren' }));

// ---------- Ersteinrichtung & Anmeldung ----------
// Anmeldeversuche liegen in der Datenbank und überstehen einen Neustart. Grenzen je 15 Minuten:
//   40 je IP-Adresse · 10 je IP + Benutzername · 30 je Benutzername (gegen verteilte Angriffe von vielen IPs)
const DUMMY_HASH = bcrypt.hashSync(crypto.randomUUID(), 12); // für unbekannte Benutzer: gleich lange rechnen wie bei bekannten
const usedCodes = new Map(); // Schutz gegen erneute Verwendung eines TOTP-Codes (kurzlebig, darf im Speicher liegen)
const WINDOW = 15 * 60_000;
const countAttempts = db.prepare('SELECT COUNT(*) n FROM login_attempts WHERE key = ? AND ts > ?');
const addAttempt = db.prepare('INSERT INTO login_attempts (key, ts) VALUES (?, ?)');
function throttle(ip, username) {
  const now = Date.now();
  const limits = [
    [`ip|${ip}`, 40, 'Zu viele Anmeldeversuche von dieser Adresse – bitte 15 Minuten warten.'],
    [`ipuser|${ip}|${username}`, 10, 'Zu viele Anmeldeversuche – bitte 15 Minuten warten.'],
    [`user|${username}`, 30, 'Zu viele Anmeldeversuche für dieses Konto – bitte 15 Minuten warten.'],
  ];
  for (const [key, max, msg] of limits) if (countAttempts.get(key, now - WINDOW).n >= max) throw bad(msg, 429);
  db.transaction(() => { for (const [key] of limits) addAttempt.run(key, now); })();
}
const clearAttempts = (ip, username) => db.prepare('DELETE FROM login_attempts WHERE key IN (?, ?)').run(`ipuser|${ip}|${username}`, `user|${username}`);

// Ersteinrichtung nur mit Einrichtungscode: Er steht beim Start im Container-Log (oder kommt aus SETUP_TOKEN).
// Ohne ihn könnte jeder, der die Seite vor dir öffnet, sich selbst zum Administrator machen.
const needsSetup = () => db.prepare('SELECT COUNT(*) n FROM users').get().n === 0;
const normToken = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
let setupToken = null;
function announceSetupToken() {
  if (!needsSetup()) return;
  if (process.env.SETUP_TOKEN) {
    if (normToken(process.env.SETUP_TOKEN).length < 12) { console.error('[sicherheit] SETUP_TOKEN ist zu kurz (mindestens 12 Buchstaben/Ziffern).'); process.exit(1); }
    setupToken = normToken(process.env.SETUP_TOKEN);
    console.log('[einrichtung] Ersteinrichtung offen – Einrichtungscode ist der Wert von SETUP_TOKEN.');
    return;
  }
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O und 1/I
  const raw = Array.from(crypto.randomBytes(16), (b) => ALPHA[b % 32]).join('');
  setupToken = raw;
  console.log('[einrichtung] ==================================================================');
  console.log(`[einrichtung] Einrichtungscode: ${raw.match(/.{4}/g).join('-')}`);
  console.log('[einrichtung] Wird bei der Ersteinrichtung abgefragt und gilt bis zum nächsten Neustart.');
  console.log('[einrichtung] ==================================================================');
}

app.get('/api/setup-status', (req, res) => res.json({ needsSetup: needsSetup(), ldap: ldap.getConfig().enabled }));

app.post('/api/setup', wrap(async (req, res) => {
  if (!needsSetup()) throw bad('Bereits eingerichtet', 409);
  throttle(req.ip, '#setup');
  const given = Buffer.from(normToken(req.body?.setupToken));
  const want = Buffer.from(setupToken || '');
  if (!setupToken || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    console.warn(`[sicherheit] Ersteinrichtung mit falschem Einrichtungscode von ${req.ip}`);
    audit({ ip: req.ip, action: 'setup', detail: 'falscher Einrichtungscode', ok: false });
    throw bad('Der Einrichtungscode ist falsch. Er steht im Container-Log (docker logs mailbutsmart).', 403);
  }
  const { username, password, displayName } = req.body || {};
  if (!username) throw bad('Benutzername angeben.');
  await checkPassword(password);
  if (!needsSetup() || !setupToken) throw bad('Bereits eingerichtet', 409);
  const r = db.prepare('INSERT INTO users (username, display_name, password_hash, is_admin) VALUES (?, ?, ?, 1)').run(username.trim(), displayName || username, bcrypt.hashSync(password, 12));
  setupToken = null;
  console.log(`[einrichtung] Administrator ${username.trim()} angelegt – Ersteinrichtung abgeschlossen.`);
  audit({ userId: r.lastInsertRowid, username: username.trim(), ip: req.ip, action: 'setup', detail: 'Administrator angelegt' });
  setSession(req, res, r.lastInsertRowid);
  res.json({ ok: true });
}));

app.post('/api/login', wrap(async (req, res) => {
  const { totp } = req.body || {};
  const username = String(req.body?.username ?? ''), password = String(req.body?.password ?? '');
  const uname = username.trim().toLowerCase();
  throttle(req.ip, uname);
  const failed = (msg, detail, user) => {
    audit({ user, username: user ? undefined : String(username).trim().slice(0, 100), ip: req.ip, action: 'login', detail, ok: false });
    return bad(msg, 401);
  };
  let u = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim());
  if (u && u.auth_source === 'local') {
    if (!await bcrypt.compare(password, u.password_hash)) throw failed('Benutzername oder Passwort falsch.', 'falsches Passwort', u);
  } else {
    // LDAP / Active Directory
    const cfg = ldap.getConfig();
    if (!cfg.enabled) await bcrypt.compare(password, DUMMY_HASH);
    if (!cfg.enabled) throw failed(u ? 'Die LDAP-Anmeldung ist derzeit ausgeschaltet.' : 'Benutzername oder Passwort falsch.', u ? 'LDAP ausgeschaltet' : 'unbekannter Benutzer', u);
    let info;
    try { info = await ldap.authenticate(username.trim(), password); } catch (e) {
      if (e.status === 403) audit({ user: u, username: u ? undefined : String(username).trim().slice(0, 100), ip: req.ip, action: 'login', detail: `LDAP: ${e.message}`, ok: false });
      throw e;
    }
    if (!info) throw failed('Benutzername oder Passwort falsch.', u ? 'falsches Passwort (LDAP)' : 'unbekannter Benutzer oder falsches Passwort (LDAP)', u);
    u = db.prepare("SELECT * FROM users WHERE ldap_dn = ? OR (username = ? AND auth_source = 'ldap')").get(info.dn, info.username);
    if (db.prepare("SELECT 1 FROM users WHERE username = ? AND auth_source = 'local'").get(info.username)) throw bad('Es gibt bereits einen lokalen Benutzer mit diesem Namen – bitte den Administrator fragen.', 409);
    if (!u) {
      const r = db.prepare("INSERT INTO users (username, display_name, password_hash, is_admin, auth_source, ldap_dn) VALUES (?, ?, '!ldap', ?, 'ldap', ?)")
        .run(info.username, info.displayName, info.isAdmin ? 1 : 0, info.dn);
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
      console.log(`[ldap] Benutzer ${info.username} angelegt`);
    } else {
      db.prepare('UPDATE users SET username = ?, display_name = ?, ldap_dn = ?, is_admin = CASE WHEN ? THEN ? ELSE is_admin END WHERE id = ?')
        .run(info.username, info.displayName, info.dn, info.adminManaged ? 1 : 0, info.isAdmin ? 1 : 0, u.id);
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
    }
  }
  if (u.totp_secret) {
    if (!totp) return res.json({ needTotp: true });
    const code = String(totp).replace(/\s/g, '');
    const ok = await verifyTotp(decrypt(u.totp_secret), code);
    if (!ok) throw failed('Der Bestätigungscode ist ungültig.', 'falscher 2FA-Code', u);
    if (usedCodes.get(u.id) === code) throw failed('Dieser Code wurde gerade schon verwendet – bitte den nächsten abwarten.', '2FA-Code erneut verwendet', u);
    usedCodes.set(u.id, code); setTimeout(() => { if (usedCodes.get(u.id) === code) usedCodes.delete(u.id); }, 120_000).unref();
  }
  clearAttempts(req.ip, uname);
  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(u.id);
  setSession(req, res, u.id);
  audit({ user: u, ip: req.ip, action: 'login', detail: u.auth_source === 'ldap' ? 'LDAP' : '' });
  res.json({ ok: true, mustSetupTotp: totpRequired(u) && !u.totp_secret });
}));

app.post('/api/logout', auth, (req, res) => {
  endSessions('token = ?', req.token);
  audit({ user: req.user, ip: req.ip, action: 'logout' });
  res.setHeader('Set-Cookie', 'mbs=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json(publicUser(req.user)));
app.put('/api/me', auth, (req, res) => {
  const { displayName, settings } = req.body || {};
  const s = { ...userSettings(req.user), ...(settings || {}) };
  db.prepare('UPDATE users SET display_name = COALESCE(?, display_name), settings = ? WHERE id = ?').run(displayName ?? null, JSON.stringify(s), req.user.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)));
});
app.post('/api/me/password', auth, wrap(async (req, res) => {
  if (req.user.auth_source !== 'local') throw bad('Dein Passwort wird im Verzeichnis (LDAP/AD) verwaltet.');
  const { current, password } = req.body || {};
  if (!await bcrypt.compare(String(current ?? ''), req.user.password_hash)) throw bad('Aktuelles Passwort ist falsch.', 401);
  await checkPassword(password, 'Das neue Passwort');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(password, 12), req.user.id);
  const ended = endSessions('user_id = ? AND token <> ?', req.user.id, req.token);
  audit({ user: req.user, ip: req.ip, action: 'password.change', detail: ended ? `${ended} andere Sitzung(en) beendet` : '' });
  res.json({ ok: true });
}));

// ---------- Eigene Sitzungen ----------
// Die Kennung einer Sitzung ist der Anfang des Token-Hashs – daraus lässt sich der Token nicht zurückrechnen.
const sessionId = (token) => token.slice(0, 16);
app.get('/api/me/sessions', auth, (req, res) => {
  const now = Date.now();
  const rows = db.prepare('SELECT token, created, last_seen, ip, user_agent FROM sessions WHERE user_id = ? AND expires > ? AND last_seen > ? ORDER BY last_seen DESC')
    .all(req.user.id, now, now - SESSION_IDLE_HOURS * 3600_000);
  res.json(rows.map((r) => ({ id: sessionId(r.token), created: r.created || null, lastSeen: r.last_seen, ip: r.ip, userAgent: r.user_agent, current: r.token === req.token })));
});
app.delete('/api/me/sessions/:id', auth, (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f]{16}$/.test(id)) throw bad('Sitzung nicht gefunden', 404);
  const current = sessionId(req.token) === id;
  if (!endSessions('user_id = ? AND substr(token, 1, 16) = ?', req.user.id, id)) throw bad('Sitzung nicht gefunden', 404);
  audit({ user: req.user, ip: req.ip, action: 'session.end', detail: current ? 'eigene Sitzung' : 'andere Sitzung' });
  if (current) res.setHeader('Set-Cookie', 'mbs=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true, current });
});
app.post('/api/me/sessions/logout-others', auth, (req, res) => {
  const n = endSessions('user_id = ? AND token <> ?', req.user.id, req.token);
  audit({ user: req.user, ip: req.ip, action: 'session.end', detail: `überall abgemeldet (${n} Sitzung(en))` });
  res.json({ ok: true, ended: n });
});

// Zwei-Faktor-Anmeldung (TOTP, z. B. Microsoft/Google Authenticator, Bitwarden)
const pendingTotp = new Map(); // Sitzungshash -> { secret, expires, userId }
const TOTP_SETUP_TTL = 10 * 60_000;
// Persistente, getrennte Limits je Nutzer (auch bei mehreren Sitzungen/IPs).
const totpAttempt = (userId) => {
  const now = Date.now(), key = `totp|${userId}`;
  if (countAttempts.get(key, now - WINDOW).n >= 10) throw bad('Zu viele 2FA-Versuche – bitte 15 Minuten warten.', 429);
  addAttempt.run(key, now);
};
setInterval(() => { for (const [k, p] of pendingTotp) if (p.expires < Date.now()) pendingTotp.delete(k); }, 60_000).unref();
app.post('/api/me/totp/setup', auth, wrap(async (req, res) => {
  if (req.user.totp_secret) throw bad('Die Zwei-Faktor-Anmeldung ist bereits eingerichtet.', 409);
  const secret = otp.generateSecret();
  pendingTotp.set(req.token, { secret, expires: Date.now() + TOTP_SETUP_TTL, userId: req.user.id });
  const uri = otp.generateURI({ issuer: 'MAILbutSMART', label: req.user.username, secret });
  res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220, color: { dark: '#0B1626', light: '#FFFFFF' } }) });
}));
app.post('/api/me/totp/enable', auth, wrap(async (req, res) => {
  if (req.user.totp_secret) throw bad('Die Zwei-Faktor-Anmeldung ist bereits eingerichtet.', 409);
  const pending = pendingTotp.get(req.token);
  if (!pending || pending.expires < Date.now()) { pendingTotp.delete(req.token); throw bad('Bitte die Einrichtung neu starten.'); }
  totpAttempt(req.user.id);
  const { secret } = pending;
  const ok = await verifyTotp(secret, String(req.body?.token || '').replace(/\s/g, ''));
  if (!ok) throw bad('Code stimmt nicht – Uhrzeit am Handy prüfen und erneut versuchen.');
  const updated = db.prepare('UPDATE users SET totp_secret = ? WHERE id = ? AND totp_secret IS NULL').run(encrypt(secret), req.user.id);
  if (!updated.changes) throw bad('Die Zwei-Faktor-Anmeldung ist bereits eingerichtet.', 409);
  for (const [key, p] of pendingTotp) if (p.userId === req.user.id) pendingTotp.delete(key);
  endSessions('user_id = ? AND token <> ?', req.user.id, req.token);
  db.prepare('DELETE FROM login_attempts WHERE key = ?').run(`totp|${req.user.id}`);
  audit({ user: req.user, ip: req.ip, action: 'totp.enable' });
  res.json({ ok: true });
}));
app.delete('/api/me/totp', auth, wrap(async (req, res) => {
  if (totpRequired(req.user)) throw bad(req.user.is_admin ? 'Für Administratoren ist die Zwei-Faktor-Anmeldung Pflicht.' : 'Die Zwei-Faktor-Anmeldung wurde für dein Konto vom Administrator verpflichtend gemacht.', 403);
  if (!req.user.totp_secret) throw bad('Die Zwei-Faktor-Anmeldung ist nicht eingerichtet.', 400);
  totpAttempt(req.user.id);
  const code = String(req.body?.token || '').replace(/\s/g, '');
  const ok = await verifyTotp(decrypt(req.user.totp_secret), code);
  if (!ok) throw bad('Der Bestätigungscode ist ungültig.', 401);
  db.prepare('UPDATE users SET totp_secret = NULL WHERE id = ?').run(req.user.id);
  db.prepare('DELETE FROM login_attempts WHERE key = ?').run(`totp|${req.user.id}`);
  audit({ user: req.user, ip: req.ip, action: 'totp.disable' });
  res.json({ ok: true });
}));

// ---------- Benutzerverwaltung (Admin) ----------
app.get('/api/admin/users', auth, admin, (req, res) => {
  res.json(db.prepare(`SELECT u.id, u.username, u.display_name AS displayName, u.is_admin AS isAdmin, u.totp_secret IS NOT NULL AS totp, u.created_at AS createdAt,
    u.require_totp AS requireTotp, u.auth_source AS authSource, u.last_login AS lastLogin,
    (SELECT COUNT(*) FROM accounts a WHERE a.user_id = u.id) AS accounts,
    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > @now AND s.last_seen > @idle) AS sessions FROM users u ORDER BY u.username`)
    .all({ now: Date.now(), idle: Date.now() - SESSION_IDLE_HOURS * 3600_000 }));
});
app.post('/api/admin/users', auth, admin, wrap(async (req, res) => {
  const { username, password, displayName, isAdmin, requireTotp } = req.body || {};
  if (!username) throw bad('Benutzername angeben.');
  await checkPassword(password);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username.trim())) throw bad('Diesen Benutzernamen gibt es schon.', 409);
  db.prepare('INSERT INTO users (username, display_name, password_hash, is_admin, require_totp) VALUES (?, ?, ?, ?, ?)').run(username.trim(), displayName || username, bcrypt.hashSync(password, 12), isAdmin ? 1 : 0, requireTotp ? 1 : 0);
  audit({ user: req.user, ip: req.ip, action: 'admin.user.create', detail: `${username.trim()}${isAdmin ? ' (Admin)' : ''}` });
  res.json({ ok: true });
}));
app.put('/api/admin/users/:id', auth, admin, wrap(async (req, res) => {
  const { password, displayName, isAdmin, resetTotp, requireTotp, logoutAll } = req.body || {};
  const id = Number(req.params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) throw bad('Benutzer nicht gefunden', 404);
  if (password && target.auth_source !== 'local') throw bad('Das Passwort dieses Benutzers wird im Verzeichnis (LDAP/AD) verwaltet.');
  if (password) await checkPassword(password); // vor allen Änderungen prüfen
  if (requireTotp !== undefined) db.prepare('UPDATE users SET require_totp = ? WHERE id = ?').run(requireTotp ? 1 : 0, id);
  if (id === req.user.id && isAdmin === false) throw bad('Du kannst dir selbst die Admin-Rechte nicht entziehen.');
  if (id === req.user.id && logoutAll) throw bad('Deine eigenen Sitzungen beendest du unter Sicherheit → Angemeldete Geräte.');
  const changes = [];
  if (requireTotp !== undefined && !!requireTotp !== !!target.require_totp) changes.push(requireTotp ? '2FA verpflichtend' : '2FA nicht mehr verpflichtend');
  if (password) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 12), id);
    endSessions('user_id = ?', id);
    changes.push('Passwort gesetzt');
  }
  if (displayName !== undefined) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, id);
  if (isAdmin !== undefined) {
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
    if (target.is_admin && !isAdmin) for (const a of db.prepare('SELECT id FROM accounts WHERE user_id = ?').all(id)) imap.dropClient(a.id);
    if (!!isAdmin !== !!target.is_admin) changes.push(isAdmin ? 'Admin-Rechte erteilt' : 'Admin-Rechte entzogen');
  }
  if (resetTotp) { db.prepare('UPDATE users SET totp_secret = NULL WHERE id = ?').run(id); endSessions('user_id = ?', id); changes.push('2FA zurückgesetzt'); }
  if (logoutAll) changes.push(`abgemeldet (${endSessions('user_id = ?', id)} Sitzung(en))`);
  if (changes.length) audit({ user: req.user, ip: req.ip, action: 'admin.user.update', detail: `${target.username}: ${changes.join(', ')}` });
  res.json({ ok: true });
}));
app.delete('/api/admin/users/:id', auth, admin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) throw bad('Du kannst dich nicht selbst löschen.');
  const target = db.prepare('SELECT username FROM users WHERE id = ?').get(id);
  if (!target) throw bad('Benutzer nicht gefunden', 404);
  for (const a of db.prepare('SELECT id FROM accounts WHERE user_id = ?').all(id)) imap.dropClient(a.id);
  endSessions('user_id = ?', id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  audit({ user: req.user, ip: req.ip, action: 'admin.user.delete', detail: target.username });
  res.json({ ok: true });
});

// ---------- Audit-Log (Admin) ----------
app.get('/api/admin/audit', auth, admin, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const q = String(req.query.q || '').trim().slice(0, 100);
  const like = `%${q}%`;
  const rows = db.prepare(`SELECT id, ts, username, ip, action, detail, ok FROM audit_log WHERE id < ?
    ${q ? 'AND (username LIKE ? OR ip LIKE ? OR action LIKE ? OR detail LIKE ?)' : ''}
    ${req.query.failed === '1' ? 'AND ok = 0' : ''} ORDER BY id DESC LIMIT ?`)
    .all(...[before, ...(q ? [like, like, like, like] : []), limit + 1]);
  res.json({ entries: rows.slice(0, limit).map((r) => ({ ...r, ok: !!r.ok })), more: rows.length > limit });
});

// ---------- Anhang-Grenzen (Admin) ----------
app.get('/api/admin/limits', auth, admin, (req, res) => res.json({ ...mailLimits(), defaults: LIMIT_DEFAULTS, range: LIMIT_RANGE }));
app.put('/api/admin/limits', auth, admin, (req, res) => {
  const b = req.body || {};
  if (b.reset) {
    db.prepare("DELETE FROM config WHERE key = 'mail_limits'").run();
  } else {
    const next = {};
    for (const [k, [min, max]] of Object.entries(LIMIT_RANGE)) {
      const v = Number(b[k]);
      if (!Number.isInteger(v) || v < min || v > max) throw bad(k === 'maxAttachmentMb' ? `Die Größe muss eine ganze Zahl zwischen ${min} und ${max} MB sein.` : `Die Anzahl muss zwischen ${min} und ${max} liegen.`);
      next[k] = v;
    }
    db.prepare("INSERT INTO config (key, value) VALUES ('mail_limits', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
  }
  const L = mailLimits();
  console.log(`[admin] ${req.user.username} hat die Anhang-Grenzen geändert: ${L.maxAttachmentMb} MB, ${L.maxAttachmentFiles} Dateien${L.custom ? '' : ' (Standard)'}`);
  audit({ user: req.user, ip: req.ip, action: 'admin.limits', detail: `${L.maxAttachmentMb} MB, ${L.maxAttachmentFiles} Dateien${L.custom ? '' : ' (Standard)'}` });
  res.json({ ...L, defaults: LIMIT_DEFAULTS, range: LIMIT_RANGE });
});

// ---------- LDAP / Active Directory (Admin) ----------
app.get('/api/admin/ldap', auth, admin, (req, res) => res.json(ldap.publicConfig()));
app.put('/api/admin/ldap', auth, admin, (req, res) => {
  const c = ldap.saveConfig(req.body || {});
  audit({ user: req.user, ip: req.ip, action: 'admin.ldap', detail: `${c.enabled ? 'eingeschaltet' : 'ausgeschaltet'} · ${c.url}${req.body?.bindPassword ? ' · Dienstkonto-Passwort geändert' : ''}` });
  res.json(ldap.publicConfig());
});
app.post('/api/admin/ldap/test', auth, admin, wrap(async (req, res) => {
  const { testUser, ...cfg } = req.body || {};
  res.json(await ldap.test(cfg, String(testUser || '').trim()));
}));

// ---------- Postfächer ----------
function publicAccount(a) {
  const { password_enc, user_id, ...rest } = a;
  const ar = db.prepare('SELECT enabled, start_at, end_at FROM autoreply WHERE account_id = ?').get(a.id);
  return { ...rest, imap_secure: !!a.imap_secure, smtp_secure: !!a.smtp_secure, hasPassword: !!password_enc, autoreplyActive: isActive(ar) };
}
function accountInput(b) {
  const a = {
    name: (b.name || b.email || '').trim(), email: (b.email || '').trim(), sender_name: (b.sender_name || '').trim(),
    imap_host: (b.imap_host || '').trim(), imap_port: Number(b.imap_port) || 993, imap_secure: b.imap_secure === false ? 0 : 1,
    smtp_host: (b.smtp_host || '').trim(), smtp_port: Number(b.smtp_port) || 587, smtp_secure: b.smtp_secure ? 1 : 0,
    username: (b.username || b.email || '').trim(),
  };
  if (!a.email || !a.imap_host || !a.smtp_host) throw bad('E-Mail-Adresse, IMAP- und SMTP-Server sind Pflicht.');
  return a;
}
// Das gespeicherte Passwort geht nur an den Server, für den es eingegeben wurde. Sonst könnte jemand mit einer
// übernommenen Sitzung einen eigenen Server eintragen und das Passwort dort mitlesen.
const SERVER_FIELDS = ['imap_host', 'imap_port', 'imap_secure', 'smtp_host', 'smtp_port', 'smtp_secure'];
function storedPassword(old, a) {
  if (SERVER_FIELDS.some((k) => String(a[k]).toLowerCase() !== String(old[k]).toLowerCase())) {
    throw bad('Die Server-Einstellungen haben sich geändert – bitte das Passwort des Postfachs neu eingeben.');
  }
  return decrypt(old.password_enc);
}
async function testAccount(a, password, userId) {
  const imapTarget = netguard.pinnedTarget(a.imap_host, await netguard.checkForUser(a.imap_host, userId, 'Der IMAP-Server'));
  const smtpTarget = netguard.pinnedTarget(a.smtp_host, await netguard.checkForUser(a.smtp_host, userId, 'Der SMTP-Server'));
  await imap.testImap(imap.imapConfig(a, password, imapTarget)).catch((e) => { throw bad(`IMAP: ${e.message}`, 502); });
  await smtp.testSmtp(smtp.smtpConfig(a, password, smtpTarget)).catch((e) => { throw bad(`SMTP: ${e.message}`, 502); });
}

app.get('/api/accounts', auth, (req, res) => res.json(db.prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY sort, id').all(req.user.id).map(publicAccount)));
app.post('/api/accounts/test', auth, wrap(async (req, res) => {
  const a = accountInput(req.body);
  let pw = req.body.password;
  if (!pw && req.body.id) pw = storedPassword(imap.getAccount(req.body.id, req.user.id), a);
  await testAccount(a, pw, req.user.id);
  res.json({ ok: true });
}));
app.post('/api/accounts', auth, wrap(async (req, res) => {
  const a = accountInput(req.body);
  if (!req.body.password) throw bad('Bitte das Postfach-Passwort angeben.');
  if (!req.body.skipTest) await testAccount(a, req.body.password, req.user.id);
  else { await netguard.checkForUser(a.imap_host, req.user.id, 'Der IMAP-Server', { deferUnresolved: true }); await netguard.checkForUser(a.smtp_host, req.user.id, 'Der SMTP-Server', { deferUnresolved: true }); }
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 s FROM accounts WHERE user_id = ?').get(req.user.id).s;
  const r = db.prepare(`INSERT INTO accounts (user_id, name, email, sender_name, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, sort)
    VALUES (@user_id, @name, @email, @sender_name, @imap_host, @imap_port, @imap_secure, @smtp_host, @smtp_port, @smtp_secure, @username, @password_enc, @sort)`)
    .run({ ...a, user_id: req.user.id, password_enc: encrypt(req.body.password), sort });
  audit({ user: req.user, ip: req.ip, action: 'account.create', detail: `${a.email} (${a.imap_host})` });
  res.json(publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(r.lastInsertRowid)));
}));
app.put('/api/accounts/:id', auth, wrap(async (req, res) => {
  const old = imap.getAccount(req.params.id, req.user.id);
  const b = req.body || {};
  if (b.sig_new !== undefined || b.sig_reply !== undefined) {
    db.prepare('UPDATE accounts SET sig_new = ?, sig_reply = ? WHERE id = ?').run(b.sig_new ?? old.sig_new, b.sig_reply ?? old.sig_reply, old.id);
    if (!b.email) return res.json(publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(old.id)));
  }
  const a = accountInput({ ...old, ...b, imap_secure: b.imap_secure ?? !!old.imap_secure, smtp_secure: b.smtp_secure ?? !!old.smtp_secure });
  const pw = b.password || storedPassword(old, a);
  const connChanged = ['imap_host', 'imap_port', 'imap_secure', 'smtp_host', 'smtp_port', 'smtp_secure', 'username'].some((k) => String(a[k]) !== String(old[k])) || !!b.password;
  if (connChanged && !b.skipTest) await testAccount(a, pw, req.user.id);
  else if (connChanged) { await netguard.checkForUser(a.imap_host, req.user.id, 'Der IMAP-Server', { deferUnresolved: true }); await netguard.checkForUser(a.smtp_host, req.user.id, 'Der SMTP-Server', { deferUnresolved: true }); }
  db.prepare(`UPDATE accounts SET name=@name, email=@email, sender_name=@sender_name, imap_host=@imap_host, imap_port=@imap_port, imap_secure=@imap_secure,
    smtp_host=@smtp_host, smtp_port=@smtp_port, smtp_secure=@smtp_secure, username=@username, password_enc=@password_enc WHERE id=@id`)
    .run({ ...a, password_enc: encrypt(pw), id: old.id });
  if (connChanged) { imap.dropClient(old.id); audit({ user: req.user, ip: req.ip, action: 'account.update', detail: `${a.email} (${a.imap_host})${b.password ? ' · Passwort geändert' : ''}` }); }
  res.json(publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(old.id)));
}));
app.delete('/api/accounts/:id', auth, (req, res) => {
  const a = imap.getAccount(req.params.id, req.user.id);
  imap.dropClient(a.id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(a.id);
  audit({ user: req.user, ip: req.ip, action: 'account.delete', detail: a.email });
  res.json({ ok: true });
});
app.post('/api/accounts/order', auth, (req, res) => {
  const st = db.prepare('UPDATE accounts SET sort = ? WHERE id = ? AND user_id = ?');
  (req.body?.ids || []).forEach((id, i) => st.run(i, id, req.user.id));
  res.json({ ok: true });
});

// ---------- Ordner ----------
const acc = (req) => imap.getAccount(req.params.id, req.user.id);
app.get('/api/accounts/:id/folders', auth, wrap(async (req, res) => res.json(await imap.listFolders(acc(req)))));
app.post('/api/accounts/:id/folders', auth, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw bad('Ungültiger Ordnername.');
  res.json({ path: await imap.createFolder(acc(req), req.body.parent || '', name) });
}));
app.put('/api/accounts/:id/folders', auth, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw bad('Ungültiger Ordnername.');
  res.json({ path: await imap.renameFolder(acc(req), req.body.path, name) });
}));
app.delete('/api/accounts/:id/folders', auth, wrap(async (req, res) => { await imap.deleteFolder(acc(req), req.body.path); res.json({ ok: true }); }));
app.post('/api/accounts/:id/folders/empty', auth, wrap(async (req, res) => { await imap.emptyFolder(acc(req), req.body.path); res.json({ ok: true }); }));
app.post('/api/accounts/:id/folders/read', auth, wrap(async (req, res) => { await imap.markAllSeen(acc(req), req.body.path); res.json({ ok: true }); }));

// ---------- Nachrichten ----------
app.get('/api/accounts/:id/messages', auth, wrap(async (req, res) => {
  const { folder = 'INBOX', page = 0, search = '', filter = '' } = req.query;
  if (req.query.all === '1') { // Suche über alle Ordner
    const text = String(search).trim().slice(0, 200);
    if (!text) throw bad('Bitte einen Suchbegriff angeben.');
    // Wer weitertippt, bricht die vorige Suche ab – sie soll den Mailserver dann nicht weiter beschäftigen
    const r = await imap.searchAll(acc(req), { page: Math.max(0, Math.floor(Number(page)) || 0), search: text, filter, more: req.query.more === '1', aborted: () => res.destroyed });
    return r && res.json(r);
  }
  res.json(await imap.listMessages(acc(req), folder, { page: Number(page), search: String(search).slice(0, 200), filter }));
}));
app.get('/api/accounts/:id/message', auth, wrap(async (req, res) => {
  const s = userSettings(req.user);
  res.json(await imap.getMessage(acc(req), req.query.folder, Number(req.query.uid), { markSeen: req.query.peek !== '1' && s.markRead !== 'never', remote: req.query.images === '1' }));
}));
app.get('/api/accounts/:id/message/attachment', auth, wrap(async (req, res) => {
  const a = await imap.getAttachment(acc(req), req.query.folder, Number(req.query.uid), Number(req.query.index));
  const safeInline = /^image\/(png|jpe?g|gif|webp)$|^application\/pdf$|^text\/plain$/i.test(a.contentType);
  res.setHeader('Content-Type', safeInline ? a.contentType : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${req.query.download === '1' || !safeInline ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.filename || 'anhang')}`);
  // PDFs brauchen den Browser-Viewer – der funktioniert nicht in einer Sandbox-CSP
  res.setHeader('Content-Security-Policy', /pdf/i.test(a.contentType) ? "default-src 'none'; object-src 'self'; plugin-types application/pdf" : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  res.send(a.content);
}));
app.get('/api/accounts/:id/message/source', auth, wrap(async (req, res) => {
  const src = await imap.getSource(acc(req), req.query.folder, Number(req.query.uid));
  res.setHeader('Content-Type', 'message/rfc822');
  res.setHeader('Content-Disposition', `attachment; filename="nachricht-${Number(req.query.uid)}.eml"`);
  res.send(src);
}));
app.post('/api/accounts/:id/messages/flags', auth, wrap(async (req, res) => {
  const { folder, uids, seen, flagged } = req.body;
  await imap.setFlags(acc(req), folder, uids.map(Number), { seen, flagged });
  res.json({ ok: true });
}));
app.post('/api/accounts/:id/messages/move', auth, wrap(async (req, res) => {
  const { folder, uids, target } = req.body;
  await imap.moveMessages(acc(req), folder, uids.map(Number), target);
  res.json({ ok: true });
}));
app.post('/api/accounts/:id/messages/delete', auth, wrap(async (req, res) => {
  const { folder, uids, permanent } = req.body;
  await imap.deleteMessages(acc(req), folder, uids.map(Number), { permanent });
  res.json({ ok: true });
}));
app.post('/api/accounts/:id/messages/archive', auth, wrap(async (req, res) => {
  const a = acc(req);
  const target = await imap.ensureSpecialFolder(a, '\\Archive', 'Archive');
  await imap.moveMessages(a, req.body.folder, req.body.uids.map(Number), target);
  res.json({ ok: true });
}));

// Senden & Entwürfe (multipart: Feld "data" = JSON, Dateien = "files")
app.post('/api/accounts/:id/send', auth, mailUpload, wrap(async (req, res) => {
  const data = JSON.parse(req.body.data || '{}');
  if (![...(data.to || []), ...(data.cc || []), ...(data.bcc || [])].length) throw bad('Bitte mindestens einen Empfänger angeben.');
  const account = acc(req);
  res.json({ ok: true, ...await sendOnce(account, data, req.files, (mail) => smtp.sendMail(account, mail, req.files, req.mailLimits)) });
}));
app.post('/api/accounts/:id/draft', auth, mailUpload, wrap(async (req, res) => {
  res.json(await smtp.saveDraft(acc(req), JSON.parse(req.body.data || '{}'), req.files, req.mailLimits));
}));

// Empfänger-Vorschläge
app.get('/api/recipients', auth, (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  res.json(db.prepare('SELECT address, name FROM recipients WHERE user_id = ? AND (address LIKE ? OR name LIKE ?) ORDER BY used DESC, last_used DESC LIMIT 8').all(req.user.id, q, q));
});

// ---------- Signaturen ----------
app.get('/api/signatures', auth, (req, res) => res.json(db.prepare('SELECT id, name, html FROM signatures WHERE user_id = ? ORDER BY name').all(req.user.id)));
app.post('/api/signatures', auth, jsonLarge, (req, res) => {
  const r = db.prepare('INSERT INTO signatures (user_id, name, html) VALUES (?, ?, ?)').run(req.user.id, req.body?.name || 'Signatur', req.body?.html || '');
  res.json({ id: r.lastInsertRowid });
});
app.put('/api/signatures/:id', auth, jsonLarge, (req, res) => {
  db.prepare('UPDATE signatures SET name = ?, html = ? WHERE id = ? AND user_id = ?').run(req.body?.name || 'Signatur', req.body?.html || '', req.params.id, req.user.id);
  res.json({ ok: true });
});
app.delete('/api/signatures/:id', auth, (req, res) => {
  db.prepare('UPDATE accounts SET sig_new = NULL WHERE sig_new = ? AND user_id = ?').run(req.params.id, req.user.id);
  db.prepare('UPDATE accounts SET sig_reply = NULL WHERE sig_reply = ? AND user_id = ?').run(req.params.id, req.user.id);
  db.prepare('DELETE FROM signatures WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});
// Bilder für Signaturen (Logo) werden als data-URL eingebettet – Upload liefert die data-URL zurück
app.post('/api/signatures/image', auth, limitUpload(400 * 1024, 'Das Bild ist zu groß (max. 300 KB) – für Signaturen bitte verkleinern.'), imageUpload.single('file'), (req, res) => {
  if (!req.file || !/^image\/(png|jpe?g|gif|webp|svg\+xml)$/.test(req.file.mimetype)) throw bad('Bitte ein Bild (PNG, JPG, GIF, WebP) hochladen.');
  res.json({ url: `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` });
});

// ---------- Abwesenheitsnotiz ----------
app.get('/api/accounts/:id/autoreply', auth, (req, res) => {
  const a = acc(req);
  const r = db.prepare('SELECT enabled, start_at, end_at, subject, html FROM autoreply WHERE account_id = ?').get(a.id)
    || { enabled: 0, start_at: null, end_at: null, subject: 'Abwesenheitsnotiz', html: '' };
  res.json({ ...r, enabled: !!r.enabled, active: isActive(r) });
});
app.put('/api/accounts/:id/autoreply', auth, jsonLarge, (req, res) => {
  const a = acc(req);
  const { enabled, start_at, end_at, subject, html } = req.body || {};
  if (enabled && !String(html || '').replace(/<[^>]+>/g, '').trim()) throw bad('Bitte einen Text für die Abwesenheitsnotiz eingeben.');
  if ([start_at, end_at].some((t) => t && isNaN(new Date(t)))) throw bad('Bitte einen gültigen Zeitraum angeben.');
  if (start_at && end_at && new Date(end_at) <= new Date(start_at)) throw bad('Das Ende muss nach dem Beginn liegen.');
  // War die Notiz bis eben nicht aktiv, zählen nur Mails ab jetzt (bzw. ab dem geplanten Beginn)
  const old = db.prepare('SELECT enabled, start_at, end_at FROM autoreply WHERE account_id = ?').get(a.id);
  const fresh = enabled && !(isActive(old) && isActive({ enabled, start_at, end_at })) ? 1 : 0;
  db.prepare(`INSERT INTO autoreply (account_id, enabled, start_at, end_at, subject, html, last_uid, replied, enabled_at) VALUES (@id, @enabled, @start, @end, @subject, @html, 0, '{}', @now)
    ON CONFLICT(account_id) DO UPDATE SET enabled = excluded.enabled, start_at = excluded.start_at, end_at = excluded.end_at, subject = excluded.subject, html = excluded.html,
    last_uid = CASE WHEN @fresh THEN 0 ELSE autoreply.last_uid END, enabled_at = CASE WHEN @fresh THEN excluded.enabled_at ELSE autoreply.enabled_at END,
    replied = CASE WHEN autoreply.enabled = 0 AND excluded.enabled = 1 THEN '{}' ELSE autoreply.replied END`)
    .run({ id: a.id, enabled: enabled ? 1 : 0, start: start_at || null, end: end_at || null, subject: subject || 'Abwesenheitsnotiz', html: html || '', now: new Date().toISOString(), fresh });
  res.json({ ok: true });
});

// ---------- Kalender ----------
app.get('/api/calendars', auth, wrap(async (req, res) => res.json(await cal.listCalendars(req.user.id))));
app.get('/api/calendar/events', auth, wrap(async (req, res) => {
  const from = new Date(req.query.from), to = new Date(req.query.to);
  if (isNaN(from) || isNaN(to) || to - from > 100 * 86400_000) throw bad('Ungültiger Zeitraum');
  const errors = [];
  const events = await cal.listEvents(req.user.id, from, to, req.query.calendars ? String(req.query.calendars).split(',') : null, errors);
  res.json(req.query.detail ? { events, errors } : events);
}));
app.post('/api/calendar/events', auth, wrap(async (req, res) => { await cal.createEvent(req.user.id, req.body.calendarId || 'local', req.body); res.json({ ok: true }); }));
app.post('/api/calendar/events/update', auth, wrap(async (req, res) => { await cal.updateEvent(req.user.id, req.body.id, req.body); res.json({ ok: true }); }));
app.post('/api/calendar/events/delete', auth, wrap(async (req, res) => { await cal.deleteEvent(req.user.id, req.body.id, { scope: req.body.scope, occurrence: req.body.occurrence }); res.json({ ok: true }); }));
app.post('/api/calendar/import', auth, wrap(async (req, res) => {
  const { accountId, folder, uid, calendarId } = req.body;
  const a = imap.getAccount(accountId, req.user.id);
  const m = await imap.getMessage(a, folder, Number(uid), { markSeen: false });
  if (m.calendarIndex == null) throw bad('Kein Termin in dieser Nachricht gefunden.');
  const data = await imap.getAttachment(a, folder, Number(uid), m.calendarIndex);
  res.json(await cal.importIcs(req.user.id, calendarId || 'local', data.content.toString('utf8')));
}));

app.get('/api/caldav', auth, (req, res) => res.json(db.prepare('SELECT id, name, url, username FROM caldav WHERE user_id = ?').all(req.user.id)));
app.post('/api/caldav', auth, wrap(async (req, res) => {
  const { name, url, username, password } = req.body || {};
  if (!url || !username || !password) throw bad('Adresse, Benutzername und Passwort sind Pflicht.');
  await cal.guardDav(url.trim(), req.user.id);
  const client = await cal.davLogin(url.trim(), username.trim(), password, req.user.id);
  const n = (await client.fetchCalendars()).length;
  db.prepare('INSERT INTO caldav (user_id, name, url, username, password_enc) VALUES (?, ?, ?, ?, ?)').run(req.user.id, name || 'CalDAV', url.trim(), username.trim(), encrypt(password));
  audit({ user: req.user, ip: req.ip, action: 'caldav.create', detail: url.trim() });
  res.json({ ok: true, calendars: n });
}));
app.delete('/api/caldav/:id', auth, (req, res) => {
  const c = db.prepare('SELECT url FROM caldav WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  db.prepare('DELETE FROM caldav WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  cal.dropDav(Number(req.params.id));
  if (c) audit({ user: req.user, ip: req.ip, action: 'caldav.delete', detail: c.url });
  res.json({ ok: true });
});

// ---------- Live-Aktualisierung (Server-Sent Events) ----------
app.get('/api/events', auth, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const accounts = db.prepare('SELECT * FROM accounts WHERE user_id = ?').all(req.user.id);
  const ids = new Set(accounts.map((a) => a.id));
  const releases = accounts.map((a) => imap.startWatcher(a));
  const st = { res, token: req.token, userId: req.user.id };
  streams.add(st);
  const onMail = (e) => { if (ids.has(e.accountId)) res.write(`event: mail\ndata: ${JSON.stringify(e)}\n\n`); };
  imap.events.on('mail', onMail);
  // Regelmäßig prüfen, ob die Sitzung noch gilt (abgelaufen, anderswo beendet, Benutzer gelöscht …)
  const ping = setInterval(() => { if (isAlive(req.token)) res.write(': ping\n\n'); else closeStreams((x) => x === st); }, Number(process.env.SSE_PING_MS || 25000));
  res.on('close', () => { streams.delete(st); clearInterval(ping); imap.events.off('mail', onMail); releases.forEach((release) => release()); });
});

// Health-Check für Docker: prüft Datenbank und Schreibrechte auf /data. Beim Herunterfahren 503.
let shuttingDown = false;
app.get('/api/health', (req, res) => {
  const checks = {};
  try { checks.db = db.prepare('SELECT 1 AS x').get().x === 1 ? 'ok' : 'fehler'; } catch (e) { checks.db = `fehler: ${e.message}`; }
  try { fs.accessSync(DATA_DIR, fs.constants.W_OK); checks.data = 'ok'; } catch { checks.data = 'nicht beschreibbar'; }
  const ok = !shuttingDown && Object.values(checks).every((v) => v === 'ok');
  res.status(ok ? 200 : 503).json({ ok, ...checks, ...(shuttingDown ? { status: 'fährt herunter' } : {}) });
});

// ---------- Oberfläche ----------
app.use('/fonts', express.static(path.join(ROOT, 'node_modules/@fontsource-variable/inter/files'), { maxAge: '30d' }));
app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html', maxAge: 0 }));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(ROOT, 'public/index.html')));

// ---------- Fehlerbehandlung ----------
app.use((err, req, res, next) => {
  const L = req.mailLimits || mailLimits();
  const LIMITS = {
    LIMIT_FILE_SIZE: req.path === '/api/signatures/image' ? 'Das Bild ist zu groß (max. 300 KB) – für Signaturen bitte verkleinern.' : `Ein Anhang ist zu groß (höchstens ${L.maxAttachmentMb} MB).`,
    LIMIT_FILE_COUNT: `Zu viele Anhänge (höchstens ${L.maxAttachmentFiles}).`,
    LIMIT_FIELD_VALUE: 'Der Text der Nachricht ist zu groß – bitte weniger oder kleinere eingebettete Bilder verwenden.',
    LIMIT_PART_COUNT: 'Die Anfrage enthält zu viele Teile.', LIMIT_FIELD_COUNT: 'Die Anfrage enthält zu viele Felder.', LIMIT_UNEXPECTED_FILE: 'Unerwartete Datei in der Anfrage.',
  };
  const limitMsg = LIMITS[err.code] || (err.type === 'entity.too.large' ? 'Die Anfrage ist zu groß.' : err.type === 'entity.parse.failed' ? 'Ungültige Anfrage.' : null);
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : err.code?.startsWith?.('LIMIT_') ? 400 : 500);
  if (status >= 500) console.error('[fehler]', req.method, req.path, err.detail || err.message);
  const msg = limitMsg || (status >= 500 && !err.status ? 'Interner Fehler – Details im Container-Log.' : err.message);
  res.status(status).json({ error: msg });
});

const servers = [];
access.startHttps(app).then((s) => { if (s) servers.push(s); });
servers.push(app.listen(PORT, () => {
  console.log(`MAILbutSMART ${VERSION} läuft auf Port ${PORT}`);
  announceSetupToken();
  startAutoreply();
  startBackups();
}));

// ---------- Sauber herunterfahren (docker stop schickt SIGTERM) ----------
// Keine neuen Verbindungen annehmen, laufende Anfragen (z. B. Mail senden) beenden lassen, Live-Verbindungen und
// IMAP-Verbindungen schließen, die Datenbank sauber zumachen. Nach SHUTDOWN_TIMEOUT_MS wird hart beendet.
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[start] ${signal} empfangen – MAILbutSMART wird beendet …`);
  setTimeout(() => { console.error('[start] Beenden dauert zu lange – wird erzwungen.'); process.exit(1); }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 8000)).unref();
  closeStreams(() => true);
  await Promise.all(servers.map((s) => new Promise((resolve) => { s.close(() => resolve()); s.closeIdleConnections?.(); })));
  await imap.closeAll();
  try { db.pragma('wal_checkpoint(TRUNCATE)'); db.close(); } catch (e) { console.error('[start] Datenbank nicht sauber geschlossen:', e.message); }
  console.log('[start] Beendet.');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
