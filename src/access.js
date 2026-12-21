// MAILbutSMART – Zugriffsmodus und lokales HTTPS
//   ACCESS_MODE=open   jeder darf zugreifen (Standard, Verhalten wie früher)
//   ACCESS_MODE=local  Reverse Proxy (TRUST_PROXY) und direkter Zugriff aus dem lokalen Netz (LOCAL_NETWORKS)
//   ACCESS_MODE=proxy  nur über den Reverse Proxy
// HTTPS_PORT (z. B. 8443) startet zusätzlich einen HTTPS-Port mit eigenem Zertifikat. Direkte Aufrufe per HTTP
// werden dann dorthin umgeleitet, damit Passwörter auch im LAN nicht unverschlüsselt übertragen werden.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { DATA_DIR } from './db.js';

export const MODE = (process.env.ACCESS_MODE || 'open').trim().toLowerCase();
export const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 0;
const MODES = ['open', 'local', 'proxy'];

const DEFAULT_LOCAL = '10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7, fe80::/10';
const LOCAL_SRC = process.env.LOCAL_NETWORKS || DEFAULT_LOCAL;
const LOCAL = new net.BlockList();
for (const entry of LOCAL_SRC.split(',').map((x) => x.trim()).filter(Boolean)) {
  const [addr, bits] = entry.split('/');
  const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
  if (!net.isIP(addr)) { console.error(`[zugriff] LOCAL_NETWORKS: „${entry}“ ist kein Netz (Beispiel: 192.168.111.0/24).`); process.exit(1); }
  if (bits) LOCAL.addSubnet(addr, Number(bits), type); else LOCAL.addAddress(addr, type);
}
const unmap = (a) => String(a || '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');
const isLocal = (a) => { const x = unmap(a); return net.isIP(x) ? LOCAL.check(x, net.isIPv6(x) ? 'ipv6' : 'ipv4') : false; };

export function checkConfig() {
  if (!MODES.includes(MODE)) { console.error(`[zugriff] ACCESS_MODE „${MODE}“ ist unbekannt – erlaubt: ${MODES.join(', ')}.`); process.exit(1); }
  if (MODE !== 'open' && !process.env.TRUST_PROXY) {
    console.error(`[zugriff] ACCESS_MODE=${MODE} braucht TRUST_PROXY mit der IP des Reverse Proxys (Node64).`);
    process.exit(1);
  }
  const what = { open: 'offen (jeder darf zugreifen)', local: `lokal (Reverse Proxy und direkt aus ${LOCAL_SRC === DEFAULT_LOCAL ? 'privaten Netzen' : LOCAL_SRC})`, proxy: 'nur über den Reverse Proxy' }[MODE];
  console.log(`[zugriff] Zugriffsmodus: ${what}${HTTPS_PORT ? ` · HTTPS direkt auf Port ${HTTPS_PORT}` : ''}`);
}

const page = (title, text) => '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MAILbutSMART</title>'
  + `<body style="font-family:system-ui,sans-serif;padding:40px;max-width:640px"><h2>${title}</h2><p>${text}</p></body>`;

export function middleware(app) {
  const fromProxy = app.get('trust proxy fn');
  const logged = new Map(); // je Adresse höchstens eine Log-Zeile pro Stunde
  const deny = (req, res, title, text) => {
    const addr = req.socket.remoteAddress;
    if (!(Date.now() - (logged.get(addr) || 0) < 3600_000)) {
      if (logged.size > 1000) logged.clear();
      logged.set(addr, Date.now());
      console.warn(`[zugriff] Direkter Zugriff von ${addr} abgewiesen (ACCESS_MODE=${MODE}).`);
    }
    res.status(403);
    if (req.path.startsWith('/api/')) return res.json({ error: text });
    res.type('html').send(page(title, text));
  };
  return (req, res, next) => {
    const addr = req.socket.remoteAddress;
    if (req.path === '/api/health' || fromProxy(addr, 0)) return next(); // Health-Check & Reverse Proxy
    if (MODE === 'proxy') return deny(req, res, 'Direkter Zugriff gesperrt', 'Bitte MAILbutSMART über die HTTPS-Adresse des Reverse Proxys aufrufen.');
    if (MODE === 'local' && !isLocal(addr)) return deny(req, res, 'Zugriff nur aus dem lokalen Netz', 'Von außerhalb bitte die HTTPS-Adresse des Reverse Proxys verwenden.');
    // Direkter Zugriff per HTTP → auf den HTTPS-Port umleiten
    if (HTTPS_PORT && !req.socket.encrypted) {
      const host = net.isIPv6(req.hostname) ? `[${req.hostname}]` : req.hostname;
      if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(308, `https://${host}:${HTTPS_PORT}${req.originalUrl}`);
      return res.status(403).json({ error: `Bitte über https://${host}:${HTTPS_PORT} aufrufen.` });
    }
    next();
  };
}

