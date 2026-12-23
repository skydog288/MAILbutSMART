// Suche über alle Ordner: Schnittstelle (GreenMail und ein kleiner nachgebauter IMAP-Server) und Oberfläche im Browser
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { ImapFlow } from 'imapflow';
import { chromium } from 'playwright-core';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

const HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAPS = Number(process.env.GREENMAIL_IMAPS_PORT || 3993), SMTPS = Number(process.env.GREENMAIL_SMTPS_PORT || 3465);
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium'].find((p) => p && fs.existsSync(p));
const mailserver = await new Promise((resolve) => {
  const s = net.connect({ host: HOST, port: IMAPS, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});
const skip = mailserver ? false : 'Test-Mailserver nicht erreichbar';
const skipUi = skip || (CHROME ? false : 'Chrome/Chromium nicht gefunden (CHROME_PATH)');
if (skip && process.env.REQUIRE_MAIL_TESTS === '1') throw new Error(skip);
if (skipUi && process.env.REQUIRE_BROWSER_TESTS === '1') throw new Error(skipUi);

let srv, user, browser, page;
const ok = (r) => { assert.equal(r.status, 200, r.text); return r.json; };
const until = async (fn, what) => { for (let i = 0; i < 50; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Zeitüberschreitung: ${what}`); };

before(async () => {
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: `${HOST},127.0.0.1`, ALLOW_INSECURE_TRANSPORT: '1' });
  const { admin } = await setupAdmin(srv);
  user = await createUser(srv, admin);
});
after(async () => { await browser?.close(); await srv?.stop(); });

// GreenMail liest die Stunde 12 eines Eingangsdatums als 0 – darum Zeiten am frühen Morgen, im Minutenabstand
const MIN = 60_000, T0 = new Date(Date.now() - 20 * 864e5).setUTCHours(1, 0, 0, 0);
// Postfach mit Ordnern anlegen: mails = [Ordner, Betreff, Minuten nach T0]
async function mailbox(name, folders, mails) {
  const email = `${name}-${Date.now().toString(36)}@test.local`;
  const a = ok(await user.post('/api/accounts', { name, email, username: email, password: 'x', imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true }));
  const c = new ImapFlow({ host: HOST, port: IMAPS, secure: true, auth: { user: email, pass: 'x' }, logger: false, tls: { rejectUnauthorized: false } });
  await c.connect();
  for (const f of folders) await c.mailboxCreate(f);
  for (const [folder, subject, h] of mails) {
    const date = new Date(T0 + h * MIN);
    await c.append(folder, `From: Absender <a@test.local>\r\nTo: ${email}\r\nSubject: ${subject}\r\nDate: ${date.toUTCString()}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nInhalt zu ${subject}\r\n`, [], date);
  }
  await c.logout();
  const url = (o) => `/api/accounts/${a.id}/messages?${new URLSearchParams(o)}`;
  return { id: a.id, list: async (o) => ok(await user.get(url(o))), raw: (o) => user.get(url(o)) };
}
const where = (r) => r.messages.map((m) => `${m.folder}:${m.subject}`);

test('Treffer aus allen Ordnern, neueste zuerst', { skip }, async () => {
  const a = await mailbox('alle', ['Projekte', 'Projekte.Alt', 'Trash'], [
    ['INBOX', 'Angebot 1', 1], ['Projekte', 'Angebot 2', 5], ['Projekte.Alt', 'Angebot 3', 3], ['Trash', 'Angebot 4', 2], ['Projekte', 'Rechnung', 9]]);
  const r = await a.list({ all: 1, search: 'Angebot' });
  assert.deepEqual(where(r), ['Projekte:Angebot 2', 'Projekte.Alt:Angebot 3', 'Trash:Angebot 4', 'INBOX:Angebot 1']);
  assert.deepEqual([r.total, r.failed], [4, []]);
  assert.match(r.messages[0].preview, /Inhalt zu Angebot 2/);
  assert.equal((await a.list({ all: 1, search: 'gibtsnicht' })).total, 0);
  // Filter gilt auch hier, und die Suche im einzelnen Ordner bleibt, wie sie war
  ok(await user.post(`/api/accounts/${a.id}/messages/flags`, { folder: 'Projekte.Alt', uids: [r.messages[1].uid], flagged: true }));
  assert.deepEqual(where(await a.list({ all: 1, search: 'Angebot', filter: 'flagged' })), ['Projekte.Alt:Angebot 3']);
  assert.deepEqual((await a.list({ folder: 'INBOX', search: 'Angebot' })).messages.map((m) => m.subject), ['Angebot 1']);
  assert.equal((await a.raw({ all: 1, search: ' ' })).status, 400);
});

test('Blättern über Ordnergrenzen: nichts doppelt, nichts fehlt – auch wenn zwischendurch gelöscht wird', { skip }, async () => {
  const mails = Array.from({ length: 120 }, (_, i) => [['INBOX', 'A', 'B'][i % 3], `Seite ${i}`, i]);
  const a = await mailbox('seiten', ['A', 'B'], mails);
  const o = { all: 1, search: 'Seite' };
  const pages = [await a.list({ ...o, page: 0 }), await a.list({ ...o, page: 1 }), await a.list({ ...o, page: 2 })];
  assert.deepEqual(pages.map((p) => p.messages.length), [50, 50, 20]);
  assert.deepEqual(pages.flatMap((p) => p.messages.map((m) => m.subject)), mails.map((m) => m[1]).reverse());
  // fünf Treffer der ersten Seite verschwinden: Beim Fortsetzen wird sie aufgefüllt und die Gesamtzahl stimmt
  const gone = pages[0].messages.filter((m) => m.folder === 'A').slice(0, 5);
  ok(await user.post(`/api/accounts/${a.id}/messages/delete`, { folder: 'A', uids: gone.map((m) => m.uid), permanent: true }));
  const next = await a.list({ ...o, page: 0, more: 1 });
  assert.deepEqual([next.messages.length, next.total], [50, 115]);
  assert.ok(!next.messages.some((m) => gone.some((g) => g.subject === m.subject)));
});

// Kleiner IMAP-Server für Fälle, die GreenMail nicht kennt: folders = { Name: { flags, ids: [Message-ID …], refuse } }
async function fakeImap(folders, { delay = 0 } = {}) {
  const searched = [];
  const srv = net.createServer((c) => {
    let sel, buf = '';
    const w = (s) => c.write(`${s}\r\n`);
    c.on('error', () => {});
    w('* OK [CAPABILITY IMAP4rev1] bereit');
    c.on('data', async (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const [, tag, cmd, rest = ''] = line.match(/^(\S+) (UID \S+|\S+) ?(.*)$/) || [];
        if (!cmd) continue;
        const C = cmd.toUpperCase();
        if (C === 'CAPABILITY') w('* CAPABILITY IMAP4rev1');
        else if (C === 'LIST') { if (/""\s*$/.test(rest) && !/\*/.test(rest)) w('* LIST (\\Noselect) "/" ""'); else for (const [n, f] of Object.entries(folders)) w(`* LIST (${f.flags || ''}) "/" "${n}"`); }
        else if (C === 'SELECT' || C === 'EXAMINE') { sel = rest.replace(/"/g, '').trim(); w(`* ${folders[sel].ids.length} EXISTS`); w('* OK [UIDVALIDITY 1] ok'); w('* FLAGS (\\Seen)'); }
        else if (C === 'UID SEARCH') {
          searched.push(sel);
          if (delay) await new Promise((r) => setTimeout(r, delay));
          if (folders[sel].refuse) { w(`${tag} NO geht nicht`); continue; }
          w(`* SEARCH ${folders[sel].ids.map((_, n) => n + 1).join(' ')}`);
        } else if (C === 'UID FETCH') {
          for (const n of rest.split(' ')[0].split(',').flatMap((x) => { const [a, b = a] = x.split(':').map(Number); return Array.from({ length: b - a + 1 }, (_, k) => a + k); })) {
            const id = folders[sel].ids[n - 1];
            w(`* ${n} FETCH (UID ${n} FLAGS () RFC822.SIZE 10 INTERNALDATE "01-Jan-2026 00:00:0${n} +0000" ENVELOPE (NIL "${id}" NIL NIL NIL NIL NIL NIL NIL "<${id}@x>") BODYSTRUCTURE ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 1))`);
          }
        } else if (C === 'LOGOUT') { w('* BYE'); w(`${tag} OK`); c.end(); return; }
        w(`${tag} OK fertig`);
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const a = ok(await user.post('/api/accounts', { name: 'fake', email: 'f@test.local', username: 'f', password: 'x', imap_host: '127.0.0.1', imap_port: srv.address().port, imap_secure: false, smtp_host: '127.0.0.1', smtp_port: 1, smtp_secure: true, skipTest: true }));
  return { searched, url: `/api/accounts/${a.id}/messages?all=1&search=x`, async close() { await user.del(`/api/accounts/${a.id}`); srv.close(); } };
}

test('Gmail: „Alle Nachrichten“ liefert nur, was sonst nirgends liegt; Ansichten und reine Oberordner bleiben außen vor', async () => {
  const f = await fakeImap({ INBOX: { ids: ['eins', 'zwei'] }, '[Gmail]': { flags: '\\Noselect', ids: [] }, '[Gmail]/Alle': { flags: '\\All', ids: ['eins', 'zwei', 'archiviert'] }, '[Gmail]/Markiert': { flags: '\\Flagged', ids: ['eins'] } });
  try {
    const r = ok(await user.get(f.url));
    assert.deepEqual(where(r).sort(), ['INBOX:eins', 'INBOX:zwei', '[Gmail]/Alle:archiviert']);
    assert.deepEqual(f.searched, ['INBOX', '[Gmail]/Alle']);
  } finally { await f.close(); }
});

test('Lehnt der Server die Suche in einem Ordner ab, kommen die übrigen Treffer mit Hinweis; lehnt er überall ab, ein Fehler', async () => {
  const f = await fakeImap({ INBOX: { ids: ['eins'] }, Kaputt: { ids: ['zwei'], refuse: true } });
  try {
    const r = ok(await user.get(f.url));
    assert.deepEqual([where(r), r.failed], [['INBOX:eins'], ['Kaputt']]);
  } finally { await f.close(); }
  const g = await fakeImap({ INBOX: { ids: ['eins'], refuse: true } });
  try { assert.equal((await user.get(g.url)).status, 502); } finally { await g.close(); }
});

test('Abgebrochene Suche durchsucht die restlichen Ordner nicht mehr', async () => {
  const f = await fakeImap(Object.fromEntries(['INBOX', ...Array.from({ length: 9 }, (_, i) => `O${i}`)].map((n) => [n, { ids: ['x'] }])), { delay: 200 });
  try {
    const ctl = new AbortController();
    const r = fetch(srv.url + f.url, { headers: { cookie: user.cookie }, signal: ctl.signal }).then((x) => x.status, () => 'abgebrochen');
    await until(() => f.searched.length >= 2, 'Suche läuft');
    ctl.abort();
    assert.equal(await r, 'abgebrochen');
    await new Promise((x) => setTimeout(x, 1200));
    assert.ok(f.searched.length <= 3, `durchsucht: ${f.searched}`);
  } finally { await f.close(); }
});

const rows = () => page.$$eval('.msg', (l) => l.map((x) => `${x.querySelector('.in')?.textContent ?? ''}:${x.querySelector('.subj').textContent}`));
const shows = (want) => until(async () => JSON.stringify(await rows()) === JSON.stringify(want), `Liste ${want}`).catch(async (e) => { throw new Error(`${e.message} – zu sehen: ${await rows()}`); });
const row = (s) => page.locator('.msg').filter({ hasText: s });
const scope = (l) => page.locator('.scope').getByRole('button', { name: l });

test('Oberfläche: Bereich umschalten, gleiche UIDs auseinanderhalten, über Ordner hinweg verschieben und löschen', { skip: skipUi }, async () => {
  for (const a of ok(await user.get('/api/accounts'))) ok(await user.del(`/api/accounts/${a.id}`));
  // Alle ersten Nachrichten tragen UID 1 – nur der Ordner unterscheidet sie
  const a = await mailbox('ui', ['Projekte', 'Ablage', 'Trash'], [['INBOX', 'Fund eins', 1], ['Projekte', 'Fund zwei', 2], ['Ablage', 'Fund drei', 3], ['Ablage', 'Anderes', 4], ['Trash', 'Fund alt', 0]]);
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  const [name, value] = user.cookie.split('=');
  await ctx.addCookies([{ name, value: value.split(';')[0], url: srv.url }]);
  page = await ctx.newPage(); page.setDefaultTimeout(8000);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.url);
  await row('Fund eins').waitFor();
  assert.equal(await page.locator('.scope').isVisible(), false, 'ohne Suche kein Suchbereich');

  await page.locator('#globalSearch').fill('Fund');
  await shows([':Fund eins']);
  await scope('Alle Ordner').click();
  const all = ['Ablage:Fund drei', 'Projekte:Fund zwei', 'Posteingang:Fund eins', 'Gelöschte Elemente:Fund alt'];
  await shows(all);

  // Öffnen zeigt die richtige Nachricht, ausgewählt ist nur sie, und „ungelesen“ sinkt beim richtigen Ordner
  await row('Fund zwei').click();
  await page.locator('.reader h1').filter({ hasText: 'Fund zwei' }).waitFor();
  assert.equal(await page.locator('.msg.selected').count(), 1);
  const unread = async (l) => page.locator('.folder').filter({ hasText: l }).locator('.count').count();
  assert.deepEqual([await unread('Projekte'), await unread('Ablage')], [0, 1]);
  await page.keyboard.press('ArrowDown');
  await page.locator('.reader h1').filter({ hasText: 'Fund eins' }).waitFor();

  // Zwei Nachrichten aus verschiedenen Ordnern verschieben; „Anderes“ (Ablage) bleibt unberührt
  await row('Fund zwei').click({ modifiers: ['Control'] });
  await page.locator('.ribbon').getByRole('button', { name: 'Verschieben' }).click();
  await page.locator('.menu').getByRole('button', { name: 'Ablage' }).click();
  await shows([all[0], all[3]]);
  const inFolder = async (folder) => (await a.list({ folder })).messages.map((m) => m.subject).sort();
  assert.deepEqual(await inFolder('Ablage'), ['Anderes', 'Fund drei', 'Fund eins', 'Fund zwei']);
  assert.deepEqual([await inFolder('INBOX'), await inFolder('Projekte')], [[], []]);

  // Löschen quer über Ablage und Papierkorb: Rückfrage nur für die, die endgültig verschwinden
  await row('Fund drei').click();
  await row('Fund alt').click({ modifiers: ['Control'] });
  await page.locator('.ribbon').getByRole('button', { name: 'Löschen' }).click();
  await page.getByText('1 von 2 Nachrichten liegen bereits').waitFor();
  await page.locator('.dialog').getByRole('button', { name: 'Endgültig löschen' }).click();
  await shows([]);
  assert.deepEqual([await inFolder('Trash'), await inFolder('Ablage')], [['Fund drei'], ['Anderes', 'Fund eins', 'Fund zwei']]);

  // Klick auf einen Ordner sucht dort weiter, die nächste neue Suche merkt sich „Alle Ordner“
  await page.locator('.folder').filter({ hasText: 'Ablage' }).click();
  await until(async () => (await rows()).sort().join() === ':Fund eins,:Fund zwei', 'Suche nur in der Ablage');
  await page.locator('#globalSearch').press('Escape');
  await until(async () => (await rows()).length === 3, 'ganzer Ordner');
  await page.locator('.folder').filter({ hasText: 'Projekte' }).click();
  await page.locator('#globalSearch').fill('Anderes');
  await shows(['Ablage:Anderes']);
  await scope('Dieser Ordner').click();
  await page.getByRole('button', { name: 'In allen Ordnern suchen' }).click();
  await shows(['Ablage:Anderes']);
  assert.deepEqual(errors, []);
});
