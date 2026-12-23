// Verfassen im echten Browser gegen den Test-Mailserver (GreenMail, siehe mail.test.mjs):
// Entwürfe, Wechsel des „Von“-Postfachs, Weiterleiten und die Sperre externer Bilder
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { chromium } from 'playwright-core';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

const HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAPS = Number(process.env.GREENMAIL_IMAPS_PORT || 3993), SMTPS = Number(process.env.GREENMAIL_SMTPS_PORT || 3465);
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium'].find((p) => p && fs.existsSync(p));
const mailserver = await new Promise((resolve) => {
  const s = net.connect({ host: HOST, port: IMAPS, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});
const skip = !mailserver ? 'Test-Mailserver nicht erreichbar' : !CHROME ? 'Chrome/Chromium nicht gefunden (CHROME_PATH)' : false;
if (skip && process.env.REQUIRE_BROWSER_TESTS === '1') throw new Error(skip);

const run = Date.now().toString(36);
const hits = [], dialogs = [];
let srv, user, browser, page, tracker, T, A, B, C, drafts;

const ok = (r) => { assert.equal(r.status, 200, r.text); return r.json; };
async function addAccount(name) {
  const email = `${name}-${run}@test.local`;
  return ok(await user.post('/api/accounts', { name, email, sender_name: name, username: email, password: 'egal',
    imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true }));
}
function form(data, files = {}) {
  const fd = new FormData();
  fd.append('data', JSON.stringify(data));
  for (const [name, content] of Object.entries(files)) fd.append('files', new Blob([content], { type: 'application/x-test' }), name);
  return fd;
}
const send = async (a, data, files) => ok(await user.post(`/api/accounts/${a.id}/send`, form(data, files)));
const draft = async (a, data, files) => ok(await user.post(`/api/accounts/${a.id}/draft`, form(data, files)));
const list = async (a, folder) => {
  await user.get(`/api/accounts/${a.id}/folders`); // wie die Oberfläche: frischt den Stand der offenen IMAP-Verbindung auf
  return ok(await user.get(`/api/accounts/${a.id}/messages?folder=${encodeURIComponent(folder)}`)).messages;
};
const read = async (a, folder, uid) => ok(await user.get(`/api/accounts/${a.id}/message?folder=${encodeURIComponent(folder)}&uid=${uid}&peek=1&images=1`));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Zeitüberschreitung: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const find = (a, folder, subject) => until(async () => (await list(a, folder)).find((m) => m.subject === subject), `„${subject}“ in ${a.name}/${folder}`);

// Oberfläche neu laden und eine Nachricht so öffnen, wie es ein Benutzer tut
async function openMail(account, folder, subject) {
  await page.goto(srv.url);
  await page.locator(`.folder[title="${folder}"]`).nth([A, B, C].indexOf(account)).click();
  await page.locator('.msg').filter({ hasText: subject }).first().click();
  await page.locator('.reader h1').filter({ hasText: subject }).waitFor();
}
const ribbon = (name) => page.locator('.ribbon').getByRole('button', { name, exact: true }).click();
const compose = () => page.locator('.compose');
const saveDraft = async () => {
  const done = page.waitForResponse((r) => r.url().endsWith('/draft'));
  await compose().getByRole('button', { name: 'Entwurf', exact: true }).click();
  assert.equal((await done).status(), 200);
};

before(async () => {
  if (skip) return;
  tracker = http.createServer((req, res) => { hits.push(req.url); res.end(); }).listen(0, '127.0.0.1');
  await new Promise((r) => tracker.once('listening', r));
  T = `//127.0.0.1:${tracker.address().port}`;
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST });
  const { admin } = await setupAdmin(srv);
  user = await createUser(srv, admin);
  A = await addAccount('a'); B = await addAccount('b'); C = await addAccount('c');
  for (const a of [A, B, C]) drafts = (await draft(a, { to: [], subject: 'Platzhalter', html: '<p>-</p>' })).folder; // legt den Ordner an
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  const [name, value] = user.cookie.split('=');
  await ctx.addCookies([{ name, value, url: srv.url }]);
  page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('dialog', (d) => { dialogs.push(d.type()); d.accept().catch(() => {}); }); // Nachfrage beim Verlassen der Seite
});
after(async () => { await browser?.close(); await srv?.stop(); tracker?.close(); });

