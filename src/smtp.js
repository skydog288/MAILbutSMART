// MAILbutSMART – Versand über SMTP, Ablage in "Gesendet" / "Entwürfe"
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { decrypt, db } from './db.js';
import { checkHost, allowPrivateFor, pinnedTarget } from './netguard.js';
import { appendMessage, ensureSpecialFolder, setFlags, getAttachments, getAccount, deleteMessages, friendlyError } from './imap.js';

export function smtpConfig(a, password, target = {}) {
  return {
    host: a.smtp_host, port: a.smtp_port, secure: !!a.smtp_secure, ...target,
    requireTLS: !a.smtp_secure && process.env.ALLOW_INSECURE_TRANSPORT !== '1',
    auth: { user: a.username, pass: password ?? decrypt(a.password_enc) },
    tls: { rejectUnauthorized: process.env.TLS_INSECURE !== '1' },
    connectionTimeout: 20000,
  };
}

export const guardSmtp = async (a) => pinnedTarget(a.smtp_host, await checkHost(a.smtp_host, { allowPrivate: allowPrivateFor(a.user_id), label: 'Der SMTP-Server' }));

export async function testSmtp(cfg) {
  const t = nodemailer.createTransport(cfg);
  try { await t.verify(); } catch (err) { throw friendlyError(err); } finally { t.close(); }
}

function fmt(list) {
  return (list || []).filter((r) => r && r.address).map((r) => (r.name ? { name: r.name, address: r.address } : r.address));
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n').trim();
}

// Bezug auf eine vorhandene Nachricht ({ accountId, folder, uid }): UIDs gelten nur innerhalb ihres eigenen Postfachs.
// Wurde beim Verfassen das „Von“-Postfach gewechselt, liegt das Original in einem anderen Konto als dem sendenden.
function sourceAccount(account, ref) {
  return ref.accountId == null ? account : getAccount(Number(ref.accountId), account.user_id);
}
async function removeDraft(account, ref) {
  try { await deleteMessages(sourceAccount(account, ref), ref.folder, [ref.uid], { permanent: true }); }
  catch (e) { console.warn('[smtp] Alter Entwurf konnte nicht entfernt werden:', e.message); }
}

const MAIL_STYLE = 'font-family:Inter,Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a';

