// MAILbutSMART – Abwesenheitsnotiz (läuft im Container, unabhängig vom Mailanbieter)
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { db } from './db.js';
import { imapConfig, guardImap } from './imap.js';
import { sendRaw, embedImages } from './smtp.js';

const INTERVAL = Number(process.env.AUTOREPLY_INTERVAL || 120) * 1000;
const RESEND_DAYS = 4; // gleicher Absender bekommt frühestens nach 4 Tagen erneut eine Antwort
// Obergrenze pro Postfach und Tag – schützt vor Massenantworten auf Spam mit gefälschtem Absender (Backscatter)
const MAX_PER_DAY = Number(process.env.AUTOREPLY_MAX_PER_DAY || 50);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Berlin' });

export function isActive(r, now = new Date()) {
  if (!r?.enabled) return false;
  if (r.start_at && now < new Date(r.start_at)) return false;
  if (r.end_at && now > new Date(r.end_at)) return false;
  return true;
}

function shouldSkip(p, account, raw = '') {
  const h = (k) => String(p.headers.get(k) || '').toLowerCase();
  // Leerer Umschlag-Absender = Unzustellbarkeitsmeldung (RFC 3834: niemals beantworten)
  if (/^return-path:\s*<\s*>\s*$/im.test(raw)) return true;
  // Spam-Kennzeichnung des Mailservers (Hetzner/SpamAssassin, rspamd)
  if (/^yes/.test(h('x-spam-status')) || /^yes/.test(h('x-spam')) || h('x-spam-flag').includes('yes')) return true;
  const from = (p.from?.value?.[0]?.address || '').toLowerCase();
  if (!from || from === account.email.toLowerCase()) return true;
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce|notifications?)[@+.-]/.test(from)) return true;
  if (h('auto-submitted') && h('auto-submitted') !== 'no') return true;
  if (/bulk|list|junk/.test(h('precedence'))) return true;
  if (p.headers.has('list')) return true; // mailparser fasst alle List-*-Header (List-Id, List-Unsubscribe …) unter „list“ zusammen
  if (h('x-autoreply') || h('x-autorespond')) return true;
  return false;
}

// Fehlgeschlagene Antworten erneut versuchen – mit wachsendem Abstand und höchstens einen Tag lang
const failures = new Map(); // „Konto:UIDVALIDITY:UID“ -> { first, tries, next }
const GIVE_UP = 24 * 3600_000;
function noteFailure(key) {
  const now = Date.now(), f = failures.get(key) || { first: now, tries: 0 };
  f.tries++;
  f.next = now + Math.min(INTERVAL * 2 ** (f.tries - 1), 3600_000) - INTERVAL / 2;
  if (now - f.first > GIVE_UP) { failures.delete(key); return false; }
  failures.set(key, f);
  return true;
}

// Startpunkt nach dem Einschalten: alles, was seitdem (bzw. seit dem geplanten Beginn) eingegangen ist, wird beantwortet
async function firstUid(client, box, r) {
  let last = box.uidNext - 1;
  if (r.last_uid || !r.enabled_at || !box.exists) return last;
  // Der Mailserver speichert die Eingangszeit nur auf die Sekunde genau
  const since = Math.floor(Math.max(new Date(r.enabled_at), r.start_at ? new Date(r.start_at) : 0) / 1000) * 1000;
  const uids = await client.search({ since: new Date(since - 86400_000) }, { uid: true }); // SINCE kennt nur ganze Tage
  if (!uids?.length) return last;
  for await (const m of client.fetch(uids, { uid: true, internalDate: true }, { uid: true })) {
    if (new Date(m.internalDate).getTime() >= since) last = Math.min(last, m.uid - 1);
  }
  return last;
}

