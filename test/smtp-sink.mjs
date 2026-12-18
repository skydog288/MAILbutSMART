// Test-SMTP: nimmt Mails an und legt sie direkt im Maildir des Empfängers ab
import { SMTPServer } from 'smtp-server';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
const srv = new SMTPServer({
  key: fs.readFileSync('/tmp/mt/key.pem'), cert: fs.readFileSync('/tmp/mt/cert.pem'),
  authMethods: ['PLAIN', 'LOGIN'],
  onAuth(auth, s, cb) { cb(null, { user: auth.username }); },
  onData(stream, session, cb) {
    const chunks = []; stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => {
      const raw = Buffer.concat(chunks);
      fs.appendFileSync('/tmp/mt/sent.log', `--- ${session.envelope.mailFrom.address} -> ${session.envelope.rcptTo.map((r) => r.address).join(',')}\n${raw.toString().slice(0, 400)}\n`);
      for (const r of session.envelope.rcptTo) {
        const dir = `/tmp/mail/${r.address}/new`;
        if (!fs.existsSync(`/tmp/mail/${r.address}`)) continue;
        fs.mkdirSync(dir, { recursive: true });
        const f = `${dir}/${Date.now()}.${crypto.randomBytes(4).toString('hex')}.test`;
        fs.writeFileSync(f, raw); execSync(`chown -R vmail:vmail /tmp/mail/${r.address}`);
      }
      cb();
    });
  },
});
srv.listen(1587, '127.0.0.1', () => console.log('SMTP-Sink auf 1587'));
