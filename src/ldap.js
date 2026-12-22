// MAILbutSMART – Anmeldung über LDAP / Active Directory
import { Client, InvalidCredentialsError } from 'ldapts';

// Sonderzeichen in LDAP-Filtern maskieren (RFC 4515)
const escapeFilter = (v) => String(v).replace(/[\\*()\0]/g, (ch) => `\\${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
import { db, encrypt, decrypt } from './db.js';

export const LDAP_DEFAULTS = {
  enabled: false,
  url: 'ldaps://dc01.example.local:636',
  startTls: false,
  rejectUnauthorized: true,
  caCert: '',
  bindDn: 'CN=svc-mailbutsmart,OU=Dienstkonten,DC=example,DC=local',
  baseDn: 'DC=example,DC=local',
  userFilter: '(&(objectClass=user)(objectCategory=person)(|(sAMAccountName={{username}})(userPrincipalName={{username}})))',
  usernameAttr: 'sAMAccountName',
  displayNameAttr: 'displayName',
  mailAttr: 'mail',
  userGroup: '',     // leer = alle gefundenen Benutzer dürfen sich anmelden
  adminGroup: '',    // Mitglieder werden Administrator
  nestedGroups: true, // AD: verschachtelte Gruppen auflösen (LDAP_MATCHING_RULE_IN_CHAIN)
};

// ---------- Konfiguration ----------
export function getConfig() {
  const row = db.prepare("SELECT value FROM config WHERE key = 'ldap'").get();
  const c = { ...LDAP_DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  return c;
}
export function publicConfig() {
  const { bindPasswordEnc, ...rest } = getConfig();
  return { ...rest, hasBindPassword: !!bindPasswordEnc };
}
export function saveConfig(input) {
  const old = getConfig();
  const next = { ...old };
  for (const k of Object.keys(LDAP_DEFAULTS)) if (input[k] !== undefined) next[k] = typeof LDAP_DEFAULTS[k] === 'boolean' ? !!input[k] : String(input[k]).trim();
  checkBindPassword(old, next, input);
  if (input.bindPassword) next.bindPasswordEnc = encrypt(input.bindPassword);
  if (next.enabled && (!next.url || !next.baseDn)) throw Object.assign(new Error('Server-Adresse und Basis-DN sind Pflicht.'), { status: 400 });
  if (next.userFilter && !next.userFilter.includes('{{username}}')) throw Object.assign(new Error('Der Benutzerfilter muss {{username}} enthalten.'), { status: 400 });
  db.prepare("INSERT INTO config (key, value) VALUES ('ldap', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
  if (next.enabled && next.rejectUnauthorized === false) console.warn('[sicherheit] LDAP: Zertifikatsprüfung ist ausgeschaltet – Verbindung zum Domänencontroller ist nicht gegen Abhören geschützt.');
  return next;
}

// Wie bei den Postfächern: Das gespeicherte Dienstkonto-Passwort geht nur an den Server, für den es eingegeben wurde
function checkBindPassword(old, next, input) {
  if (old.bindPasswordEnc && !input.bindPassword && (next.url !== old.url || (old.startTls && !next.startTls) || (old.rejectUnauthorized && !next.rejectUnauthorized))) {
    throw Object.assign(new Error('Server oder Verschlüsselung haben sich geändert – bitte das Passwort des Dienstkontos neu eingeben.'), { status: 400 });
  }
}

// ---------- Verbindung ----------
function makeClient(c) {
  const tlsOptions = { rejectUnauthorized: c.rejectUnauthorized !== false };
  if (c.caCert?.includes('BEGIN CERTIFICATE')) tlsOptions.ca = [c.caCert];
  return new Client({ url: c.url, timeout: 10000, connectTimeout: 8000, tlsOptions: c.url.startsWith('ldaps') ? tlsOptions : undefined, strictDN: false });
}
async function connect(c) {
  const client = makeClient(c);
  if (c.startTls && c.url.startsWith('ldap://')) {
    const tlsOptions = { rejectUnauthorized: c.rejectUnauthorized !== false };
    if (c.caCert?.includes('BEGIN CERTIFICATE')) tlsOptions.ca = [c.caCert];
    await client.startTLS(tlsOptions);
  }
  return client;
}
function friendly(e, stage) {
  const m = String(e?.message || e);
  let t = m;
  if (e instanceof InvalidCredentialsError || /49|invalid credentials/i.test(m)) t = stage === 'service' ? 'Das Dienstkonto (Bind-DN) konnte sich nicht anmelden – DN oder Passwort prüfen.' : 'Benutzername oder Passwort falsch.';
  else if (/ENOTFOUND|EAI_AGAIN/.test(m)) t = 'LDAP-Server nicht gefunden – Adresse prüfen.';
  else if (/ECONNREFUSED|timeout|ETIMEDOUT/i.test(m)) t = 'LDAP-Server nicht erreichbar – Adresse und Port prüfen.';
  else if (/certificate|self.signed|unable to verify/i.test(m)) t = 'Das Zertifikat des LDAP-Servers wird nicht vertraut – CA-Zertifikat hinterlegen.';
  else if (/strongAuth|confidentiality/i.test(m)) t = 'Der Server verlangt eine verschlüsselte Verbindung – ldaps:// oder StartTLS verwenden.';
  return Object.assign(new Error(t), { status: stage === 'user' ? 401 : 502, detail: m });
}

// Attribute unabhängig von Groß-/Kleinschreibung lesen (AD, OpenLDAP & Co. unterscheiden sich)
const attr = (entry, name) => { const k = Object.keys(entry).find((x) => x.toLowerCase() === String(name).toLowerCase()); return k ? entry[k] : undefined; };
const first = (v) => { const x = Array.isArray(v) ? v[0] : v; return x == null ? '' : Buffer.isBuffer(x) ? x.toString() : x; };
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String);
const dnEq = (a, b) => a.replace(/\s*,\s*/g, ',').toLowerCase() === b.replace(/\s*,\s*/g, ',').toLowerCase();

async function inGroup(client, c, entry, groupDn) {
  if (!groupDn) return true;
  if (list(attr(entry, 'memberOf')).some((g) => dnEq(g, groupDn))) return true;
  if (!c.nestedGroups) return false;
  try {
    const { searchEntries } = await client.search(entry.dn, {
      scope: 'base', attributes: ['dn'],
      filter: `(memberOf:1.2.840.113556.1.4.1941:=${escapeFilter(groupDn)})`,
    });
    return searchEntries.length > 0;
  } catch { return false; }
}

async function findUser(client, c, username) {
  const filter = c.userFilter.split('{{username}}').join(escapeFilter(username));
  const { searchEntries } = await client.search(c.baseDn, {
    scope: 'sub', filter, sizeLimit: 2,
    attributes: ['dn', c.usernameAttr, c.displayNameAttr, c.mailAttr, 'memberOf', 'userAccountControl'],
  });
  if (searchEntries.length > 1) throw Object.assign(new Error('Der Benutzername ist im Verzeichnis nicht eindeutig.'), { status: 401 });
  return searchEntries[0] || null;
}

// ---------- Anmeldung ----------
export async function authenticate(username, password) {
  const c = getConfig();
  if (!c.enabled) return null;
  if (!password) throw Object.assign(new Error('Benutzername oder Passwort falsch.'), { status: 401 });
  const client = await connect(c).catch((e) => { throw friendly(e, 'service'); });
  try {
    try { if (c.bindDn) await client.bind(c.bindDn, decrypt(c.bindPasswordEnc)); } catch (e) { throw friendly(e, 'service'); }
    const entry = await findUser(client, c, username).catch((e) => { throw e.status ? e : friendly(e, 'service'); });
    if (!entry) return null; // nicht im Verzeichnis → lokale Anmeldung zuständig
    // Zuerst das Passwort prüfen (eigene Verbindung mit dem Benutzerkonto) – erst danach Details verraten
    const userClient = await connect(c).catch((e) => { throw friendly(e, 'service'); });
    try { await userClient.bind(entry.dn, password); } catch (e) { throw friendly(e, 'user'); } finally { await userClient.unbind().catch(() => {}); }
    const uac = Number(first(attr(entry, 'userAccountControl')) || 0);
    if (uac & 2) throw Object.assign(new Error('Das Benutzerkonto ist im Verzeichnis deaktiviert.'), { status: 403 });
    if (!(await inGroup(client, c, entry, c.userGroup))) throw Object.assign(new Error('Du bist nicht für MAILbutSMART freigeschaltet (fehlende Gruppenmitgliedschaft).'), { status: 403 });
    const isAdmin = c.adminGroup ? await inGroup(client, c, entry, c.adminGroup) : false;
    return {
      dn: entry.dn,
      username: String(first(attr(entry, c.usernameAttr)) || username).trim(),
      displayName: String(first(attr(entry, c.displayNameAttr)) || username),
      mail: String(first(attr(entry, c.mailAttr)) || ''),
      isAdmin,
      adminManaged: !!c.adminGroup,
    };
  } finally { await client.unbind().catch(() => {}); }
}

// Laufende Sitzung prüfen: Gibt es das Konto noch, ist es aktiv und in der Zugriffsgruppe?
// Ergebnis: { ok: true, isAdmin, adminManaged } · { ok: false, reason } · null = Verzeichnis nicht erreichbar
export async function recheck(username) {
  const c = getConfig();
  if (!c.enabled) return { ok: false, reason: 'LDAP-Anmeldung ausgeschaltet' };
  let client;
  try {
    client = await connect(c);
    if (c.bindDn) await client.bind(c.bindDn, decrypt(c.bindPasswordEnc));
    const entry = await findUser(client, c, username);
    if (!entry) return { ok: false, reason: 'nicht mehr im Verzeichnis' };
    if (Number(first(attr(entry, 'userAccountControl')) || 0) & 2) return { ok: false, reason: 'im Verzeichnis deaktiviert' };
    if (!(await inGroup(client, c, entry, c.userGroup))) return { ok: false, reason: 'nicht mehr in der Zugriffsgruppe' };
    const isAdmin = c.adminGroup ? await inGroup(client, c, entry, c.adminGroup) : false;
    return { ok: true, isAdmin, adminManaged: !!c.adminGroup };
  } catch (e) {
    console.warn(`[ldap] Sitzungsprüfung für ${username} nicht möglich: ${e.message}`);
    return null;
  } finally { await client?.unbind().catch(() => {}); }
}

// Verbindung im Admin-Bereich testen (optional mit Beispiel-Benutzer)
export async function test(input = {}, testUser = '') {
  const old = getConfig();
  const c = { ...old, ...input, bindPasswordEnc: old.bindPasswordEnc };
  checkBindPassword(old, c, input);
  if (input.bindPassword) c.bindPasswordEnc = encrypt(input.bindPassword);
  const client = await connect(c).catch((e) => { throw friendly(e, 'service'); });
  try {
    try { if (c.bindDn) await client.bind(c.bindDn, decrypt(c.bindPasswordEnc)); } catch (e) { throw friendly(e, 'service'); }
    if (!testUser) {
      await client.search(c.baseDn, { scope: 'base', filter: '(objectClass=*)', attributes: ['dn'] }).catch((e) => { throw Object.assign(new Error(`Basis-DN nicht lesbar: ${e.message}`), { status: 502 }); });
      return { message: 'Verbindung und Dienstkonto in Ordnung.' };
    }
    const entry = await findUser(client, c, testUser);
    if (!entry) return { message: `Benutzer „${testUser}“ wurde nicht gefunden – Filter und Basis-DN prüfen.`, found: false };
    const allowed = await inGroup(client, c, entry, c.userGroup);
    const admin = c.adminGroup ? await inGroup(client, c, entry, c.adminGroup) : false;
    return {
      found: true, dn: entry.dn, displayName: String(first(attr(entry, c.displayNameAttr)) || ''), mail: String(first(attr(entry, c.mailAttr)) || ''), allowed, admin,
      message: `Gefunden: ${first(attr(entry, c.displayNameAttr)) || entry.dn} · ${allowed ? 'darf sich anmelden' : 'NICHT in der Zugriffsgruppe'}${admin ? ' · Administrator' : ''}`,
    };
  } finally { await client.unbind().catch(() => {}); }
}
