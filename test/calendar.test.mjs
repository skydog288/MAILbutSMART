// Lokaler Kalender: Serientermine bearbeiten, ohne Daten zu verlieren
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, setupAdmin, createUser } from './lib/harness.mjs';

let srv, admin, user;
before(async () => {
  srv = await startServer({ TZ: 'Europe/Berlin' });
  ({ admin } = await setupAdmin(srv));
  user = await createUser(srv, admin);
});
after(() => srv?.stop());

const FROM = '2027-01-01T00:00:00.000Z', TO = '2027-01-31T23:59:59.000Z';
const events = async () => {
  const r = await user.get(`/api/calendar/events?from=${FROM}&to=${TO}`);
  assert.equal(r.status, 200, r.text);
  return r.json.sort((a, b) => String(a.start).localeCompare(String(b.start)));
};
const ok = (r) => assert.equal(r.status, 200, r.text);
const clear = async () => { for (const id of new Set((await events()).map((e) => e.id))) ok(await user.post('/api/calendar/events/delete', { id, scope: 'series' })); };

// Wöchentlich dienstags 10–11 Uhr (Winterzeit = 09:00 UTC), im Januar 2027 vier Termine
const SERIES = { calendarId: 'local', title: 'Jour fixe', start: '2027-01-05T10:00', end: '2027-01-05T11:00', repeat: 'weekly', location: 'Raum 1', reminder: '15' };
const form = (e, changes = {}) => ({
  title: e.title, calendarId: e.calendarId, allDay: e.allDay, location: e.location, description: e.description, uid: e.uid,
  repeat: e.rrule ? e.rrule.toLowerCase() : '', reminder: e.reminder == null ? '' : String(e.reminder),
  start: berlinLocal(e.start), end: berlinLocal(e.end), ...changes, id: e.id, occurrence: e.occurrence,
});
// ISO (UTC) → "YYYY-MM-DDTHH:MM" in Berliner Zeit, wie das Formular es schickt
function berlinLocal(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

test('Serie anlegen: vier Vorkommen mit Erinnerung', async () => {
  ok(await user.post('/api/calendar/events', SERIES));
  const list = await events();
  assert.deepEqual(list.map((e) => e.start), ['2027-01-05T09:00:00.000Z', '2027-01-12T09:00:00.000Z', '2027-01-19T09:00:00.000Z', '2027-01-26T09:00:00.000Z']);
  assert.ok(list.every((e) => e.recurring && e.reminder === 15 && e.location === 'Raum 1'));
});

test('Nur ein Vorkommen ändern lässt die Serie unverändert', async () => {
  const [, second] = await events();
  ok(await user.post('/api/calendar/events/update', { ...form(second, { title: 'Jour fixe (verschoben)', start: '2027-01-12T14:00', end: '2027-01-12T15:00' }), scope: 'occurrence' }));
  const list = await events();
  assert.equal(list.length, 4);
  assert.equal(list[1].title, 'Jour fixe (verschoben)');
  assert.equal(list[1].start, '2027-01-12T13:00:00.000Z');
  assert.deepEqual([list[0], list[2], list[3]].map((e) => e.title), ['Jour fixe', 'Jour fixe', 'Jour fixe']);
});

test('Ganze Serie über ein späteres Vorkommen verschieben: Ausnahme bleibt erhalten', async () => {
  const list = await events();
  const third = list[2];
  ok(await user.post('/api/calendar/events/update', { ...form(third, { start: '2027-01-19T11:00', end: '2027-01-19T12:00', title: 'Jour fixe neu' }), scope: 'series' }));
  const after = await events();
  assert.equal(after.length, 4);
  // Serie eine Stunde später, Titel neu – ab dem ersten Termin, nicht erst ab dem bearbeiteten
  assert.equal(after[0].start, '2027-01-05T10:00:00.000Z');
  assert.equal(after[0].title, 'Jour fixe neu');
  assert.equal(after[3].start, '2027-01-26T10:00:00.000Z');
  // Die Ausnahme vom 12. bleibt bestehen
  assert.ok(after.some((e) => e.title === 'Jour fixe (verschoben)'), JSON.stringify(after.map((e) => [e.title, e.start])));
  assert.ok(after.every((e) => e.reminder === 15 && e.location === 'Raum 1'));
});

test('Serie um einen Tag verschieben: Wochentag der Regel zieht mit', async () => {
  const [first] = await events();
  ok(await user.post('/api/calendar/events/update', { ...form(first, { start: '2027-01-06T11:00', end: '2027-01-06T12:00' }), scope: 'series' }));
  const list = await events();
  const days = list.filter((e) => e.title === 'Jour fixe neu').map((e) => new Date(e.start).getUTCDay());
  assert.ok(days.length >= 3, JSON.stringify(list.map((e) => [e.title, e.start])));
  assert.ok(days.every((d) => d === 3), `alle mittwochs: ${days}`);
});

test('Ein Vorkommen löschen', async () => {
  const before = await events();
  const victim = before.at(-1);
  ok(await user.post('/api/calendar/events/delete', { id: victim.id, occurrence: victim.occurrence, scope: 'occurrence' }));
  const after = await events();
  assert.equal(after.length, before.length - 1);
  assert.ok(!after.some((e) => e.start === victim.start));
});

test('Wiederholung entfernen macht einen Einzeltermin daraus', async () => {
  const [first] = await events();
  ok(await user.post('/api/calendar/events/update', { ...form(first, { repeat: '' }), scope: 'series' }));
  const list = await events();
  assert.equal(list.length, 1);
  assert.equal(list[0].recurring, false);
});

test('Ganztägiger Termin: Ende ist inklusive', async () => {
  await clear();
  ok(await user.post('/api/calendar/events', { calendarId: 'local', title: 'Urlaub', allDay: true, start: '2027-01-11', end: '2027-01-15' }));
  const [e] = await events();
  assert.equal(e.allDay, true);
  assert.equal(e.start, '2027-01-11');
  assert.equal(e.end, '2027-01-15');
  ok(await user.post('/api/calendar/events/update', { ...form(e, { start: '2027-01-12', end: '2027-01-16', allDay: true }), scope: 'series' }));
  const [moved] = await events();
  assert.equal(moved.start, '2027-01-12');
  assert.equal(moved.end, '2027-01-16');
});

test('Andere Benutzer können fremde Termine weder ändern noch löschen', async () => {
  const [e] = await events();
  const other = await createUser(srv, admin, 'fremd');
  const otherList = (await other.get(`/api/calendar/events?from=${FROM}&to=${TO}`)).json;
  assert.deepEqual(otherList, []);
  assert.notEqual((await other.post('/api/calendar/events/delete', { id: e.id, scope: 'series' })).status, 200);
  assert.notEqual((await other.post('/api/calendar/events/update', { ...form(e, { title: 'gekapert' }), scope: 'series' })).status, 200);
  const [still] = await events();
  assert.equal(still.title, 'Urlaub');
});

test('Ungültiger Zeitraum wird abgelehnt', async () => {
  const r = await user.get('/api/calendar/events?from=2027-01-01&to=2028-01-01');
  assert.equal(r.status, 400);
});

// Rohes iCal in den lokalen Kalender legen
const addIcs = (uid, ...vevents) => user.post('/api/calendar/events', { calendarId: 'local', uid,
  ics: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', ...vevents.flatMap((v) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...v, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n') });