async function processAccount(account, r) {
  const target = await guardImap(account);
  const client = new ImapFlow(imapConfig(account, undefined, target));
  client.on('error', () => {});
  await client.connect();
  try {
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    const uidv = String(box.uidValidity);
    let last = r.last_uid; // 0 = noch nicht festgelegt, -1 = Posteingang war beim Aktivieren leer
    if (r.uidvalidity !== uidv || !last) {
      // Beim Aktivieren nur NEUE Nachrichten beantworten
      last = await firstUid(client, box, r) || -1;
      db.prepare('UPDATE autoreply SET last_uid = ?, uidvalidity = ? WHERE account_id = ? AND enabled_at IS ?').run(last, uidv, account.id, r.enabled_at);
    }
    if (!box.exists || box.uidNext - 1 <= last) return;
    const replied = JSON.parse(r.replied || '{}');
    const cutoff = Date.now() - RESEND_DAYS * 86400_000;
    for (const k of Object.keys(replied)) if (replied[k] < cutoff) delete replied[k];
    let sentToday = r.sent_day === today() ? r.sent_count : 0;
    const msgs = [];
    let hold = Infinity; // UID der ersten Nachricht, deren Antwort noch aussteht
    for await (const m of client.fetch(`${Math.max(last, 0) + 1}:*`, { uid: true, headers: true }, { uid: true })) if (m.uid > last) msgs.push(m);
    msgs.sort((a, b) => a.uid - b.uid);
    for (const m of msgs) {
      const key = `${account.id}:${uidv}:${m.uid}`;
      last = Math.max(last, m.uid);
      const p = await simpleParser(m.headers);
      if (shouldSkip(p, account, m.headers.toString('utf8'))) continue;
      const from = p.from.value[0].address.toLowerCase();
      if (replied[from]) { failures.delete(key); continue; }
      if (failures.get(key)?.next > Date.now()) { hold = Math.min(hold, m.uid); continue; }
      if (sentToday >= MAX_PER_DAY) {
        if (sentToday === MAX_PER_DAY) console.warn(`[abwesenheit] Tageslimit von ${MAX_PER_DAY} Antworten für ${account.email} erreicht – weitere Antworten erst morgen.`);
        sentToday = MAX_PER_DAY + 1; // Warnung nur einmal
        continue;
      }
      try {
        await sendRaw(account, embedImages({
          from: { name: account.sender_name || account.name, address: account.email },
          to: from,
          subject: `${r.subject || 'Abwesenheitsnotiz'}: ${p.subject || ''}`.trim(),
          html: `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">${r.html}</div>`,
          text: r.html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div)>/gi, '\n').replace(/<[^>]+>/g, '').trim(),
          inReplyTo: p.messageId, references: p.messageId ? [p.messageId] : undefined,
          headers: { 'Auto-Submitted': 'auto-replied', 'X-Autoreply': 'yes', Precedence: 'auto_reply' },
        }));
        replied[from] = Date.now();
        sentToday++;
        failures.delete(key);
        console.log(`[abwesenheit] Antwort an ${from} (Konto ${account.email})`);
      } catch (e) {
        // Empfänger endgültig abgelehnt (5xx): nicht noch einmal versuchen
        const final = e.code === 'EENVELOPE' && e.responseCode >= 500;
        const again = !final && noteFailure(key);
        console.warn(`[abwesenheit] Versand fehlgeschlagen${again ? ', wird später wiederholt' : ''}:`, e.message);
        if (again) hold = Math.min(hold, m.uid);
        // Liegt es nicht am Empfänger, sondern am Mailserver, brauchen die übrigen es jetzt nicht zu versuchen
        if (e.code !== 'EENVELOPE') break;
      }
    }
    db.prepare('UPDATE autoreply SET last_uid = ?, replied = ?, sent_day = ?, sent_count = ? WHERE account_id = ? AND enabled_at IS ?') // nicht, wenn die Notiz währenddessen neu eingeschaltet wurde
      .run(Math.min(last, hold - 1) || -1, JSON.stringify(replied), today(), Math.min(sentToday, MAX_PER_DAY), account.id, r.enabled_at);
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
