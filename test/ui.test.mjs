// Oberfläche im echten Browser: Kalender-Dialog, Nachladen der Mailliste, Links
// Der Browser läuft absichtlich in einer anderen Zeitzone als der Kalender (Europe/Berlin).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import nodemailer from 'nodemailer';
import { chromium } from 'playwright-core';
import { startServer, setupAdmin, createUser, PASSWORD } from './lib/harness.mjs';

const HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAPS = Number(process.env.GREENMAIL_IMAPS_PORT || 3993), SMTPS = Number(process.env.GREENMAIL_SMTPS_PORT || 3465);
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium'].find((p) => p && fs.existsSync(p));
const mailserver = await new Promise((resolve) => {
  const s = net.connect({ host: HOST, port: IMAPS, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});
const skip = !mailserver ? 'Test-Mailserver nicht erreichbar' : !CHROME ? 'Chrome/Chromium nicht gefunden (CHROME_PATH)' : false;
if (skip && process.env.REQUIRE_BROWSER_TESTS === '1') throw new Error(skip);

let srv, user, browser, page, account, smtp;
const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const ok = (r) => { assert.equal(r.status, 200, r.text); return r.json; };
const events = async () => ok(await user.get(`/api/calendar/events?from=${new Date(Date.now() - 2 * 864e5).toISOString()}&to=${new Date(Date.now() + 2 * 864e5).toISOString()}`));
const add = async (e) => ok(await user.post('/api/calendar/events', { calendarId: 'local', start: `${day}T10:00`, end: `${day}T11:00`, ...e }));
const clear = async () => { for (const id of new Set((await events()).map((e) => e.id))) ok(await user.post('/api/calendar/events/delete', { id, scope: 'series' })); };
const dialog = () => page.locator('.dialog').last();
async function open(title) {
  await page.goto(`${srv.url}/kalender`);
  await page.locator('.ev, .ev-chip').filter({ hasText: title }).first().click();
  await dialog().getByPlaceholder('Titel hinzufügen').waitFor();
}
async function save(scope) {
  const done = page.waitForResponse((r) => /\/api\/calendar\/events(\/update)?$/.test(r.url()) && r.request().method() === 'POST');
  await dialog().getByRole('button', { name: 'Speichern' }).click();
  if (scope) await page.getByRole('button', { name: scope }).click();
  assert.equal((await done).status(), 200);
  await dialog().waitFor({ state: 'detached' });
}
const mail = (subject) => smtp.sendMail({ from: 'x@test.local', to: account.email, subject, text: subject });

before(async () => {
  if (skip) return;
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST, TZ: 'Europe/Berlin', CALDAV_TIMEOUT_MS: '1500', ALLOW_INSECURE_TRANSPORT: '1' });
  const { admin } = await setupAdmin(srv);
  user = await createUser(srv, admin);
  const email = `ui-${Date.now().toString(36)}@test.local`;
  account = ok(await user.post('/api/accounts', { name: 'ui', email, username: email, password: 'x', imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true }));
  account.email = email;
  smtp = nodemailer.createTransport({ host: HOST, port: SMTPS, secure: true, pool: true, maxConnections: 1, maxMessages: 1e4, tls: { rejectUnauthorized: false } });
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, timezoneId: 'Europe/London' });
  const [name, value] = user.cookie.split('=');
  await ctx.addCookies([{ name, value: value.split(';')[0], url: srv.url }]);
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
});
after(async () => { smtp?.close(); await browser?.close(); await srv?.stop(); });

test('Titel ändern lässt eigene Erinnerung und Uhrzeit unverändert – auch in einer anderen Zeitzone', { skip }, async () => {
  await add({ title: 'Zahnarzt', reminder: '10' });
  const [old] = await events();
  await open('Zahnarzt');
  assert.equal(await dialog().locator('select').last().locator('option:checked').textContent(), '10 Minuten vorher');
  await dialog().getByPlaceholder('Titel hinzufügen').fill('Zahnarzt neu');
  await save();
  const [now] = await events();
  assert.deepEqual([now.title, now.reminder, now.start], ['Zahnarzt neu', 10, old.start]);
  // Uhrzeit ändern: 12 Uhr in London ist 13 Uhr in Berlin
  await open('Zahnarzt neu');
  await dialog().locator('input[type=time]').first().fill('12:00');
  await dialog().locator('input[type=time]').first().dispatchEvent('change');
  await save();
  const berlin = (d) => new Date(d).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
  const [moved] = await events();
  assert.deepEqual([berlin(moved.start), berlin(moved.end)], ['13:00', '14:00']);
  await clear();
});

