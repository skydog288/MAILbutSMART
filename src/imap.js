// MAILbutSMART – IMAP-Verbindungen, Ordner, Nachrichten, Push (IDLE)
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import { EventEmitter } from 'node:events';
import { db, decrypt } from './db.js';
import { checkHost, allowPrivateFor, pinnedTarget } from './netguard.js';

export const events = new EventEmitter();
events.setMaxListeners(0);

const quiet = { debug() {}, info() {}, warn() {}, error: (o) => console.error('[imap]', o?.msg || o?.err?.message || o) };

export function getAccount(accountId, userId) {
  const a = db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId);
  if (!a) { const e = new Error('Konto nicht gefunden'); e.status = 404; throw e; }
  return a;
}

export function imapConfig(a, password, target = {}) {
  return {
    host: a.imap_host, port: a.imap_port, secure: !!a.imap_secure, ...target,
    ...(!a.imap_secure && process.env.ALLOW_INSECURE_TRANSPORT !== '1' ? { doSTARTTLS: true } : {}),
    auth: { user: a.username, pass: password ?? decrypt(a.password_enc) },
    logger: quiet, emitLogs: false,
    tls: { rejectUnauthorized: process.env.TLS_INSECURE !== '1' },
    connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 300000,
  };
}

// Vor jedem Verbindungsaufbau: Ziel darf nicht im Container oder (für Nicht-Admins) im internen Netz liegen
export const guardImap = async (a) => pinnedTarget(a.imap_host, await checkHost(a.imap_host, { allowPrivate: allowPrivateFor(a.user_id), label: 'Der IMAP-Server' }));

// ---------- Verbindungs-Pool (eine Arbeitsverbindung je Konto) ----------
const pool = new Map(); // accountId -> { client, connecting, lastUse }

export async function getClient(account) {
  let entry = pool.get(account.id);
  if (entry?.client?.usable) { entry.lastUse = Date.now(); return entry.client; }
  if (entry?.connecting) return entry.connecting;
  entry = { client: null, lastUse: Date.now() };
  const current = entry;
  entry.connecting = (async () => {
    const target = await guardImap(account);
    if (pool.get(account.id) !== current) throw new Error('Postfach wurde geändert.');
    const client = current.client = new ImapFlow(imapConfig(account, undefined, target));
    client.on('error', () => {});
    client.on('close', () => { if (pool.get(account.id) === current) pool.delete(account.id); });
    try { await client.connect(); } catch (err) { client.close(); throw friendlyError(err); }
    return client;
  })().then((client) => { current.connecting = null; return client; })
    .catch((err) => { if (pool.get(account.id) === current) pool.delete(account.id); throw err; });
  pool.set(account.id, current);
  return entry.connecting;
}

export function dropClient(accountId) {
  searches.delete(accountId);
  const e = pool.get(accountId);
  if (e) { pool.delete(accountId); e.client?.logout().catch(() => {}); }
  // Überwachung nicht beenden, sondern neu verbinden: Sie wird von allen offenen Browser-Tabs geteilt.
  // Mit den neuen Zugangsdaten geht es weiter; gibt es das Konto nicht mehr, endet sie von selbst.
  const w = watchers.get(accountId);
  if (w) { w.restart = true; w.client?.logout().catch(() => {}); }
}

// Unbenutzte Verbindungen nach 10 Minuten schließen
setInterval(() => {
  for (const [id, e] of pool) if (Date.now() - e.lastUse > 600_000) { pool.delete(id); e.client?.logout().catch(() => {}); }
  for (const [id, s] of searches) if (Date.now() - s.lastUse > 600_000) searches.delete(id);
}, 60_000).unref();