test('Geöffneter Entwurf behält Anhänge, Bcc und Optionen', { skip }, async () => {
  await draft(A, { to: [{ address: 'x@test.local' }], bcc: [{ address: 'geheim@test.local' }], subject: 'E1', html: '<p>Text</p>', priority: 'high', readReceipt: true },
    { 'Angebot ä.pdf': 'PDF-Inhalt', 'zweite.txt': 'Zwei' });
  await openMail(A, drafts, 'E1');
  await ribbon('Bearbeiten');
  await compose().locator('.compose-atts .fn').nth(1).waitFor();
  await saveDraft();
  await saveDraft(); // zweites Speichern bezieht sich schon auf den neuen Entwurf
  const all = (await list(A, drafts)).filter((m) => m.subject === 'E1');
  assert.equal(all.length, 1);
  const m = await read(A, drafts, all[0].uid);
  assert.deepEqual(m.attachments.map((a) => [a.filename, a.contentType]), [['Angebot ä.pdf', 'application/x-test'], ['zweite.txt', 'application/x-test']]);
  assert.deepEqual(m.bcc.map((b) => b.address), ['geheim@test.local']);
  assert.equal(m.priority, 'high');
  assert.equal(m.readReceipt, true);
  const content = await user.get(`/api/accounts/${A.id}/message/attachment?folder=${drafts}&uid=${m.uid}&index=0`);
  assert.equal(content.text, 'PDF-Inhalt');
});

test('Entwurf mit nicht ladbarem Anhang wird nicht geöffnet', { skip }, async () => {
  await openMail(A, drafts, 'E1');
  await page.route('**/message/attachment?**', (r) => r.fulfill({ status: 502, body: '{}' }));
  await ribbon('Bearbeiten');
  await page.getByText('konnte nicht geladen werden').waitFor();
  assert.equal(await compose().count(), 0);
  await page.unroute('**/message/attachment?**');
});

test('„Von“ wechseln verschiebt den Entwurf und löscht keinen fremden', { skip }, async () => {
  const { uid } = await find(A, drafts, 'E1');
  // In B so viele Entwürfe anlegen, dass es dort dieselbe UID gibt
  for (let i = 0; !(await list(B, drafts)).some((m) => m.uid === uid); i++) {
    assert.ok(i < 20);
    await draft(B, { to: [], subject: `B-Entwurf ${i}`, html: '<p>wichtig</p>' });
  }
  const before = (await list(B, drafts)).map((m) => m.uid);
  await openMail(A, drafts, 'E1');
  await ribbon('Bearbeiten');
  await compose().locator('select.plain').selectOption(String(B.id));
  await saveDraft();
  const after = await list(B, drafts);
  for (const u of before) assert.ok(after.some((m) => m.uid === u), `Entwurf ${u} in B fehlt`);
  assert.equal(after.length, before.length + 1);
  assert.ok(!(await list(A, drafts)).some((m) => m.subject === 'E1'), 'alter Entwurf in A ist entfernt');
  const moved = await read(B, drafts, after.find((m) => m.subject === 'E1').uid);
  assert.equal(moved.attachments.length, 2);

  // Zurück auf A wechseln und verwerfen: Der Entwurf liegt jetzt in B und muss dort gelöscht werden, sonst nichts
  const inA = (await list(A, drafts)).length;
  await compose().locator('select.plain').selectOption(String(A.id));
  await compose().getByTitle('Verwerfen').click();
  await page.locator('.overlay').getByRole('button', { name: 'Verwerfen' }).click();
  await until(async () => (await list(B, drafts)).length === before.length, 'Entwurf verworfen');
  assert.equal((await list(A, drafts)).length, inA);
});

test('Weiterleiten über ein anderes Postfach schickt den angezeigten Anhang', { skip }, async () => {
  await send(A, { to: [{ address: A.email }], subject: 'an A', html: 'a' }, { 'von-A.txt': 'A' });
  await send(B, { to: [{ address: B.email }], subject: 'an B', html: 'b' }, { 'PRIVAT-B.txt': 'B' });
  assert.equal((await find(A, 'INBOX', 'an A')).uid, (await find(B, 'INBOX', 'an B')).uid, 'Test braucht gleiche UIDs');
  await openMail(A, 'INBOX', 'an A');
  await ribbon('Weiterleiten');
  await compose().locator('select.plain').selectOption(String(B.id));
  await compose().locator('.rcpts input').first().fill(C.email);
  await compose().getByRole('button', { name: 'Senden', exact: true }).click();
  const got = await read(C, 'INBOX', (await find(C, 'INBOX', 'WG: an A')).uid);
  assert.deepEqual(got.attachments.map((a) => a.filename), ['von-A.txt']);
});

