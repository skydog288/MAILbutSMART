// Abwesenheitsnotiz gegen den Test-Mailserver (GreenMail, siehe mail.test.mjs)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import Database from 'better-sqlite3';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';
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

const skip = available ? false : 'Test-Mailserver nicht erreichbar';
const run = Date.now().toString(36);
let user, me, person, second, list;
const add = async (name) => {
  const email = `${name}-${run}@test.local`;
  const r = await user.post('/api/accounts', { name, email, username: email, password: 'x', imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: HOST, smtp_port: SMTPS, smtp_secure: true });
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const subjects = async (a) => { await user.get(`/api/accounts/${a.id}/folders`); return (await user.get(`/api/accounts/${a.id}/messages?folder=INBOX`)).json.messages.map((m) => m.subject); };
const until = async (fn, what) => { for (let i = 0; i < 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`Zeitüberschreitung: ${what}\n${srv.log}`); };
async function deliver(from, subject, headers, to = me) {
  const t = nodemailer.createTransport({ host: HOST, port: SMTPS, secure: true, tls: { rejectUnauthorized: false } });
  await t.sendMail({ from: from.email, to: to.email, subject, text: 'x', headers });
  t.close();
}

before(async () => {
  if (skip) return;
  srv = await startServer({ TLS_INSECURE: '1', ALLOWED_INTERNAL_HOSTS: HOST, AUTOREPLY_INTERVAL: '1' });
  const { admin } = await setupAdmin(srv);
  user = await createUser(srv, admin);
  me = await add('weg'); person = await add('person'); second = await add('zweite'); list = await add('liste');
  assert.equal((await user.put(`/api/accounts/${me.id}/autoreply`, { enabled: true, subject: 'Abwesend', html: '<p>Bin weg</p>' })).status, 200);
  const db = new Database(path.join(srv.dataDir, 'mailbutsmart.db'), { readonly: true });
  await until(() => db.prepare('SELECT uidvalidity v FROM autoreply').get()?.v, 'Notiz ist scharf');
  db.close();
});

test('Posteingang war beim Einschalten leer: schon die erste Mail wird beantwortet', { skip }, async () => {
  await deliver(person, 'Frage');
  await until(async () => (await subjects(person)).includes('Abwesend: Frage'), 'Antwort auf die erste Mail');
});

test('Mailinglisten bekommen keine Antwort', { skip }, async () => {
  await deliver(list, 'Newsletter', { 'List-Id': '<news.test.local>' });
  await deliver(second, 'Danach');
  await until(async () => (await subjects(second)).includes('Abwesend: Danach'), 'Antwort auf die Mail nach dem Newsletter');
  assert.deepEqual(await subjects(list), []);
});

test('Direkt nach dem Einschalten eingegangene Mails werden beantwortet, ältere nicht', { skip }, async () => {
  const box = await add('sofort'), early = await add('vorher'), late = await add('nachher');
  await deliver(early, 'Vorher', undefined, box);
  await new Promise((r) => setTimeout(r, 1500)); // Eingangszeit ist nur auf die Sekunde genau
  const range = { enabled: true, subject: 'Abwesend', html: '<p>weg</p>' };
  // Geplanter Beginn in zwei Sekunden: Erst ab dann zählt es
  assert.equal((await user.put(`/api/accounts/${box.id}/autoreply`, { ...range, start_at: new Date().toISOString(), end_at: new Date(Date.now() - 1000).toISOString() })).status, 400);
  assert.equal((await user.put(`/api/accounts/${box.id}/autoreply`, range)).status, 200);
  await deliver(late, 'Nachher', undefined, box); // vor dem ersten Lauf
  await until(async () => (await subjects(late)).includes('Abwesend: Nachher'), 'Antwort auf die Mail direkt nach dem Einschalten');
  assert.deepEqual(await subjects(early), []);
});

test('Antwort wird nach einer Störung des Mailservers nachgeholt, bei unbekanntem Empfänger nicht', { skip }, async () => {
  let broken = true;
  const tries = [], sent = [];
  const smtp = new SMTPServer({
    secure: true, authOptional: true, onAuth: (a, s, cb) => cb(null, { user: a.username }),
    onMailFrom: (a, s, cb) => cb(broken ? Object.assign(new Error('spaeter'), { responseCode: 451 }) : null),
    onRcptTo: (a, s, cb) => { tries.push(a.address); cb(/unbekannt/.test(a.address) ? Object.assign(new Error('gibt es nicht'), { responseCode: 550 }) : null); },
    onData: (stream, s, cb) => { stream.resume(); stream.on('end', () => { sent.push(s.envelope.rcptTo[0].address); cb(); }); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  try {
    const email = `stoerung-${run}@test.local`;
    const box = (await user.post('/api/accounts', { name: 's', email, username: email, password: 'x', imap_host: HOST, imap_port: IMAPS, imap_secure: true, smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: true })).json;
    assert.equal((await user.put(`/api/accounts/${box.id}/autoreply`, { enabled: true, subject: 'A', html: 'weg' })).status, 200);
    await deliver({ email: 'eins@test.local' }, 'Eins', undefined, box);
    await until(() => /wird später wiederholt/.test(srv.log), 'erster Fehlversuch');
    broken = false;
    await deliver({ email: 'unbekannt@test.local' }, 'Zwei', undefined, box);
    await deliver({ email: 'drei@test.local' }, 'Drei', undefined, box);
    await until(() => sent.length === 2, 'beide Antworten');
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual([...sent].sort(), ['drei@test.local', 'eins@test.local'], 'jeder bekommt genau eine Antwort');
    assert.equal(tries.filter((t) => t.startsWith('unbekannt')).length, 1);
  } finally { await new Promise((r) => smtp.close(r)); }
});