export function friendlyError(err) {
  const msg = String(err?.responseText || err?.message || err);
  let text = msg;
  if (err?.authenticationFailed || /auth/i.test(msg)) text = 'Anmeldung am Mailserver fehlgeschlagen – Benutzername oder Passwort prüfen.';
  else if (/ENOTFOUND|EAI_AGAIN/.test(msg)) text = 'Mailserver nicht gefunden – Servername prüfen.';
  else if (/ECONNREFUSED|ETIMEDOUT|timeout/i.test(msg)) text = 'Mailserver nicht erreichbar – Port und Verschlüsselung prüfen.';
  else if (/certificate|self.signed/i.test(msg)) text = 'Das Zertifikat des Mailservers ist ungültig.';
  const e = new Error(text); e.status = 502; e.detail = msg; return e;
}

async function withMailbox(account, folder, fn, readOnly = false) {
  const client = await getClient(account);
  const lock = await client.getMailboxLock(folder, { readOnly });
  try { return await fn(client); } finally { lock.release(); }
}

// ImapFlow wirft bei abgelehnten Befehlen keinen Fehler, sondern liefert false – sonst sähe ein Fehlschlag wie Erfolg aus
async function must(promise, what) {
  if (!(await promise)) throw Object.assign(new Error(`Der Mailserver hat das abgelehnt: ${what}.`), { status: 502 });
}

// ---------- Verbindungstest ----------
export async function testImap(cfg) {
  const client = new ImapFlow(cfg);
  client.on('error', () => {});
  try { await client.connect(); const list = await client.list(); await client.logout(); return list.length; }
  catch (err) { throw friendlyError(err); }
}

// ---------- Ordner ----------
const SPECIAL_ORDER = { '\\Inbox': 0, '\\Drafts': 1, '\\Sent': 2, '\\Archive': 3, '\\Junk': 4, '\\Trash': 5 };
const NAME_GUESS = [
  [/^(inbox)$/i, '\\Inbox'],
  [/^(entw(ü|ue)rfe|drafts?)$/i, '\\Drafts'],
  [/^(gesendet(e (objekte|elemente))?|sent( items| messages)?)$/i, '\\Sent'],
  [/^(papierkorb|gel(ö|oe)scht(e (objekte|elemente))?|trash|deleted( items| messages)?)$/i, '\\Trash'],
  [/^(spam|junk( e-?mail)?)$/i, '\\Junk'],
  [/^(archiv(e)?)$/i, '\\Archive'],
];
const SPECIAL_LABEL = { '\\Inbox': 'Posteingang', '\\Drafts': 'Entwürfe', '\\Sent': 'Gesendete Elemente', '\\Trash': 'Gelöschte Elemente', '\\Junk': 'Junk-E-Mail', '\\Archive': 'Archiv' };

export async function listFolders(account) {
  const client = await getClient(account);
  const list = await client.list({ statusQuery: { unseen: true, messages: true } });
  const taken = new Set(list.map((f) => f.specialUse).filter(Boolean));
  const folders = list.filter((f) => !f.flags?.has('\\Noselect') || f.path.toUpperCase() !== 'INBOX').map((f) => {
    let special = f.specialUse || null;
    if (!special && f.path.toUpperCase() === 'INBOX') special = '\\Inbox';
    if (!special) {
      const g = NAME_GUESS.find(([re]) => re.test(f.name) && f.parentPath.replace(/^INBOX$/i, '') === '');
      if (g && !taken.has(g[1])) { special = g[1]; taken.add(g[1]); }
    }
    return {
      path: f.path, name: f.name, label: special ? SPECIAL_LABEL[special] : f.name,
      delimiter: f.delimiter, parent: f.parentPath, special,
      noselect: f.flags?.has('\\Noselect') || false,
      unseen: f.status?.unseen ?? 0, total: f.status?.messages ?? 0,
    };
  });
  folders.sort((a, b) => {
    const sa = a.special in SPECIAL_ORDER ? SPECIAL_ORDER[a.special] : 50;
    const sb = b.special in SPECIAL_ORDER ? SPECIAL_ORDER[b.special] : 50;
    return sa - sb || a.path.localeCompare(b.path, 'de');
  });
  return folders;
}