const between = async (from, to) => { const r = await user.get(`/api/calendar/events?from=${from}&to=${to}`); ok(r); return r.json.map((e) => e.start).sort(); };

test('Tägliche Serie ist auch nach Jahren noch sichtbar', async () => {
  await clear();
  ok(await addIcs('lang', ['DTSTART:20150101T080000Z', 'DTEND:20150101T083000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Daily']));
  assert.equal((await between('2027-01-04T00:00:00Z', '2027-01-10T23:59:59Z')).length, 7);
  await clear();
});

test('Vorgezogener Einzeltermin erscheint, abgesagter nicht', async () => {
  const at = (d) => [`DTSTART:${d}T100000Z`, `DTEND:${d}T110000Z`, 'SUMMARY:Jour fixe'];
  ok(await addIcs('vor', [...at('20270104'), 'RRULE:FREQ=WEEKLY'],
    ['RECURRENCE-ID:20270118T100000Z', ...at('20270114')], ['RECURRENCE-ID:20270125T100000Z', 'STATUS:CANCELLED', ...at('20270125')]));
  assert.deepEqual(await between('2027-01-11T00:00:00Z', '2027-01-17T23:59:59Z'), ['2027-01-11T10:00:00.000Z', '2027-01-14T10:00:00.000Z']);
  assert.deepEqual(await between('2027-01-18T00:00:00Z', '2027-02-01T23:59:59Z'), ['2027-02-01T10:00:00.000Z']);
  await clear();
});

