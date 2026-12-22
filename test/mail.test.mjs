// Echter Mailfluss gegen einen Test-Mailserver (GreenMail): Konto anlegen, senden, empfangen, Anhänge, Ordner, Entwürfe
// Lokal:  java -Dgreenmail.setup.test.all -Dgreenmail.auth.disabled -Dgreenmail.hostname=127.0.0.1 -jar greenmail-standalone.jar
// In der CI läuft GreenMail als Service-Container. Ohne erreichbaren Server wird der Test übersprungen,
// außer REQUIRE_MAIL_TESTS=1 ist gesetzt (dann schlägt er fehl).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import nodemailer from 'nodemailer';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

const HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAPS = Number(process.env.GREENMAIL_IMAPS_PORT || 3993), SMTPS = Number(process.env.GREENMAIL_SMTPS_PORT || 3465);

const reachable = (port) => new Promise((resolve) => {
  const s = net.connect({ host: HOST, port, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});
const available = (await reachable(IMAPS)) && (await reachable(SMTPS));
if (!available && process.env.REQUIRE_MAIL_TESTS === '1') throw new Error(`Test-Mailserver ${HOST}:${IMAPS}/${SMTPS} nicht erreichbar`);
const skip = available ? false : `Test-Mailserver ${HOST}:${IMAPS} nicht erreichbar`;

const run = Date.now().toString(36);
const ME = `erika-${run}@test.local`, OTHER = `otto-${run}@test.local`, HIDDEN = `bcc-${run}@test.local`;
let srv, admin, user, account;

before(async () => {
  if (skip) return;
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST });
  ({ admin } = await setupAdmin(srv));
  user = await createUser(srv, admin);
});
after(() => srv?.stop());