// ---------- Zertifikat für den lokalen HTTPS-Port ----------
// Eigenes Zertifikat: TLS_CERT_FILE + TLS_KEY_FILE (PEM). Sonst wird ein selbst signiertes unter /data/tls erzeugt –
// für den Rechnernamen, die IPs des Containers und LOCAL_HOSTNAMES (z. B. mail.lan). Der Browser warnt beim ersten Aufruf;
// der Fingerabdruck im Log zeigt, ob es das richtige Zertifikat ist.
function wantedNames() {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal).map((i) => i.address.replace(/%.*$/, ''));
  const names = [os.hostname(), 'localhost', ...(process.env.LOCAL_HOSTNAMES || '').split(',').map((x) => x.trim()).filter(Boolean)];
  return { ips: [...new Set(['127.0.0.1', ...ips])].sort(), names: [...new Set(names)].sort() };
}
async function selfSigned() {
  const dir = path.join(DATA_DIR, 'tls');
  const certFile = path.join(dir, 'selfsigned-cert.pem'), keyFile = path.join(dir, 'selfsigned-key.pem'), metaFile = path.join(dir, 'selfsigned.json');
  const want = wantedNames();
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const cert = fs.readFileSync(certFile, 'utf8'), key = fs.readFileSync(keyFile, 'utf8');
    const left = new Date(new crypto.X509Certificate(cert).validTo) - Date.now();
    if (JSON.stringify(meta.want) === JSON.stringify(want) && left > 30 * 86400_000) return { cert, key };
  } catch { /* neu erzeugen */ }
  const { generate } = await import('selfsigned');
  const notAfter = new Date(); notAfter.setFullYear(notAfter.getFullYear() + 2);
  const pems = await generate([{ name: 'commonName', value: want.names.find((n) => n !== 'localhost') || 'mailbutsmart' }, { name: 'organizationName', value: 'MAILbutSMART (selbst signiert)' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [...want.names.map((value) => ({ type: 2, value })), ...want.ips.map((ip) => ({ type: 7, ip }))] },
    ],
  });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(metaFile, JSON.stringify({ want }));
  console.log(`[zugriff] Selbst signiertes Zertifikat erzeugt für ${[...want.names, ...want.ips].join(', ')}`);
  return { cert: pems.cert, key: pems.private };
}

export async function startHttps(app) {
  if (!HTTPS_PORT) return;
  let tls;
  try {
    if (process.env.TLS_CERT_FILE || process.env.TLS_KEY_FILE) {
      tls = { cert: fs.readFileSync(process.env.TLS_CERT_FILE, 'utf8'), key: fs.readFileSync(process.env.TLS_KEY_FILE, 'utf8') };
    } else tls = await selfSigned();
  } catch (e) {
    console.error(`[zugriff] HTTPS-Port ${HTTPS_PORT} nicht gestartet – Zertifikat nicht lesbar: ${e.message}`);
    return;
  }
  const fp = new crypto.X509Certificate(tls.cert).fingerprint256;
  return https.createServer({ ...tls, minVersion: 'TLSv1.2' }, app).listen(HTTPS_PORT, () => {
    console.log(`[zugriff] HTTPS auf Port ${HTTPS_PORT} · Fingerabdruck (SHA-256): ${fp}`);
  });
}