test('Text eines Einzeltermins bleibt bei ihm und überschreibt nicht die Serie', { skip }, async () => {
  await add({ title: 'Runde', description: 'Serientext', repeat: 'daily' });
  await open('Runde');
  const id = await dialog().locator('input[type=date]').first().inputValue();
  await dialog().locator('textarea').fill('Einwahl 4711');
  await save('Nur diesen Termin');
  const own = async () => (await events()).filter((e) => e.description === 'Einwahl 4711').map((e) => e.start.slice(0, 10));
  assert.deepEqual(await own(), [id]);
  await open('Runde');
  assert.equal(await dialog().locator('textarea').inputValue(), 'Einwahl 4711');
  await dialog().getByPlaceholder('Titel hinzufügen').fill('Runde neu');
  await save('Die ganze Serie');
  const list = await events();
  assert.deepEqual(await own(), [id]);
  assert.ok(list.some((e) => e.title === 'Runde neu' && e.description === 'Serientext'));
  await clear();
});

test('Doppelklick auf „Speichern“ legt nur einen Termin an, „Ganztägig“ abwählen ergibt gültige Zeiten', { skip }, async () => {
  await page.goto(`${srv.url}/kalender`);
  await page.getByRole('button', { name: 'Neuer Termin' }).click();
  await dialog().getByPlaceholder('Titel hinzufügen').fill('Einmal');
  await dialog().getByRole('button', { name: 'Speichern' }).dblclick();
  await dialog().waitFor({ state: 'detached' });
  await page.waitForTimeout(400);
  assert.equal((await events()).filter((e) => e.title === 'Einmal').length, 1);
  await clear();
  await add({ title: 'Urlaub', allDay: true, start: day, end: day });
  await open('Urlaub');
  await dialog().getByLabel('Ganztägig').uncheck();
  await save();
  const [e] = await events();
  assert.deepEqual([e.allDay, new Date(e.end) - new Date(e.start)], [false, 3600_000]);
  await clear();
});

test('Nachladen: keine doppelten Mails, nach einem Fehler keine Lücke', { skip }, async () => {
  for (let i = 0; i < 120; i++) await mail(`Mail ${i}`);
  await user.get(`/api/accounts/${account.id}/folders`);
  const rows = () => page.$$eval('.msg .subj', (l) => l.map((x) => x.textContent));
  const until = async (n) => { for (let i = 0; i < 40 && (await rows()).length < n; i++) { await page.evaluate(() => { const e = document.querySelector('.msg').parentElement; e.scrollTop = 0; e.scrollTop = e.scrollHeight; }); await page.waitForTimeout(150); } return rows(); };
  await page.goto(srv.url);
  await page.locator('.msg').first().waitFor();
  await page.route(/\/messages\?.*page=1/, (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"kurz weg"}' }));
  await until(51);
  assert.equal((await rows()).length, 50, 'die Liste bleibt stehen');
  await page.unroute(/\/messages\?.*page=1/);
  // Drei neue Mails verschieben die Seiten auf dem Server (die Live-Aktualisierung kommt erst später)
  for (let i = 0; i < 3; i++) await mail(`Neu ${i}`);
  await user.get(`/api/accounts/${account.id}/folders`);
  await page.getByRole('button', { name: 'Weitere laden' }).click();
  const old = (await until(120)).filter((s) => s.startsWith('Mail'));
  assert.equal(new Set(old).size, 120, 'nichts fehlt');
  assert.equal(old.length, 120, 'nichts doppelt');
});

test('Link ohne https:// wird vervollständigt', { skip }, async () => {
  await page.goto(srv.url);
  await page.locator('.msg').first().waitFor();
  const url = (s) => page.evaluate(async (x) => (await import('/js/util.js')).linkUrl(x), s);
  assert.deepEqual(await Promise.all(['www.example.de', 'https://', 'https://example.de', 'a@example.de', 'mailto:a@example.de', 'example.de:8443/x', ''].map(url)),
    ['https://www.example.de', '', 'https://example.de', 'mailto:a@example.de', 'mailto:a@example.de', 'https://example.de:8443/x', '']);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'signatures' })));
  await page.getByRole('button', { name: 'Neue Signatur' }).click();
  await page.locator('.dialog .editor').click();
  await page.getByTitle('Link einfügen (Strg+K)').click();
  await dialog().locator('input').fill('www.example.de');
  await dialog().getByRole('button', { name: 'OK' }).click();
  await page.locator('.dialog .editor a[href="https://www.example.de"]').waitFor();
});

