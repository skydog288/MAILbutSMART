// MAILbutSMART – Schlüssel für die gespeicherten Passwörter wechseln
//   docker exec mailbutsmart node src/rotate-key.js   danach:   docker restart mailbutsmart
// Der bisherige Schlüssel wird zu data/secret.key.previous, ein neuer data/secret.key wird erzeugt.
// Beim nächsten Start verschlüsselt MAILbutSMART alle Postfach-, CalDAV- und LDAP-Passwörter sowie die
// 2FA-Geheimnisse mit dem neuen Schlüssel. Bis zum Neustart arbeitet der laufende Container mit dem alten weiter.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
const KEY_FILE = path.join(DATA_DIR, 'secret.key');
const PREVIOUS_KEY_FILE = path.join(DATA_DIR, 'secret.key.previous');

if (process.env.SECRET_KEY_FILE || process.env.SECRET_KEY) {
  console.log(`Der Schlüssel kommt aus ${process.env.SECRET_KEY_FILE ? 'SECRET_KEY_FILE' : 'SECRET_KEY'} – so wechselst du ihn:
  1. Neuen Schlüssel erzeugen:  openssl rand -hex 32
  2. Den bisherigen Schlüssel als SECRET_KEY_PREVIOUS_FILE (bzw. SECRET_KEY_PREVIOUS) eintragen,
     den neuen als SECRET_KEY_FILE (bzw. SECRET_KEY).
  3. Container neu starten. Im Log steht, wie viele Werte neu verschlüsselt wurden.
  4. SECRET_KEY_PREVIOUS_FILE wieder entfernen, sobald es keine älteren Sicherungen mehr gibt.`);
  process.exit(0);
}
if (!fs.existsSync(KEY_FILE)) { console.error(`${KEY_FILE} gibt es nicht – MAILbutSMART wurde hier noch nie gestartet.`); process.exit(1); }
if (fs.existsSync(PREVIOUS_KEY_FILE) && !process.argv.includes('--force')) {
  console.error(`${PREVIOUS_KEY_FILE} gibt es schon (vom letzten Wechsel). Ist der Container seitdem neu gestartet worden?
Wenn ja und es keine älteren Sicherungen mehr gibt, die ihn brauchen: mit --force überschreiben.`);
  process.exit(1);
}
fs.copyFileSync(KEY_FILE, PREVIOUS_KEY_FILE);
fs.chmodSync(PREVIOUS_KEY_FILE, 0o600);
const tmp = `${KEY_FILE}.tmp`;
fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
fs.renameSync(tmp, KEY_FILE);
console.log(`Neuer Schlüssel erzeugt, der alte liegt in ${PREVIOUS_KEY_FILE}.
Jetzt den Container neu starten (docker restart mailbutsmart) – erst dann wird neu verschlüsselt.
Neuen Schlüssel getrennt sichern (z. B. im Bitwarden-Tresor). Den alten aufheben, solange es ältere Sicherungen gibt.`);
