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
// Kein DNS-Cache: die geprüfte Adresse wird unmittelbar für den Socket verwendet.
export const normalizeHost = (host) => String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const reject = (message) => Object.assign(new Error(message), { status: 400 });

export async function checkHost(host, { allowPrivate = false, label = 'Server', deferUnresolved = false, lookup = dns.lookup } = {}) {
  const h = normalizeHost(host);
  if (!h) throw reject(`${label}: Servername fehlt.`);
  let addrs;
  try { addrs = net.isIP(h) ? [h] : (await lookup(h, { all: true, verbatim: true })).map((a) => a.address); }
  catch { if (deferUnresolved) return []; throw reject(`${label} „${host}“ konnte nicht aufgelöst werden.`); }
  if (!addrs.length) {
    if (deferUnresolved) return [];
    throw reject(`${label} „${host}“ konnte nicht aufgelöst werden.`);
  }
  for (const raw of addrs) {
    const a = unmap(raw), t = typeOf(a);
    if (!net.isIP(a)) throw reject(`${label}: Ungültige IP-Adresse.`);
    // Explizite, vom Betreiber konfigurierte Ausnahmen (auch für lokale Testserver).
    if (allowedNames.has(h) || ALLOWED.check(a, t)) continue;
    if (ALWAYS.check(a, t)) throw reject(`${label} „${host}“ zeigt auf eine gesperrte Adresse (${a}). Verbindungen zum Container selbst und zu Link-Local-Adressen sind nicht erlaubt.`);
    if (!allowPrivate && PRIVATE.check(a, t)) throw reject(`${label} „${host}“ liegt im internen Netz (${a}). Das dürfen nur Administratoren eintragen – oder der Admin gibt den Server in ALLOWED_INTERNAL_HOSTS frei.`);
  }
  return [...new Set(addrs.map(unmap))];
}

// Mailbibliotheken erhalten eine geprüfte IP statt eines erneut aufzulösenden Namens.
// Der ursprüngliche Name bleibt für TLS-SNI und Zertifikatsprüfung erhalten.
export function pinnedTarget(host, addresses) {
  const name = normalizeHost(host);
  const address = addresses.find((a) => net.isIPv4(a)) || addresses[0];
  if (!address) throw reject('Servername konnte nicht aufgelöst werden.');
  return { host: address, ...(!net.isIP(name) ? { servername: name } : {}) };
}

// HTTP behält Host-Header und TLS-Namen bei; der Dispatcher löst ausschließlich
// die zuvor geprüften Adressen auf. Er wird pro Anfrage erzeugt.
export function pinnedLookup(addresses) {
  return (_hostname, options, callback) => {
    const family = typeof options === 'number' ? options : options?.family;
    const matches = addresses.filter((a) => !family || net.isIP(a) === family);
    if (!matches.length) return callback(Object.assign(new Error('Keine geprüfte Adresse für diese Adressfamilie'), { code: 'ENOTFOUND' }));
    if (options?.all) return callback(null, matches.map((address) => ({ address, family: net.isIP(address) })));
    callback(null, matches[0], net.isIP(matches[0]));
  };
}

// Interne Netze sind für Administratoren erlaubt
export function allowPrivateFor(userId) {
  return !!db.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId)?.is_admin;
}
export const checkForUser = (host, userId, label, options = {}) => checkHost(host, { ...options, allowPrivate: allowPrivateFor(userId), label });