test('Emojis überstehen den Zeilenumbruch an jeder Stelle', async () => {
  const titles = Array.from({ length: 80 }, (_, n) => `${'ä'.repeat(n % 5)}${'x'.repeat(n)}🎉👩‍💻 Ende`);
  for (const title of titles) ok(await user.post('/api/calendar/events', { calendarId: 'local', title, start: '2027-01-08T10:00', end: '2027-01-08T11:00' }));
  assert.deepEqual((await events()).map((e) => e.title).sort(), [...titles].sort());
});

test('Unerfüllbare Serienregeln halten den Server nicht an und lassen sich löschen', async () => {
  await clear();
  ok(await addIcs('gut', ['DTSTART:20270106T100000Z', 'DTEND:20270106T110000Z', 'SUMMARY:Gut']));
  ok(await addIcs('haenger', ['DTSTART:20270105T100000Z', 'DTEND:20270105T110000Z', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'SUMMARY:Hänger']));
  const list = await events();
  assert.deepEqual(list.map((e) => [e.title, e.recurring]), [['Hänger', false], ['Gut', false]]);
  const started = Date.now();
  await events();
  assert.ok(Date.now() - started < 1000, 'defekte Regel wird nicht jedes Mal neu durchgerechnet');
  // wie die Oberfläche bei Einzelterminen: Bearbeiten entfernt die defekte Regel, Löschen den ganzen Termin
  ok(await user.post('/api/calendar/events/update', { ...form(list[0], { title: 'Repariert' }), scope: 'series' }));
  assert.deepEqual((await events()).map((e) => e.title), ['Repariert', 'Gut']);
  ok(await user.post('/api/calendar/events/delete', { id: list[0].id, scope: 'series' }));
  assert.deepEqual((await events()).map((e) => e.title), ['Gut']);
});

const APPLE = ['BEGIN:VALARM', 'ACTION:NONE', 'TRIGGER;VALUE=DATE-TIME:19760401T005545Z', 'END:VALARM'];
const series = (e, changes) => user.post('/api/calendar/events/update', { ...form(e, changes), scope: 'series' });
const single = (e, changes) => user.post('/api/calendar/events/update', { ...form(e, changes), scope: 'occurrence' });

