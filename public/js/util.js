// MAILbutSMART – gemeinsame Helfer
export const state = { me: null, accounts: [], signatures: [] };

// ---------- API ----------
export async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', headers: { 'X-MBS': '1' }, credentials: 'same-origin', signal: opts.signal };
  if (opts.form) o.body = opts.form;
  else if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
  const r = await fetch(path, o);
  let data = null;
  try { data = await r.json(); } catch { /* leer */ }
  if (r.status === 401 && !/^\/api\/(login|me)(\/|$)/.test(path)) {
    // Ist etwas Ungesichertes offen, meldet man sich an Ort und Stelle neu an – danach geht es mit der Anfrage weiter
    if (!opts.again && await state.onExpired?.()) return api(path, { ...opts, again: true });
    location.reload(); throw new Error('Sitzung abgelaufen');
  }
  if (r.status === 403 && data?.code === 'totp_setup_required') { location.reload(); throw new Error(data.error); }
  if (!r.ok) throw new Error(data?.error || `Fehler ${r.status}`);
  return data;
}
export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: 'POST', body });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = (p, body) => api(p, { method: 'DELETE', body });
export const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// ---------- DOM ----------
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Icons (Linien-Icons im ITbutSMART-Stil) ----------
const P = {
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  draft: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  junk: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  archive: '<rect x="2.5" y="3.5" width="19" height="5" rx="1"/><path d="M4.5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8.5M10 12.5h4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12"/>',
  replyAll: '<path d="M7 14 2 9l5-5"/><path d="M12 14 7 9l5-5"/><path d="M7 9h9.5a5.5 5.5 0 0 1 0 11H14"/>',
  forward: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H12"/>',
  flag: '<path d="M4 22V4M4 4h13l-2.5 4.5L17 13H4"/>',
  read: '<path d="M21.5 9.5V19a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V9.5L12 3z"/><path d="m2.5 9.5 9.5 6 9.5-6"/>',
  unread: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/><circle cx="19" cy="5" r="3" fill="currentColor"/>',
  move: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m12 11 3 3-3 3M9 14h6"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  clip: '<path d="m21.4 11-8.6 8.6a5.7 5.7 0 0 1-8.1-8.1l8.6-8.6a3.8 3.8 0 0 1 5.4 5.4l-8.6 8.6a1.9 1.9 0 0 1-2.7-2.7l7.9-7.9"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  sign: '<path d="M3 17c3 0 4-8 7-8s1 8 4 8 3-4 4-4 2 2 3 2"/><path d="M3 21h18"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5a2.1 2.1 0 0 0-3-3L13 8 4.8 6.2 3.3 7.7l6.2 3.7-3 3-2.5-.4-1 1L6 17l1.9 2.9 1-1-.4-2.5 3-3 3.7 6.2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M14 5h5M5 19h5M15 5 9 19"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
  strike: '<path d="M4 12h16M16 6.5A4 4 0 0 0 12.5 5h-1a3.5 3.5 0 0 0 0 7h1a3.5 3.5 0 0 1 0 7h-1A4 4 0 0 1 8 17.5"/>',
  ul: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',
  ol: '<path d="M10 6h11M10 12h11M10 18h11M4 4.5h1.5V9M4 9h3M4 14.5c.5-.6 1.2-.9 1.8-.6.8.3.8 1.3.1 2L4 18h3"/>',
  alignL: '<path d="M3 6h18M3 10h11M3 14h18M3 18h11"/>',
  alignC: '<path d="M3 6h18M6.5 10h11M3 14h18M6.5 18h11"/>',
  alignR: '<path d="M3 6h18M10 10h11M3 14h18M10 18h11"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L12 20.6M7 21h14M5.5 13.5l6 6"/>',
  indent: '<path d="M3 6h18M11 10h10M11 14h10M3 18h18M3 9l4 3-4 3"/>',
  outdent: '<path d="M3 6h18M11 10h10M11 14h10M3 18h18M7 9l-4 3 4 3"/>',
  quote: '<path d="M7 7h4v5c0 3-2 5-4 5M14 7h4v5c0 3-2 5-4 5"/>',
  popout: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="1.5"/><rect x="3" y="14" width="18" height="7" rx="1.5"/><path d="M7 6.5h.01M7 17.5h.01"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  color: '<path d="M12 3 4 21M12 3l8 18M7 14h10"/>',
  highlight: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
};
export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', `i ${cls}`);
  s.innerHTML = P[name] || P.folder;
  return s;
}

