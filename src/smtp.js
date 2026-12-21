// MAILbutSMART – Versand über SMTP, Ablage in "Gesendet" / "Entwürfe"
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { decrypt, db } from './db.js';
import { checkHost, allowPrivateFor } from './netguard.js';
import { appendMessage, ensureSpecialFolder, setFlags, getAttachment, friendlyError } from './imap.js';

export function smtpConfig(a, password) {
  return {
    host: a.smtp_host, port: a.smtp_port, secure: !!a.smtp_secure,
    requireTLS: !a.smtp_secure && a.smtp_port !== 25,
    auth: { user: a.username, pass: password ?? decrypt(a.password_enc) },
    tls: { rejectUnauthorized: process.env.TLS_INSECURE !== '1' },
    connectionTimeout: 20000,
  };
}

export const guardSmtp = (a) => checkHost(a.smtp_host, { allowPrivate: allowPrivateFor(a.user_id), label: 'Der SMTP-Server' });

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

const MAIL_STYLE = 'font-family:Inter,Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a';

export async function buildMail(account, data, files = []) {
  const attachments = files.map((f) => ({ filename: f.originalname, content: f.buffer, contentType: f.mimetype }));
  // Original-Anhänge beim Weiterleiten übernehmen
  if (data.forwardAttachments?.length && data.forwardOf) {
    for (const idx of data.forwardAttachments) {
      const a = await getAttachment(account, data.forwardOf.folder, data.forwardOf.uid, Number(idx));
      attachments.push({ filename: a.filename, content: a.content, contentType: a.contentType });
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
  if (data.priority === 'high') mail.priority = 'high';
  if (data.readReceipt) mail.headers['Disposition-Notification-To'] = account.email;
  return mail;
}

// keepBcc nur für die Ablage in „Gesendet“ – die versendete Fassung darf keinen Bcc-Header enthalten
function compile(mail, keepBcc = false) {
  return new Promise((resolve, reject) => {
    const c = new MailComposer(mail).compile();
    c.keepBcc = keepBcc;
    c.build((err, msg) => (err ? reject(err) : resolve(msg)));
  });
}

export async function sendMail(account, data, files) {
  const mail = await buildMail(account, data, files);
  mail.messageId = `<${crypto.randomUUID()}@${account.email.split('@')[1] || 'mailbutsmart'}>`;
  mail.date = new Date();
  const raw = await compile(mail);            // ohne Bcc – geht an die Empfänger
  const rawSent = await compile(mail, true);  // mit Bcc – nur für „Gesendete Elemente“
  await guardSmtp(account);
  const t = nodemailer.createTransport(smtpConfig(account));
  try {
    await t.sendMail({ envelope: { from: account.email, to: [...fmt(data.to), ...fmt(data.cc), ...fmt(data.bcc)].map((r) => r.address || r) }, raw });
  } catch (err) { throw friendlyError(err); } finally { t.close(); }

  // Kopie in "Gesendete Elemente"
  try {
    const sent = await ensureSpecialFolder(account, '\\Sent', 'Sent');
    await appendMessage(account, sent, rawSent, ['\\Seen']);
  } catch (e) { console.warn('[smtp] Ablage in Gesendet fehlgeschlagen:', e.message); }

  // Originalnachricht als beantwortet markieren
  if (data.replyOf) await setFlags(account, data.replyOf.folder, [data.replyOf.uid], { answered: true }).catch(() => {});
  // Entwurf entfernen, falls aus Entwurf gesendet
  if (data.draftOf) {
    const { deleteMessages } = await import('./imap.js');
    await deleteMessages(account, data.draftOf.folder, [data.draftOf.uid], { permanent: true }).catch(() => {});
  }
  rememberRecipients(account.user_id, [...(data.to || []), ...(data.cc || []), ...(data.bcc || [])]);
}

export async function saveDraft(account, data, files) {
  const mail = await buildMail(account, data, files);
  const raw = await compile(mail, true);
  const drafts = await ensureSpecialFolder(account, '\\Drafts', 'Drafts');
  const r = await appendMessage(account, drafts, raw, ['\\Seen', '\\Draft']);
  if (data.draftOf) {
    const { deleteMessages } = await import('./imap.js');
    await deleteMessages(account, data.draftOf.folder, [data.draftOf.uid], { permanent: true }).catch(() => {});
  }
  return { folder: drafts, uid: r?.uid };
}

export function rememberRecipients(userId, list) {
  const st = db.prepare(`INSERT INTO recipients (user_id, address, name, used, last_used) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id, address) DO UPDATE SET used = used + 1, last_used = excluded.last_used, name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END`);
  for (const r of list || []) if (r?.address) st.run(userId, r.address.trim(), (r.name || '').trim(), Date.now());
}

// Direktversand ohne Ablage (für automatische Antworten)
export async function sendRaw(account, mail) {
  await guardSmtp(account);
  const t = nodemailer.createTransport(smtpConfig(account));
  try { await t.sendMail(mail); } finally { t.close(); }
}