test('Erinnerung mit festem Zeitpunkt oder Termin ohne Beginn blendet nichts aus', async () => {
  await clear();
  ok(await addIcs('normal', ['DTSTART:20270106T100000Z', 'DTEND:20270106T110000Z', 'SUMMARY:Normal']));
  ok(await addIcs('apple', ['DTSTART:20270107T100000Z', 'DTEND:20270107T110000Z', 'SUMMARY:Apple', ...APPLE]));
  ok(await addIcs('apples', ['DTSTART:20270108T100000Z', 'DTEND:20270108T110000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:Serie', ...APPLE, 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT10M', 'END:VALARM']));
  ok(await addIcs('ohne', ['SUMMARY:Ohne Beginn']));
  const list = await events();
  assert.deepEqual(list.map((e) => [e.title, e.reminder]), [['Normal', null], ['Apple', null], ['Serie', 10], ['Serie', 10]]);
});

test('Ungültiges Datum wird beim Anlegen abgewiesen', async () => {
  for (const x of [{}, { start: 'xx', end: 'yy' }]) assert.equal((await user.post('/api/calendar/events', { calendarId: 'local', title: 'A', ...x })).status, 400);
});

test('Geänderter Einzeltermin zeigt und behält seine eigenen Angaben', async () => {
  await clear();
  ok(await user.post('/api/calendar/events', { ...SERIES, description: 'Serientext' }));
  ok(await single((await events())[1], { description: 'nur heute', location: '', reminder: '60' }));
  const [first, second] = await events();
  assert.deepEqual([second.description, second.location, second.reminder], ['nur heute', '', 60]);
  assert.deepEqual([first.description, first.location, first.reminder], ['Serientext', 'Raum 1', 15]);
  // Nur der Titel, ohne Zeitangabe – so schickt es die Oberfläche
  ok(await user.post('/api/calendar/events/update', { id: second.id, occurrence: second.occurrence, calendarId: 'local', allDay: false, title: 'Neu', repeat: 'weekly', scope: 'occurrence' }));
  ok(await user.post('/api/calendar/events/update', { id: first.id, occurrence: (await events())[2].occurrence, calendarId: 'local', allDay: false, title: 'Drei', repeat: 'weekly', scope: 'occurrence' }));
  const list = await events();
  assert.deepEqual(list.map((e) => [e.title, e.description, e.start]), [['Jour fixe', 'Serientext', '2027-01-05T09:00:00.000Z'], ['Neu', 'nur heute', '2027-01-12T09:00:00.000Z'],
    ['Drei', 'Serientext', '2027-01-19T09:00:00.000Z'], ['Jour fixe', 'Serientext', '2027-01-26T09:00:00.000Z']]);
  assert.equal(list[2].end, '2027-01-19T10:00:00.000Z');
});

test('Serie verschieben behält den letzten Termin, auch wenn das Ende genau darauf liegt', async () => {
  for (const [until, start, end, expected] of [
    ['20270125T090000Z', '2027-01-04T11:00', '2027-01-04T12:00', ['04T10', '11T10', '18T10', '25T10']],
    ['20270125T090000Z', '2027-01-05T10:00', '2027-01-05T11:00', ['05T09', '12T09', '19T09', '26T09']],
    ['20270125T090000Z', '2027-01-04T09:00', '2027-01-04T10:00', ['04T08', '11T08', '18T08', '25T08']],
  ]) {
    await clear();
    ok(await addIcs('ende', ['DTSTART;TZID=Europe/Berlin:20270104T100000', 'DTEND;TZID=Europe/Berlin:20270104T110000', `RRULE:FREQ=WEEKLY;UNTIL=${until}`, 'SUMMARY:S']));
    ok(await series((await events())[0], { start, end }));
    assert.deepEqual((await events()).map((e) => e.start.slice(8, 13)), expected);
  }
});

test('Serienende über die Zeitumstellung hinweg', async () => {
  await clear();
  // letzter Termin 5. April 10 Uhr Sommerzeit = 08:00 UTC
  ok(await addIcs('dst', ['DTSTART;TZID=Europe/Berlin:20270104T100000', 'DTEND;TZID=Europe/Berlin:20270104T110000', 'RRULE:FREQ=WEEKLY;UNTIL=20270405T080000Z', 'SUMMARY:S']));
  ok(await series((await events())[0], { start: '2027-01-04T11:00', end: '2027-01-04T12:00' }));
  const april = (await user.get('/api/calendar/events?from=2027-04-01T00:00:00Z&to=2027-04-30T00:00:00Z')).json;
  assert.deepEqual(april.map((e) => e.start), ['2027-04-05T09:00:00.000Z']);
});

test('Umstellung auf ganztägig und zurück: gelöschte Termine bleiben gelöscht, geänderte erhalten', async () => {
  await clear();
  ok(await user.post('/api/calendar/events', { ...SERIES, start: '2027-01-04T10:00', end: '2027-01-04T11:00' }));
  let list = await events();
  ok(await user.post('/api/calendar/events/delete', { id: list[1].id, occurrence: list[1].occurrence, scope: 'occurrence' }));
  ok(await single(list[2], { title: 'Anders', start: '2027-01-19T15:00', end: '2027-01-19T16:00' }));
  ok(await series((await events())[0], { allDay: true, start: '2027-01-04', end: '2027-01-04' }));
  list = (await events()).filter((e) => e.start < '2027-02');
  assert.deepEqual(list.map((e) => [e.title, e.start, e.allDay]), [['Jour fixe', '2027-01-04', true], ['Anders', '2027-01-19T14:00:00.000Z', false], ['Jour fixe', '2027-01-25', true]]);
  ok(await series(list[0], { allDay: false, start: '2027-01-04T08:00', end: '2027-01-04T09:00' }));
  assert.deepEqual((await events()).map((e) => [e.title, e.start]), [['Jour fixe', '2027-01-04T07:00:00.000Z'], ['Anders', '2027-01-19T14:00:00.000Z'], ['Jour fixe', '2027-01-25T07:00:00.000Z']]);
});
