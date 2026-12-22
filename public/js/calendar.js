// MAILbutSMART – Kalender (Tag / Arbeitswoche / Woche / Monat)
import { get, post, h, icon, toast, fail, dialog, confirmBox, choiceBox, startOfDay, addDays, startOfWeek, sameDay, pad, localISO, localDate, berlinISO, once } from './util.js';

const HOUR = 48; // Pixel je Stunde
const DOW = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const fmtTime = (d) => new Date(d).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

function reminderText(min) {
  const n = Math.abs(min), [v, one, many] = n && n % 1440 === 0 ? [n / 1440, 'Tag', 'Tage'] : n && n % 60 === 0 ? [n / 60, 'Stunde', 'Stunden'] : [n, 'Minute', 'Minuten'];
  return `${v} ${v === 1 ? one : many} ${min < 0 ? 'nach Beginn' : 'vorher'}`;
}

export class CalendarView {
  constructor() {
    this.date = startOfDay(new Date());
    this.mode = localStorage.getItem('mbs.calmode') || 'week';
    this.calendars = []; this.hidden = new Set(JSON.parse(localStorage.getItem('mbs.calhidden') || '[]'));
    this.events = [];
    this.build();
    window.addEventListener('mbs:calendars-changed', () => { if (this.loaded) this.loadCalendars().then(() => this.load()); });
  }

