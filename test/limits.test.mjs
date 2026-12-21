// Größen-Grenzen: JSON-Anfragen, Uploads und die Admin-Einstellung für Anhänge
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

let srv, admin, user;
before(async () => {
  srv = await startServer();
  ({ admin } = await setupAdmin(srv));
  user = await createUser(srv, admin);
});
after(() => srv?.stop());

// Rohe Anfrage, damit Content-Length und Körper frei gewählt werden können
function raw(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(srv.url + p, { method, headers: { 'x-mbs': '1', cookie: user.cookie, ...headers } }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, json }); });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 'reset' }) : reject(e)));
    if (body) req.end(body); else req.end();
  });
}

test('Normale JSON-Anfragen sind auf 100 KB begrenzt', async () => {
  const big = JSON.stringify({ displayName: 'x'.repeat(200 * 1024) });
  const r = await raw('PUT', '/api/me', { headers: { 'content-type': 'application/json' }, body: big });
  assert.equal(r.status, 413);
  assert.equal(r.json.error, 'Die Anfrage ist zu groß.');
  const broken = await raw('PUT', '/api/me', { headers: { 'content-type': 'application/json' }, body: '{kaputt' });
  assert.equal(broken.status, 400);
  assert.equal(broken.json.error, 'Ungültige Anfrage.');
});

test('Signaturen dürfen größer sein (eingebettete Bilder)', async () => {
  const html = `<p>Gruß</p><img src="data:image/png;base64,${'A'.repeat(300 * 1024)}">`;
  const r = await user.post('/api/signatures', { name: 'Groß', html });
  assert.equal(r.status, 200, r.text);
  const list = await user.get('/api/signatures');
  assert.equal(list.json.length, 1);
});

test('Signaturbild über 300 KB wird abgelehnt', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.alloc(350 * 1024)], { type: 'image/png' }), 'gross.png');
  const r = await user.post('/api/signatures/image', fd);
  assert.equal(r.status, 413);
  assert.match(r.json.error, /300 KB/);
});

test('Upload ohne Content-Length wird abgelehnt, zu große sofort', async () => {
  const chunked = await raw('POST', '/api/accounts/1/send', { headers: { 'content-type': 'multipart/form-data; boundary=x', 'transfer-encoding': 'chunked' }, body: '--x--' });
  assert.equal(chunked.status, 411);
  const huge = await raw('POST', '/api/accounts/1/send', { headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(500 * 1024 * 1024) } });
  assert.ok(huge.status === 413 || huge.status === 'reset', String(huge.status));
});

test('Admin stellt die Anhang-Grenzen ein', async () => {
  const get = await admin.get('/api/admin/limits');
  assert.equal(get.status, 200);
  assert.deepEqual(get.json.defaults, { maxAttachmentMb: 25, maxAttachmentFiles: 20 });

  const tooBig = await admin.put('/api/admin/limits', { maxAttachmentMb: 500, maxAttachmentFiles: 5 });
  assert.equal(tooBig.status, 400);

  const ok = await admin.put('/api/admin/limits', { maxAttachmentMb: 2, maxAttachmentFiles: 2 });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual((await user.get('/api/me')).json.limits, { maxAttachmentMb: 2, maxAttachmentFiles: 2 });

  // Neue Grenze gilt sofort beim Upload (Konto 999 gibt es nicht – die Grenze greift vorher)
  const fd = new FormData();
  fd.append('data', JSON.stringify({ to: ['a@example.com'] }));
  fd.append('files', new Blob([Buffer.alloc(3 * 1024 * 1024)]), 'drei-mb.bin');
  const r = await user.post('/api/accounts/999/send', fd);
  assert.equal(r.status, 413);
  assert.match(r.json.error, /höchstens 2 MB/);

  const many = new FormData();
  many.append('data', '{}');
  for (let i = 0; i < 3; i++) many.append('files', new Blob(['x']), `f${i}.txt`);
  const r2 = await user.post('/api/accounts/999/draft', many);
  assert.equal(r2.status, 400);
  assert.match(r2.json.error, /Zu viele Anhänge \(höchstens 2\)/);

  const reset = await admin.put('/api/admin/limits', { reset: true });
  assert.equal(reset.status, 200);
  assert.deepEqual((await user.get('/api/me')).json.limits, { maxAttachmentMb: 25, maxAttachmentFiles: 20 });
});
