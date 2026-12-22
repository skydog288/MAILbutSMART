// Oberfläche im echten Browser: Kalender-Dialog, Nachladen der Mailliste, Links
// Der Browser läuft absichtlich in einer anderen Zeitzone als der Kalender (Europe/Berlin).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import nodemailer from 'nodemailer';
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
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST, TZ: 'Europe/Berlin' });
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