const at = (ms) => new Date(Date.now() + ms).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).slice(0, 16).replace(' ', 'T');
const card = (title, p = page) => p.locator('.reminder').filter({ hasText: title });

test('Termin-Erinnerung erscheint, lässt sich schließen und kommt nach dem Neuladen nicht wieder', { skip }, async () => {
  await clear();
  await add({ title: 'Bald', start: at(10 * 60_000), end: at(40 * 60_000), reminder: '15', location: 'Raum 1' });
  await add({ title: 'Später', start: at(60 * 60_000), end: at(90 * 60_000), reminder: '15' });
  await add({ title: 'Vorbei', start: at(-60 * 60_000), end: at(-30 * 60_000), reminder: '15' });
  await add({ title: 'Ohne', start: at(5 * 60_000), end: at(30 * 60_000), reminder: '' });
  await page.goto(srv.url);
  await card('Bald').waitFor();
  assert.match(await card('Bald').textContent(), /in (9|10) Minuten.*Raum 1/);
  assert.equal(await page.locator('.reminder').count(), 1);
  // zweiter Tab: Schließen hier schließt auch dort
  const other = await page.context().newPage();
  await other.goto(srv.url);
  await card('Bald', other).waitFor();
  await card('Bald').getByRole('button', { name: 'Schließen' }).click();
  await card('Bald').waitFor({ state: 'detached' });
  await card('Bald', other).waitFor({ state: 'detached' });
  await other.close();
  const loaded = page.waitForResponse((r) => r.url().includes('/calendar/events'));
  await page.reload(); await loaded; await page.waitForTimeout(400);
  assert.equal(await page.locator('.reminder').count(), 0);
});

test('Neu angelegter Termin erinnert sofort, „In 5 Minuten“ verschiebt, Löschen entfernt den Hinweis', { skip }, async () => {
  await clear();
  await page.clock.install();
  await page.goto(`${srv.url}/kalender`);
  await page.getByRole('button', { name: 'Neuer Termin' }).click();
  await dialog().getByPlaceholder('Titel hinzufügen').fill('Gleich');
  const local = (ms) => page.evaluate((x) => new Date(Date.now() + x).toLocaleString('sv-SE').slice(0, 16).split(' '), ms);
  const [d1, t1] = await local(5 * 60_000), [d2, t2] = await local(65 * 60_000);
  for (const [sel, n, v] of [['date', 0, d1], ['time', 0, t1], ['date', 1, d2], ['time', 1, t2]]) await dialog().locator(`input[type=${sel}]`).nth(n).fill(v);
  await save();
  await card('Gleich').waitFor();
  await card('Gleich').getByRole('button', { name: 'In 5 Minuten' }).click();
  await card('Gleich').waitFor({ state: 'detached' });
  await page.clock.runFor(4 * 60_000);
  assert.equal(await card('Gleich').count(), 0);
  await page.clock.runFor(2 * 60_000);
  await card('Gleich').waitFor();
  await page.locator('.ev').filter({ hasText: 'Gleich' }).first().click();
  await dialog().getByRole('button', { name: 'Löschen' }).click();
  await dialog().getByRole('button', { name: 'Löschen' }).click();
  await card('Gleich').waitFor({ state: 'detached' });
  await page.clock.resume();
});

test('Geänderter Termin wird nicht ohne Nachfrage verworfen, ganztägig ohne Erinnerung', { skip }, async () => {
  await page.goto(`${srv.url}/kalender`);
  await page.getByRole('button', { name: 'Neuer Termin' }).click();
  await page.waitForTimeout(100);
  await page.keyboard.press('Escape'); // nichts geändert: schließt sofort
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Neuer Termin' }).click();
  await dialog().getByLabel('Ganztägig').check();
  assert.equal(await dialog().locator('select').last().inputValue(), '');
  await dialog().getByPlaceholder('Titel hinzufügen').fill('Wichtig');
  await page.keyboard.press('Escape');
  await page.getByText('noch nicht gespeichert').waitFor();
  await dialog().getByRole('button', { name: 'Abbrechen' }).click();
  assert.equal(await dialog().getByPlaceholder('Titel hinzufügen').inputValue(), 'Wichtig');
  await dialog().getByRole('button', { name: 'Abbrechen' }).click();
  await dialog().getByRole('button', { name: 'Verwerfen' }).click();
  await page.locator('.dialog').waitFor({ state: 'detached' });
});