// Eingefügte Bilder und Logos stehen im Editor als data-URL. Viele Mailprogramme (z. B. Gmail, Outlook) zeigen die nicht an –
// darum als eingebettete Bildteile mit Content-ID verschicken. SVG bleibt unverändert, das wird auch so kaum angezeigt.
export function embedImages(mail) {
  const cids = new Map(), attachments = [...(mail.attachments || [])];
  const html = String(mail.html || '').replace(/(<img\b[^>]*?\ssrc=)(["'])data:(image\/(?:png|jpe?g|gif|webp));base64,([^"']+)\2/gi, (m, pre, quote, type, data) => {
    let cid = cids.get(data);
    if (!cid) {
      cid = `${crypto.randomUUID()}@mailbutsmart`;
      cids.set(data, cid);
      attachments.push({ filename: `bild-${cids.size}.${type.split('/')[1].toLowerCase().replace('jpeg', 'jpg')}`, content: Buffer.from(data, 'base64'), contentType: type.toLowerCase(), cid, contentDisposition: 'inline' });
    }
    return `${pre}${quote}cid:${cid}${quote}`;
  });
  return { ...mail, html, attachments };
}

export function checkAttachments(attachments, limits) {
  if (!limits) return;
  if (attachments.length > limits.maxAttachmentFiles) throw Object.assign(new Error(`Zu viele Anhänge (höchstens ${limits.maxAttachmentFiles}).`), { status: 400 });
  const size = attachments.reduce((n, a) => n + a.content.length, 0);
  if (size > limits.maxAttachmentMb * 1024 * 1024) throw Object.assign(new Error(`Die Anhänge sind zusammen zu groß (höchstens ${limits.maxAttachmentMb} MB).`), { status: 413 });
}

export async function buildMail(account, data, files = [], limits) {
  const attachments = files.map((f) => ({ filename: f.originalname, content: f.buffer, contentType: f.mimetype }));
  checkAttachments(attachments, limits);
  // Anzahl vor dem Abruf prüfen und Original nur einmal laden/parsen.
  if (data.forwardAttachments?.length && data.forwardOf) {
    const indices = data.forwardAttachments;
    if (!Array.isArray(indices) || indices.some((i) => !Number.isSafeInteger(i) || i < 0) || new Set(indices).size !== indices.length) {
      throw Object.assign(new Error('Ungültige Anhangsauswahl.'), { status: 400 });
    }
    if (limits && attachments.length + indices.length > limits.maxAttachmentFiles) throw Object.assign(new Error(`Zu viele Anhänge (höchstens ${limits.maxAttachmentFiles}).`), { status: 400 });
    const source = sourceAccount(account, data.forwardOf);
    // MIME-Quelltext enthält Base64 und weitere nicht ausgewählte Teile. Begrenzen,
    // bevor die komplette Nachricht in den Speicher geholt wird.
    const maxSourceBytes = limits ? Math.max(20, limits.maxAttachmentMb * 4) * 1024 * 1024 : Infinity;
    for (const a of await getAttachments(source, data.forwardOf.folder, data.forwardOf.uid, indices, maxSourceBytes)) {
      attachments.push({ filename: a.filename, content: a.content, contentType: a.contentType });
      checkAttachments(attachments, limits);
    }
  }
  const html = `<div style="${MAIL_STYLE}">${data.html || ''}</div>`;
  const mail = {
    from: { name: account.sender_name || account.name, address: account.email },
    to: fmt(data.to), cc: fmt(data.cc), bcc: fmt(data.bcc),
    subject: data.subject || '',
    html, text: htmlToText(data.html),
    attachments,
    headers: { 'X-Mailer': 'MAILbutSMART' },
  };
  if (data.inReplyTo) mail.inReplyTo = data.inReplyTo;
  if (data.references?.length) mail.references = data.references;
  // Von Hand setzen: MailComposer wertet mail.priority nicht aus, das macht nur der normale Nodemailer-Versand
  if (data.priority === 'high') Object.assign(mail.headers, { 'X-Priority': '1 (Highest)', 'X-MSMail-Priority': 'High', Importance: 'High' });
  if (data.readReceipt) mail.headers['Disposition-Notification-To'] = account.email;
  const embedded = embedImages(mail);
  checkAttachments(embedded.attachments, limits);
  return embedded;
}

// keepBcc nur für die Ablage in „Gesendet“ – die versendete Fassung darf keinen Bcc-Header enthalten
function compile(mail, keepBcc = false) {
  return new Promise((resolve, reject) => {
    const c = new MailComposer(mail).compile();
    c.keepBcc = keepBcc;
    c.build((err, msg) => (err ? reject(err) : resolve(msg)));
  });
}

// Liefert { rejected, copyFailed }: abgelehnte Empfänger und ob die Kopie in „Gesendet“ fehlt
export async function sendMail(account, data, files, limits) {
  const mail = await buildMail(account, data, files, limits);
  mail.messageId = `<${crypto.randomUUID()}@${account.email.split('@')[1] || 'mailbutsmart'}>`;
  mail.date = new Date();
  const raw = await compile(mail);            // ohne Bcc – geht an die Empfänger
  const rawSent = await compile(mail, true);  // mit Bcc – nur für „Gesendete Elemente“
  const target = await guardSmtp(account);
  const t = nodemailer.createTransport(smtpConfig(account, undefined, target));
  let rejected = [], copyFailed = false;
  try {
    const info = await t.sendMail({ envelope: { from: account.email, to: [...fmt(data.to), ...fmt(data.cc), ...fmt(data.bcc)].map((r) => r.address || r) }, raw });
    // Nur wenn alle abgelehnt werden, ist es ein Fehler – einzelne Ablehnungen stehen hier
    rejected = (info.rejected || []).map((r) => r.address || r);
  } catch (err) {
    const e = friendlyError(err);
    // Bei verloren gegangener SMTP-Bestätigung kann die Mail bereits angenommen worden sein.
    e.deliveryUncertain = !['EENVELOPE', 'EAUTH', 'ETLS', 'EDNS'].includes(err.code);
    throw e;
  } finally { t.close(); }

  // Kopie in "Gesendete Elemente"
  try {
    const sent = await ensureSpecialFolder(account, '\\Sent', 'Sent');
    await appendMessage(account, sent, rawSent, ['\\Seen']);
  } catch (e) { copyFailed = true; console.warn('[smtp] Ablage in Gesendet fehlgeschlagen:', e.message); }

  // Originalnachricht als beantwortet markieren
  if (data.replyOf) {
    try { await setFlags(sourceAccount(account, data.replyOf), data.replyOf.folder, [data.replyOf.uid], { answered: true }); } catch { /* nur Markierung */ }
  }
  // Entwurf entfernen, falls aus Entwurf gesendet
  if (data.draftOf) await removeDraft(account, data.draftOf);
  const bad = new Set(rejected.map((r) => r.toLowerCase()));
  try { rememberRecipients(account.user_id, [...(data.to || []), ...(data.cc || []), ...(data.bcc || [])].filter((r) => !bad.has(String(r?.address).toLowerCase()))); }
  catch (e) { console.warn('[smtp] Empfängervorschläge konnten nicht gespeichert werden:', e.message); }
  return { rejected, copyFailed };
}

export async function saveDraft(account, data, files, limits) {
  const mail = await buildMail(account, data, files, limits);
  const raw = await compile(mail, true);
  const drafts = await ensureSpecialFolder(account, '\\Drafts', 'Drafts');
  const r = await appendMessage(account, drafts, raw, ['\\Seen', '\\Draft']);
  if (data.draftOf) await removeDraft(account, data.draftOf);
  return { accountId: account.id, folder: drafts, uid: r?.uid };
}

export function rememberRecipients(userId, list) {
  const st = db.prepare(`INSERT INTO recipients (user_id, address, name, used, last_used) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id, address) DO UPDATE SET used = used + 1, last_used = excluded.last_used, name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END`);
  for (const r of list || []) if (r?.address) st.run(userId, r.address.trim(), (r.name || '').trim(), Date.now());
}

// Direktversand ohne Ablage (für automatische Antworten)
export async function sendRaw(account, mail) {
  const target = await guardSmtp(account);
  const t = nodemailer.createTransport(smtpConfig(account, undefined, target));
  try { await t.sendMail(mail); } finally { t.close(); }
}