test('Antworten über ein anderes Postfach markiert die richtige Nachricht', { skip }, async () => {
  await openMail(A, 'INBOX', 'an A');
  await ribbon('Antworten');
  await compose().locator('select.plain').selectOption(String(B.id));
  await compose().getByRole('button', { name: 'Senden', exact: true }).click();
  await until(async () => (await find(A, 'INBOX', 'an A')).answered, 'als beantwortet markiert');
  assert.equal((await find(B, 'INBOX', 'an B')).answered, false);
});

test('Server weist Verweise auf Postfächer anderer Benutzer ab', { skip }, async () => {
  const r = await user.post(`/api/accounts/${A.id}/send`, form({ to: [{ address: C.email }], subject: 'x', html: 'x',
    forwardOf: { accountId: 99999, folder: 'INBOX', uid: 1 }, forwardAttachments: [0] }));
  assert.equal(r.status, 404);
});

test('Entwurf lässt sich beim Schließen nicht speichern: Fenster kommt mit dem Text zurück', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('.editor').fill('Wichtiger Text');
  await compose().locator('input[placeholder^="Betreff"]').fill('Rettung');
  await page.route('**/draft', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"weg"}' }));
  await compose().getByTitle('Schließen (als Entwurf sichern)').click();
  await page.getByText('konnte nicht gespeichert werden').waitFor();
  assert.equal(await page.getByText('Als Entwurf gespeichert').count(), 0);
  assert.equal(await compose().locator('.editor').innerText(), 'Wichtiger Text');
  await page.unroute('**/draft');
  await compose().getByTitle('Schließen (als Entwurf sichern)').click();
  await page.getByText('Als Entwurf gespeichert').waitFor();
  assert.equal(await compose().count(), 0);
  await find(A, drafts, 'Rettung');
});

test('Nur Empfänger eingetragen: Schließen sichert den Entwurf', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('.rcpts input').first().fill('nur@empfaenger.test'); // ohne Enter
  await compose().getByTitle('Schließen (als Entwurf sichern)').click();
  await page.getByText('Als Entwurf gespeichert').waitFor();
  const m = await until(async () => (await list(A, drafts)).find((x) => x.to[0]?.address === 'nur@empfaenger.test'), 'Entwurf');
  assert.ok(m);
});

test('Unverändertes leeres Fenster hinterlässt keinen Entwurf', { skip }, async () => {
  const before = (await list(A, drafts)).length;
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().getByTitle('Schließen (als Entwurf sichern)').click();
  await page.waitForTimeout(500);
  assert.equal((await list(A, drafts)).length, before);
});

test('Senden während der Entwurfs-Sicherung lässt keinen Entwurf zurück', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('.rcpts input').first().fill(C.email);
  await compose().locator('input[placeholder^="Betreff"]').fill('Wettlauf');
  await page.route('**/draft', async (r) => { await new Promise((x) => setTimeout(x, 700)); await r.continue(); });
  await compose().getByRole('button', { name: 'Entwurf', exact: true }).click();
  await compose().getByRole('button', { name: 'Senden', exact: true }).click();
  await find(C, 'INBOX', 'Wettlauf');
  await page.getByText('Nachricht gesendet').waitFor();
  await page.unroute('**/draft');
  assert.ok(!(await list(A, drafts)).some((m) => m.subject === 'Wettlauf'));
});

