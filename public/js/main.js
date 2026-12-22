// MAILbutSMART – Start, Anmeldung, App-Rahmen
import { api, get, post, h, $, icon, logo, avatar, menu, state, toast, fail, themeToggle, notify } from './util.js';
import { MailView } from './mail.js';
import { CalendarView } from './calendar.js';
import { startReminders } from './reminders.js';
import { saveOpenDrafts, hasOpenDrafts } from './compose.js';
import { openSettings } from './settings.js';

const root = document.getElementById('root');

async function boot() {
  const { needsSetup, ldap } = await get('/api/setup-status');
  if (needsSetup) return renderSetup();
  state.ldap = ldap;
  try { state.me = await api('/api/me'); } catch { return renderLogin(); }
  if (state.me.mustSetupTotp) return renderTotpSetup();
  await startApp();
}

// ---------- Ersteinrichtung ----------
function renderSetup() {
  const err = h('div', { class: 'err' });
  const f = { setupToken: h('input', { class: 'input', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', style: { fontFamily: 'monospace', letterSpacing: '1px' } }), displayName: h('input', { class: 'input', placeholder: 'z. B. Max Mustermann' }), username: h('input', { class: 'input', autocomplete: 'username' }), password: h('input', { class: 'input', type: 'password', autocomplete: 'new-password' }), password2: h('input', { class: 'input', type: 'password', autocomplete: 'new-password' }) };
  const submit = async (e) => {
    e.preventDefault(); err.textContent = '';
    if (f.password.value !== f.password2.value) { err.textContent = 'Die Passwörter stimmen nicht überein.'; return; }
    try { await post('/api/setup', { setupToken: f.setupToken.value, displayName: f.displayName.value, username: f.username.value, password: f.password.value }); location.reload(); } catch (e2) { err.textContent = e2.message; }
  };
  root.replaceChildren(h('div', { class: 'auth' }, themeToggle('auth-theme'), h('form', { class: 'auth-card stack', onsubmit: submit },
    logo(), h('h2', {}, 'Ersteinrichtung – Administrator anlegen'),
    h('label', { class: 'field' }, 'Einrichtungscode', f.setupToken),
    h('div', { class: 'small muted' }, 'Der Code steht im Container-Log, z. B. mit „docker logs mailbutsmart“ oder in Dockhand unter Logs.'),
    h('label', { class: 'field' }, 'Anzeigename', f.displayName),
    h('label', { class: 'field' }, 'Benutzername', f.username),
    h('label', { class: 'field' }, 'Passwort (mind. 10 Zeichen)', f.password),
    h('label', { class: 'field' }, 'Passwort wiederholen', f.password2),
    err, h('button', { class: 'btn primary' }, 'Einrichten'),
    h('div', { class: 'auth-foot' }, 'ITbutSMART · Lösungen statt Meetings'))));
  f.setupToken.focus();
}

// ---------- Pflicht-Einrichtung der Zwei-Faktor-Anmeldung ----------
async function renderTotpSetup() {
  const err = h('div', { class: 'err' });
  const code = h('input', { class: 'input', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123 456', maxlength: 8 });
  const qrBox = h('div', { style: { display: 'grid', justifyItems: 'center', gap: '8px' } }, h('span', { class: 'spinner' }));
  const btn = h('button', { class: 'btn primary' }, 'Aktivieren und fortfahren');
  const submit = async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try { await post('/api/me/totp/enable', { token: code.value }); location.reload(); } catch (e2) { err.textContent = e2.message; btn.disabled = false; code.select(); }
  };
  root.replaceChildren(h('div', { class: 'auth' }, themeToggle('auth-theme'), h('form', { class: 'auth-card stack', onsubmit: submit, style: { width: 'min(440px, 92vw)' } },
    logo(), h('h2', { style: { marginBottom: '4px' } }, 'Zwei-Faktor-Anmeldung einrichten'),
    h('div', { class: 'small muted', style: { textAlign: 'center' } }, state.me.isAdmin
      ? 'Für Administratoren ist die Zwei-Faktor-Anmeldung Pflicht. Richte sie jetzt einmalig ein.'
      : 'Dein Administrator hat die Zwei-Faktor-Anmeldung für dein Konto verpflichtend gemacht.'),
    h('div', { class: 'small' }, '1. QR-Code mit einer Authenticator-App scannen (z. B. Bitwarden, Microsoft oder Google Authenticator, 2FAS):'),
    qrBox,
    h('label', { class: 'field' }, '2. Angezeigten 6-stelligen Code eingeben', code),
    err, btn,
    h('button', { type: 'button', class: 'btn ghost', style: { justifyContent: 'center' }, onclick: async () => { await post('/api/logout'); location.reload(); } }, 'Abmelden'))));
  try {
    const r = await post('/api/me/totp/setup');
    qrBox.replaceChildren(h('img', { class: 'qr', src: r.qr, alt: 'QR-Code', style: { width: '200px' } }),
      h('div', { class: 'small muted' }, 'Manuell: ', h('code', { style: { userSelect: 'all', color: 'var(--text)' } }, r.secret)));
    code.focus();
  } catch (e) { qrBox.replaceChildren(h('div', { class: 'err' }, e.message)); }
}

// ---------- Anmeldung ----------
// Felder und Ablauf (mit Bestätigungscode) – für die Anmeldeseite und für die erneute Anmeldung nach Ablauf der Sitzung
function loginForm({ username = '', done }) {
  const err = h('div', { class: 'err' });
  const user = h('input', { class: 'input', autocomplete: 'username', autofocus: true, value: username, readonly: !!username });
  const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const code = h('input', { class: 'input', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123 456', maxlength: 8 });
  const codeRow = h('label', { class: 'field hidden' }, 'Bestätigungscode aus der Authenticator-App', code);
  const btn = h('button', { class: 'btn primary' }, 'Anmelden');
  const submit = async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try {
      const r = await post('/api/login', { username: user.value, password: pass.value, totp: codeRow.classList.contains('hidden') ? undefined : code.value });
      if (r.needTotp) { codeRow.classList.remove('hidden'); code.focus(); btn.disabled = false; return; }
      await done(r);
    } catch (e2) { err.textContent = e2.message; btn.disabled = false; }
  };
  setTimeout(() => (username ? pass : user).focus(), 50);
  return { submit, fields: [h('label', { class: 'field' }, state.ldap ? 'Benutzername (Windows-Anmeldung oder lokales Konto)' : 'Benutzername', user),
    h('label', { class: 'field' }, 'Passwort', pass), codeRow, err, btn] };
}
function renderLogin() {
  // Bei Pflicht-2FA ohne Einrichtung führt der Neustart direkt zur Einrichtung
  const { submit, fields } = loginForm({ done: () => location.reload() });
  root.replaceChildren(h('div', { class: 'auth' }, themeToggle('auth-theme'), h('form', { class: 'auth-card stack', onsubmit: submit },
    logo(), h('h2', {}, 'Melde dich an, um fortzufahren'), ...fields,
    h('div', { class: 'auth-foot' }, 'ITbutSMART · Lösungen statt Meetings'))));
}

// Sitzung abgelaufen, während etwas Ungesichertes offen ist: Anmeldung über die Seite legen (blickdicht, denn abgemeldet
// ist abgemeldet) und danach weiterarbeiten. Liefert false, wenn nichts offen ist – dann wird einfach neu geladen.
let relogin = null;
state.onExpired = () => {
  if (relogin) return relogin;
  if (!hasOpenDrafts() && !document.querySelector('.overlay')) return false;
  relogin = new Promise((resolve) => {
    const { submit, fields } = loginForm({ username: state.me.username, done: async (r) => {
      if (r.mustSetupTotp) return location.reload();
      ov.remove(); relogin = null; resolve(true);
    } });
    const ov = h('div', { class: 'auth relogin', onkeydown: (e) => e.stopPropagation() }, h('form', { class: 'auth-card stack', onsubmit: submit },
      logo(), h('h2', {}, 'Deine Sitzung ist abgelaufen'), h('div', { class: 'small muted' }, 'Melde dich wieder an. Was du gerade geschrieben hast, bleibt erhalten.'), ...fields,
      h('button', { type: 'button', class: 'btn ghost', style: { justifyContent: 'center' }, onclick: () => location.reload() }, 'Verwerfen und zur Anmeldeseite')));
    document.body.append(ov);
  });
  return relogin;
};

// ---------- App ----------
let current = null;
const views = {};

export async function reloadAccounts() {
  state.accounts = await get('/api/accounts');
  state.signatures = await get('/api/signatures');
}

async function startApp() {
  await reloadAccounts();
  const viewBox = h('div', { class: 'view' });
  const tabs = {
    mail: h('button', { onclick: () => show('mail') }, icon('mail'), h('span', {}, 'E-Mail')),
    calendar: h('button', { onclick: () => show('calendar') }, icon('calendar'), h('span', {}, 'Kalender')),
  };
  const search = h('input', { placeholder: 'Suchen', id: 'globalSearch' });
  const meBtn = h('button', { class: 'me-btn', title: state.me.displayName, onclick: (e) => menu(e, [
    { head: `${state.me.displayName} (${state.me.username})` },
    { label: 'Einstellungen', icon: 'gear', fn: () => openSettings() },
    ...(state.me.isAdmin ? [{ label: 'Benutzerverwaltung', icon: 'users', fn: () => openSettings('users') }] : []),
    '-',
    { label: 'Abmelden', icon: 'logout', fn: async () => { if (!await saveOpenDrafts()) return; await post('/api/logout'); location.reload(); } },
  ]) }, avatar(state.me.displayName || state.me.username));
  meBtn.firstChild.style.background = '';

  const themeBtn = themeToggle();

  root.replaceChildren(h('div', { class: 'app' },
    h('header', { class: 'topbar' }, logo(), h('nav', { class: 'apps' }, tabs.mail, tabs.calendar),
      h('div', { class: 'search' }, icon('search'), search),
      themeBtn,
      h('button', { class: 'icon-btn', title: 'Einstellungen', onclick: () => openSettings() }, icon('gear')), meBtn),
    viewBox));

  function show(name) {
    if (current === name) return;
    current = name;
    Object.entries(tabs).forEach(([k, b]) => b.classList.toggle('active', k === name));
    if (!views[name]) views[name] = name === 'mail' ? new MailView() : new CalendarView();
    viewBox.replaceChildren(views[name].el);
    views[name].activate?.();
    search.placeholder = name === 'mail' ? 'E-Mails durchsuchen (Betreff, Absender, Text)' : 'Suche ist im Kalender nicht verfügbar';
    search.disabled = name !== 'mail';
    history.replaceState(null, '', name === 'mail' ? '/' : '/kalender');
  }
  let t;
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => views.mail?.search(search.value.trim()), 400); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { search.value = ''; views.mail?.search(''); search.blur(); } });

  show(location.pathname.startsWith('/kalender') ? 'calendar' : 'mail');
  if (!state.accounts.length) { setTimeout(() => { toast('Willkommen! Richte jetzt dein erstes Postfach ein.', 'info'); openSettings('accounts', { addAccount: true }); }, 300); }
  connectEvents();
  startReminders(() => show('calendar'));

  window.addEventListener('mbs:accounts-changed', async () => { await reloadAccounts(); views.mail?.reloadNav(); });
  window.addEventListener('mbs:open-calendar', () => show('calendar'));
}

// Live-Aktualisierung neuer Mails
function connectEvents() {
  let es, retry = 2000;
  window.addEventListener('mbs:accounts-changed', () => { clearTimeout(window.__mbsRe); window.__mbsRe = setTimeout(() => { es?.close(); open(); }, 1500); });
  const open = () => {
    es = new EventSource('/api/events');
    es.addEventListener('mail', (e) => {
      const d = JSON.parse(e.data);
      views.mail?.onPush(d);
      if (d.type === 'exists' && d.count > d.prev) notifyNewMail(d);
      retry = 2000;
    });
    // Verbindung weg: Ist die Sitzung beendet (abgemeldet, anderswo beendet), lädt api() bei 401 die Anmeldeseite
    es.onerror = () => { es.close(); get('/api/accounts').then(() => setTimeout(open, retry), () => setTimeout(open, retry)); retry = Math.min(retry * 2, 60000); };
  };
  open();
}

function notifyNewMail(d) {
  const acc = state.accounts.find((a) => a.id === d.accountId);
  const n = d.count - d.prev;
  const text = `${n === 1 ? 'Neue E-Mail' : `${n} neue E-Mails`} in ${acc?.name || 'Posteingang'}`;
  if (document.hidden) notify('MAILbutSMART', text, `mbs-${d.accountId}`);
  else toast(text, 'info');
  updateTitle();
}

export function updateTitle(unread) {
  if (unread !== undefined) document.title = unread > 0 ? `(${unread}) MAILbutSMART` : 'MAILbutSMART';
}

window.addEventListener('unhandledrejection', (e) => { if (e.reason?.message) fail(e.reason); });
boot().catch(fail);
