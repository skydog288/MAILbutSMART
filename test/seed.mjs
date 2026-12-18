import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import fs from 'node:fs';
const user = process.argv[2] || 'max@test.local';
const dir = `/tmp/mail/${user}/cur`; fs.mkdirSync(dir, { recursive: true });
const put = (m, seen, daysAgo) => new Promise((r) => new MailComposer({ ...m, date: new Date(Date.now() - daysAgo * 86400000) }).compile().build((e, raw) => {
  fs.writeFileSync(`${dir}/${Date.now()}${Math.random().toString(36).slice(2)}.seed:2,${seen ? 'S' : ''}`, raw); r();
}));
const names = [['Sabine Krüger', 'sabine.krueger@stadt-beispiel.de'], ['Hetzner Online', 'info@hetzner.com'], ['Thomas Weber', 't.weber@citrix-partner.de'], ['GitHub', 'noreply@github.com'], ['Jana Peters', 'jana@peters-it.de'], ['Ubiquiti', 'news@ui.com']];
const subjects = ['Wartungsfenster Citrix-Farm am Wochenende', 'Ihre Rechnung Dezember', 'Re: Angebot Lizenzverlängerung CVAD', '[skydog288/HaushaltsPortal] Neuer Pull Request', 'Kurze Frage zu PVS-Images', 'Neue UniFi-Firmware verfügbar', 'Protokoll Jour fixe', 'Ticket #4711 gelöst', 'Einladung: Projekt-Kickoff', 'Backup-Bericht BACKUPbutSMART'];
for (let i = 0; i < 64; i++) {
  const [n, a] = names[i % names.length];
  await put({ from: { name: n, address: a }, to: user, subject: subjects[i % subjects.length] + (i > 9 ? ` (${i})` : ''),
    text: `Hallo Max,\n\nhier eine Testnachricht Nummer ${i}. Die Citrix-Farm läuft stabil, die Server-2025-Hosts sind gepatcht.\n\nViele Grüße\n${n}` }, i > 3, 60 - i);
}
await put({ from: { name: 'Ubiquiti', address: 'news@ui.com' }, to: user, subject: 'UniFi OS 5 ist da – jetzt entdecken',
  html: `<table width="100%" style="background:#f4f6f9;padding:20px"><tr><td align="center"><table width="560" style="background:#fff;border-radius:8px;padding:24px;font-family:Arial">
  <tr><td><img src="https://example.com/banner.png" width="512" alt="Banner"><h2 style="color:#006fff">UniFi OS 5</h2><p>Mehr Leistung für dein Netzwerk. <a href="https://ui.com">Jetzt ansehen</a></p>
  <img src="https://tracker.example.com/pixel.gif" width="1" height="1"><script>alert(1)</script></td></tr></table></td></tr></table>` }, false, 0.2);
await put({ from: { name: 'Sabine Krüger', address: 'sabine.krueger@stadt-beispiel.de' }, to: user, cc: 'anna@test.local', subject: 'Unterlagen Server-2025-Migration',
  html: '<p>Hallo Max,</p><p>anbei die <b>Unterlagen</b> für die Migration und die Messwerte aus dem PerfCheck.</p><p>Gruß<br>Sabine</p>',
  attachments: [{ filename: 'Migrationsplan.pdf', content: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF') }, { filename: 'PerfCheck-Ergebnisse.csv', content: 'Server;CPU;User\nTS01;78;24\nTS02;81;22\n' }] }, false, 0.1);
const s = new Date(); s.setDate(s.getDate() + 2); s.setHours(10, 0, 0, 0); const e = new Date(s.getTime() + 3600000);
const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
await put({ from: { name: 'Thomas Weber', address: 't.weber@citrix-partner.de' }, to: user, subject: 'Einladung: Citrix Roadmap-Termin',
  text: 'Hallo Max, anbei die Einladung zum Roadmap-Termin.', icalEvent: { method: 'REQUEST', content: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//DE\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:roadmap-123@test\r\nDTSTAMP:${f(new Date())}\r\nDTSTART:${f(s)}\r\nDTEND:${f(e)}\r\nSUMMARY:Citrix Roadmap 2027\r\nLOCATION:Teams\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n` } }, false, 0.05);
console.log('ok');
