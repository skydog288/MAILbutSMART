// MAILbutSMART – Kalender: CalDAV (iCloud, Nextcloud, Mailcow …) und lokaler Kalender
import { DAVClient } from 'tsdav';
import ICAL from 'ical.js';
import crypto from 'node:crypto';
import { db, decrypt } from './db.js';

const TZ = process.env.TZ || 'Europe/Berlin';
const PALETTE = ['#F28C28', '#8FB8E8', '#5FC9A4', '#E36F8F', '#B79CF2', '#F2C94C', '#6FD0E3'];

const VTIMEZONE_BERLIN = `BEGIN:VTIMEZONE
TZID:Europe/Berlin
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
DTSTART:19700329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
TZNAME:CET
DTSTART:19701025T030000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE`;
ICAL.TimezoneService.register(new ICAL.Component(ICAL.parse(VTIMEZONE_BERLIN)));

const b64 = (s) => Buffer.from(s).toString('base64url');
const unb64 = (s) => Buffer.from(s, 'base64url').toString();

// ---------- CalDAV-Clients ----------
const clients = new Map(); // caldavId -> { client, calendars, at }

export async function davLogin(url, username, password) {
  const client = new DAVClient({ serverUrl: url, credentials: { username, password }, authMethod: 'Basic', defaultAccountType: 'caldav' });
  try { await client.login(); } catch (e) {
    const err = new Error(/401|unauth/i.test(String(e?.message)) ? 'CalDAV-Anmeldung fehlgeschlagen – Zugangsdaten prüfen.' : `CalDAV-Server nicht erreichbar: ${e.message}`);
    err.status = 502; throw err;
  }
  return client;
}

async function davFor(src) {
  const c = clients.get(src.id);
  if (c && Date.now() - c.at < 600_000) return c;
  const client = await davLogin(src.url, src.username, decrypt(src.password_enc));
  const calendars = (await client.fetchCalendars()).filter((cal) => !cal.components || cal.components.includes('VEVENT'));
  const entry = { client, calendars, at: Date.now() };
  clients.set(src.id, entry);
  return entry;
}
export function dropDav(id) { clients.delete(id); }

// ---------- Kalenderliste ----------
export async function listCalendars(userId) {
  const out = [{ id: 'local', name: 'Mein Kalender', source: 'Lokal', color: PALETTE[0], readOnly: false }];
  const srcs = db.prepare('SELECT * FROM caldav WHERE user_id = ?').all(userId);
  let i = 1;
  for (const src of srcs) {
    try {
      const { calendars } = await davFor(src);
      for (const cal of calendars) {
        out.push({
          id: `dav:${src.id}:${b64(cal.url)}`, name: typeof cal.displayName === 'string' ? cal.displayName : src.name,
          source: src.name, color: (cal.calendarColor || '').slice(0, 7) || PALETTE[i++ % PALETTE.length], readOnly: false,
        });
      }
    } catch (e) {
      out.push({ id: `dav:${src.id}:error`, name: src.name, source: src.name, color: '#777', error: e.message, readOnly: true });
    }
  }
  return out;
}

async function resolveCalendar(userId, calId) {
  const [, srcId, urlB64] = calId.split(':');
  const src = db.prepare('SELECT * FROM caldav WHERE id = ? AND user_id = ?').get(srcId, userId);
  if (!src) { const e = new Error('Kalender nicht gefunden'); e.status = 404; throw e; }
  const dav = await davFor(src);
  const url = unb64(urlB64);
  const calendar = dav.calendars.find((c) => c.url === url);
  if (!calendar) { const e = new Error('Kalender nicht gefunden'); e.status = 404; throw e; }
  return { dav, calendar };
}

// ---------- iCal → Termine ----------
function registerTimezones(comp) {
  for (const tz of comp.getAllSubcomponents('vtimezone')) {
    const id = tz.getFirstPropertyValue('tzid');
    if (id && !ICAL.TimezoneService.has(id)) ICAL.TimezoneService.register(tz);
  }
}