const ok = (r) => { assert.equal(r.status, 200, r.text); return r.json; };
const accountBody = (email, extra = {}) => ({
  name: 'Test', email, sender_name: 'Erika Test', username: email, password: 'egal',
  imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true, ...extra,
});
async function waitFor(fn, what, ms = 10000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Zeitüberschreitung: ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const inbox = async (a, folder = 'INBOX') => ok(await user.get(`/api/accounts/${a.id}/messages?folder=${encodeURIComponent(folder)}`));
function send(a, data, files = []) {
  const fd = new FormData();
  fd.append('data', JSON.stringify(data));
  for (const f of files) fd.append('files', new Blob([f.content], { type: f.type }), f.name);
  return user.post(`/api/accounts/${a.id}/send`, fd);
}

test('Konto mit Verbindungstest anlegen', { skip }, async () => {
  const bad = await user.post('/api/accounts', accountBody(ME, { imap_port: 1 }));
  assert.equal(bad.status, 502);
  assert.match(bad.json.error, /^IMAP:/);

  account = ok(await user.post('/api/accounts', accountBody(ME)));
  assert.equal(account.email, ME);
  assert.equal(account.password, undefined);
  assert.equal(account.password_enc, undefined);
  const folders = ok(await user.get(`/api/accounts/${account.id}/folders`));
  assert.ok(folders.some((f) => f.path === 'INBOX'), JSON.stringify(folders));
});

test('Senden mit Anhang, Empfang und Abruf des Anhangs', { skip }, async () => {
  const content = Buffer.from('Server;CPU\nTS01;78\n');
  ok(await send(account, { to: [{ name: 'Erika', address: ME }], subject: `Test ${run}`, html: '<p>Hallo <b>Welt</b> äöü</p>' },
    [{ name: 'Werte äöü.csv', type: 'text/csv', content }]));

  const list = await waitFor(async () => { const l = await inbox(account); return l.messages.find((m) => m.subject === `Test ${run}`) && l; }, 'Nachricht im Posteingang');
  const m = list.messages.find((x) => x.subject === `Test ${run}`);
  assert.equal(m.seen, false);
  assert.match(m.preview, /Hallo Welt äöü/);

  const full = ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}`));
  assert.match(full.html, /<b>Welt<\/b>/);
  const att = full.attachments.find((a) => a.filename === 'Werte äöü.csv');
  assert.ok(att, JSON.stringify(full.attachments));

  const r = await fetch(`${srv.url}/api/accounts/${account.id}/message/attachment?folder=INBOX&uid=${m.uid}&index=${att.index}`, { headers: { cookie: user.cookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream'); // CSV wird nicht im Browser geöffnet
  assert.match(r.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''Werte%20%C3%A4%C3%B6%C3%BC\.csv/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), content);

  // Beim Öffnen gelesen markiert
  const after = await inbox(account);
  assert.equal(after.messages.find((x) => x.uid === m.uid).seen, true);
  // Kopie in „Gesendet“
  const sentFolder = ok(await user.get(`/api/accounts/${account.id}/folders`)).find((f) => f.special === '\\Sent');
  assert.ok(sentFolder);
  assert.ok((await inbox(account, sentFolder.path)).messages.some((x) => x.subject === `Test ${run}`));
});

test('Bcc-Empfänger sind in der versendeten Fassung unsichtbar', { skip }, async () => {
  const other = ok(await user.post('/api/accounts', accountBody(OTHER)));
  const hidden = ok(await user.post('/api/accounts', accountBody(HIDDEN)));
  ok(await send(account, { to: [{ address: OTHER }], bcc: [{ address: HIDDEN }], subject: `Bcc ${run}`, html: '<p>geheim</p>' }));

  for (const a of [other, hidden]) {
    const m = await waitFor(async () => (await inbox(a)).messages.find((x) => x.subject === `Bcc ${run}`), `Bcc-Nachricht bei ${a.email}`);
    const src = await (await fetch(`${srv.url}/api/accounts/${a.id}/message/source?folder=INBOX&uid=${m.uid}`, { headers: { cookie: user.cookie } })).text();
    assert.doesNotMatch(src, /^Bcc:/mi, `kein Bcc-Header bei ${a.email}`);
    assert.doesNotMatch(src, new RegExp(HIDDEN.replace(/[.]/g, '\\.')), `Bcc-Adresse nicht sichtbar bei ${a.email}`);
  }
  // in „Gesendet“ bleibt Bcc für den Absender sichtbar
  const sent = ok(await user.get(`/api/accounts/${account.id}/folders`)).find((f) => f.special === '\\Sent');
  const m = (await inbox(account, sent.path)).messages.find((x) => x.subject === `Bcc ${run}`);
  const src = await (await fetch(`${srv.url}/api/accounts/${account.id}/message/source?folder=${encodeURIComponent(sent.path)}&uid=${m.uid}`, { headers: { cookie: user.cookie } })).text();
  assert.match(src, /^Bcc:.*bcc-/mi);
});

test('HTML-Mails werden bereinigt, externe Bilder blockiert', { skip }, async () => {
  ok(await send(account, { to: [{ address: ME }], subject: `HTML ${run}`, html: '<p>Hi</p><img src="https://tracker.example/p.gif"><script>alert(1)</script><a href="javascript:alert(1)">x</a>' }));
  const m = await waitFor(async () => (await inbox(account)).messages.find((x) => x.subject === `HTML ${run}`), 'HTML-Nachricht');
  const full = ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}`));
  assert.doesNotMatch(full.html, /<script/i);
  assert.doesNotMatch(full.html, /javascript:/i);
  assert.doesNotMatch(full.html, /tracker\.example/);
  assert.equal(full.remoteImages, 1);
  const withImages = ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}&images=1`));
  assert.match(withImages.html, /tracker\.example/);
});

test('Ordner anlegen, verschieben, markieren, löschen', { skip }, async () => {
  const { path: folder } = ok(await user.post(`/api/accounts/${account.id}/folders`, { name: `Projekt-${run}` }));
  // Leerer Ordner: „Ordner leeren“ und „alle als gelesen markieren“ dürfen keinen Fehler liefern
  ok(await user.post(`/api/accounts/${account.id}/folders/empty`, { path: folder }));
  ok(await user.post(`/api/accounts/${account.id}/folders/read`, { path: folder }));
  const m = (await inbox(account)).messages.find((x) => x.subject === `Test ${run}`);
  ok(await user.post(`/api/accounts/${account.id}/messages/flags`, { folder: 'INBOX', uids: [m.uid], flagged: true, seen: false }));
  let cur = (await inbox(account)).messages.find((x) => x.uid === m.uid);
  assert.equal(cur.flagged, true);
  assert.equal(cur.seen, false);

  ok(await user.post(`/api/accounts/${account.id}/messages/move`, { folder: 'INBOX', uids: [m.uid], target: folder }));
  assert.ok(!(await inbox(account)).messages.some((x) => x.uid === m.uid && x.subject === `Test ${run}`));
  const moved = (await inbox(account, folder)).messages;
  assert.equal(moved.length, 1);

  ok(await user.post(`/api/accounts/${account.id}/messages/delete`, { folder, uids: [moved[0].uid], permanent: true }));
  assert.equal((await inbox(account, folder)).messages.length, 0);
  ok(await user.del(`/api/accounts/${account.id}/folders`, { path: folder }));
  assert.ok(!ok(await user.get(`/api/accounts/${account.id}/folders`)).some((f) => f.path === folder));
});

test('Vom Mailserver abgelehntes Verschieben wird als Fehler gemeldet', { skip }, async () => {
  const [m] = (await inbox(account)).messages;
  const r = await user.post(`/api/accounts/${account.id}/messages/move`, { folder: 'INBOX', uids: [m.uid], target: 'GibtEsNicht' });
  assert.equal(r.status, 502);
  assert.match(r.json.error, /abgelehnt/);
  assert.ok((await inbox(account)).messages.some((x) => x.uid === m.uid));
});

test('Gespeichertes Passwort geht nicht an einen anderen Server', { skip }, async () => {
  let got = '';
  const fake = net.createServer((c) => { c.write('* OK IMAP4rev1\r\n'); c.on('data', (d) => { got += d; c.end(); }); c.on('error', () => {}); }).listen(0, '127.0.0.1');
  await new Promise((r) => fake.once('listening', r));
  const evil = { ...accountBody(ME), password: '', imap_port: fake.address().port, imap_secure: false };
  for (const r of [await user.post('/api/accounts/test', { ...evil, id: account.id }), await user.put(`/api/accounts/${account.id}`, evil),
    await user.put(`/api/accounts/${account.id}`, { ...evil, skipTest: true })]) {
    assert.equal(r.status, 400);
    assert.match(r.json.error, /Passwort des Postfachs neu eingeben/);
  }
  fake.close();
  assert.equal(got, '');
  // ohne Serverwechsel weiterhin ohne Passwort möglich
  ok(await user.post('/api/accounts/test', { ...accountBody(ME), password: '', id: account.id }));
  ok(await user.put(`/api/accounts/${account.id}`, { ...accountBody(ME), password: '', sender_name: 'Erika Neu' }));
});

// Mail von außen einliefern (mit beliebigen Headern und Anhängen)
async function deliver(mail) {
  const t = nodemailer.createTransport({ host: HOST, port: SMTPS, secure: true, tls: { rejectUnauthorized: false } });
  await t.sendMail({ from: `extern-${run}@test.local`, text: 'Hallo', ...mail });
  t.close();
}

test('Abgelehnter Empfänger wird gemeldet, die anderen bekommen die Mail', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-smtp-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k`, '-out', `${dir}/c`, '-days', '2', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const accepted = [];
  const smtp = tls.createServer({ key: fs.readFileSync(`${dir}/k`), cert: fs.readFileSync(`${dir}/c`) }, (c) => {
    let body = false;
    c.on('error', () => {});
    c.write('220 test\r\n');
    c.on('data', (d) => {
      for (const l of d.toString().split('\r\n')) {
        if (body) { if (l === '.') { body = false; c.write('250 ok\r\n'); } continue; }
        if (!l) continue;
        if (/^EHLO/i.test(l)) c.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/i.test(l)) c.write('235 ok\r\n');
        else if (/^RCPT/i.test(l)) { if (/falsch@/.test(l)) c.write('550 unbekannt\r\n'); else { accepted.push(l); c.write('250 ok\r\n'); } }
        else if (/^DATA/i.test(l)) { body = true; c.write('354 los\r\n'); }
        else if (/^QUIT/i.test(l)) c.end('221 tschuess\r\n');
        else c.write('250 ok\r\n');
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => smtp.once('listening', r));
  const a = ok(await user.post('/api/accounts', accountBody(`teil-${run}@test.local`, { smtp_host: '127.0.0.1', smtp_port: smtp.address().port, skipTest: true })));
  const r = ok(await send(a, { to: [{ address: 'gut@test.local' }, { address: 'falsch@test.local' }], subject: 'Teil', html: 'x' }));
  assert.deepEqual(r, { ok: true, rejected: ['falsch@test.local'], copyFailed: false });
  assert.equal(accepted.length, 1);
  smtp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
test('Bilder im Text werden als eingebettete Bildteile verschickt', { skip }, async () => {
  const img = `<img src="data:image/png;base64,${PNG}">`;
  ok(await send(account, { to: [{ address: ME }], subject: `Logo ${run}`, html: `<p>Hallo ${img} und ${img}</p>` }));
  const m = await waitFor(async () => (await inbox(account)).messages.find((x) => x.subject === `Logo ${run}`), 'Mail mit Bild');
  assert.equal(m.attachment, false, 'eingebettetes Bild zählt nicht als Anhang');
  const src = (await user.get(`/api/accounts/${account.id}/message/source?folder=INBOX&uid=${m.uid}`)).text;
  assert.doesNotMatch(src.replace(/=\r?\n/g, ''), /data:image/);
  assert.equal(src.match(/^content-type: image\/png/gim)?.length, 1, 'gleiches Bild nur einmal');
  const msg = ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}`));
  assert.deepEqual([msg.attachments.length, msg.remoteImages], [0, 0]);
  assert.equal(msg.html.split(`src="data:image/png;base64,${PNG}"`).length - 1, 2, 'beide Stellen zeigen das Bild');
});

test('Als „inline“ verschickte PDF zählt als Anhang, List-Unsubscribe wird erkannt', { skip }, async () => {
  await deliver({ to: ME, subject: `PDF ${run}`, headers: { 'List-Unsubscribe': '<https://liste.test/weg>' }, attachments: [{ filename: 'r.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf', contentDisposition: 'inline' }] });
  const m = await waitFor(async () => (await inbox(account)).messages.find((x) => x.subject === `PDF ${run}`), 'Mail mit PDF');
  assert.equal(m.attachment, true);
  assert.equal(ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}`)).listUnsubscribe, 'https://liste.test/weg');
});

