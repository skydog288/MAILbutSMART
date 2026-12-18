// MAILbutSMART – Abwesenheitsnotiz (läuft im Container, unabhängig vom Mailanbieter)
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { db } from './db.js';
import { imapConfig } from './imap.js';
import { sendRaw } from './smtp.js';

const INTERVAL = Number(process.env.AUTOREPLY_INTERVAL || 120) * 1000;
const RESEND_DAYS = 4; // gleicher Absender bekommt frühestens nach 4 Tagen erneut eine Antwort

export function isActive(r, now = new Date()) {
  if (!r?.enabled) return false;
  if (r.start_at && now < new Date(r.start_at)) return false;
  if (r.end_at && now > new Date(r.end_at)) return false;
  return true;
}

function shouldSkip(p, account) {
  const h = (k) => String(p.headers.get(k) || '').toLowerCase();
  const from = (p.from?.value?.[0]?.address || '').toLowerCase();
  if (!from || from === account.email.toLowerCase()) return true;
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce|notifications?)[@+.-]/.test(from)) return true;
  if (h('auto-submitted') && h('auto-submitted') !== 'no') return true;
  if (/bulk|list|junk/.test(h('precedence'))) return true;
  if (p.headers.has('list-id') || p.headers.has('list-unsubscribe')) return true;
  if (h('x-autoreply') || h('x-autorespond') || p.headers.has('x-spam-flag') && h('x-spam-flag').includes('yes')) return true;
  return false;
}

async function processAccount(account, r) {
  const client = new ImapFlow(imapConfig(account));
  client.on('error', () => {});
  await client.connect();
  try {
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    const uidv = String(box.uidValidity);
    let last = r.last_uid;
    if (r.uidvalidity !== uidv || !last) {
      // Beim Aktivieren nur NEUE Nachrichten beantworten
      db.prepare('UPDATE autoreply SET last_uid = ?, uidvalidity = ? WHERE account_id = ?').run(box.uidNext - 1, uidv, account.id);
      return;
    }
    if (box.uidNext - 1 <= last) return;
    const replied = JSON.parse(r.replied || '{}');
    const cutoff = Date.now() - RESEND_DAYS * 86400_000;
    for (const k of Object.keys(replied)) if (replied[k] < cutoff) delete replied[k];
    const msgs = [];
    for await (const m of client.fetch(`${last + 1}:*`, { uid: true, headers: true }, { uid: true })) if (m.uid > last) msgs.push(m);
    for (const m of msgs) {
      last = Math.max(last, m.uid);
      const p = await simpleParser(m.headers);
      if (shouldSkip(p, account)) continue;
      const from = p.from.value[0].address.toLowerCase();
      if (replied[from]) continue;
      try {
        await sendRaw(account, {
          from: { name: account.sender_name || account.name, address: account.email },
          to: from,
          subject: `${r.subject || 'Abwesenheitsnotiz'}: ${p.subject || ''}`.trim(),
          html: `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">${r.html}</div>`,
          text: r.html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div)>/gi, '\n').replace(/<[^>]+>/g, '').trim(),
          inReplyTo: p.messageId, references: p.messageId ? [p.messageId] : undefined,
          headers: { 'Auto-Submitted': 'auto-replied', 'X-Autoreply': 'yes', Precedence: 'auto_reply' },
        });
        replied[from] = Date.now();
        console.log(`[abwesenheit] Antwort an ${from} (Konto ${account.email})`);
      } catch (e) { console.warn('[abwesenheit] Versand fehlgeschlagen:', e.message); }
    }
    db.prepare('UPDATE autoreply SET last_uid = ?, replied = ? WHERE account_id = ?').run(last, JSON.stringify(replied), account.id);
  } finally { await client.logout().catch(() => {}); }
}

let running = false;
export async function tick() {
  if (running) return; running = true;
  try {
    const rows = db.prepare('SELECT r.*, a.* , r.account_id AS ar_id FROM autoreply r JOIN accounts a ON a.id = r.account_id WHERE r.enabled = 1').all();
    for (const row of rows) {
      if (!isActive(row)) continue;
      const r = db.prepare('SELECT * FROM autoreply WHERE account_id = ?').get(row.ar_id);
      const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.ar_id);
      try { await processAccount(account, r); } catch (e) { console.warn(`[abwesenheit] ${account.email}:`, e.message); }
    }
  } finally { running = false; }
}

export function startAutoreply() {
  setInterval(tick, INTERVAL).unref();
  setTimeout(tick, 5000).unref();
}
