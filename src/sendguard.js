// Versandwiederholungen mit identischem Schlüssel verhindern, auch nach Neustart.
import crypto from 'node:crypto';
import { db } from './db.js';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
export const uncertainMessage = 'Der Versandstatus ist unklar oder die Nachricht wird noch gesendet. Bitte prüfe „Gesendet“ bzw. den Mailserver, bevor du erneut sendest.';

function fingerprint(account, data, files) {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify([account.id, data]));
  for (const f of files || []) {
    hash.update(JSON.stringify([f.originalname, f.mimetype, f.buffer.length]));
    hash.update(f.buffer);
  }
  return hash.digest('hex');
}

export async function sendOnce(account, data, files, send) {
  const { requestId, ...mail } = data;
  // Kompatibilität mit älteren Clients; die Oberfläche ab 1.2.1 sendet immer eine ID.
  if (requestId === undefined) return send(mail);
  if (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/i.test(requestId)) throw fail('Ungültige Versand-Kennung.', 400);
  const key = requestId.toLowerCase(), fp = fingerprint(account, mail, files);
  const old = db.prepare('SELECT fingerprint, result FROM send_operations WHERE user_id = ? AND request_id = ?').get(account.user_id, key);
  if (old) {
    if (old.fingerprint !== fp) throw fail('Diese Versand-Kennung wurde bereits für einen anderen Inhalt verwendet. Bitte prüfe zuerst den Versandstatus.');
    if (old.result) return JSON.parse(old.result);
    throw fail(uncertainMessage);
  }
  db.prepare('INSERT INTO send_operations (user_id, request_id, fingerprint, created) VALUES (?, ?, ?, ?)').run(account.user_id, key, fp, Date.now());
  let result;
  try { result = await send(mail); }
  catch (e) {
    if (!e.deliveryUncertain) {
      db.prepare('DELETE FROM send_operations WHERE user_id = ? AND request_id = ?').run(account.user_id, key);
      throw e;
    }
    // Nicht löschen: Ein Verbindungsabbruch kann erst nach SMTP-Annahme erfolgt sein.
    throw fail(uncertainMessage);
  }
  db.prepare('UPDATE send_operations SET result = ? WHERE user_id = ? AND request_id = ?').run(JSON.stringify(result), account.user_id, key);
  return result;
}