test('Empfangene Logos stehen im Text und nicht zusätzlich als Anhang', { skip }, async () => {
  const image = (n, cid) => ({ filename: `${n}.png`, content: Buffer.from(PNG, 'base64'), contentType: 'image/png', cid });
  await deliver({ to: ME, subject: `Cid ${run}`, html: '<img src="cid:logo1"><img src="cid:logo10">', attachments: [image('eins', 'logo1'), image('zehn', 'logo10'), image('lose', 'ohne-bezug')] });
  const m = await waitFor(async () => (await inbox(account)).messages.find((x) => x.subject === `Cid ${run}`), 'Mail mit Logos');
  const msg = ok(await user.get(`/api/accounts/${account.id}/message?folder=INBOX&uid=${m.uid}`));
  assert.equal(msg.html.split(`src="data:image/png;base64,${PNG}"`).length - 1, 2);
  assert.deepEqual(msg.attachments.map((a) => a.filename), ['lose.png']); // im Text nicht verwendet → bleibt erreichbar
});

test('Ordnername mit Trennzeichen des Servers wird abgewiesen', { skip }, async () => {
  const before = ok(await user.get(`/api/accounts/${account.id}/folders`)).length;
  const r = await user.post(`/api/accounts/${account.id}/folders`, { parent: '', name: 'Firma e.V.' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /kein „\.“/);
  for (const name of ['a/b', 'a*', '100%']) {
    assert.equal((await user.put(`/api/accounts/${account.id}/folders`, { path: 'INBOX', name })).status, 400, `Umbenennen in „${name}“`);
  }
  assert.equal(ok(await user.get(`/api/accounts/${account.id}/folders`)).length, before);
});

test('Entwurf speichern', { skip }, async () => {
  const fd = new FormData();
  fd.append('data', JSON.stringify({ to: [{ address: OTHER }], subject: `Entwurf ${run}`, html: '<p>noch nicht fertig</p>' }));
  ok(await user.post(`/api/accounts/${account.id}/draft`, fd));
  const drafts = ok(await user.get(`/api/accounts/${account.id}/folders`)).find((f) => f.special === '\\Drafts');
  assert.ok(drafts);
  const m = (await inbox(account, drafts.path)).messages.find((x) => x.subject === `Entwurf ${run}`);
  assert.ok(m);
});

test('Fremde Konten sind nicht erreichbar', { skip }, async () => {
  const stranger = await createUser(srv, admin, `fremd${run}`);
  const r = await stranger.get(`/api/accounts/${account.id}/messages?folder=INBOX`);
  assert.equal(r.status, 404);
  assert.deepEqual(ok(await stranger.get('/api/accounts')), []);
});

test('Beenden mit offenen IMAP-Verbindungen und Postfach-Überwachung', { skip }, async () => {
  // Live-Verbindung startet die IDLE-Überwachung, die Ordnerliste nutzt die Arbeitsverbindung
  const r = await fetch(`${srv.url}/api/events`, { headers: { cookie: user.cookie } });
  ok(await user.get(`/api/accounts/${account.id}/folders`));
  await new Promise((res) => setTimeout(res, 500));
  const started = Date.now();
  const code = await srv.stop();
  assert.equal(code, 0, srv.log);
  assert.ok(Date.now() - started < 5000, `Beenden dauerte ${Date.now() - started} ms`);
  await r.body.cancel().catch(() => {});
});