function expand(ics, from, to, meta) {
  const out = [];
  let comp;
  try { comp = new ICAL.Component(ICAL.parse(ics)); } catch { return out; }
  registerTimezones(comp);
  const vevents = comp.getAllSubcomponents('vevent');
  const masters = vevents.filter((v) => !v.hasProperty('recurrence-id'));
  const exceptions = vevents.filter((v) => v.hasProperty('recurrence-id'));
  for (const v of masters) {
    const ev = new ICAL.Event(v);
    for (const ex of exceptions) if (ex.getFirstPropertyValue('uid') === ev.uid) ev.relateException(ex);
    const allDay = ev.startDate?.isDate || false;
    const base = {
      ...meta, uid: ev.uid, title: ev.summary || '(Ohne Titel)', location: ev.location || '', description: ev.description || '',
      allDay, recurring: ev.isRecurring(), rrule: v.getFirstPropertyValue('rrule')?.freq || '',
      reminder: (() => { const a = v.getFirstSubcomponent('valarm'); const t = a?.getFirstPropertyValue('trigger'); return t ? Math.round(-t.toSeconds() / 60) : null; })(),
    };
    const push = (s, e, extra = {}) => {
      const start = s.toJSDate(), end = (e || s).toJSDate();
      if (end < from || start > to) return;
      let endStr = end.toISOString();
      if (allDay) { // DTEND ist bei ganztägigen Terminen exklusiv → letzter Tag inklusive
        const ed = (e || s).clone(); if (e && e.compare(s) > 0) ed.adjust(-1, 0, 0, 0);
        endStr = ed.toString().slice(0, 10);
      }
      out.push({ ...base, ...extra, start: allDay ? s.toString().slice(0, 10) : start.toISOString(), end: endStr });
    };
    if (!ev.isRecurring()) { push(ev.startDate, ev.endDate); continue; }
    const it = ev.iterator();
    let next, n = 0;
    while ((next = it.next()) && n++ < 1000) {
      if (next.toJSDate() > to) break;
      const det = ev.getOccurrenceDetails(next);
      if (det.endDate.toJSDate() < from) continue;
      push(det.startDate, det.endDate, { occurrence: next.toString(), title: det.item.summary || base.title, location: det.item.location || base.location });
    }
  }
  return out;
}

export async function listEvents(userId, from, to, calIds) {
  const want = calIds ? new Set(calIds) : null;
  const out = [];
  if (!want || want.has('local')) {
    for (const r of db.prepare('SELECT * FROM local_events WHERE user_id = ?').all(userId)) {
      out.push(...expand(r.ics, from, to, { id: `local:${r.id}`, calendarId: 'local' }));
    }
  }
  const srcs = db.prepare('SELECT * FROM caldav WHERE user_id = ?').all(userId);
  for (const src of srcs) {
    let dav;
    try { dav = await davFor(src); } catch { continue; }
    for (const cal of dav.calendars) {
      const calId = `dav:${src.id}:${b64(cal.url)}`;
      if (want && !want.has(calId)) continue;
      try {
        const objs = await dav.client.fetchCalendarObjects({ calendar: cal, timeRange: { start: from.toISOString(), end: to.toISOString() }, expand: false });
        for (const o of objs) if (o.data) out.push(...expand(o.data, from, to, { id: `${calId}|${b64(o.url)}|${o.etag || ''}`, calendarId: calId }));
      } catch (e) { console.warn('[caldav]', e.message); }
    }
  }
  return out;
}

// ---------- Termin erzeugen / ändern ----------
function wall(s) { return s.replace(/[-:]/g, '').slice(0, 15).padEnd(15, '0'); } // 2026-12-20T10:00 → 20261220T100000
function dateOnly(s) { return s.slice(0, 10).replace(/-/g, ''); }
function esc(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;'); }
function stamp() { return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''); }
function fold(line) { const out = []; while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); } out.push(line); return out.join('\r\n'); }

