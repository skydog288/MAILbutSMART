// Einladungen (.ics) übernehmen, aktualisieren und absagen – direkt gegen src/calendar.js.
// Mit CALDAV_URL/CALDAV_USER/CALDAV_PASS laufen dieselben Fälle zusätzlich gegen einen echten CalDAV-Server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-inv-'));
if (process.env.CALDAV_URL) process.env.ALLOWED_INTERNAL_HOSTS = '127.0.0.1';
const { db, encrypt } = await import('../src/db.js');
const cal = await import('../src/calendar.js');
after(() => { db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });
const me = db.prepare("INSERT INTO users (username, password_hash) VALUES ('erika', 'x')").run().lastInsertRowid;

const vevent = (uid, day, ...extra) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `DTSTART:202704${day}T100000Z`, `DTEND:202704${day}T110000Z`, 'SUMMARY:Meeting', ...extra, 'END:VEVENT'];
const ics = (method, ...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', ...(method ? [`METHOD:${method}`] : []), ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');
const list = async () => (await cal.listEvents(me, new Date('2027-04-01T00:00:00Z'), new Date('2027-04-30T23:59:59Z'))).sort((a, b) => a.start.localeCompare(b.start));
const days = async () => (await list()).map((e) => e.start.slice(8, 10));
const imp = async (target, text) => (await cal.importIcs(me, target, text)).action;

const targets = { 'lokaler Kalender': async () => 'local' };
if (process.env.CALDAV_URL) targets.CalDAV = async () => {
  const known = (await cal.listCalendars(me)).find((c) => c.id.startsWith('dav:') && !c.error);
  if (known) return known.id;
  db.prepare('INSERT INTO caldav (user_id, name, url, username, password_enc) VALUES (?, ?, ?, ?, ?)').run(me, 'Test', process.env.CALDAV_URL, process.env.CALDAV_USER, encrypt(process.env.CALDAV_PASS));
  return (await cal.listCalendars(me)).find((c) => c.id.startsWith('dav:') && !c.error).id;
};

for (const [name, target] of Object.entries(targets)) {
  test(`${name}: Einladung, Verschiebung und Absage ergeben immer genau einen bzw. keinen Termin`, async () => {
    const t = await target();
    assert.equal(await imp(t, ics('REQUEST', vevent('m1', '05', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM'))), 'created');
    assert.equal(await imp(t, ics('REQUEST', vevent('m1', '06', 'SEQUENCE:1'))), 'updated');
    const [e, ...rest] = await list();
    assert.equal(rest.length, 0);
    assert.equal(e.start, '2027-04-06T10:00:00.000Z');
    assert.equal(e.reminder, 15, 'Erinnerung bleibt erhalten');
    // Absage findet den Termin auch dann, wenn ein anderer Kalender gewählt ist
    assert.equal(await imp('local', ics('CANCEL', vevent('m1', '06', 'STATUS:CANCELLED', 'SEQUENCE:2'))), 'cancelled');
    assert.deepEqual(await days(), []);
    assert.equal(await imp(t, ics('CANCEL', vevent('m1', '06'))), 'unknown');
    assert.deepEqual(await days(), []);
  });

  test(`${name}: Einzelne Termine einer Serie verschieben und absagen`, async () => {
    const t = await target();
    assert.equal(await imp(t, ics('REQUEST', vevent('s1', '05', 'RRULE:FREQ=WEEKLY'))), 'created');
    assert.deepEqual(await days(), ['05', '12', '19', '26']);
    assert.equal(await imp(t, ics('REQUEST', vevent('s1', '13', 'RECURRENCE-ID:20270412T100000Z'))), 'updated');
    assert.deepEqual(await days(), ['05', '13', '19', '26']);
    assert.equal(await imp(t, ics('CANCEL', vevent('s1', '19', 'RECURRENCE-ID:20270419T100000Z'))), 'cancelled');
    assert.deepEqual(await days(), ['05', '13', '26']);
    assert.equal(await imp(t, ics('CANCEL', vevent('s1', '05'))), 'cancelled');
    assert.deepEqual(await days(), []);
  });

  test(`${name}: Einladung nur zu einem Termin einer Serie`, async () => {
    const t = await target();
    assert.equal(await imp(t, ics('REQUEST', vevent('o1', '14', 'RECURRENCE-ID:20270414T100000Z'))), 'created');
    assert.deepEqual(await days(), ['14']);
    assert.equal(await imp(t, ics('CANCEL', vevent('o1', '14', 'RECURRENCE-ID:20270414T100000Z'))), 'cancelled');
    assert.deepEqual(await days(), []);
  });

  test(`${name}: Datei mit mehreren Terminen`, async () => {
    const t = await target();
    const r = await cal.importIcs(me, t, ics('', vevent('x1', '07'), vevent('x2', '08')));
    assert.equal(r.count, 2);
    const all = await list();
    assert.deepEqual(all.map((e) => e.uid), ['x1', 'x2']);
    for (const e of all) await cal.deleteEvent(me, e.id);
    assert.deepEqual(await days(), []);
  });
}

test('Antworten auf Einladungen werden abgewiesen, Termine anderer Benutzer nicht angefasst', async () => {
  await assert.rejects(cal.importIcs(me, 'local', ics('REPLY', vevent('m9', '05'))), /Rückmeldung/);
  const other = db.prepare("INSERT INTO users (username, password_hash) VALUES ('otto', 'x')").run().lastInsertRowid;
  await cal.importIcs(other, 'local', ics('REQUEST', vevent('fremd', '05')));
  if (!process.env.CALDAV_URL) assert.equal(await imp('local', ics('CANCEL', vevent('fremd', '05'))), 'unknown');
  assert.equal((await cal.listEvents(other, new Date('2027-04-01'), new Date('2027-04-30'))).length, 1);
});

test('Einladung mit unerfüllbarer oder ungültiger Serienregel wird abgewiesen', async () => {
  for (const rule of ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'FREQ=WEEKLY;BYDAY=MO;BYMONTH=13']) {
    await assert.rejects(cal.importIcs(me, 'local', ics('REQUEST', vevent('defekt', '05', `RRULE:${rule}`))), { status: 422 });
  }
  assert.deepEqual(await days(), []);
});
