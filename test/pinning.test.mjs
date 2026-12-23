import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-pin-'));
process.env.DATA_DIR = dir;
delete process.env.ALLOWED_INTERNAL_HOSTS;
delete process.env.ALLOW_INSECURE_TRANSPORT;
const { db } = await import('../src/db.js');
const { checkHost, pinnedTarget, pinnedLookup } = await import('../src/netguard.js');
const { imapConfig } = await import('../src/imap.js');
const { smtpConfig } = await import('../src/smtp.js');
after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test('DNS-Prüfung schlägt bei fehlender oder gemischter gesperrter Auflösung fehl', async () => {
  const resolve = (addresses) => async () => addresses.map((address) => ({ address }));
  await assert.rejects(checkHost('mail.example', { lookup: resolve([]) }), { status: 400 });
  await assert.rejects(checkHost('mail.example', { lookup: resolve(['93.184.216.34', '127.0.0.1']) }), { status: 400 });
  await assert.rejects(checkHost('mail.example', { lookup: resolve(['::ffff:7f00:1']) }), { status: 400 });
  const verified = await checkHost('mail.example', { lookup: resolve(['93.184.216.34', '2001:4860:4860::8888']) });
  assert.deepEqual(pinnedTarget('mail.example', verified), { host: '93.184.216.34', servername: 'mail.example' });
  pinnedLookup(verified)('mail.example', { all: true }, (err, addresses) => {
    assert.ifError(err); assert.deepEqual(addresses, [{ address: '93.184.216.34', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }]);
  });
});
test('IMAP und SMTP erzwingen STARTTLS, auch auf Port 25', () => {
  assert.equal(imapConfig({ imap_secure: false }, 'x').doSTARTTLS, true);
  assert.equal(smtpConfig({ smtp_secure: false, smtp_port: 25 }, 'x').requireTLS, true);
  assert.equal(smtpConfig({ smtp_secure: true }, 'x').requireTLS, false);
});