test('Externe Bilder: keine Schreibweise lädt ohne Freigabe – auch nicht beim Antworten', { skip }, async () => {
  const H = `http:${T}`;
  await send(B, { to: [{ address: A.email }], subject: 'Tracking', html: `<p>Hallo</p>
    <style>.z{background:url("${H}/style")} .y{background:\\75rl(${H}/style-escape)} @import "${H}/import.css";</style><p class="z">x</p><p class="y">y</p>
    <img src="${H}/img"><img src="${T}/img-relativ"><img src="\\\\127.0.0.1:${T.split(':')[1]}/img-backslash"><img data-src="${H}/data-src">
    <div style='background:url("${H}/css-quoted")'>q</div><div style="background:url(${H}/css)">p</div>
    <div style="background:\\75rl(${H}/css-escape)">e</div><div style="--a:url(${H}/css-var);background:var(--a)">v</div>
    <div style="background-image:image-set('${H}/imageset' 1x)">i</div>` });
  await find(A, 'INBOX', 'Tracking');
  hits.length = 0;
  await openMail(A, 'INBOX', 'Tracking');
  await page.getByText('Externe Inhalte wurden').waitFor();
  await page.waitForTimeout(700);
  assert.deepEqual(hits, [], 'beim Lesen');

  await ribbon('Antworten');
  await compose().getByText('Externe Bilder werden hier').waitFor();
  await page.waitForTimeout(700);
  await saveDraft();
  assert.deepEqual(hits, [], 'beim Antworten');
  // Entwurf erneut öffnen: weiterhin nichts laden, die Bilder aber nicht verlieren
  await compose().getByTitle('Schließen (als Entwurf sichern)').click();
  await openMail(A, drafts, 'AW: Tracking');
  await ribbon('Bearbeiten');
  await compose().getByText('Externe Bilder werden hier').waitFor();
  await compose().getByRole('button', { name: 'Senden', exact: true }).click();
  const reply = await read(B, 'INBOX', (await find(B, 'INBOX', 'AW: Tracking')).uid);
  assert.deepEqual(hits, [], 'beim erneuten Öffnen und Senden');
  assert.match(reply.html, /src="http:[^"]*\/img"/);
  assert.match(reply.html, /css-quoted/);
  assert.doesNotMatch(reply.html, /data-mbs/);

  await openMail(A, 'INBOX', 'Tracking');
  await page.getByRole('button', { name: 'Bilder anzeigen' }).click();
  await until(() => hits.includes('/img') && hits.includes('/css-quoted'), 'Bilder nach Freigabe');
});

test('Eingebettete Bilder werden trotz Sperre angezeigt', { skip }, async () => {
  const px = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await send(A, { to: [{ address: A.email }], subject: 'Eingebettet', html: `<img id="d" src="${px}"><img src="cid:logo">` });
  await find(A, 'INBOX', 'Eingebettet');
  await openMail(A, 'INBOX', 'Eingebettet');
  const frame = page.frameLocator('.paper iframe');
  await until(() => frame.locator('img').first().evaluate((i) => i.naturalWidth === 1), 'data:-Bild sichtbar');
  // eigene Anhänge (cid:) liegen auf derselben Adresse und müssen durch die CSP dürfen
  await frame.locator('img').nth(1).evaluate((i) => { i.src = '/favicon.svg'; });
  await until(() => frame.locator('img').nth(1).evaluate((i) => i.naturalWidth > 0), 'eigenes Bild sichtbar');
});

test('Suche und Filter heben die Auswahl auf – Löschen trifft nichts Unsichtbares', { skip }, async () => {
  for (const subject of ['Behalten 1', 'Behalten 2', 'Treffer']) await send(A, { to: [{ address: C.email }], subject, html: '<p>x</p>' });
  await find(C, 'INBOX', 'Treffer');
  const row = (s) => page.locator('.msg').filter({ hasText: s });
  const del = page.locator('.ribbon').getByRole('button', { name: 'Löschen', exact: true });
  const select = async () => { await row('Behalten 1').click(); await row('Behalten 2').click({ modifiers: ['Control'] }); assert.equal(await del.isEnabled(), true); };
  await openMail(C, 'INBOX', 'Behalten 1');
  await select();
  await page.locator('#globalSearch').fill('Treffer');
  await row('Behalten 1').waitFor({ state: 'detached' });
  await row('Treffer').waitFor();
  assert.equal(await del.isDisabled(), true);
  await page.locator('#globalSearch').fill('');
  await row('Behalten 1').waitFor();
  await select();
  await page.getByRole('button', { name: 'Gekennzeichnet', exact: true }).click();
  await row('Behalten 1').waitFor({ state: 'detached' });
  assert.equal(await del.isDisabled(), true);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  const left = (await list(C, 'INBOX')).map((m) => m.subject);
  assert.ok(left.includes('Behalten 1') && left.includes('Behalten 2'));
});

