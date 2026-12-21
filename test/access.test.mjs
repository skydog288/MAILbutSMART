// Zugriffsmodus (ACCESS_MODE) und lokaler HTTPS-Port
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer, freePort } from './lib/harness.mjs';

// HTTPS-Abruf ohne Zertifikatsprüfung (selbst signiert), liefert auch das Zertifikat
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { rejectUnauthorized: false, agent: false }, (res) => {
      const cert = res.socket.getPeerX509Certificate();
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body, cert }));
    }).on('error', reject);
  });
}

test('open: jeder darf zugreifen', async () => {
  const srv = await startServer();
  try {
    assert.match(srv.log, /Zugriffsmodus: offen/);
    assert.equal((await fetch(srv.url + '/api/setup-status')).status, 200);
  } finally { await srv.stop(); }
});

test('proxy: direkter Zugriff wird abgewiesen, Health-Check bleibt erreichbar', async () => {
  const srv = await startServer({ ACCESS_MODE: 'proxy' });
  try {
    const r = await fetch(srv.url + '/api/setup-status');
    assert.equal(r.status, 403);
    assert.ok((await r.json()).error);
    const page = await fetch(srv.url + '/');
    assert.equal(page.status, 403);
    assert.match(page.headers.get('content-type'), /html/);
    assert.equal((await fetch(srv.url + '/api/health')).status, 200);
    assert.match(srv.log, /Direkter Zugriff von .* abgewiesen/);
  } finally { await srv.stop(); }
});

test('local: Zugriff nur aus LOCAL_NETWORKS', async () => {
  const inside = await startServer({ ACCESS_MODE: 'local', LOCAL_NETWORKS: '127.0.0.0/8' });
  try { assert.equal((await fetch(inside.url + '/api/setup-status')).status, 200); } finally { await inside.stop(); }

  const outside = await startServer({ ACCESS_MODE: 'local', LOCAL_NETWORKS: '192.168.111.0/24' });
  try { assert.equal((await fetch(outside.url + '/api/setup-status')).status, 403); } finally { await outside.stop(); }
});

test('Fehlkonfiguration verhindert den Start', async () => {
  const noProxy = await startServer({ ACCESS_MODE: 'local', TRUST_PROXY: undefined }, { expectExit: true });
  assert.equal(noProxy.code, 1);
  assert.match(noProxy.log, /braucht TRUST_PROXY/);

  const unknown = await startServer({ ACCESS_MODE: 'irgendwas' }, { expectExit: true });
  assert.equal(unknown.code, 1);
  assert.match(unknown.log, /ist unbekannt/);

  const badNet = await startServer({ ACCESS_MODE: 'local', LOCAL_NETWORKS: 'kein-netz' }, { expectExit: true });
  assert.equal(badNet.code, 1);
  assert.match(badNet.log, /ist kein Netz/);
});

test('HTTPS_PORT: HTTP leitet um, HTTPS liefert die Seite mit eigenem Zertifikat', async () => {
  const httpsPort = await freePort();
  const srv = await startServer({ ACCESS_MODE: 'local', LOCAL_NETWORKS: '127.0.0.0/8', HTTPS_PORT: String(httpsPort), LOCAL_HOSTNAMES: 'mail.lan' });
  try {
    const redirect = await fetch(srv.url + '/login?x=1', { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), `https://127.0.0.1:${httpsPort}/login?x=1`);

    const post = await fetch(srv.url + '/api/login', { method: 'POST', headers: { 'x-mbs': '1' }, redirect: 'manual' });
    assert.equal(post.status, 403); // Passwörter nicht per HTTP annehmen

    // Zertifikat ist beim Start schon erzeugt, der HTTPS-Port kann aber einen Moment brauchen
    let r;
    for (let i = 0; i < 50 && !r; i++) r = await httpsGet(`https://127.0.0.1:${httpsPort}/api/setup-status`).catch(() => new Promise((ok) => setTimeout(() => ok(undefined), 100)));
    assert.equal(r.status, 200);
    assert.equal(r.headers['strict-transport-security'], undefined); // kein HSTS bei selbst signiertem Zertifikat
    assert.match(r.cert.subjectAltName, /DNS:mail\.lan/);
    assert.match(r.cert.subjectAltName, /DNS:localhost/);
    assert.match(srv.log, /SHA-256/);

    // Schlüssel nur für den Container-Benutzer lesbar
    assert.equal(fs.statSync(path.join(srv.dataDir, 'tls/selfsigned-key.pem')).mode & 0o077, 0);
  } finally { await srv.stop({ keepData: true }); }

  // Beim nächsten Start wird dasselbe Zertifikat verwendet
  const before = fs.readFileSync(path.join(srv.dataDir, 'tls/selfsigned-cert.pem'), 'utf8');
  const again = await startServer({ DATA_DIR: srv.dataDir, ACCESS_MODE: 'local', LOCAL_NETWORKS: '127.0.0.0/8', HTTPS_PORT: String(httpsPort), LOCAL_HOSTNAMES: 'mail.lan' });
  try {
    assert.doesNotMatch(again.log, /Zertifikat erzeugt/);
    assert.equal(fs.readFileSync(path.join(srv.dataDir, 'tls/selfsigned-cert.pem'), 'utf8'), before);
    const fp = new crypto.X509Certificate(before).fingerprint256;
    for (let i = 0; i < 50 && !again.log.includes(fp); i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.ok(again.log.includes(fp), 'Fingerabdruck im Log');
  } finally { await again.stop(); }
});

test('Über den Reverse Proxy: HTTPS erkannt, HSTS und Secure-Cookie', async () => {
  // Loopback als Proxy vertrauen, damit X-Forwarded-Proto ausgewertet wird
  const srv = await startServer({ ACCESS_MODE: 'proxy', TRUST_PROXY: '127.0.0.1' });
  try {
    const r = await fetch(srv.url + '/api/setup-status', { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('strict-transport-security'), /max-age=/);
    const setup = await fetch(srv.url + '/api/setup', {
      method: 'POST', headers: { 'x-forwarded-proto': 'https', 'x-mbs': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: srv.setupToken(), username: 'admin', password: 'Test-Passwort-2026!' }),
    });
    assert.equal(setup.status, 200);
    assert.match(setup.headers.get('set-cookie'), /; Secure/);
  } finally { await srv.stop(); }
});