// Logo: Chip mit Glühbirne (ITbutSMART) + Wortmarke
export function logo(word = ['MAIL', 'but', 'SMART']) {
  const wrap = h('div', { class: 'brand' });
  wrap.innerHTML = `<svg viewBox="0 0 48 48" aria-hidden="true">
    <defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFA54D"/><stop offset="1" stop-color="#F28C28"/></linearGradient></defs>
    <g stroke="#8FB8E8" stroke-width="2.2" stroke-linecap="round"><path d="M16 4v5M24 4v5M32 4v5M16 39v5M24 39v5M32 39v5M4 16h5M4 24h5M4 32h5M39 16h5M39 24h5M39 32h5"/></g>
    <rect x="9" y="9" width="30" height="30" rx="6" fill="#1F3A5F" stroke="#8FB8E8" stroke-width="2.2"/>
    <path d="M24 14.5a7 7 0 0 0-4.2 12.6c.8.6 1.2 1.5 1.2 2.4v.9h6v-.9c0-.9.4-1.8 1.2-2.4A7 7 0 0 0 24 14.5z" fill="url(#lg)"/>
    <path d="M21.2 33.6h5.6" stroke="#F28C28" stroke-width="2.2" stroke-linecap="round"/>
  </svg><span class="word">${esc(word[0])}<span class="but">${esc(word[1])}</span><span class="smart">${esc(word[2])}</span></span>`;
  return wrap;
}