test('Antwort auf eine selbst gesendete Mail geht an deren Empfänger', { skip }, async () => {
  await send(A, { to: [{ address: 'kunde@extern.test' }], cc: [{ address: 'chef@extern.test' }], subject: 'Angebot raus', html: '<p>x</p>' });
  const sent = ok(await user.get(`/api/accounts/${A.id}/folders`)).find((f) => f.special === '\\Sent').path;
  await openMail(A, sent, 'Angebot raus');
  await page.getByTitle('Allen antworten (Strg+Umschalt+R)').click();
  await compose().locator('.pill').nth(1).waitFor();
  assert.deepEqual(await compose().locator('.pill').evaluateAll((p) => p.map((x) => x.title)), ['kunde@extern.test', 'chef@extern.test']);
  await openMail(A, sent, 'Angebot raus');
  await page.getByTitle('Antworten (Strg+R)').click();
  await compose().locator('.pill').first().waitFor();
  assert.deepEqual(await compose().locator('.pill').evaluateAll((p) => p.map((x) => x.title)), ['kunde@extern.test']);
});

test('Entwurf mit eingefügtem Bild übersteht Öffnen und erneutes Speichern', { skip }, async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await draft(A, { to: [], subject: 'Mit Bild', html: `<p>Bild: <img src="data:image/png;base64,${png}"></p>` });
  await openMail(A, drafts, 'Mit Bild');
  await ribbon('Bearbeiten');
  assert.equal(await compose().locator('.editor img').getAttribute('src'), `data:image/png;base64,${png}`);
  await saveDraft();
  const all = (await list(A, drafts)).filter((m) => m.subject === 'Mit Bild');
  assert.equal(all.length, 1);
  const m = await read(A, drafts, all[0].uid);
  assert.ok(m.html.includes(`<img src="data:image/png;base64,${png}"`));
  assert.equal(m.attachments.length, 0);
});

test('Tab verlassen mit ungesichertem Text fragt nach, ohne Änderungen nicht', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  dialogs.length = 0;
  await page.reload();
  assert.deepEqual(dialogs, []);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('.editor').click();
  await page.keyboard.type('Noch nicht gesichert');
  await page.reload();
  assert.deepEqual(dialogs, ['beforeunload']);
});

test('Abgelehnter Empfänger wird nach dem Senden angezeigt', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('.rcpts input').first().fill('falsch@test.local');
  await compose().locator('input[placeholder^="Betreff"]').fill('Teilweise');
  await page.route('**/send', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"rejected":["falsch@test.local"],"copyFailed":true}' }));
  await compose().getByRole('button', { name: 'Senden', exact: true }).click();
  await page.getByText('abgelehnt: falsch@test.local').waitFor();
  await page.getByText('konnte aber nicht in „Gesendet“ abgelegt werden').waitFor();
  await page.unroute('**/send');
});

test('Strg+Enter sendet nur das fokussierte von zwei Verfassen-Fenstern', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  const first = compose().first();
  await first.locator('.rcpts input').first().fill(C.email);
  await first.locator('input[placeholder^="Betreff"]').fill('Nicht senden');
  await first.getByTitle('In eigenem Fenster').click();
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  const active = page.locator('.compose:not(.popout)');
  await active.locator('.rcpts input').first().fill(C.email);
  const subject = active.locator('input[placeholder^="Betreff"]');
  await subject.fill('Nur dieses Fenster senden');
  const sent = [];
  await page.route('**/send', async (route) => {
    sent.push(route.request().postData());
    // Doppeltes Auslösen während der laufenden Anfrage ebenfalls prüfen.
    await new Promise((r) => setTimeout(r, 300));
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"rejected":[],"copyFailed":false}' });
  });
  const result = page.waitForResponse((r) => r.url().endsWith('/send'));
  await subject.press('Control+Enter');
  await subject.press('Control+Enter');
  assert.equal((await result).status(), 200);
  await active.waitFor({ state: 'detached' });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Nur dieses Fenster senden/);
  assert.doesNotMatch(sent[0], /Nicht senden/);
  assert.equal(await page.locator('.compose.popout').count(), 1);
  await page.unroute('**/send');
  // Das andere Fenster schließen, ohne einen zusätzlichen Versand auszulösen.
  await page.locator('.compose.popout').getByTitle('Verwerfen').click();
  await page.locator('.overlay').getByRole('button', { name: 'Verwerfen' }).click();
});

test('Abmelden sichert offene Texte vorher als Entwurf', { skip }, async () => {
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Neue E-Mail' }).click();
  await compose().locator('input[placeholder^="Betreff"]').fill('Vor dem Abmelden');
  const saved = page.waitForResponse((r) => r.url().endsWith('/draft'));
  await page.locator('.me-btn').click();
  await page.getByText('Abmelden', { exact: true }).click();
  assert.equal((await saved).status(), 200);
  await page.getByText('Melde dich an, um fortzufahren').waitFor();
});