  build() {
    this.miniEl = h('div', { class: 'mini' });
    this.listEl = h('div', { class: 'cal-list' });
    this.titleEl = h('h2');
    this.segBtns = [['day', 'Tag'], ['workweek', 'Arbeitswoche'], ['week', 'Woche'], ['month', 'Monat']].map(([k, l]) => h('button', { onclick: () => this.setMode(k), 'data-k': k }, l));
    this.bodyEl = h('div', { class: 'week' });
    this.errEl = h('div', { class: 'cal-errors' });
    this.miniDate = new Date(this.date);
    this.el = h('div', { class: 'cal' },
      h('aside', { class: 'cal-side' },
        h('button', { class: 'btn primary', style: { width: '100%', justifyContent: 'center', height: '38px' }, onclick: () => this.editEvent(null, this.defaultStart()) }, icon('plus'), 'Neuer Termin'),
        this.miniEl, this.listEl),
      h('div', { class: 'cal-main' },
        h('div', { class: 'cal-bar' },
          h('button', { class: 'btn', onclick: () => { this.date = startOfDay(new Date()); this.miniDate = new Date(this.date); this.load(); } }, 'Heute'),
          h('button', { class: 'icon-btn', title: 'Zurück', onclick: () => this.shift(-1) }, icon('left')),
          h('button', { class: 'icon-btn', title: 'Weiter', onclick: () => this.shift(1) }, icon('right')),
          this.titleEl, h('span', { class: 'spacer' }),
          h('button', { class: 'icon-btn', title: 'Aktualisieren', onclick: () => this.load(true) }, icon('refresh')),
          h('div', { class: 'seg' }, this.segBtns)),
        this.errEl,
        this.bodyEl));
    document.addEventListener('keydown', (e) => {
      if (!this.el.isConnected || document.querySelector('.overlay') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
      if (e.key === 'ArrowLeft') this.shift(-1);
      else if (e.key === 'ArrowRight') this.shift(1);
      else if (e.key.toLowerCase() === 't') { this.date = startOfDay(new Date()); this.load(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); this.editEvent(null, this.defaultStart()); }
    });
  }

  async activate() {
    if (!this.loaded) { this.loaded = true; await this.loadCalendars(); }
    this.load();
    clearInterval(this.nowT); this.nowT = setInterval(() => this.placeNow(), 60_000);
  }

  async loadCalendars() {
    try { this.calendars = await get('/api/calendars'); } catch (e) { fail(e); this.calendars = [{ id: 'local', name: 'Mein Kalender', color: '#F28C28', source: 'Lokal' }]; }
    this.renderCalList();
  }

  color(calId) { return this.calendars.find((c) => c.id === calId)?.color || '#8FB8E8'; }

  renderCalList() {
    const groups = {};
    for (const c of this.calendars) (groups[c.source] ||= []).push(c);
    this.listEl.replaceChildren(...Object.entries(groups).flatMap(([src, cals]) => [
      h('h4', {}, src),
      ...cals.map((c) => c.error
        ? h('div', { class: 'cal-item err', title: c.error }, icon('alert', 'sm'), c.error)
        : h('div', { class: 'cal-item', onclick: () => { this.hidden.has(c.id) ? this.hidden.delete(c.id) : this.hidden.add(c.id); localStorage.setItem('mbs.calhidden', JSON.stringify([...this.hidden])); this.renderCalList(); this.render(); } },
          h('span', { class: 'sw', style: { borderColor: c.color, background: this.hidden.has(c.id) ? 'transparent' : c.color } }), h('span', {}, c.name))),
    ]), h('button', { class: 'btn ghost small', style: { marginTop: '12px' }, onclick: () => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'calendars' })) }, icon('plus', 'sm'), 'Kalender verbinden'));
  }

  setMode(m) { this.mode = m; localStorage.setItem('mbs.calmode', m); this.load(); }

  range() {
    if (this.mode === 'day') return [this.date, addDays(this.date, 1)];
    if (this.mode === 'workweek') { const s = startOfWeek(this.date); return [s, addDays(s, 5)]; }
    if (this.mode === 'week') { const s = startOfWeek(this.date); return [s, addDays(s, 7)]; }
    const first = new Date(this.date.getFullYear(), this.date.getMonth(), 1);
    const s = startOfWeek(first);
    return [s, addDays(s, 42)];
  }

  shift(n) {
    if (this.mode === 'month') this.date = new Date(this.date.getFullYear(), this.date.getMonth() + n, 1);
    else this.date = addDays(this.date, n * (this.mode === 'day' ? 1 : 7));
    this.miniDate = new Date(this.date);
    this.load();
  }

  defaultStart() {
    const d = new Date(); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1);
    if (!sameDay(this.date, new Date())) { const x = new Date(this.date); x.setHours(9, 0, 0, 0); return x; }
    return d;
  }

  async load() {
    this.segBtns.forEach((b) => b.classList.toggle('active', b.dataset.k === this.mode));
    const [from, to] = this.range();
    const opts = { month: 'long', year: 'numeric' };
    if (this.mode === 'day') this.titleEl.textContent = this.date.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    else if (this.mode === 'month') this.titleEl.textContent = this.date.toLocaleDateString('de-DE', opts);
    else { const e = addDays(to, -1); this.titleEl.textContent = from.getMonth() === e.getMonth() ? `${from.getDate()}.–${e.getDate()}. ${e.toLocaleDateString('de-DE', opts)}` : `${from.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} – ${e.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}`; }
    this.renderMini();
    const token = (this.tok = Symbol());
    this.render(); // sofort Raster zeigen
    try {
      const ev = await get(`/api/calendar/events?from=${from.toISOString()}&to=${to.toISOString()}&detail=1`);
      if (token !== this.tok) return;
      this.events = ev.events; this.render();
      this.errEl.replaceChildren(...ev.errors.map((x) => h('div', { class: 'banner' }, icon('alert'), `Termine aus „${x.name}“ fehlen gerade: ${x.error}`)));
    } catch (e) { if (token === this.tok) fail(e); }
  }

  changed() { this.load(); window.dispatchEvent(new Event('mbs:events-changed')); }

  visibleEvents() { return this.events.filter((e) => !this.hidden.has(e.calendarId)); }

  // ---------- Mini-Monat ----------
  renderMini() {
    const m = this.miniDate; const first = new Date(m.getFullYear(), m.getMonth(), 1); const s = startOfWeek(first);
    const [rf, rt] = this.range();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(s, i);
      cells.push(h('div', { class: `d ${d.getMonth() !== m.getMonth() ? 'other' : ''} ${sameDay(d, new Date()) ? 'today' : ''} ${d >= rf && d < rt && this.mode !== 'month' ? 'inrange' : ''}`, onclick: () => { this.date = d; this.miniDate = new Date(d); if (this.mode === 'month') this.mode = 'day'; this.load(); } }, d.getDate()));
    }
    this.miniEl.replaceChildren(
      h('div', { class: 'mini-head' }, h('button', { class: 'icon-btn', onclick: () => { this.miniDate = new Date(m.getFullYear(), m.getMonth() - 1, 1); this.renderMini(); } }, icon('left', 'sm')),
        m.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }),
        h('button', { class: 'icon-btn', onclick: () => { this.miniDate = new Date(m.getFullYear(), m.getMonth() + 1, 1); this.renderMini(); } }, icon('right', 'sm'))),
      h('div', { class: 'mini-grid' }, DOW.map((d) => h('div', { class: 'dow' }, d)), cells));
  }

  render() { this.mode === 'month' ? this.renderMonth() : this.renderWeek(); }

  evStyle(e) { const c = this.color(e.calendarId); return { background: `${c}2E`, borderLeftColor: c }; }

  // ---------- Wochen-/Tagesansicht ----------
  renderWeek() {
    const [from, to] = this.range();
    const days = []; for (let d = from; d < to; d = addDays(d, 1)) days.push(d);
    const cols = `56px repeat(${days.length}, 1fr)`;
    const evs = this.visibleEvents();
    const head = h('div', { class: 'week-head', style: { gridTemplateColumns: cols } }, h('div'),
      days.map((d) => h('div', { class: sameDay(d, new Date()) ? 'today' : '', style: { cursor: 'pointer' }, onclick: () => { this.date = d; this.mode = 'day'; this.load(); } }, d.toLocaleDateString('de-DE', { weekday: 'short' }), h('span', { class: 'num' }, d.getDate()))));
    const allday = h('div', { class: 'allday-row', style: { gridTemplateColumns: cols } }, h('div', {}, 'ganzt.'),
      days.map((d) => h('div', { ondblclick: () => this.editEvent(null, d, true) }, evs.filter((e) => e.allDay && localDate(d) >= e.start.slice(0, 10) && localDate(d) <= e.end.slice(0, 10)).map((e) =>
        h('div', { class: 'ev-chip', style: this.evStyle(e), title: e.title, onclick: () => this.editEvent(e) }, e.title)))));
    const hours = h('div', { class: 'hours' }, Array.from({ length: 24 }, (_, i) => h('div', {}, i ? `${pad(i)}:00` : '')));
    const grid = h('div', { class: 'week-grid', style: { gridTemplateColumns: cols, height: `${24 * HOUR}px` } }, hours);
    this.dayCols = [];
    for (const d of days) {
      const col = h('div', { class: `daycol ${sameDay(d, new Date()) ? 'today' : ''}` });
      col.addEventListener('dblclick', (e) => {
        if (e.target !== col) return;
        const y = e.offsetY; const mins = Math.floor(y / HOUR * 2) * 30;
        const s = new Date(d); s.setMinutes(mins); this.editEvent(null, s);
      });
      col.addEventListener('click', (e) => {
        if (e.target !== col || this.mode === 'day') return;
      });
      const dayEvs = evs.filter((e) => !e.allDay && new Date(e.start) < addDays(d, 1) && new Date(e.end) > d)
        .map((e) => ({ e, s: Math.max(0, (new Date(e.start) - d) / 60000), en: Math.min(1440, (new Date(e.end) - d) / 60000) }))
        .sort((a, b) => a.s - b.s || b.en - a.en);
      // Überlappungen nebeneinander anordnen
      const lanes = []; const clusters = []; let cluster = null, clusterEnd = -1;
      for (const it of dayEvs) {
        if (it.s >= clusterEnd) { cluster = []; clusters.push(cluster); clusterEnd = it.en; lanes.length = 0; }
        let lane = lanes.findIndex((end) => end <= it.s);
        if (lane < 0) { lane = lanes.length; lanes.push(it.en); } else lanes[lane] = it.en;
        it.lane = lane; cluster.push(it); clusterEnd = Math.max(clusterEnd, it.en);
      }
      for (const cl of clusters) { const n = Math.max(...cl.map((x) => x.lane)) + 1; cl.forEach((x) => { x.n = n; }); }
      for (const it of dayEvs) {
        const height = Math.max(20, (it.en - it.s) / 60 * HOUR - 2);
        col.append(h('div', {
          class: 'ev', title: `${it.e.title}\n${fmtTime(it.e.start)}–${fmtTime(it.e.end)}${it.e.location ? `\n${it.e.location}` : ''}`,
          style: { ...this.evStyle(it.e), top: `${it.s / 60 * HOUR + 1}px`, height: `${height}px`, left: `calc(${(it.lane / it.n) * 100}% + 2px)`, width: `calc(${100 / it.n}% - 4px)` },
          onclick: () => this.editEvent(it.e),
        }, h('div', { class: 't' }, it.e.recurring ? '↻ ' : '', it.e.title), height > 34 ? h('div', { class: 's' }, `${fmtTime(it.e.start)}–${fmtTime(it.e.end)}${it.e.location ? ` · ${it.e.location}` : ''}`) : null));
      }
      grid.append(col); this.dayCols.push({ d, col });
    }
    // Beim Aktualisieren und Blättern an der Stelle bleiben, zu der man gescrollt hat
    const body = h('div', { class: 'week-body', onscroll: () => { if (body.isConnected) this.scrollPos = body.scrollTop; } }, grid);
    const pos = this.scrollPos ?? 7 * HOUR - 10;
    this.bodyEl.className = 'week';
    this.bodyEl.replaceChildren(head, allday, body);
    this.placeNow();
    body.scrollTop = pos;
    requestAnimationFrame(() => { if (body.isConnected && body.scrollTop !== pos && this.scrollPos !== body.scrollTop) body.scrollTop = pos; });
  }

  placeNow() {
    if (!this.dayCols) return;
    document.querySelectorAll('.nowline').forEach((n) => n.remove());
    const now = new Date();
    const c = this.dayCols.find((x) => sameDay(x.d, now));
    if (c) c.col.append(h('div', { class: 'nowline', style: { top: `${(now.getHours() * 60 + now.getMinutes()) / 60 * HOUR}px` } }));
  }

  // ---------- Monatsansicht ----------
  renderMonth() {
    this.dayCols = null;
    const [from] = this.range();
    const evs = this.visibleEvents();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(from, i);
      const ds = localDate(d);
      const list = evs.filter((e) => (e.allDay ? ds >= e.start.slice(0, 10) && ds <= e.end.slice(0, 10) : sameDay(e.start, d) || (new Date(e.start) < d && new Date(e.end) > d)))
        .sort((a, b) => (b.allDay - a.allDay) || a.start.localeCompare(b.start));
      const max = 3;
      const cell = h('div', { class: `mcell ${d.getMonth() !== this.date.getMonth() ? 'other' : ''} ${sameDay(d, new Date()) ? 'today' : ''}`, ondblclick: (e) => { if (e.target === cell) { const s = new Date(d); s.setHours(9); this.editEvent(null, s); } } },
        h('span', { class: 'dn', style: { cursor: 'pointer' }, onclick: () => { this.date = d; this.mode = 'day'; this.load(); } }, d.getDate() === 1 ? d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' }) : d.getDate()),
        list.slice(0, max).map((e) => h('div', { class: 'ev-chip', style: this.evStyle(e), title: e.title, onclick: () => this.editEvent(e) }, e.allDay ? '' : `${fmtTime(e.start)} `, e.title)),
        list.length > max ? h('div', { class: 'more', onclick: () => { this.date = d; this.mode = 'day'; this.load(); } }, `+${list.length - max} weitere`) : null);
      cells.push(cell);
    }
    this.bodyEl.className = 'month';
    this.bodyEl.replaceChildren(h('div', { class: 'month-head' }, ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'].map((x) => h('div', {}, x))), h('div', { class: 'month-grid' }, cells));
  }

  // ---------- Termin-Dialog ----------
  editEvent(ev, start, allDayDefault = false) {
    const isNew = !ev;
    const cals = this.calendars.filter((c) => !c.error && !c.readOnly);
    const lastCal = localStorage.getItem('mbs.lastcal');
    const s0 = ev ? new Date(ev.allDay ? ev.start + 'T00:00' : ev.start) : new Date(start);
    const e0 = ev ? new Date(ev.allDay ? ev.end + 'T00:00' : ev.end) : new Date(s0.getTime() + 3600_000);
    // Werte, die der Dialog nicht kennt (z. B. 10 Minuten vorher), als eigenen Eintrag anbieten – sonst gingen sie beim Speichern verloren
    const keepReminder = ev?.reminder != null && !['0', '5', '15', '30', '60', '1440'].includes(String(ev.reminder)) ? String(ev.reminder) : null;
    const keepRepeat = ev?.rrule && !['daily', 'weekly', 'monthly', 'yearly'].includes(ev.rrule.toLowerCase()) ? ev.rrule.toLowerCase() : null;
    const f = {
      title: h('input', { class: 'input', placeholder: 'Titel hinzufügen', value: ev?.title || '', style: { fontSize: '16px', height: '42px' } }),
      calendar: h('select', { class: 'input' }, cals.map((c) => h('option', { value: c.id, selected: ev ? c.id === ev.calendarId : c.id === (lastCal && cals.some((x) => x.id === lastCal) ? lastCal : cals[0]?.id) }, `${c.name} · ${c.source}`))),
      allDay: h('input', { type: 'checkbox', checked: ev ? ev.allDay : allDayDefault }),
      sd: h('input', { class: 'input', type: 'date', value: localDate(s0) }),
      st: h('input', { class: 'input', type: 'time', value: `${pad(s0.getHours())}:${pad(s0.getMinutes())}`, step: 900 }),
      ed: h('input', { class: 'input', type: 'date', value: localDate(ev?.allDay ? e0 : e0) }),
      et: h('input', { class: 'input', type: 'time', value: `${pad(e0.getHours())}:${pad(e0.getMinutes())}`, step: 900 }),
      location: h('input', { class: 'input', placeholder: 'Ort oder Besprechungslink', value: ev?.location || '' }),
      repeat: h('select', { class: 'input' }, [['', 'Keine Wiederholung'], ['daily', 'Täglich'], ['weekly', 'Wöchentlich'], ['monthly', 'Monatlich'], ['yearly', 'Jährlich'],
        ...(keepRepeat ? [[keepRepeat, 'Eigene Wiederholung (beibehalten)']] : [])].map(([v, l]) => h('option', { value: v, selected: (ev?.rrule || '').toLowerCase() === v }, l))),
      reminder: h('select', { class: 'input' }, [['', 'Keine Erinnerung'], ['0', 'Zum Termin'], ['5', '5 Minuten vorher'], ['15', '15 Minuten vorher'], ['30', '30 Minuten vorher'], ['60', '1 Stunde vorher'], ['1440', '1 Tag vorher'],
        ...(keepReminder ? [[keepReminder, reminderText(ev.reminder)]] : [])].map(([v, l]) => h('option', { value: v, selected: String(ev?.reminder ?? (isNew ? '15' : '')) === v }, l))),
      description: h('textarea', { class: 'input', placeholder: 'Beschreibung', rows: 4 }, ev?.description || ''),
    };
    const timeEls = [f.st, f.et];
    const syncAllDay = () => timeEls.forEach((x) => { x.style.display = f.allDay.checked ? 'none' : ''; });
    syncAllDay();
    f.allDay.addEventListener('change', () => {
      syncAllDay();
      // Aus einem ganztägigen wird ein Termin mit Uhrzeit: 0–0 Uhr wäre kein gültiger Zeitraum
      if (!f.allDay.checked && endVal() <= startVal()) { f.st.value = '09:00'; f.et.value = '10:00'; f.ed.value = f.sd.value; dur = endVal() - startVal(); }
    });
    // Neue ganztägige Termine ohne Erinnerung – „15 Minuten vorher“ wäre 23:45 Uhr am Vorabend
    if (isNew) {
      f.reminder.addEventListener('change', () => { f.reminder.dataset.touched = 1; });
      const preset = () => { if (!f.reminder.dataset.touched) f.reminder.value = f.allDay.checked ? '' : '15'; };
      f.allDay.addEventListener('change', preset); preset();
    }
    // Ende mitziehen, wenn Beginn verschoben wird
    let dur = e0 - s0;
    const startVal = () => new Date(`${f.sd.value}T${f.st.value || '00:00'}`);
    const endVal = () => new Date(`${f.ed.value}T${f.et.value || '00:00'}`);
    const times = () => (f.allDay.checked ? [f.sd.value, f.ed.value] : [f.sd.value, f.st.value, f.ed.value, f.et.value]).join() + f.allDay.checked;
    const times0 = times();
    [f.sd, f.st].forEach((x) => x.addEventListener('change', () => { const ne = new Date(startVal().getTime() + dur); f.ed.value = localDate(ne); f.et.value = `${pad(ne.getHours())}:${pad(ne.getMinutes())}`; }));
    [f.ed, f.et].forEach((x) => x.addEventListener('change', () => { dur = endVal() - startVal(); }));
    const err = h('div', { class: 'err' });

    const save = once(async () => {
      err.textContent = '';
      const allDay = f.allDay.checked;
      const data = {
        title: f.title.value.trim() || '(Ohne Titel)', calendarId: f.calendar.value, allDay,
        location: f.location.value.trim(), description: f.description.value, repeat: f.repeat.value, reminder: f.reminder.value, uid: ev?.uid,
      };
      const s = startVal(), e = endVal();
      if (isNaN(s) || isNaN(e)) { err.textContent = 'Bitte Datum und Uhrzeit vollständig angeben.'; return; }
      if ((isNew || times() !== times0) && (allDay ? f.ed.value < f.sd.value : e <= s)) { err.textContent = 'Das Ende muss nach dem Beginn liegen.'; return; }
      Object.assign(data, allDay ? { start: f.sd.value, end: f.ed.value } : { start: berlinISO(s), end: berlinISO(e) });
      if (!isNew) {
        // Nur schicken, was geändert wurde: Sonst überschriebe z. B. der Text eines Einzeltermins den der ganzen Serie
        if (times() === times0) { delete data.start; delete data.end; }
        if (data.title === ev.title) delete data.title;
        if (data.location === ev.location) delete data.location;
        if (data.description === ev.description) delete data.description;
        if (data.reminder === String(ev.reminder ?? '')) delete data.reminder;
        if (keepRepeat && data.repeat === keepRepeat) delete data.repeat;
      }
      let scope = 'series';
      if (!isNew && ev.recurring) {
        scope = await choiceBox('Dies ist ein Serientermin. Was möchtest du ändern?', [
          { value: 'occurrence', label: 'Nur diesen Termin', primary: true }, { value: 'series', label: 'Die ganze Serie' }], { title: 'Serientermin ändern' });
        if (!scope) return;
        if (scope === 'occurrence' && data.calendarId !== ev.calendarId) { err.textContent = 'Nur die ganze Serie kann in einen anderen Kalender verschoben werden.'; return; }
      }
      localStorage.setItem('mbs.lastcal', data.calendarId);
      try {
        if (isNew) await post('/api/calendar/events', data);
        else await post('/api/calendar/events/update', { ...data, id: ev.id, occurrence: ev.occurrence, scope });
        d.close(); toast(isNew ? 'Termin angelegt' : 'Termin gespeichert'); this.changed();
      } catch (e) { err.textContent = e.message; }
    });
    const remove = once(async () => {
      let scope = 'series';
      if (ev.recurring) {
        scope = await choiceBox(`„${ev.title}“ ist ein Serientermin. Was möchtest du löschen?`, [
          { value: 'occurrence', label: 'Nur diesen Termin', danger: true }, { value: 'series', label: 'Die ganze Serie', danger: true }], { title: 'Serientermin löschen' });
        if (!scope) return;
      } else if (!await confirmBox(`Termin „${ev.title}“ löschen?`, { ok: 'Löschen', danger: true })) return;
      try { await post('/api/calendar/events/delete', { id: ev.id, occurrence: ev.occurrence, scope }); d.close(); toast(scope === 'occurrence' ? 'Termin aus der Serie gelöscht' : 'Termin gelöscht'); this.changed(); } catch (e) { fail(e); }
    });
    const values = () => JSON.stringify(Object.values(f).map((x) => (x.type === 'checkbox' ? x.checked : x.value)));
    const values0 = values();
    const d = dialog({
      dirty: () => values() !== values0,
      title: isNew ? 'Neuer Termin' : 'Termin bearbeiten',
      body: h('div', { class: 'dialog-body stack' },
        f.title,
        ev?.recurring ? h('div', { class: 'banner' }, icon('refresh'), 'Serientermin – beim Speichern wählst du, ob nur dieser Termin oder die ganze Serie geändert wird.') : null,
        h('label', { class: 'field' }, 'Kalender', f.calendar),
        h('label', { class: 'check' }, f.allDay, 'Ganztägig'),
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Beginn', h('div', { class: 'row' }, f.sd, f.st)), h('label', { class: 'field' }, 'Ende', h('div', { class: 'row' }, f.ed, f.et))),
        h('label', { class: 'field' }, 'Ort', f.location),
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Wiederholung', f.repeat), h('label', { class: 'field' }, 'Erinnerung', f.reminder)),
        h('label', { class: 'field' }, 'Beschreibung', f.description), err),
      foot: [!isNew ? h('button', { class: 'btn danger', onclick: remove, style: { marginRight: 'auto' } }, icon('trash', 'sm'), 'Löschen') : null,
        h('button', { class: 'btn', onclick: () => d.tryClose() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: save }, 'Speichern')],
    });
    d.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); });
    setTimeout(() => f.title.focus(), 40);
    if (!cals.length) err.textContent = 'Kein beschreibbarer Kalender verfügbar.';
  }
}
