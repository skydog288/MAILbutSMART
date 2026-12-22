// Live-Aktualisierung bei mehreren offenen Tabs (dauert, weil IMAP IDLE erst nach rund 15 Sekunden Ruhe beginnt)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

const HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAPS = Number(process.env.GREENMAIL_IMAPS_PORT || 3993), SMTPS = Number(process.env.GREENMAIL_SMTPS_PORT || 3465);
const available = await new Promise((resolve) => {
  const s = net.connect({ host: HOST, port: IMAPS, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});
if (!available && process.env.REQUIRE_MAIL_TESTS === '1') throw new Error('Test-Mailserver nicht erreichbar');
let srv;
after(() => srv?.stop());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Passwort ändern und alten Tab schließen: der andere Tab bekommt weiter neue Mails', { skip: available ? false : 'Test-Mailserver nicht erreichbar' }, async () => {
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST });
  const { admin } = await setupAdmin(srv);
  const user = await createUser(srv, admin);
  const email = `live-${Date.now().toString(36)}@test.local`;
  const a = (await user.post('/api/accounts', { name: 'l', email, username: email, password: 'alt', imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true })).json;
  const tab = async () => {
    const ac = new AbortController(), t = { data: '', close: () => ac.abort() };
    const r = await fetch(`${srv.url}/api/events`, { headers: { cookie: user.cookie }, signal: ac.signal });
    (async () => { try { for await (const c of r.body) t.data += Buffer.from(c); } catch { /* geschlossen */ } })();
    return t;
  };
  const first = await tab(), second = await tab();
  await wait(500);
  assert.equal((await user.put(`/api/accounts/${a.id}`, { password: 'neu' })).status, 200);
  first.close(); await wait(200);
  const again = await tab(); // der ändernde Tab verbindet sich neu
  await wait(200);
  second.close();
  await wait(17000);
  const fd = new FormData();
  fd.append('data', JSON.stringify({ to: [{ address: email }], subject: 'live', html: 'x' }));
  assert.equal((await user.post(`/api/accounts/${a.id}/send`, fd)).status, 200);
  for (let i = 0; i < 40 && !/event: mail/.test(again.data); i++) await wait(200);
  assert.match(again.data, /event: mail/);
  again.close();
});
