// Notfall: Zwei-Faktor-Anmeldung eines Benutzers zurücksetzen
//   docker exec -it mailbutsmart node src/reset-2fa.js <benutzername>
import { db } from './db.js';
const name = process.argv[2];
if (!name) { console.log('Aufruf: node src/reset-2fa.js <benutzername>'); process.exit(1); }
const u = db.prepare('SELECT id, username FROM users WHERE username = ?').get(name);
if (!u) { console.log(`Benutzer „${name}“ nicht gefunden.`); process.exit(1); }
db.prepare('UPDATE users SET totp_secret = NULL WHERE id = ?').run(u.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
console.log(`2FA für „${u.username}“ zurückgesetzt – bei der nächsten Anmeldung wird sie neu eingerichtet.`);