export async function specialFolder(account, special) {
  const f = (await listFolders(account)).find((x) => x.special === special);
  return f?.path || null;
}

export async function ensureSpecialFolder(account, special, fallbackName) {
  let p = await specialFolder(account, special);
  if (p) return p;
  const client = await getClient(account);
  const r = await client.mailboxCreate(fallbackName).catch(() => ({ path: fallbackName }));
  return r.path;
}

// Enthält der Name das Trennzeichen des Servers (oft ein Punkt), entstünden daraus verschachtelte Ordner
function checkFolderName(name, delim) {
  if (/[\\/*%\u0000-\u001f]/.test(name)) throw Object.assign(new Error('Der Ordnername enthält ein ungültiges Zeichen (/ \\ * %).'), { status: 400 });
  if (delim && name.includes(delim)) throw Object.assign(new Error(`Der Ordnername darf bei diesem Mailserver kein „${delim}“ enthalten.`), { status: 400 });
}
export async function createFolder(account, parent, name) {
  const client = await getClient(account);
  const list = await client.list();
  const delim = list[0]?.delimiter || '.';
  checkFolderName(name, delim);
  const full = parent ? `${parent}${delim}${name}` : name;
  const r = await client.mailboxCreate(full);
  await client.mailboxSubscribe(r.path).catch(() => {});
  return r.path;
}
export async function renameFolder(account, from, newName) {
  const client = await getClient(account);
  const list = await client.list();
  const f = list.find((x) => x.path === from);
  checkFolderName(newName, f?.delimiter);
  const target = f?.parentPath ? `${f.parentPath}${f.delimiter}${newName}` : newName;
  await client.mailboxRename(from, target);
  return target;
}
export async function deleteFolder(account, path) {
  const client = await getClient(account);
  await client.mailboxDelete(path);
}
export async function emptyFolder(account, path) {
  // Leerer Ordner: nichts zu tun – manche Server lehnen „1:*“ ohne Nachrichten als ungültigen Bereich ab
  await withMailbox(account, path, (c) => (c.mailbox?.exists ? must(c.messageDelete('1:*'), 'Ordner leeren') : null));
}

// ---------- Nachrichtenliste ----------
function addr(list) { return (list || []).map((a) => ({ name: a.name || '', address: a.address || '' })); }

function hasAttachments(node) {
  if (!node) return false;
  if (node.childNodes) return node.childNodes.some(hasAttachments);
  if (node.disposition === 'attachment') return true;
  // Manche Programme schicken Anhänge als „inline“ – erkennbar am Dateinamen. Bilder mit Content-ID gehören zum Text.
  const named = node.dispositionParameters?.filename || node.parameters?.name;
  return !!named && !(node.id && /^image\//i.test(node.type || '')) && !/^text\/calendar/i.test(node.type || '');
}

function summarize(msg) {
  return {
    uid: msg.uid,
    subject: msg.envelope?.subject || '',
    from: addr(msg.envelope?.from)[0] || { name: '', address: '' },
    to: addr(msg.envelope?.to),
    date: (msg.internalDate || msg.envelope?.date || new Date()).toISOString?.() || msg.internalDate,
    seen: msg.flags?.has('\\Seen') || false,
    flagged: msg.flags?.has('\\Flagged') || false,
    answered: msg.flags?.has('\\Answered') || false,
    attachment: hasAttachments(msg.bodyStructure),
    size: msg.size,
    preview: '',
  };
}

function criteria(search, filter) {
  const crit = {};
  if (search) crit.or = [{ subject: search }, { from: search }, { to: search }, { body: search }];
  if (filter === 'unseen') crit.seen = false;
  if (filter === 'flagged') crit.flagged = true;
  if (filter === 'attachment') crit.header = { 'content-type': 'multipart/mixed' };
  return crit;
}
const LIST_FIELDS = { uid: true, envelope: true, flags: true, bodyStructure: true, size: true, internalDate: true };

export async function listMessages(account, folder, { page = 0, pageSize = 50, search = '', filter = '' } = {}) {
  return withMailbox(account, folder, async (client) => {
    const total = client.mailbox.exists;
    let uids = null;
    const crit = criteria(search, filter);
    if (Object.keys(crit).length) {
      uids = (await client.search(crit, { uid: true })) || [];
      uids.sort((a, b) => b - a);
    }
    let range, useUid = false, count;
    if (uids) {
      count = uids.length;
      const slice = uids.slice(page * pageSize, page * pageSize + pageSize);
      if (!slice.length) return { total: count, messages: [] };
      range = slice.join(','); useUid = true;
    } else {
      count = total;
      const hi = total - page * pageSize;
      if (hi < 1) return { total, messages: [] };
      const lo = Math.max(1, hi - pageSize + 1);
      range = `${lo}:${hi}`;
    }
    const out = [];
    for await (const m of client.fetch(range, LIST_FIELDS, { uid: useUid })) {
      out.push(summarize(m));
    }
    out.sort((a, b) => b.uid - a.uid);
    return { total: count, messages: out };
  }, true).then(async (res) => {
    if (res.messages.length) await addPreviews(account, folder, res.messages).catch(() => {});
    return res;
  });
}

// ---------- Suche über alle Ordner eines Kontos ----------
// Die Trefferliste (nur Ordner, UID, Datum) bleibt kurz im Speicher: Beim Weiterblättern müsste sonst jedes Mal
// das ganze Postfach neu durchsucht werden. Je Konto wird nur die letzte Suche gemerkt.
const searches = new Map(); // accountId -> { key, hits, failed, lastUse }

// Neueste zuerst. „Alle Nachrichten“ (Gmail) enthält alles aus den anderen Ordnern noch einmal –
// von dort zählt nur, was sonst nirgends liegt (z. B. Archiviertes).
export function mergeHits(hits) {
  const elsewhere = new Set(hits.filter((x) => !x.virtual && x.messageId).map((x) => x.messageId));
  return hits.filter((x) => !(x.virtual && elsewhere.has(x.messageId)))
    .sort((a, b) => b.date - a.date || a.folder.localeCompare(b.folder) || b.uid - a.uid)
    .map(({ folder, uid, date }) => ({ folder, uid, date }));
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

// Fehler, der nur einen Ordner betrifft? Ohne Verbindung braucht man es bei den übrigen nicht mehr zu versuchen.
function folderOnly(client, err) { if (!client.usable) throw err.status ? err : friendlyError(err); }

async function findAll(account, crit, aborted) {
  const list = await (await getClient(account)).list();
  const has = (f, flag) => f.flags?.has(flag);
  const hasAll = list.some((f) => has(f, '\\All'));
  // Neben „Alle Nachrichten“ sind auch „Markiert“ und „Wichtig“ nur Ansichten auf dieselben Mails
  const folders = list.filter((f) => !has(f, '\\Noselect') && !has(f, '\\NonExistent') && !(hasAll && (has(f, '\\Flagged') || has(f, '\\Important'))));
  const hits = [], failed = [];
  let lastError;
  for (const f of folders) {
    if (aborted()) return null;
    const client = await getClient(account);
    try {
      // Die Sperre gilt nur je Ordner – dazwischen kommen andere Anfragen (z. B. Mail öffnen) an die Reihe
      const found = await withMailbox(account, f.path, async (c) => {
        if (!c.mailbox.exists) return [];
        const uids = await c.search(crit, { uid: true });
        if (!uids) throw new Error('Suche abgelehnt');
        const out = [];
        // In Paketen: Sehr lange Befehlszeilen lehnen manche Server ab
        for (const part of chunks(uids, 500)) {
          if (aborted()) break;
          for await (const m of c.fetch(part.join(','), { uid: true, internalDate: true, envelope: hasAll }, { uid: true })) {
            out.push({ folder: f.path, uid: m.uid, date: +new Date(m.internalDate || 0), virtual: has(f, '\\All'), messageId: m.envelope?.messageId });
          }
        }
        return out;
      }, true);
      for (const x of found) hits.push(x);
    } catch (err) { folderOnly(client, err); failed.push(f.path); lastError = err; }
  }
  if (failed.length && failed.length === folders.length) throw friendlyError(lastError);
  return aborted() ? null : { hits: mergeHits(hits), failed };
}

// more: Fortsetzung einer Suche – dann gilt die gemerkte Trefferliste. Liefert null, wenn die Anfrage abgebrochen wurde.
export async function searchAll(account, { page = 0, pageSize = 50, search, filter = '', more = false, aborted = () => false }) {
  const key = JSON.stringify([search, filter]);
  let s = searches.get(account.id);
  if (!s || s.key !== key || !(more || page > 0)) {
    s = await findAll(account, criteria(search, filter), aborted);
    if (!s) return null;
    s.key = key; s.lastUse = Date.now();
    searches.set(account.id, s);
  }
  s.lastUse = Date.now();
  const got = new Map(); // Treffer -> Nachricht
  for (;;) {
    const slice = s.hits.slice(page * pageSize, page * pageSize + pageSize);
    const open = slice.filter((x) => !got.has(x));
    if (!open.length) return { total: s.hits.length, messages: slice.map((x) => got.get(x)), failed: s.failed };
    const gone = new Set();
    for (const folder of new Set(open.map((x) => x.folder))) {
      if (aborted()) return null;
      const byUid = new Map(open.filter((x) => x.folder === folder).map((x) => [x.uid, x]));
      const client = await getClient(account);
      try {
        const messages = await withMailbox(account, folder, async (c) => {
          const out = [];
          for await (const m of c.fetch([...byUid.keys()].join(','), LIST_FIELDS, { uid: true })) if (byUid.has(m.uid)) out.push({ ...summarize(m), folder });
          return out;
        }, true);
        if (messages.length) await addPreviews(account, folder, messages).catch(() => {});
        for (const m of messages) got.set(byUid.get(m.uid), m);
      } catch (err) { folderOnly(client, err); /* Ordner inzwischen gelöscht */ }
      for (const x of byUid.values()) if (!got.has(x)) gone.add(x);
    }
    // Inzwischen verschoben oder gelöscht: aus der Trefferliste nehmen und die Seite auffüllen
    if (gone.size) s.hits = s.hits.filter((x) => !gone.has(x));
  }
}

