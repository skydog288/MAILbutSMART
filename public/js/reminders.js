// MAILbutSMART – Termin-Erinnerungen: Hinweis im Fenster und, wenn eingeschaltet, als Desktop-Benachrichtigung
// Läuft, solange MAILbutSMART in einem Tab geöffnet ist. Was hier geschlossen wird, verschwindet auch in den anderen Tabs.
import { get, h, icon, state, notify } from './util.js';

const RELOAD = 5 * 60_000, CHECK = 15_000, DAY = 86400_000;
const AHEAD = 15 * DAY;   // so weit im Voraus wird geladen – reicht für Erinnerungen bis zwei Wochen vorher
const FOREVER = 8.64e15;
let events = [], loadedAt = 0, loading = false, box, openCalendarView = () => {};
const cards = new Map(), notified = new Set();

const storeKey = () => `mbs.reminders.${state.me.id}`;
const read = () => { try { return JSON.parse(localStorage.getItem(storeKey())) || {}; } catch { return {}; } };
// until: bis wann Ruhe ist (Zeitstempel), ts zum Aufräumen alter Einträge
function mute(key, until) {
  const now = Date.now();
  const all = Object.fromEntries(Object.entries(read()).filter(([, v]) => now - v.ts < 60 * DAY));
  all[key] = { until, ts: now };
  localStorage.setItem(storeKey(), JSON.stringify(all));
}

const startOf = (e) => new Date(e.allDay ? `${e.start}T00:00` : e.start).getTime();
const endOf = (e) => (e.allDay ? new Date(`${e.end}T00:00`).getTime() + DAY : new Date(e.end).getTime());
const keyOf = (e) => [e.uid, e.occurrence || '', e.start, e.reminder].join('|');

// Fällig ab „x Minuten vorher“ bis zum Ende des Termins, bei langen Terminen höchstens einen Tag ab Beginn
export function isDue(e, now = Date.now()) {
  if (e.reminder == null) return false;
  const start = startOf(e);
  return now >= start - e.reminder * 60_000 && now < Math.min(Math.max(endOf(e), start + 60_000), start + DAY);
}

function when(e) {
  const start = startOf(e), min = Math.round((start - Date.now()) / 60_000);
  const day = new Date(start).toDateString() === new Date().toDateString() ? 'heute' : new Date(start).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
  const at = e.allDay ? `${day}, ganztägig` : `${day}, ${new Date(start).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
  if (e.allDay) return at;
  return `${at} · ${min > 90 ? `in ${Math.round(min / 60)} Stunden` : min > 1 ? `in ${min} Minuten` : min === 1 ? 'in 1 Minute' : min === 0 ? 'jetzt' : `läuft seit ${-min} Min.`}`;
}

function check() {
  const now = Date.now(), muted = read();
  const due = new Map(events.filter((e) => isDue(e, now)).map((e) => [keyOf(e), e]).filter(([k]) => !(muted[k]?.until > now)));
  for (const [k, c] of cards) if (!due.has(k)) { c.el.remove(); cards.delete(k); notified.delete(k); }
  for (const [k, e] of due) {
    if (cards.has(k)) cards.get(k).time.textContent = when(e);
    else show(k, e);
    if (document.hidden && !notified.has(k)) {
      notified.add(k);
      notify(e.title, [when(e), e.location].filter(Boolean).join('\n'), `mbs-termin-${k}`, openCalendarView);
    }
  }
}

function show(k, e) {
  if (!box?.isConnected) { box = h('div', { class: 'reminders', role: 'alert' }); document.body.append(box); }
  const done = (until) => { mute(k, until); check(); };
  const time = h('div', { class: 'small muted' }, when(e));
  const el = h('div', { class: 'reminder' }, icon('bell'),
    h('div', { class: 'grow' }, h('button', { class: 'title', title: 'Kalender öffnen', onclick: () => openCalendarView() }, e.title), time, e.location ? h('div', { class: 'small muted' }, e.location) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => done(FOREVER) }, 'Schließen'), h('button', { class: 'btn ghost small', onclick: () => done(Date.now() + 5 * 60_000) }, 'In 5 Minuten erinnern'))));
  box.append(el);
  cards.set(k, { el, time });
  if (!document.hidden) notified.add(k); // im sichtbaren Tab genügt der Hinweis im Fenster
}

async function load() {
  if (loading) return;
  loading = true;
  try {
    const now = Date.now();
    events = (await get(`/api/calendar/events?from=${new Date(now - DAY).toISOString()}&to=${new Date(now + AHEAD).toISOString()}`)).filter((e) => e.reminder != null);
  } catch { /* nächster Versuch in fünf Minuten, bis dahin gelten die bekannten Termine */ } finally { loading = false; loadedAt = Date.now(); }
  check();
}

export function startReminders(openCalendar) {
  openCalendarView = openCalendar;
  load();
  // Auch nach dem Aufwachen des Rechners: Stand prüfen und bei Bedarf neu laden
  setInterval(() => (Date.now() - loadedAt > RELOAD ? load() : check()), CHECK);
  for (const name of ['mbs:events-changed', 'mbs:calendars-changed']) window.addEventListener(name, load);
  window.addEventListener('storage', (e) => { if (e.key === storeKey()) check(); });
}
