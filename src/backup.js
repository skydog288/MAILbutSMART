// MAILbutSMART – konsistente Sicherung der Datenbank
// Die Datenbank läuft im WAL-Modus: Eine einfache Dateikopie im laufenden Betrieb kann unvollständig sein.
// Darum legt der Container selbst regelmäßig eine konsistente Kopie an (SQLite-Online-Backup) unter /data/backup.
// Diese Dateien sichert BACKUPbutSMART – nicht mailbutsmart.db, -wal und -shm.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { db, DATA_DIR } from './db.js';

export const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backup');
const KEEP = Number(process.env.BACKUP_KEEP ?? 7);                    // so viele Sicherungen aufheben, 0 = aus
const INTERVAL_HOURS = Number(process.env.BACKUP_INTERVAL_HOURS || 24);
const PREFIX = 'mailbutsmart-';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-'); // 20261221-031500

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
}

export async function runBackup({ keep = KEEP } = {}) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(BACKUP_DIR, `${PREFIX}${stamp()}.db`);
  const tmp = `${file}.tmp`;
  await db.backup(tmp);
  // Kopie als eigenständige Einzeldatei (ohne -wal/-shm) speichern und prüfen, bevor sie als gültige Sicherung gilt
  const check = new Database(tmp);
  try {
    check.pragma('journal_mode = DELETE');
    const r = check.pragma('integrity_check', { simple: true });
    if (r !== 'ok') throw new Error(`Integritätsprüfung fehlgeschlagen: ${r}`);
  } catch (e) {
    check.close();
    for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
    throw e;
  }
  check.close();
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  // alte Sicherungen entfernen
  const all = listBackups();
  for (const f of all.slice(0, Math.max(0, all.length - Math.max(1, keep)))) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
  return { file, size: fs.statSync(file).size };
}

export function startBackups() {
  if (!(KEEP > 0)) { console.log('[sicherung] automatische Datenbank-Sicherung ist ausgeschaltet (BACKUP_KEEP=0).'); return; }
  const run = () => runBackup()
    .then((r) => console.log(`[sicherung] Datenbank gesichert: ${path.basename(r.file)} (${Math.round(r.size / 1024)} KB)`))
    .catch((e) => console.error('[sicherung] Datenbank-Sicherung fehlgeschlagen:', e.message));
  // Beim Start sichern, wenn die letzte Sicherung älter als das Intervall ist, danach regelmäßig
  const last = listBackups().at(-1);
  const age = last ? Date.now() - fs.statSync(path.join(BACKUP_DIR, last)).mtimeMs : Infinity;
  setTimeout(run, age > INTERVAL_HOURS * 3600_000 ? 60_000 : INTERVAL_HOURS * 3600_000 - age).unref();
  setInterval(run, INTERVAL_HOURS * 3600_000).unref();
}

// Aufruf von Hand, z. B. vor einem Update oder als Pre-Hook von BACKUPbutSMART:
//   docker exec mailbutsmart node src/backup.js
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  runBackup().then((r) => { console.log(`Sicherung erstellt: ${r.file}`); process.exit(0); })
    .catch((e) => { console.error(`Sicherung fehlgeschlagen: ${e.message}`); process.exit(1); });
}