test('Ungespeicherte Signatur: Wechsel der Seite fragt nach', { skip }, async () => {
  await page.goto(srv.url);
  await page.locator('.nav-top button').waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'signatures' })));
  await page.locator('.dialog .editor').click();
  await page.keyboard.type('Mein Text');
  await page.locator('.settings nav').getByRole('button', { name: 'Allgemein' }).click();
  await dialog().getByRole('button', { name: 'Abbrechen' }).click();
  assert.match(await page.locator('.dialog .editor').textContent(), /Mein Text/);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByText('Signatur gespeichert').waitFor();
  await page.locator('.settings nav').getByRole('button', { name: 'Allgemein' }).click();
  await page.getByText('Anzeigename').waitFor();
});

test('Sitzung läuft beim Schreiben ab: neu anmelden, der Text bleibt', { skip }, async () => {
  await page.goto(srv.url);
  await page.locator('.nav-top button').waitFor();
  await page.locator('.nav-top button').click();
  const editor = page.locator('.compose .editor, .compose [contenteditable=true]').last();
  await editor.click();
  await page.keyboard.type('Langer Text');
  ok(await user.post('/api/me/sessions/logout-others')); // user und Browser teilen sich die Sitzung
  ok(await user.post('/api/logout'));
  const form = page.locator('.relogin');
  await form.waitFor({ timeout: 15000 });
  await form.locator('input[type=password]').fill('falsch');
  await form.getByRole('button', { name: 'Anmelden' }).click();
  await form.getByText('falsch.').waitFor();
  await form.locator('input[type=password]').fill(PASSWORD);
  await form.getByRole('button', { name: 'Anmelden' }).click();
  await form.waitFor({ state: 'detached' });
  assert.match(await editor.textContent(), /Langer Text/);
  const done = page.waitForResponse((r) => r.url().endsWith('/draft'));
  await page.locator('.compose').getByRole('button', { name: 'Entwurf', exact: true }).click();
  assert.equal((await done).status(), 200);
  // ohne offenen Text führt der Ablauf wie bisher zur Anmeldeseite
  ok(await user.post('/api/login', { username: 'erika', password: PASSWORD }));
});

test('CalDAV-Server lehnt ab oder antwortet nicht: Der Kalender sagt, was fehlt', { skip }, async () => {
  let mode = 'ok';
  const dav = http.createServer((req, res) => {
    if (mode === 'hang') return;
    if (req.method === 'REPORT') { res.writeHead(mode === 'ok' ? 207 : 401, { 'content-type': 'application/xml' }); return res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); }
    const r = (href, prop) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    res.writeHead(207, { 'content-type': 'application/xml' });
    res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${req.url === '/home/'
      ? r('/home/cal/', '<d:displayname>Firma</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>')
      : r('/p/', '<d:current-user-principal><d:href>/p/</d:href></d:current-user-principal><c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>')}</d:multistatus>`);
  });
  await new Promise((r) => dav.listen(0, '127.0.0.1', r));
  try {
    ok(await user.post('/api/caldav', { name: 'Firma', url: `http://127.0.0.1:${dav.address().port}/`, username: 'u', password: 'p' }));
    await add({ title: 'Lokal' });
    const detail = async () => ok(await user.get(`/api/calendar/events?from=${new Date(Date.now() - 864e5).toISOString()}&to=${new Date(Date.now() + 864e5).toISOString()}&detail=1`));
    assert.deepEqual((await detail()).errors, []);
    mode = 'reject';
    const r = await detail();
    assert.match(r.errors[0].error, /lehnt die Anmeldung ab/);
    assert.ok(r.events.some((e) => e.title === 'Lokal'), 'andere Kalender bleiben sichtbar');
    mode = 'hang';
    assert.match((await detail()).errors[0].error, /antwortet nicht/);
  } finally { dav.closeAllConnections(); dav.close(); }
});
