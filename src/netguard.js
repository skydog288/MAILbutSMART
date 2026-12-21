// MAILbutSMART – Schutz vor Verbindungen in interne Netze (SSRF)
// Benutzer tragen selbst IMAP-, SMTP- und CalDAV-Server ein. Ohne Prüfung könnte jemand so Dienste im
// internen Netz oder im Container selbst ansprechen (z. B. Router-Oberflächen, Docker-API, Cloud-Metadaten).
//   immer gesperrt:          Loopback, Link-Local (inkl. 169.254.169.254), Multicast, 0.0.0.0/8
//   nur für Administratoren: private Netze (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7)
// ALLOWED_INTERNAL_HOSTS (kommagetrennt: Hostnamen, IPs oder Netze wie 192.168.111.0/24) erlaubt Ziele für alle.
import dns from 'node:dns/promises';
import net from 'node:net';
import { db } from './db.js';

const block = (ranges) => {
  const b = new net.BlockList();
  for (const r of ranges) {
    const [addr, bits] = r.split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (bits) b.addSubnet(addr, Number(bits), type); else b.addAddress(addr, type);
  }
  return b;
};
const ALWAYS = block(['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '240.0.0.0/4', '::/128', '::1/128', 'fe80::/10', 'ff00::/8']);
const PRIVATE = block(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '198.18.0.0/15', 'fc00::/7']);

const allowedNames = new Set();
const ALLOWED = new net.BlockList();
for (const entry of (process.env.ALLOWED_INTERNAL_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
  const [addr, bits] = entry.split('/');
  if (net.isIP(addr)) {
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (bits) ALLOWED.addSubnet(addr, Number(bits), type); else ALLOWED.addAddress(addr, type);
  } else allowedNames.add(entry);
}

const typeOf = (a) => (net.isIPv6(a) ? 'ipv6' : 'ipv4');
const unmap = (a) => (/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.test(a) ? a.replace(/^::ffff:/i, '') : a);
const cache = new Map(); // host -> { addrs, at }

async function resolve(host) {
  if (net.isIP(host)) return [host];
  const c = cache.get(host);
  if (c && Date.now() - c.at < 60_000) return c.addrs;
  let addrs;
  try { addrs = (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address); } catch { return []; } // Fehler meldet später die Verbindung selbst
  cache.set(host, { addrs, at: Date.now() });
  return addrs;
}

// Wirft einen Fehler (status 400), wenn das Ziel nicht erlaubt ist
export async function checkHost(host, { allowPrivate = false, label = 'Server' } = {}) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return;
  if (allowedNames.has(h)) return;
  for (const raw of await resolve(h)) {
    const a = unmap(raw);
    const t = typeOf(a);
    if (ALLOWED.check(a, t)) continue;
    if (ALWAYS.check(a, t)) {
      throw Object.assign(new Error(`${label} „${host}“ zeigt auf eine gesperrte Adresse (${a}). Verbindungen zum Container selbst und zu Link-Local-Adressen sind nicht erlaubt.`), { status: 400 });
    }
    if (!allowPrivate && PRIVATE.check(a, t)) {
      throw Object.assign(new Error(`${label} „${host}“ liegt im internen Netz (${a}). Das dürfen nur Administratoren eintragen – oder der Admin gibt den Server in ALLOWED_INTERNAL_HOSTS frei.`), { status: 400 });
    }
  }
}

// Interne Netze sind für Administratoren erlaubt
export function allowPrivateFor(userId) {
  return !!db.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId)?.is_admin;
}
export const checkForUser = (host, userId, label) => checkHost(host, { allowPrivate: allowPrivateFor(userId), label });