// ---------- Avatare ----------
const AV_COLORS = ['#F28C28', '#8FB8E8', '#5FC9A4', '#E8A0B8', '#C3A6F5', '#F2C94C', '#7FD3E6', '#F59A7B'];
export function avatar(name, addr) {
  const src = (name || addr || '?').trim();
  const parts = src.replace(/[<>"@].*$/, '').split(/[\s.,_-]+/).filter(Boolean);
  const ini = ((parts[0]?.[0] || src[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  let n = 0; for (const c of (addr || src)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return h('div', { class: 'avatar', style: { background: AV_COLORS[n % AV_COLORS.length] } }, ini);
}

// ---------- Datum ----------
const D = (d) => (d instanceof Date ? d : new Date(d));
export function sameDay(a, b) { a = D(a); b = D(b); return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
export function listDate(d) {
  d = D(d); const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const diff = (startOfDay(now) - startOfDay(d)) / 86400000;
  if (diff < 7) return d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
}
export function longDate(d) { return D(d).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
export function startOfDay(d) { d = new Date(D(d)); d.setHours(0, 0, 0, 0); return d; }
export function addDays(d, n) { d = new Date(D(d)); d.setDate(d.getDate() + n); return d; }
export function startOfWeek(d) { d = startOfDay(d); const wd = (d.getDay() + 6) % 7; return addDays(d, -wd); }
export function groupLabel(d) {
  d = D(d); const now = new Date();
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diff <= 0) return 'Heute';
  if (diff === 1) return 'Gestern';
  if (d >= startOfWeek(now)) return 'Diese Woche';
  if (d >= addDays(startOfWeek(now), -7)) return 'Letzte Woche';
  if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()) return 'Diesen Monat';
  return d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
}
export function pad(n) { return String(n).padStart(2, '0'); }
export function localISO(d) { d = D(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
// Der Server rechnet Termine in deutscher Zeit – darum so übergeben, auch wenn der Rechner gerade in einer anderen Zeitzone ist
const BERLIN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export function berlinISO(d) { return BERLIN.format(D(d)).replace(' ', 'T'); }
export function localDate(d) { d = D(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function fmtSize(b) { if (b == null) return ''; if (b < 1024) return `${b} B`; if (b < 1048576) return `${Math.round(b / 1024)} KB`; return `${(b / 1048576).toFixed(1)} MB`; }

// ---------- Toasts ----------
export function toast(msg, type = 'ok', action) {
  let box = $('.toasts');
  if (!box) { box = h('div', { class: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: `toast ${type}` }, icon(type === 'error' ? 'alert' : type === 'info' ? 'info' : 'check'), h('span', {}, msg));
  if (action) t.append(h('button', { onclick: () => { action.fn(); t.remove(); } }, action.label));
  box.append(t);
  setTimeout(() => t.remove(), type === 'error' ? 7000 : action ? 6000 : 3200);
}
// Desktop-Benachrichtigung, wenn eingeschaltet und erlaubt. Chrome auf Android wirft beim Aufruf einen Fehler.
export function notify(title, body, tag, onclick) {
  if (!state.me?.settings.desktopNotify || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, icon: '/favicon.svg', tag });
    n.onclick = () => { window.focus(); n.close(); onclick?.(); };
  } catch { /* nicht unterstützt */ }
}
export const fail = (e) => toast(e.message || String(e), 'error');

// ---------- Menüs ----------
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
document.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
export function menu(anchorOrEvent, items) {
  closeMenu();
  const m = h('div', { class: 'menu' });
  const scroll = items.length > 12 ? h('div', { class: 'scroll' }) : m;
  if (scroll !== m) m.append(scroll);
  for (const it of items) {
    if (it === '-') scroll.append(h('hr'));
    else if (it.head) scroll.append(h('div', { class: 'head' }, it.head));
    else scroll.append(h('button', { class: it.danger ? 'danger' : '', style: it.indent ? { paddingLeft: `${10 + it.indent * 14}px` } : null, onclick: () => { closeMenu(); it.fn(); } }, it.icon ? icon(it.icon, 'sm') : null, it.label));
  }
  document.body.append(m);
  let x, y;
  if (anchorOrEvent.clientX !== undefined && anchorOrEvent.type === 'contextmenu') { x = anchorOrEvent.clientX; y = anchorOrEvent.clientY; }
  else { const r = (anchorOrEvent.currentTarget || anchorOrEvent).getBoundingClientRect(); x = r.left; y = r.bottom + 4; }
  const mr = m.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - mr.width - 8))}px`;
  m.style.top = `${Math.max(8, Math.min(y, innerHeight - mr.height - 8))}px`;
  openMenu = m;
  return m;
}

// ---------- Dialoge ----------
// dirty: liefert true, wenn etwas geändert wurde – dann fragen Esc, X, Klick daneben und tryClose() vor dem Verwerfen nach
export function dialog({ title, body, foot, wide = false, onClose, dirty }) {
  const ov = h('div', { class: 'overlay' });
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    ov.remove(); document.removeEventListener('keydown', onKey);
    try { onClose?.(); } catch (e) { console.error(e); }
  };
  const tryClose = once(async () => { if (!closed && (!dirty?.() || await discardBox())) close(); });
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.menu') && [...document.querySelectorAll('.overlay')].pop() === ov) { e.stopImmediatePropagation(); tryClose(); } };
  document.addEventListener('keydown', onKey);
  const d = h('div', { class: `dialog ${wide ? 'wide' : ''}` },
    h('div', { class: 'dialog-head' }, h('h3', {}, title), h('button', { type: 'button', class: 'icon-btn close-x', onclick: (e) => { e.stopPropagation(); tryClose(); }, title: 'Schließen (Esc)' }, icon('x'))),
    body, foot ? h('div', { class: 'dialog-foot' }, foot) : null);
  ov.append(d);
  let downOnOverlay = false;
  ov.addEventListener('mousedown', (e) => { downOnOverlay = e.target === ov; });
  ov.addEventListener('click', (e) => { if (e.target === ov && downOnOverlay) tryClose(); downOnOverlay = false; });
  document.body.append(ov);
  return { close, tryClose, el: d, get open() { return !closed; } };
}
export const discardBox = () => confirmBox('Die Änderungen sind noch nicht gespeichert. Trotzdem verwerfen?', { ok: 'Verwerfen', danger: true, title: 'Nicht gespeichert' });
export function confirmBox(text, { ok = 'OK', danger = false, title = 'Bitte bestätigen' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const okBtn = h('button', { class: `btn ${danger ? 'danger solid' : 'primary'}`, onclick: () => { done = true; d.close(); resolve(true); } }, ok);
    const d = dialog({ title, body: h('div', { class: 'dialog-body' }, text), foot: [h('button', { class: 'btn', onclick: () => d.close() }, 'Abbrechen'), okBtn], onClose: () => { if (!done) resolve(false); } });
    setTimeout(() => okBtn.focus(), 30);
  });
}
// Auswahl zwischen mehreren Aktionen – liefert den Wert der gewählten Schaltfläche oder null (abgebrochen)
export function choiceBox(text, choices, { title = 'Bitte auswählen' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const pick = (v) => { done = true; d.close(); resolve(v); };
    const btns = choices.map((c) => h('button', { class: `btn ${c.danger ? 'danger solid' : c.primary ? 'primary' : ''}`, onclick: () => pick(c.value) }, c.label));
    const d = dialog({ title, body: h('div', { class: 'dialog-body' }, text), foot: [h('button', { class: 'btn', onclick: () => d.close(), style: { marginRight: 'auto' } }, 'Abbrechen'), ...btns], onClose: () => { if (!done) resolve(null); } });
    setTimeout(() => btns[0]?.focus(), 30);
  });
}
// Eingegebene Link-Adresse vervollständigen: „www.example.de“ → „https://www.example.de“, „a@b.de“ → „mailto:a@b.de“
export function linkUrl(s) {
  s = String(s || '').trim();
  if (!s || /^[a-z]+:\/*$/i.test(s)) return ''; // nur „https://“ stehen gelassen
  if (/^(https?:\/\/|mailto:|tel:|sms:|cid:|ftps?:\/\/)/i.test(s) || s.startsWith('#')) return s;
  if (/^[^\s@/:]+@[^\s@/]+$/.test(s)) return `mailto:${s}`;
  return `https://${s.replace(/^\/+/, '')}`;
}
// Schaltfläche/Aktion gegen Doppelklick sperren: Ein zweiter Aufruf während des ersten tut nichts
export function once(fn) {
  let busy = false;
  return async (...a) => { if (busy) return; busy = true; try { return await fn(...a); } finally { busy = false; } };
}
export function promptBox(title, label, value = '') {
  return new Promise((resolve) => {
    let done = false;
    const inp = h('input', { class: 'input', value });
    const ok = () => { done = true; d.close(); resolve(inp.value.trim()); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    const d = dialog({ title, body: h('div', { class: 'dialog-body' }, h('label', { class: 'field' }, label, inp)), foot: [h('button', { class: 'btn', onclick: () => d.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: ok }, 'OK')], onClose: () => { if (!done) resolve(null); } });
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}

// ---------- Kleiner Rich-Text-Editor (Signaturen, Abwesenheit) ----------
export function richToolbar(getEditor, { full = false, onImage } = {}) {
  const ex = (cmd, val) => (e) => { e.preventDefault(); getEditor().focus(); document.execCommand(cmd, false, val); };
  const b = (ic, cmd, title, val) => h('button', { class: 'icon-btn', title, onmousedown: ex(cmd, val) }, icon(ic, 'sm'));
  const tb = h('div', { class: 'toolbar' });
  if (full) {
    const font = h('select', { title: 'Schriftart', onchange: (e) => { getEditor().focus(); document.execCommand('fontName', false, e.target.value); } },
      ...['Inter', 'Arial', 'Calibri', 'Georgia', 'Segoe UI', 'Times New Roman', 'Verdana', 'Courier New'].map((f) => h('option', { value: f }, f)));
    const size = h('select', { title: 'Schriftgröße', onchange: (e) => { getEditor().focus(); document.execCommand('fontSize', false, e.target.value); } },
      ...[['2', 'Klein'], ['3', 'Normal'], ['4', 'Groß'], ['5', 'Größer'], ['6', 'Riesig']].map(([v, l]) => h('option', { value: v, selected: v === '3' }, l)));
    tb.append(font, size, h('span', { class: 'sep' }));
  }
  tb.append(b('bold', 'bold', 'Fett (Strg+B)'), b('italic', 'italic', 'Kursiv (Strg+I)'), b('underline', 'underline', 'Unterstrichen (Strg+U)'));
  if (full) tb.append(b('strike', 'strikeThrough', 'Durchgestrichen'));
  const color = h('input', { type: 'color', value: '#1F3A5F', title: 'Schriftfarbe', oninput: (e) => { getEditor().focus(); document.execCommand('foreColor', false, e.target.value); } });
  tb.append(h('span', { class: 'sep' }), h('label', { class: 'icon-btn', title: 'Schriftfarbe', style: { position: 'relative' } }, icon('color', 'sm'), h('span', { style: { position: 'absolute', opacity: 0, inset: 0 } }, color)));
  if (full) {
    const hl = h('input', { type: 'color', value: '#FFF2A8', title: 'Hervorheben', oninput: (e) => { getEditor().focus(); document.execCommand('hiliteColor', false, e.target.value); } });
    tb.append(h('label', { class: 'icon-btn', title: 'Text hervorheben', style: { position: 'relative' } }, icon('highlight', 'sm'), h('span', { style: { position: 'absolute', opacity: 0, inset: 0 } }, hl)));
  }
  tb.append(h('span', { class: 'sep' }), b('ul', 'insertUnorderedList', 'Aufzählung'), b('ol', 'insertOrderedList', 'Nummerierung'));
  if (full) tb.append(b('outdent', 'outdent', 'Einzug verkleinern'), b('indent', 'indent', 'Einzug vergrößern'), b('quote', 'formatBlock', 'Zitat', 'blockquote'));
  tb.append(h('span', { class: 'sep' }), b('alignL', 'justifyLeft', 'Linksbündig'), b('alignC', 'justifyCenter', 'Zentriert'), b('alignR', 'justifyRight', 'Rechtsbündig'));
  tb.append(h('span', { class: 'sep' }), h('button', {
    class: 'icon-btn', title: 'Link einfügen (Strg+K)', onmousedown: async (e) => {
      e.preventDefault();
      const sel = window.getSelection(); const range = sel.rangeCount ? sel.getRangeAt(0) : null;
      const url = linkUrl(await promptBox('Link einfügen', 'Adresse (https://… oder mailto:…)', 'https://'));
      if (!url) return;
      getEditor().focus(); if (range) { sel.removeAllRanges(); sel.addRange(range); }
      if (range && !range.collapsed) document.execCommand('createLink', false, url);
      else document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url)}</a>`);
    },
  }, icon('link', 'sm')));
  if (onImage) {
    const file = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onImage(f); } });
    tb.append(h('button', { class: 'icon-btn', title: 'Bild einfügen', onmousedown: (e) => { e.preventDefault(); file.click(); } }, icon('image', 'sm')), file);
  }
  tb.append(b('eraser', 'removeFormat', 'Formatierung entfernen'));
  return tb;
}

export function fileToDataUrl(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}

// Bilder auf eine sinnvolle Größe verkleinern (für Signaturen und eingefügte Bilder)
export async function shrinkImage(file, maxW = 600) {
  if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return fileToDataUrl(file);
  const url = await fileToDataUrl(file);
  const img = await new Promise((r, no) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => no(new Error('Das Bild ist beschädigt und lässt sich nicht einfügen.')); i.src = url; });
  if (img.width <= maxW) return url;
  const c = document.createElement('canvas');
  c.width = maxW; c.height = Math.round(img.height * maxW / img.width);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88);
}

// Nur sichere Elemente aus eingefügtem/gespeichertem HTML übernehmen (Editor-Inhalt)
// holdRemote: externe Bilder nicht laden, sondern vormerken – releaseRemote() setzt sie vor dem Senden wieder ein
export function cleanHtml(html, { holdRemote = false } = {}) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  // <style> würde im Editor für die ganze Oberfläche gelten (fremdes CSS aus Newslettern o. Ä.) → entfernen
  doc.querySelectorAll('script,style,title,iframe,frame,frameset,object,embed,form,input,button,select,textarea,meta,link,base,svg,math').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((n) => {
    for (const a of [...n.attributes]) {
      if (/^on/i.test(a.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*(javascript|vbscript):/i.test(a.value))) n.removeAttribute(a.name);
    }
  });
  // Inline-Styles dürfen nicht aus dem Editor ausbrechen (Überlagerungen mit position:fixed o. Ä.)
  doc.querySelectorAll('[style]').forEach((n) => {
    if (/position\s*:\s*(fixed|sticky)|expression\s*\(|behavior\s*:|-moz-binding/i.test(n.getAttribute('style'))) {
      n.setAttribute('style', n.getAttribute('style').replace(/position\s*:\s*(fixed|sticky)/gi, 'position:static').replace(/expression\s*\(|behavior\s*:|-moz-binding/gi, ''));
    }
  });
  if (holdRemote) {
    doc.querySelectorAll('img[src]').forEach((n) => {
      const src = n.getAttribute('src');
      if (/^(data:|blob:|\/api\/)/i.test(src)) return;
      n.removeAttribute('src');
      if (src) n.setAttribute('data-mbs-src', src);
    });
    doc.querySelectorAll('[style]').forEach((n) => {
      // Über das CSS-Objekt statt Textsuche: Der Browser hat maskierte Schreibweisen dort schon aufgelöst
      const held = [...n.style].filter((p) => p.startsWith('--') || /(url|image-set|src)\(/i.test(n.style.getPropertyValue(p).replace(/url\(["']?data:/gi, '')))
        .map((p) => [p, n.style.getPropertyValue(p)]);
      if (!held.length) return;
      held.forEach(([p]) => n.style.removeProperty(p));
      n.setAttribute('data-mbs-style', held.map(([p, v]) => `${p}:${v}`).join(';'));
    });
  }
  return doc.body.firstChild.innerHTML;
}

// Kopie eines Editor-Inhalts mit den vorgemerkten externen Bildern. Die Kopie liegt in einem inaktiven Dokument,
// damit der Browser die Bilder auch dabei nicht lädt.
export function releaseRemote(root) {
  const c = document.implementation.createHTMLDocument('').importNode(root, true);
  c.querySelectorAll('[data-mbs-src]').forEach((n) => { n.setAttribute('src', n.getAttribute('data-mbs-src')); n.removeAttribute('data-mbs-src'); });
  c.querySelectorAll('[data-mbs-style]').forEach((n) => {
    n.setAttribute('style', [n.getAttribute('style')?.replace(/;\s*$/, ''), n.getAttribute('data-mbs-style')].filter(Boolean).join(';'));
    n.removeAttribute('data-mbs-style');
  });
  return c;
}

// ---------- Design umschalten (Navy ⇄ Blau/Weiß) ----------
export function isLightTheme() { return document.documentElement.getAttribute('data-theme') === 'outlook'; }
export function setTheme(name) {
  if (name === 'outlook') document.documentElement.setAttribute('data-theme', 'outlook');
  else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem('mbs.theme', name); } catch { /* ignorieren */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', name === 'outlook' ? '#0F6CBD' : '#0E1B2E');
  window.dispatchEvent(new CustomEvent('mbs:theme', { detail: name }));
}
export function themeToggle(extraClass = '') {
  const btn = h('button', { class: `icon-btn theme-btn ${extraClass}`, type: 'button', onclick: () => setTheme(isLightTheme() ? 'navy' : 'outlook') });
  const sync = () => {
    const light = isLightTheme();
    btn.replaceChildren(icon(light ? 'moon' : 'sun'));
    btn.title = light ? 'Dunkles Design (Navy)' : 'Helles Design (Blau/Weiß)';
    btn.setAttribute('aria-label', btn.title);
  };
  window.addEventListener('mbs:theme', sync);
  sync();
  return btn;
}