// Kurze Textvorschau (erste ~140 Zeichen) wie in Outlook
async function addPreviews(account, folder, messages) {
  await withMailbox(account, folder, async (client) => {
    const uids = messages.map((m) => m.uid).join(',');
    const map = new Map(messages.map((m) => [m.uid, m]));
    for await (const m of client.fetch(uids, { uid: true, source: { start: 0, maxLength: 12000 } }, { uid: true })) {
      try {
        const p = await simpleParser(m.source, { skipImageLinks: true, skipHtmlToText: false });
        const t = (p.text || htmlText(p.html || '')).replace(/\[(https?:|cid:)[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
        map.get(m.uid).preview = t.slice(0, 160);
      } catch { /* Vorschau optional */ }
    }
  }, true);
}

function htmlText(html) {
  return String(html).replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// ---------- Einzelne Nachricht ----------
const SANITIZE = {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'span', 'font', 'center', 'style', 'h1', 'h2', 'u', 's', 'del', 'ins', 'small', 'big', 'sup', 'sub', 'hr']),
  allowedAttributes: {
    '*': ['style', 'class', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'dir', 'title', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'face', 'size'],
    a: ['href', 'name', 'target', 'style'],
    img: ['src', 'alt', 'width', 'height', 'style'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel', 'data', 'cid'],
  allowedSchemesByTag: { img: ['http', 'https', 'data', 'cid'] },
  allowVulnerableTags: true, // <style> in Mails erlauben – Anzeige erfolgt im abgeschotteten iframe
  transformTags: { a: (tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }) },
};

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

export function textToHtml(t) {
  return escapeHtml(t || '').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>').replace(/\n/g, '<br>');
}

// Externe Inhalte aus bereinigtem HTML entfernen. Erlaubt ist nur, was eingebettet ist (data:, cid:, eigene Anhänge unter ownBase),
// alles andere fliegt raus – so rutscht keine ungewöhnliche Schreibweise durch. Zusätzlich sperrt die Oberfläche
// das Nachladen im Mail-Rahmen per Content-Security-Policy (z. B. für maskierte Zeichen in CSS).
export function blockRemote(html, ownBase) {
  let blocked = 0;
  const embedded = (url) => /^(data:|cid:|#)/i.test(url) || url.startsWith(ownBase);
  const css = (s) => s
    .replace(/@import\s*[^;]+;?/gi, () => { blocked++; return ''; })
    .replace(/image-set\(/gi, () => { blocked++; return 'blocked('; }) // ungültiger Wert → der Browser verwirft die Angabe
    .replace(/url\(\s*(?:&quot;|&#39;|&#x27;|&apos;|["'])?\s*([^)]*)\)/gi, (m, url) => { if (embedded(url)) return m; blocked++; return 'none'; });
  const out = html
    .replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open, body, close) => open + css(body) + close)
    // sanitize-html schreibt Attribute immer in doppelte Anführungszeichen und maskiert < > " darin
    .replace(/<[a-z][^>]*>/gi, (tag) => {
      tag = tag.replace(/\sstyle="([^"]*)"/gi, (_, v) => ` style="${css(v)}"`);
      if (!/^<img\b/i.test(tag)) return tag;
      return tag.replace(/\ssrc="([^"]*)"/gi, (m, url) => {
        if (embedded(url.trim())) return m;
        if (url.trim()) blocked++;
        return ' src=""';
      });
    });
  return { html: out, blocked };
}

export async function getMessage(account, folder, uid, { markSeen = true, remote = false } = {}) {
  const raw = await withMailbox(account, folder, async (client) => {
    const m = await client.fetchOne(String(uid), { uid: true, source: true, flags: true, internalDate: true }, { uid: true });
    if (!m) { const e = new Error('Nachricht nicht gefunden'); e.status = 404; throw e; }
    if (markSeen && !m.flags.has('\\Seen')) await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    return m;
  });
  // skipImageLinks: Bilder mit Content-ID setzen wir unten selbst ein, um zu wissen, welche Teile zum Text gehören
  const p = await simpleParser(raw.source, { skipImageLinks: true });
  const attachments = (p.attachments || []).map((a, i) => ({
    index: i, filename: a.filename || `anhang-${i + 1}`, contentType: a.contentType, size: a.size,
    cid: a.contentId ? a.contentId.replace(/[<>]/g, '') : null,
    hidden: !a.filename && /text\/calendar/i.test(a.contentType), // Termin-Teil der Nachricht, kein echter Anhang
  }));
  let html = p.html ? sanitizeHtml(p.html, SANITIZE) : `<div style="white-space:normal;font-family:inherit">${textToHtml(p.text)}</div>`;
  // Eingebettete Bilder (cid:) als data-URL in den Text setzen
  const base = `/api/accounts/${account.id}/message/attachment?folder=${encodeURIComponent(folder)}&uid=${uid}&index=`;
  const embedded = new Set();
  html = html.replace(/\bcid:([^"'\s)<>]+)/gi, (m, ref) => {
    let id = ref.replace(/&amp;/g, '&');
    if (!attachments.some((a) => a.cid === id)) { try { id = decodeURIComponent(id); } catch { /* unverändert */ } }
    const a = attachments.find((x) => x.cid === id && /^image\/[\w.+-]+$/i.test(x.contentType));
    if (!a) return m;
    embedded.add(a.index);
    return `data:${a.contentType};base64,${p.attachments[a.index].content.toString('base64')}`;
  });
  // Externe Bilder blockieren (Datenschutz / Tracking-Pixel)
  let remoteImages = 0;
  if (!remote) {
    const r = blockRemote(html, base);
    html = r.html; remoteImages = r.blocked;
  }
  const h = (k) => p.headers.get(k);
  return {
    uid, folder,
    subject: p.subject || '',
    from: addr(p.from?.value), to: addr(p.to?.value), cc: addr(p.cc?.value), bcc: addr(p.bcc?.value), replyTo: addr(p.replyTo?.value),
    date: (p.date || raw.internalDate)?.toISOString?.(),
    messageId: p.messageId || '', references: [].concat(p.references || []), inReplyTo: p.inReplyTo || '',
    html, text: p.text || '', remoteImages,
    attachments: attachments.filter((a) => !a.hidden && !embedded.has(a.index)),
    calendarIndex: attachments.find((a) => /text\/calendar|application\/ics/i.test(a.contentType))?.index ?? null,
    priority: p.headers.get('priority') || 'normal', readReceipt: p.headers.has('disposition-notification-to'),
    flags: { seen: true, flagged: raw.flags.has('\\Flagged'), answered: raw.flags.has('\\Answered') },
    // mailparser fasst alle List-*-Header unter „list“ zusammen
    listUnsubscribe: String(h('list')?.unsubscribe?.url || h('list')?.unsubscribe?.mail || ''),
    calendar: attachments.some((a) => /text\/calendar|application\/ics/i.test(a.contentType)),
  };
}

// Beim Weiterleiten wird die ursprüngliche Nachricht nur einmal geparst.
export async function getAttachments(account, folder, uid, indices, maxSourceBytes = Infinity) {
  const raw = await withMailbox(account, folder, async (c) => {
    if (Number.isFinite(maxSourceBytes)) {
      const m = await c.fetchOne(String(uid), { size: true }, { uid: true });
      if (!m) throw Object.assign(new Error('Nachricht nicht gefunden'), { status: 404 });
      if (m.size > maxSourceBytes) throw Object.assign(new Error('Die ursprüngliche Nachricht ist zu groß zum Weiterleiten.'), { status: 413 });
    }
    return c.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
  }, true);
  if (!raw?.source) throw Object.assign(new Error('Nachricht nicht gefunden'), { status: 404 });
  if (raw.source.length > maxSourceBytes) throw Object.assign(new Error('Die ursprüngliche Nachricht ist zu groß zum Weiterleiten.'), { status: 413 });
  const p = await simpleParser(raw.source);
  return indices.map((index) => {
    const a = p.attachments?.[index];
    if (!a) throw Object.assign(new Error('Anhang nicht gefunden'), { status: 404 });
    return a;
  });
}
export async function getAttachment(account, folder, uid, index) {
  return (await getAttachments(account, folder, uid, [index]))[0];
}

export async function getSource(account, folder, uid) {
  const raw = await withMailbox(account, folder, (c) => c.fetchOne(String(uid), { uid: true, source: true }, { uid: true }), true);
  return raw.source;
}

// ---------- Aktionen ----------
export async function setFlags(account, folder, uids, { seen, flagged, answered }) {
  await withMailbox(account, folder, async (c) => {
    const range = uids.join(',');
    const add = [], del = [];
    if (seen !== undefined) (seen ? add : del).push('\\Seen');
    if (flagged !== undefined) (flagged ? add : del).push('\\Flagged');
    if (answered !== undefined) (answered ? add : del).push('\\Answered');
    if (add.length) await must(c.messageFlagsAdd(range, add, { uid: true }), 'Markierung setzen');
    if (del.length) await must(c.messageFlagsRemove(range, del, { uid: true }), 'Markierung entfernen');
  });
}

export async function markAllSeen(account, folder) {
  await withMailbox(account, folder, (c) => (c.mailbox?.exists ? must(c.messageFlagsAdd('1:*', ['\\Seen']), 'als gelesen markieren') : null));
}

export async function moveMessages(account, folder, uids, target) {
  if (folder === target) return;
  await withMailbox(account, folder, (c) => must(c.messageMove(uids.join(','), target, { uid: true }), 'Nachrichten verschieben'));
}

export async function deleteMessages(account, folder, uids, { permanent = false } = {}) {
  const trash = permanent ? null : await ensureSpecialFolder(account, '\\Trash', 'Trash');
  if (!permanent && trash && trash !== folder) return moveMessages(account, folder, uids, trash);
  await withMailbox(account, folder, (c) => must(c.messageDelete(uids.join(','), { uid: true }), 'Nachrichten löschen'));
}

export async function appendMessage(account, folder, raw, flags = []) {
  const client = await getClient(account);
  return client.append(folder, raw, flags);
}

// ---------- Push: Postfach-Überwachung per IDLE ----------
const watchers = new Map(); // accountId -> { client, refs, stopped, restart }

// Liefert eine Funktion, die genau diese Anmeldung wieder freigibt. Die Überwachung endet mit der letzten.
export function startWatcher(account) {
  let w = watchers.get(account.id);
  if (!w) {
    w = { refs: 0, stopped: false, restart: false, client: null };
    watchers.set(account.id, w);
    watch(account.id, w);
  }
  w.refs++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--w.refs <= 0) stopWatcher(account.id, w);
  };
}

async function watch(accountId, w) {
  while (!w.stopped) {
    w.restart = false;
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId); // immer mit aktuellen Zugangsdaten
    if (!account) { stopWatcher(accountId, w); return; }
    let target;
    try { target = await guardImap(account); } catch (e) {
      console.warn(`[imap] Überwachung für ${account.email} beendet: ${e.message}`);
      stopWatcher(accountId, w); return;
    }
    if (w.stopped) return;
    const client = new ImapFlow(imapConfig(account, undefined, target));
    w.client = client;
    client.on('error', () => {});
    try {
      const closed = new Promise((resolve) => client.on('close', resolve));
      await client.connect();
      await client.mailboxOpen('INBOX');
      client.on('exists', (d) => events.emit('mail', { accountId, folder: 'INBOX', type: 'exists', count: d.count, prev: d.prevCount }));
      client.on('flags', () => events.emit('mail', { accountId, folder: 'INBOX', type: 'flags' }));
      client.on('expunge', () => events.emit('mail', { accountId, folder: 'INBOX', type: 'expunge' }));
      if (w.stopped || w.restart) client.logout().catch(() => {}); // währenddessen geändert oder beendet
      await closed;
    } catch { client.close(); /* erneut versuchen */ }
    // nach einem Abbruch 15 Sekunden warten, nach geänderten Zugangsdaten gleich weiter
    for (let i = 0; i < 30 && !w.stopped && !w.restart; i++) await new Promise((r) => setTimeout(r, 500));
    if (w.restart && !w.stopped) await new Promise((r) => setTimeout(r, 200));
  }
}

function stopWatcher(accountId, w) {
  w.stopped = true;
  if (watchers.get(accountId) === w) watchers.delete(accountId);
  w.client?.logout().catch(() => {});
}

// ---------- Beim Herunterfahren alle Verbindungen sauber abmelden ----------
export async function closeAll(timeoutMs = 3000) {
  const clients = [...[...pool.values()].map((e) => e.client), ...[...watchers.values()].map((w) => { w.stopped = true; return w.client; })].filter(Boolean);
  pool.clear(); watchers.clear();
  const done = Promise.allSettled(clients.map((c) => c.logout()));
  await Promise.race([done, new Promise((r) => setTimeout(r, timeoutMs).unref())]);
  for (const c of clients) { try { c.close(); } catch { /* schon zu */ } }
}
