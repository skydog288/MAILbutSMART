import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-guard-'));
process.env.DATA_DIR = dir;
const { db } = await import('../src/db.js');
const { sendOnce } = await import('../src/sendguard.js');
const { checkAttachments, buildMail } = await import('../src/smtp.js');
const uid = Number(db.prepare("INSERT INTO users (username,password_hash) VALUES ('sender','!')").run().lastInsertRowid);
const account = { id: 1, user_id: uid, email: 'a@test.local', name: 'Test' };
after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const data = (n) => ({ requestId: String(n).padStart(32, '0'), subject: 'Test' });

test('Doppelte Versandkennung löst nur einen Versand aus, auch bei paralleler Anfrage', async () => {
  let calls = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  const send = async () => { calls++; await gate; return { rejected: [], copyFailed: false }; };
  const first = sendOnce(account, data(1), [], send);
  await assert.rejects(sendOnce(account, data(1), [], send), { status: 409 });
  release();
  const result = await first;
  assert.deepEqual(await sendOnce(account, data(1), [], send), result);
  await assert.rejects(sendOnce(account, { ...data(1), subject: 'anders' }, [], send), { status: 409 });
  assert.equal(calls, 1);
});

test('Unsicherer SMTP-Status bleibt gesperrt; Fehler vor Versand erlauben Korrektur', async () => {
  const err = Object.assign(new Error('Verbindung weg'), { deliveryUncertain: true });
  await assert.rejects(sendOnce(account, data(2), [], async () => { throw err; }), { status: 409 });
  await assert.rejects(sendOnce(account, data(2), [], async () => assert.fail('doppelt gesendet')), { status: 409 });
  await assert.rejects(sendOnce(account, data(3), [], async () => { throw Object.assign(new Error('zu groß'), { status: 413 }); }), { status: 413 });
  assert.deepEqual(await sendOnce(account, data(3), [], async () => ({ ok: true })), { ok: true });
});

test('Anhang-Größe und Anzahl gelten für die Summe, inklusive eingebetteter Bilder', async () => {
  const limits = { maxAttachmentMb: 1, maxAttachmentFiles: 2 };
  assert.throws(() => checkAttachments([{ content: Buffer.alloc(800 * 1024) }, { content: Buffer.alloc(800 * 1024) }], limits), { status: 413 });
  assert.throws(() => checkAttachments(Array.from({ length: 3 }, () => ({ content: Buffer.alloc(1) })), limits), { status: 400 });
  const files = [{ buffer: Buffer.alloc(700 * 1024), originalname: 'a.bin' }];
  const html = '<img src="data:image/png;base64,' + Buffer.alloc(700 * 1024).toString('base64') + '">';
  await assert.rejects(buildMail(account, { html }, files, limits), { status: 413 });
  await assert.rejects(buildMail(account, { forwardOf: {}, forwardAttachments: [0, 1] }, files, limits), { status: 400 });
});