export function buildIcs(ev, uid) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ITbutSMART//MAILbutSMART//DE', 'CALSCALE:GREGORIAN'];
  if (!ev.allDay) lines.push(...VTIMEZONE_BERLIN.split('\n'));
  lines.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp()}`, `LAST-MODIFIED:${stamp()}`);
  if (ev.allDay) {
    const endExcl = new Date(ev.end.slice(0, 10) + 'T12:00:00Z'); endExcl.setUTCDate(endExcl.getUTCDate() + 1);
    lines.push(`DTSTART;VALUE=DATE:${dateOnly(ev.start)}`, `DTEND;VALUE=DATE:${dateOnly(endExcl.toISOString())}`);
  } else {
    lines.push(`DTSTART;TZID=${TZ === 'Europe/Berlin' ? TZ : 'Europe/Berlin'}:${wall(ev.start)}`, `DTEND;TZID=Europe/Berlin:${wall(ev.end)}`);
  }
  lines.push(`SUMMARY:${esc(ev.title)}`);
  if (ev.location) lines.push(`LOCATION:${esc(ev.location)}`);
  if (ev.description) lines.push(`DESCRIPTION:${esc(ev.description)}`);
  const freq = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[ev.repeat];
  if (freq) lines.push(`RRULE:FREQ=${freq}${ev.repeatUntil ? `;UNTIL=${dateOnly(ev.repeatUntil)}T235959Z` : ''}`);
  if (ev.reminder != null && ev.reminder !== '' && Number(ev.reminder) >= 0) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(ev.title)}`, `TRIGGER:-PT${Number(ev.reminder)}M`, 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export async function createEvent(userId, calId, ev) {
  const uid = ev.uid || `${crypto.randomUUID()}@mailbutsmart`;
  const ics = ev.ics || buildIcs(ev, uid);
  if (calId === 'local') {
    db.prepare('INSERT INTO local_events (user_id, uid, ics) VALUES (?, ?, ?)').run(userId, uid, ics);
    return;
  }
  const { dav, calendar } = await resolveCalendar(userId, calId);
  const r = await dav.client.createCalendarObject({ calendar, filename: `${uid.replace(/[^\w.-]/g, '_')}.ics`, iCalString: ics });
  if (r && r.ok === false) { const e = new Error(`Termin konnte nicht gespeichert werden (${r.status})`); e.status = 502; throw e; }
}

export async function updateEvent(userId, id, ev) {
  if (id.startsWith('local:')) {
    const row = db.prepare('SELECT * FROM local_events WHERE id = ? AND user_id = ?').get(id.slice(6), userId);
    if (!row) { const e = new Error('Termin nicht gefunden'); e.status = 404; throw e; }
    if (ev.calendarId && ev.calendarId !== 'local') { await createEvent(userId, ev.calendarId, { ...ev, uid: row.uid }); db.prepare('DELETE FROM local_events WHERE id = ?').run(row.id); return; }
    db.prepare('UPDATE local_events SET ics = ? WHERE id = ?').run(buildIcs(ev, row.uid), row.id);
    return;
  }
  const [calId, urlB64, etag] = id.split('|');
  const { dav } = await resolveCalendar(userId, calId);
  const url = unb64(urlB64);
  const uid = ev.uid || crypto.randomUUID();
  if (ev.calendarId && ev.calendarId !== calId) {
    await createEvent(userId, ev.calendarId, { ...ev, uid });
    await dav.client.deleteCalendarObject({ calendarObject: { url, etag } });
    return;
  }
  const r = await dav.client.updateCalendarObject({ calendarObject: { url, etag, data: buildIcs(ev, uid) } });
  if (r && r.ok === false) { const e = new Error(r.status === 412 ? 'Der Termin wurde zwischenzeitlich geändert – bitte neu laden.' : `Speichern fehlgeschlagen (${r.status})`); e.status = 409; throw e; }
}

export async function deleteEvent(userId, id) {
  if (id.startsWith('local:')) { db.prepare('DELETE FROM local_events WHERE id = ? AND user_id = ?').run(id.slice(6), userId); return; }
  const [calId, urlB64, etag] = id.split('|');
  const { dav } = await resolveCalendar(userId, calId);
  await dav.client.deleteCalendarObject({ calendarObject: { url: unb64(urlB64), etag } });
}

// Termin aus .ics-Anhang übernehmen
export async function importIcs(userId, calId, icsText) {
  const comp = new ICAL.Component(ICAL.parse(icsText));
  comp.removeAllProperties('method');
  const uid = comp.getFirstSubcomponent('vevent')?.getFirstPropertyValue('uid') || `${crypto.randomUUID()}@mailbutsmart`;
  await createEvent(userId, calId, { uid, ics: comp.toString() });
  return { uid, title: comp.getFirstSubcomponent('vevent')?.getFirstPropertyValue('summary') || '' };
}
