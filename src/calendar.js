// MAILbutSMART – Kalender: CalDAV (iCloud, Nextcloud, Mailcow …) und lokaler Kalender
import { DAVClient } from 'tsdav';
import ICAL from 'ical.js';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { db, decrypt } from './db.js';
import { Agent } from 'undici';
import { checkHost, allowPrivateFor, pinnedLookup } from './netguard.js';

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

// CalDAV-Adresse prüfen: nur http(s) und kein Ziel im Container bzw. (für Nicht-Admins) im internen Netz
export async function guardDav(url, userId) {
  let u;
  try { u = new URL(url); } catch { throw Object.assign(new Error('Ungültige CalDAV-Adresse.'), { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Die CalDAV-Adresse muss mit https:// beginnen.'), { status: 400 });
  const addresses = await checkHost(u.hostname, { allowPrivate: allowPrivateFor(userId), label: 'Der CalDAV-Server' });
  if (u.protocol !== 'https:' && process.env.ALLOW_INSECURE_TRANSPORT !== '1') throw fail('Der CalDAV-Server muss HTTPS verwenden.', 400);
  return addresses;
}

// Jede Anfrage an den CalDAV-Server – auch Weiterleitungen und Adressen, die der Server selbst nennt
// (Principal, Kalender-Home) – wird vor dem Senden erneut geprüft. Sonst könnte ein fremder Server per
// Weiterleitung auf 127.0.0.1 oder ins interne Netz zeigen. Weiterleitungen folgen wir darum selbst.
const MAX_REDIRECTS = 5;
const DAV_TIMEOUT_MS = Number(process.env.CALDAV_TIMEOUT_MS) || 30_000; // sonst hinge der Kalender an einem Server, der nicht antwortet
export function guardedFetch(userId) {
  return async (input, init = {}) => {
    let url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    let opts = { ...init };
    opts.signal ??= AbortSignal.timeout(DAV_TIMEOUT_MS);
    const follow = (opts.redirect ?? 'follow') === 'follow';
    for (let hop = 0; ; hop++) {
      const addresses = await guardDav(url.href, userId);
      const dispatcher = new Agent({ connect: { lookup: pinnedLookup(addresses) } });
      let res;
      try { res = await fetch(url, { ...opts, redirect: 'manual', dispatcher }); } catch (e) {
        void dispatcher.destroy().catch(() => {});
        throw e.name === 'TimeoutError' ? fail('Der CalDAV-Server antwortet nicht.', 502) : fail(`Der CalDAV-Server ist nicht erreichbar (${e.cause?.code || e.message}).`, 502);
      }
      // Schließen, sobald der Aufrufer den Antwortkörper gelesen hat. Kein Wiederverwenden ungeprüfter Sockets.
      void dispatcher.close().catch(() => {});
      // tsdav behandelt eine abgelehnte Abfrage wie einen leeren Kalender – Termine würden ohne Hinweis fehlen
      if (opts.method === 'REPORT' && res.status >= 400) {
        await res.body?.cancel();
        throw fail([401, 403].includes(res.status) ? 'Der CalDAV-Server lehnt die Anmeldung ab – bitte die Verbindung in den Einstellungen neu einrichten.' : `Der CalDAV-Server meldet Fehler ${res.status}.`, 502);
      }
      const location = res.headers.get('location');
      if (!follow || ![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
      await res.body?.cancel();
      if (hop >= MAX_REDIRECTS) throw Object.assign(new Error('Der CalDAV-Server leitet zu oft weiter.'), { status: 502 });
      const next = new URL(location, url);
      // Zugangsdaten nicht an einen anderen Server weitergeben
      if (next.origin !== url.origin && opts.headers) {
        const headers = new Headers(opts.headers);
        headers.delete('authorization');
        opts = { ...opts, headers };
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && (opts.method || 'GET').toUpperCase() === 'POST')) {
        opts = { ...opts, method: 'GET', body: undefined };
      }
      url = next;
    }
  };
}

export async function davLogin(url, username, password, userId) {
  const client = new DAVClient({ serverUrl: url, credentials: { username, password }, authMethod: 'Basic', defaultAccountType: 'caldav', fetch: guardedFetch(userId) });
  try { await client.login(); } catch (e) {
    if (e.status) throw e; // gesperrtes Ziel (auch nach einer Weiterleitung), keine Antwort
    const err = new Error(/401|unauth/i.test(String(e?.message)) ? 'CalDAV-Anmeldung fehlgeschlagen – Zugangsdaten prüfen.' : `CalDAV-Server nicht erreichbar: ${e.message}`);
    err.status = 502; throw err;
  }
  return client;
}

async function davFor(src) {
  const c = clients.get(src.id);
  if (c && Date.now() - c.at < 600_000) return c;
  await guardDav(src.url, src.user_id);
  const client = await davLogin(src.url, src.username, decrypt(src.password_enc), src.user_id);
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

// Obergrenze beim Durchzählen einer Serie ab ihrem Beginn – täglich reicht das für über 130 Jahre
const MAX_OCCURRENCES = 50_000;

// ical.js sucht bei unerfüllbaren Regeln (z. B. täglich am 30. Februar) endlos nach dem nächsten Vorkommen und würde
// damit den ganzen Server anhalten. Darum läuft das Durchzählen mit Zeitgrenze: vm bricht auch Endlosschleifen ab.
const RULE_TIMEOUT_MS = 1500;
const limitContext = vm.createContext({ run: null });
const limitScript = new vm.Script('run()');
function limited(fn) {
  limitContext.run = fn;
  try { return limitScript.runInContext(limitContext, { timeout: RULE_TIMEOUT_MS }); } finally { limitContext.run = null; }
}
const recurs = (ics) => /^(RRULE|RDATE)/im.test(ics);
// Prüfsummen von Terminen mit defekter Regel → Zeitpunkt, damit sie nicht jedes Mal Zeit kosten. Nach einer Stunde
// ein neuer Versuch: Unter hoher Last kann auch eine gültige Regel die Zeitgrenze reißen.
const brokenRules = new Map();

function expand(ics, from, to, meta) {
  // Ein einzelner beschädigter Termin darf nie den ganzen Kalender leeren
  if (!recurs(ics)) {
    try { return expandAll(ics, from, to, meta); } catch (e) { console.warn(`[kalender] Termin nicht lesbar, er wird ausgelassen: ${e.message}`); return []; }
  }
  const key = crypto.createHash('sha1').update(ics).digest('base64');
  if (!(Date.now() - brokenRules.get(key) < 3600_000)) {
    try { return limited(() => expandAll(ics, from, to, meta)); } catch (e) {
      console.warn(`[kalender] Serienregel nicht auswertbar, nur der erste Termin wird angezeigt: ${e.message}`);
      if (brokenRules.size > 1000) brokenRules.clear();
      brokenRules.set(key, Date.now());
    }
  }
  // Als Einzeltermin zeigen – so lässt er sich noch öffnen, berichtigen und löschen
  try { return expandAll(ics, from, to, meta, true); } catch { return []; }
}

// Vor dem Speichern fremder Termine: Unerfüllbare oder ungültige Regeln gar nicht erst übernehmen
function checkRules(ics) {
  if (!recurs(ics)) return;
  try {
    limited(() => {
      for (const v of new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent')) {
        const ev = new ICAL.Event(v);
        if (!ev.isRecurring()) continue;
        const it = ev.iterator();
        for (let n = 0; n < 100 && it.next(); n++);
      }
    });
  } catch { throw fail('Die Serienregel dieses Termins ist ungültig – er wurde nicht übernommen.', 422); }
}

function expandAll(ics, from, to, meta, single = false) {
  const out = [];
  let comp;
  try { comp = new ICAL.Component(ICAL.parse(ics)); } catch { return out; }
  registerTimezones(comp);
  const vevents = comp.getAllSubcomponents('vevent');
  let masters = vevents.filter((v) => !v.hasProperty('recurrence-id'));
  let exceptions = vevents.filter((v) => v.hasProperty('recurrence-id'));
  // Einladung nur zu einem einzelnen Termin einer Serie: Die Serie selbst fehlt, der Termin steht für sich
  if (!masters.length) { masters = exceptions; exceptions = []; }
  for (const v of masters) {
    const ev = new ICAL.Event(v);
    if (!ev.startDate) continue; // ohne DTSTART nicht darstellbar
    const own = exceptions.filter((ex) => ex.getFirstPropertyValue('uid') === ev.uid);
    for (const ex of own) ev.relateException(ex);
    const base = {
      ...meta, uid: ev.uid, title: ev.summary || '(Ohne Titel)', location: ev.location || '', description: ev.description || '',
      recurring: !single && ev.isRecurring(), rrule: single ? '' : v.getFirstPropertyValue('rrule')?.freq || '',
      reminder: currentReminder(v),
    };
    const push = (s, e, extra = {}) => {
      const start = s.toJSDate(), end = (e || s).toJSDate();
      if (end < from || start > to) return;
      const allDay = s.isDate; // geänderte Einzeltermine können von der Serie abweichen
      let endStr = end.toISOString();
      if (allDay) { // DTEND ist bei ganztägigen Terminen exklusiv → letzter Tag inklusive
        const ed = (e || s).clone(); if (e && e.compare(s) > 0) ed.adjust(-1, 0, 0, 0);
        endStr = ed.toString().slice(0, 10);
      }
      out.push({ ...base, ...extra, allDay, start: allDay ? s.toString().slice(0, 10) : start.toISOString(), end: endStr });
    };
    if (single || !ev.isRecurring()) { push(ev.startDate, ev.endDate); continue; }
    // Vorgezogene Einzeltermine: Ihr ursprünglicher Platz in der Serie kann nach dem angezeigten Zeitraum liegen
    let last = to.getTime();
    for (const ex of own) {
      const x = new ICAL.Event(ex);
      if (x.startDate.toJSDate() <= to && x.endDate.toJSDate() >= from) last = Math.max(last, x.recurrenceId.toJSDate().getTime());
    }
    const durMs = ev.endDate.toJSDate() - ev.startDate.toJSDate();
    const it = ev.iterator();
    let next, n = 0;
    while ((next = it.next()) && n++ < MAX_OCCURRENCES) {
      const at = next.toJSDate().getTime();
      if (at > last) break;
      // Lange zurückliegende Vorkommen schnell überspringen (ein Tag Reserve für Zeitumstellungen)
      if (!own.length && at + durMs + 86400_000 < from.getTime()) continue;
      const det = ev.getOccurrenceDetails(next);
      if (String(det.item.component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED' && det.item !== ev) continue;
      // Geänderte Einzeltermine haben eigene Angaben – auch dann, wenn dort etwas geleert wurde
      const own1 = det.item === ev ? {} : { title: det.item.summary || base.title, location: det.item.location || '', description: det.item.description || '', reminder: currentReminder(det.item.component) };
      push(det.startDate, det.endDate, { ...own1, occurrence: next.toString() });
    }
  }
  return out;
}

// errors: nimmt auf, welche Kalender nicht geladen werden konnten ({ name, error })
export async function listEvents(userId, from, to, calIds, errors = []) {
  const want = calIds ? new Set(calIds) : null;
  const out = [];
  if (!want || want.has('local')) {
    for (const r of db.prepare('SELECT * FROM local_events WHERE user_id = ?').all(userId)) {
      out.push(...expand(r.ics, from, to, { id: `local:${r.id}`, calendarId: 'local' }));
    }
  }
  const srcs = db.prepare('SELECT * FROM caldav WHERE user_id = ?').all(userId);
  await Promise.all(srcs.map(async (src) => {
    let dav;
    try { dav = await davFor(src); } catch (e) { errors.push({ name: src.name, error: e.message }); return; }
    await Promise.all(dav.calendars.map(async (cal) => {
      const calId = `dav:${src.id}:${b64(cal.url)}`;
      if (want && !want.has(calId)) return;
      try {
        const objs = await dav.client.fetchCalendarObjects({ calendar: cal, timeRange: { start: from.toISOString(), end: to.toISOString() }, expand: false });
        for (const o of objs) if (o.data) out.push(...expand(o.data, from, to, { id: `${calId}|${b64(o.url)}|${o.etag || ''}`, calendarId: calId }));
      } catch (e) {
        console.warn('[caldav]', e.message);
        errors.push({ name: typeof cal.displayName === 'string' ? cal.displayName : src.name, error: e.message });
        dropDav(src.id); // beim nächsten Mal frisch verbinden
      }
    }));
  }));
  return out;
}

// ---------- Termin erzeugen / ändern ----------
function wall(s) { return s.replace(/[-:]/g, '').slice(0, 15).padEnd(15, '0'); } // 2026-12-20T10:00 → 20261220T100000
function dateOnly(s) { return s.slice(0, 10).replace(/-/g, ''); }
function esc(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;'); }
function stamp() { return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''); }
// Zeilen auf höchstens 75 Bytes umbrechen (RFC 5545) – nur zwischen ganzen Zeichen, sonst gehen Emojis kaputt
function fold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 75) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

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
  if (!ev.ics) formRange(ev); // ungültige Angaben gar nicht erst speichern
  const ics = ev.ics || buildIcs(ev, uid);
  if (calId === 'local') {
    db.prepare('INSERT INTO local_events (user_id, uid, ics) VALUES (?, ?, ?)').run(userId, uid, ics);
    return;
  }
  const { dav, calendar } = await resolveCalendar(userId, calId);
  const r = await dav.client.createCalendarObject({ calendar, filename: `${uid.replace(/[^\w.-]/g, '_')}.ics`, iCalString: ics });
  if (r && r.ok === false) { const e = new Error(`Termin konnte nicht gespeichert werden (${r.status})`); e.status = 502; throw e; }
}

// ---------- Termin ändern / löschen ----------
// Bestehende Termine werden NICHT neu erzeugt, sondern im vorhandenen iCal angepasst. So bleiben Teilnehmer,
// Organisator, Ausnahmen (EXDATE, geänderte Einzeltermine), UNTIL/COUNT/BYDAY und alles Weitere erhalten.
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const berlin = () => ICAL.TimezoneService.get('Europe/Berlin');
const isZoned = (t) => !t.isDate && t.zone && t.zone !== ICAL.Timezone.utcTimezone && t.zone !== ICAL.Timezone.localTimezone && t.zone.tzid !== 'floating';
const wallSec = (t) => Date.UTC(t.year, t.month - 1, t.day, t.isDate ? 0 : t.hour, t.isDate ? 0 : t.minute, t.isDate ? 0 : t.second) / 1000;
const shifted = (t, sec) => { const c = t.clone(); if (sec) c.addDuration(ICAL.Duration.fromSeconds(sec)); return c; };

// Formularwert (Ortszeit Europe/Berlin bzw. Datum) → ICAL.Time
function formTime(s, allDay) {
  const [date, time = '00:00'] = String(s || '').split('T');
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) throw fail('Ungültiges Datum');
  if (allDay) return ICAL.Time.fromData({ year, month, day, isDate: true });
  const [hour, minute] = time.split(':').map(Number);
  return ICAL.Time.fromData({ year, month, day, hour: hour || 0, minute: minute || 0, second: 0, isDate: false }, berlin());
}
function formRange(ev) {
  const start = formTime(ev.start, ev.allDay);
  let end = formTime(ev.end || ev.start, ev.allDay);
  if (ev.allDay) end = shifted(end, 86400); // DTEND ist bei ganztägigen Terminen exklusiv
  if (end.compare(start) <= 0) end = shifted(start, ev.allDay ? 86400 : 3600);
  return { start, end };
}
function setTime(comp, name, t) {
  comp.removeAllProperties(name);
  const p = new ICAL.Property(name);
  p.resetType(t.isDate ? 'date' : 'date-time');
  p.setValue(t);
  if (isZoned(t)) p.setParameter('tzid', t.zone.tzid);
  comp.addProperty(p);
}
function setTimes(v, start, end) {
  v.removeAllProperties('duration');
  setTime(v, 'dtstart', start);
  setTime(v, 'dtend', end);
}
function ensureBerlin(vcal) {
  if (!vcal.getAllSubcomponents('vtimezone').some((tz) => tz.getFirstPropertyValue('tzid') === 'Europe/Berlin')) {
    vcal.addSubcomponent(new ICAL.Component(ICAL.parse(VTIMEZONE_BERLIN)));
  }
}
function setText(v, name, value) {
  if (value === undefined) return;
  if (value === '' || value == null) v.removeAllProperties(name);
  else v.updatePropertyWithValue(name, String(value));
}
// Minuten vor dem Beginn. Erinnerungen mit festem Zeitpunkt (TRIGGER;VALUE=DATE-TIME, z. B. als Platzhalter von Apple)
// sind keine Dauer – sie werden übergangen und bleiben unverändert im Termin stehen.
function currentReminder(v) {
  for (const a of v.getAllSubcomponents('valarm')) {
    const t = a.getFirstPropertyValue('trigger');
    if (t instanceof ICAL.Duration) return Math.round(-t.toSeconds() / 60);
  }
  return null;
}
function setReminder(v, reminder, title) {
  if (reminder === undefined) return;
  const want = reminder === '' || reminder == null || Number(reminder) < 0 ? null : Number(reminder);
  if (want === currentReminder(v)) return; // unverändert → Erinnerungen (auch weitere) so lassen
  for (const a of v.getAllSubcomponents('valarm')) v.removeSubcomponent(a);
  if (want == null) return;
  const a = new ICAL.Component('valarm');
  a.addPropertyWithValue('action', 'DISPLAY');
  a.addPropertyWithValue('description', title || 'Erinnerung');
  a.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-want * 60));
  v.addSubcomponent(a);
}
function touch(v) {
  const now = ICAL.Time.fromJSDate(new Date(), true);
  v.updatePropertyWithValue('dtstamp', now);
  v.updatePropertyWithValue('last-modified', now);
  v.updatePropertyWithValue('sequence', (Number(v.getFirstPropertyValue('sequence')) || 0) + 1);
}
function applyFields(v, ev) {
  if (ev.title !== undefined) v.updatePropertyWithValue('summary', ev.title || '(Ohne Titel)');
  setText(v, 'location', ev.location);
  setText(v, 'description', ev.description);
  setReminder(v, ev.reminder, ev.title);
  touch(v);
}

function parseObject(ics) {
  let vcal;
  try { vcal = new ICAL.Component(ICAL.parse(ics)); } catch { throw fail('Der Termin ist beschädigt und kann nicht bearbeitet werden.', 422); }
  registerTimezones(vcal);
  const vevents = vcal.getAllSubcomponents('vevent');
  const master = vevents.find((v) => !v.hasProperty('recurrence-id')) || vevents[0];
  if (!master) throw fail('Kein Termin gefunden', 404);
  const uid = master.getFirstPropertyValue('uid');
  const exceptions = vevents.filter((v) => v !== master && v.hasProperty('recurrence-id') && v.getFirstPropertyValue('uid') === uid);
  const event = new ICAL.Event(master);
  for (const ex of exceptions) event.relateException(ex);
  return { vcal, master, exceptions, event, uid };
}

// Vorkommen einer Serie über den Wert finden, den expand() als "occurrence" geliefert hat
function searchOccurrence(event, occurrence) {
  if (!occurrence) throw fail('Das Vorkommen der Serie fehlt.');
  const it = event.iterator();
  let next, n = 0;
  while ((next = it.next()) && n++ < MAX_OCCURRENCES) {
    const s = next.toString();
    if (s === occurrence) return next;
    if (s.slice(0, 10) > String(occurrence).slice(0, 10) && n > 1) break;
  }
  throw fail('Dieses Vorkommen der Serie gibt es nicht mehr – bitte neu laden.', 409);
}
const findOccurrence = (event, occurrence) => limited(() => searchOccurrence(event, occurrence));

// Alle Zeitangaben, die sich auf Vorkommen beziehen (EXDATE, RDATE, RECURRENCE-ID), mit fn umrechnen
function convertInstances(parsed, fn) {
  for (const name of ['exdate', 'rdate']) {
    for (const old of parsed.master.getAllProperties(name)) {
      const vals = old.getValues();
      if (!vals.every((t) => t instanceof ICAL.Time)) continue; // RDATE mit Zeitspannen
      parsed.master.removeProperty(old);
      for (const t of vals.map(fn)) {
        const p = new ICAL.Property(name);
        p.resetType(t.isDate ? 'date' : 'date-time');
        p.setValue(t);
        if (isZoned(t)) p.setParameter('tzid', t.zone.tzid);
        parsed.master.addProperty(p);
      }
    }
  }
  for (const ex of parsed.exceptions) setTime(ex, 'recurrence-id', fn(ex.getFirstPropertyValue('recurrence-id')));
}

// Serienende (UNTIL) an die neue Lage der Serie anpassen, sonst fällt der letzte Termin weg
function convertUntil(master, fn) {
  const r = master.getFirstPropertyValue('rrule');
  if (!r?.until) return;
  r.until = fn(r.until);
  master.updatePropertyWithValue('rrule', r);
}
const toUtc = (t) => (isZoned(t) ? t.convertToZone(ICAL.Timezone.utcTimezone) : t);
function shiftUntil(master, oldStart, newStart, sec) {
  convertUntil(master, (u) => {
    if (u.isDate) return shifted(u, dayDiff(oldStart, newStart) * 86400);
    // In der Zeitzone der Serie verschieben, damit die Zeitumstellung nichts verfälscht
    return toUtc(shifted(isZoned(oldStart) ? u.convertToZone(oldStart.zone) : u, sec));
  });
}

// Alle Zeitangaben, die sich auf Vorkommen beziehen, um sec verschieben (wenn die Serie verschoben wird)
function shiftInstances(parsed, sec) {
  if (!sec) return;
  for (const name of ['exdate', 'rdate']) {
    for (const p of parsed.master.getAllProperties(name)) {
      const vals = p.getValues().map((t) => (t instanceof ICAL.Time ? shifted(t, sec) : t));
      p.setValues(vals);
    }
  }
  for (const ex of parsed.exceptions) {
    const p = ex.getFirstProperty('recurrence-id');
    p.setValue(shifted(p.getFirstValue(), sec));
  }
}

// Wird eine Serie auf andere Tage verschoben, die Tagesregeln (BYDAY, BYMONTHDAY, BYMONTH) mitziehen –
// sonst passt z. B. „jeden Dienstag“ nicht mehr zum neuen Beginn am Mittwoch.
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const dayDiff = (a, b) => Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86400_000);
function shiftRuleDays(master, oldStart, newStart) {
  const days = dayDiff(oldStart, newStart);
  const r = master.getFirstPropertyValue('rrule');
  if (!days || !r?.parts) return;
  const parts = { ...r.parts };
  if (parts.BYDAY) {
    parts.BYDAY = parts.BYDAY.map((d) => {
      const m = /^([+-]?\d*)(SU|MO|TU|WE|TH|FR|SA)$/.exec(String(d));
      if (!m) return d;
      if (m[1] && Math.abs(days) >= 7) return d; // „2. Dienstag“: Ordinalzahl nicht über Wochen hinweg umrechnen
      return m[1] + WEEKDAYS[(((WEEKDAYS.indexOf(m[2]) + days) % 7) + 7) % 7];
    });
  }
  if (parts.BYMONTHDAY) {
    const moved = parts.BYMONTHDAY.map((d) => Number(d) + days);
    if (moved.every((d) => d >= 1 && d <= 31)) parts.BYMONTHDAY = moved; else delete parts.BYMONTHDAY;
  }
  if (parts.BYMONTH && newStart.month !== oldStart.month) { delete parts.BYMONTH; delete parts.BYMONTHDAY; }
  r.parts = parts;
  master.updatePropertyWithValue('rrule', r);
}

const FREQ = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' };
function applyRepeat(parsed, ev) {
  if (ev.repeat === undefined) return;
  const { master, vcal } = parsed;
  const want = FREQ[ev.repeat] || null;
  const cur = master.getFirstPropertyValue('rrule');
  if ((cur?.freq || null) === want) return; // unverändert → RRULE mit allen Details behalten
  if (!want) {
    // Wiederholung entfernt: nur der erste Termin bleibt
    for (const n of ['rrule', 'rdate', 'exdate']) master.removeAllProperties(n);
    for (const ex of parsed.exceptions) vcal.removeSubcomponent(ex);
    return;
  }
  const r = cur ? new ICAL.Recur({ freq: want, interval: cur.interval, until: cur.until, count: cur.count, wkst: cur.wkst }) : new ICAL.Recur({ freq: want });
  master.updatePropertyWithValue('rrule', r);
}

// Ohne start/end bleibt die Zeit, wie sie ist (die Oberfläche schickt nur, was geändert wurde)
function patchSeries(parsed, ev, occurrence) {
  if (ev.start !== undefined) patchSeriesTimes(parsed, ev, occurrence);
  applyRepeat(parsed, ev);
  applyFields(parsed.master, ev);
}

function patchSeriesTimes(parsed, ev, occurrence) {
  const { master, event } = parsed;
  const { start, end } = formRange(ev);
  if (!event.isRecurring()) {
    setTimes(master, start, end);
  } else {
    // Bezug ist die angezeigte Zeit des Vorkommens (bei einer Ausnahme deren eigene Zeit, nicht die ursprüngliche)
    const occ = occurrence ? event.getOccurrenceDetails(findOccurrence(event, occurrence)).startDate : event.startDate;
    const oldStart = event.startDate;
    const dur = ev.allDay ? wallSec(end) - wallSec(start) : end.toUnixTime() - start.toUnixTime();
    if (!!ev.allDay === !!oldStart.isDate) {
      // Verschiebung des bearbeiteten Vorkommens auf die ganze Serie übertragen (in deren Zeitzone)
      const ns = !ev.allDay && !occ.isDate && occ.zone && occ.zone !== ICAL.Timezone.localTimezone && occ.zone.tzid !== 'floating' ? start.convertToZone(occ.zone) : start;
      const delta = wallSec(ns) - wallSec(occ);
      const s = shifted(oldStart, delta);
      setTimes(master, s, shifted(s, dur));
      shiftUntil(master, oldStart, s, delta);
      shiftRuleDays(master, oldStart, s);
      shiftInstances(parsed, delta);
    } else {
      // Wechsel ganztägig ⇄ mit Uhrzeit: Serienbeginn behalten, Uhrzeit aus dem Formular
      const convert = (t) => {
        const { year, month, day } = !t.isDate && (isZoned(t) || t.zone === ICAL.Timezone.utcTimezone) ? t.convertToZone(berlin()) : t;
        return ev.allDay ? ICAL.Time.fromData({ year, month, day, isDate: true })
          : ICAL.Time.fromData({ year, month, day, hour: start.hour, minute: start.minute, second: 0, isDate: false }, berlin());
      };
      const s = convert(oldStart);
      setTimes(master, s, shifted(s, dur));
      // Gelöschte und geänderte Einzeltermine mit umrechnen, sonst tauchen sie wieder auf bzw. verlieren ihre Änderung
      convertInstances(parsed, convert);
      convertUntil(master, (u) => toUtc(convert(u)));
    }
  }
}

function patchOccurrence(parsed, ev, occurrence) {
  const { vcal, master, event } = parsed;
  if (!event.isRecurring()) return patchSeries(parsed, ev);
  const occ = findOccurrence(event, occurrence);
  let ex = parsed.exceptions.find((x) => x.getFirstPropertyValue('recurrence-id').compare(occ) === 0);
  const known = !!ex;
  if (!ex) {
    ex = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
    for (const n of ['rrule', 'rdate', 'exdate', 'exrule', 'recurrence-id']) ex.removeAllProperties(n);
    setTime(ex, 'recurrence-id', occ);
    vcal.addSubcomponent(ex);
  }
  if (ev.start !== undefined) {
    const { start, end } = formRange(ev);
    setTimes(ex, start, end);
  } else if (!known) {
    const d = event.getOccurrenceDetails(occ);
    setTimes(ex, d.startDate, d.endDate);
  }
  applyFields(ex, ev);
}

function deleteOccurrence(parsed, occurrence) {
  const { vcal, master, event } = parsed;
  const occ = findOccurrence(event, occurrence);
  const p = new ICAL.Property('exdate');
  p.resetType(occ.isDate ? 'date' : 'date-time');
  p.setValue(occ.clone());
  if (isZoned(occ)) p.setParameter('tzid', occ.zone.tzid);
  master.addProperty(p);
  for (const ex of parsed.exceptions) if (ex.getFirstPropertyValue('recurrence-id').compare(occ) === 0) vcal.removeSubcomponent(ex);
  touch(master);
}

// Termin laden: liefert iCal und Funktionen zum Speichern/Löschen am Ursprungsort
async function loadObject(userId, id) {
  if (String(id).startsWith('local:')) {
    const row = db.prepare('SELECT * FROM local_events WHERE id = ? AND user_id = ?').get(String(id).slice(6), userId);
    if (!row) throw fail('Termin nicht gefunden', 404);
    return {
      calId: 'local', ics: row.ics,
      save: async (ics) => { db.prepare('UPDATE local_events SET ics = ? WHERE id = ?').run(ics, row.id); },
      remove: async () => { db.prepare('DELETE FROM local_events WHERE id = ?').run(row.id); },
    };
  }
  const [calId, urlB64, etag] = String(id).split('|');
  const { dav, calendar } = await resolveCalendar(userId, calId);
  const url = unb64(urlB64 || '');
  const objs = await dav.client.fetchCalendarObjects({ calendar, objectUrls: [url], urlFilter: () => true });
  const obj = objs.find((o) => o.data);
  if (!obj) throw fail('Termin nicht gefunden – bitte neu laden.', 404);
  return davObject(dav, calId, url, etag, obj.data);
}
function davObject(dav, calId, url, etag, data) {
  const check = (r, what) => {
    if (r && r.ok === false) throw fail(r.status === 412 ? 'Der Termin wurde zwischenzeitlich geändert – bitte neu laden.' : `${what} fehlgeschlagen (${r.status})`, r.status === 412 ? 409 : 502);
  };
  return {
    calId, ics: data,
    save: async (next) => check(await dav.client.updateCalendarObject({ calendarObject: { url, etag, data: next } }), 'Speichern'),
    remove: async () => check(await dav.client.deleteCalendarObject({ calendarObject: { url, etag } }), 'Löschen'),
  };
}

// scope: 'series' (ganze Serie bzw. Einzeltermin) oder 'occurrence' (nur dieses Vorkommen)
export async function updateEvent(userId, id, ev) {
  const obj = await loadObject(userId, id);
  const parsed = parseObject(obj.ics);
  const move = ev.calendarId && ev.calendarId !== obj.calId;
  if (ev.scope === 'occurrence') {
    if (move) throw fail('Nur die ganze Serie kann in einen anderen Kalender verschoben werden.');
    patchOccurrence(parsed, ev, ev.occurrence);
  } else {
    patchSeries(parsed, ev, ev.occurrence);
  }
  if (!ev.allDay) ensureBerlin(parsed.vcal);
  const ics = parsed.vcal.toString();
  if (move) {
    await createEvent(userId, ev.calendarId, { uid: parsed.uid, ics });
    await obj.remove();
    return;
  }
  await obj.save(ics);
}

export async function deleteEvent(userId, id, { scope, occurrence } = {}) {
  const obj = await loadObject(userId, id);
  if (scope === 'occurrence') {
    const parsed = parseObject(obj.ics);
    if (parsed.event.isRecurring()) {
      deleteOccurrence(parsed, occurrence);
      await obj.save(parsed.vcal.toString());
      return;
    }
  }
  await obj.remove();
}

// Vorhandenen Termin über seine UID finden – in allen Kalendern des Benutzers, denn eine Absage nennt keinen Kalender
// strict: Fehler eines CalDAV-Servers melden (Absage) statt dort nicht weiterzusuchen (neuer Termin)
async function findByUid(userId, uid, strict) {
  const row = db.prepare('SELECT id FROM local_events WHERE user_id = ? AND uid = ? ORDER BY id').get(userId, uid);
  if (row) return loadObject(userId, `local:${row.id}`);
  const filters = [{ 'comp-filter': { _attributes: { name: 'VCALENDAR' }, 'comp-filter': { _attributes: { name: 'VEVENT' },
    'prop-filter': { _attributes: { name: 'UID' }, 'text-match': { _attributes: { collation: 'i;octet' }, _text: uid } } } } }];
  for (const src of db.prepare('SELECT * FROM caldav WHERE user_id = ?').all(userId)) {
    let dav;
    try { dav = await davFor(src); } catch (e) { if (strict) throw e; console.warn('[caldav]', e.message); continue; }
    for (const calendar of dav.calendars) {
      let objs;
      try { objs = await dav.client.fetchCalendarObjects({ calendar, filters, urlFilter: () => true }); } catch (e) {
        if (strict) throw fail(`Der Kalender „${src.name}“ konnte nicht durchsucht werden: ${e.message}`, 502);
        console.warn('[caldav]', e.message); continue;
      }
      // text-match sucht Teilzeichenketten und manche Server filtern gar nicht → UID selbst vergleichen
      const o = objs.find((x) => { try { return x.data && parseObject(x.data).uid === uid; } catch { return false; } });
      if (o) return davObject(dav, `dav:${src.id}:${b64(calendar.url)}`, o.url, o.etag, o.data);
    }
  }
  return null;
}

const recurId = (v) => v.getFirstPropertyValue('recurrence-id');
const sameTime = (a, b) => (a.isDate || b.isDate ? a.toString().slice(0, 10) === b.toString().slice(0, 10) : a.compare(b) === 0);

// Termin aus .ics-Anhang übernehmen. Einladungen werden über ihre UID zugeordnet (iTIP, RFC 5546):
// Eine Aktualisierung ändert den vorhandenen Termin, eine Absage entfernt ihn.
// Ergebnis: { action: 'created' | 'updated' | 'cancelled' | 'unknown', title }
export async function importIcs(userId, calId, icsText) {
  let comp;
  try { comp = new ICAL.Component(ICAL.parse(icsText)); } catch { throw fail('Der Termin in dieser Nachricht ist beschädigt.', 422); }
  registerTimezones(comp);
  const method = String(comp.getFirstPropertyValue('method') || '').toUpperCase();
  if (['REPLY', 'COUNTER', 'REFRESH', 'DECLINECOUNTER'].includes(method)) throw fail('Diese Nachricht ist eine Rückmeldung zu einer Einladung und enthält keinen neuen Termin.');
  comp.removeAllProperties('method');
  // Jeder Termin (UID) wird ein eigenes Objekt, Serie und geänderte Einzeltermine bleiben zusammen
  const groups = new Map();
  for (const v of comp.getAllSubcomponents('vevent')) {
    let uid = v.getFirstPropertyValue('uid');
    if (!uid) { uid = `${crypto.randomUUID()}@mailbutsmart`; v.updatePropertyWithValue('uid', uid); }
    groups.set(uid, [...(groups.get(uid) || []), v]);
  }
  if (!groups.size) throw fail('Kein Termin in dieser Nachricht gefunden.');
  const base = comp.toJSON();
  let result;
  for (const [uid, vevents] of groups) {
    const jcal = [base[0], base[1], base[2].filter(([name]) => name !== 'vevent')];
    const next = new ICAL.Component(JSON.parse(JSON.stringify(jcal)));
    for (const v of vevents) next.addSubcomponent(new ICAL.Component(JSON.parse(JSON.stringify(v.toJSON()))));
    const action = await importOne(userId, calId, uid, next, method);
    result ||= { action, uid, title: vevents[0].getFirstPropertyValue('summary') || '' };
  }
  return { ...result, count: groups.size };
}

async function importOne(userId, calId, uid, next, method) {
  checkRules(next.toString());
  const incoming = next.getAllSubcomponents('vevent');
  const cancelled = (v) => method === 'CANCEL' || String(v.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';
  const whole = incoming.find((v) => !recurId(v));
  const old = await findByUid(userId, uid, cancelled(whole || incoming[0]));
  if (!old) {
    if (cancelled(whole || incoming[0])) return 'unknown'; // Absage für einen Termin, der nie übernommen wurde
    await createEvent(userId, calId, { uid, ics: next.toString() });
    return 'created';
  }
  if (whole && cancelled(whole)) { await old.remove(); return 'cancelled'; }

  const parsed = parseObject(old.ics);
  if (whole) {
    // Neue Fassung ersetzt die alte. Eigene Erinnerungen behalten, wenn die Einladung keine mitbringt
    if (!whole.getFirstSubcomponent('valarm')) {
      for (const a of parsed.master.getAllSubcomponents('valarm')) whole.addSubcomponent(new ICAL.Component(JSON.parse(JSON.stringify(a.toJSON()))));
    }
    await old.save(next.toString());
    return 'updated';
  }
  // Nur einzelne Termine der Serie geändert oder abgesagt
  const { vcal } = parsed;
  for (const v of incoming) {
    for (const ex of vcal.getAllSubcomponents('vevent')) if (recurId(ex) && sameTime(recurId(ex), recurId(v))) vcal.removeSubcomponent(ex);
    // Eine Absage bleibt als Ausnahme mit STATUS:CANCELLED stehen, expand() blendet sie aus
    if (cancelled(v)) v.updatePropertyWithValue('status', 'CANCELLED');
    vcal.addSubcomponent(new ICAL.Component(JSON.parse(JSON.stringify(v.toJSON()))));
  }
  for (const tz of next.getAllSubcomponents('vtimezone')) {
    const id = tz.getFirstPropertyValue('tzid');
    if (!vcal.getAllSubcomponents('vtimezone').some((x) => x.getFirstPropertyValue('tzid') === id)) vcal.addSubcomponent(tz);
  }
  if (vcal.getAllSubcomponents('vevent').every((v) => recurId(v) && cancelled(v))) await old.remove(); // nichts mehr übrig
  else await old.save(vcal.toString());
  return incoming.every(cancelled) ? 'cancelled' : 'updated';
}
