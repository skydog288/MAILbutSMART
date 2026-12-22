// MAILbutSMART – Einstellungen
import { get, post, put, del, h, icon, state, toast, fail, dialog, confirmBox, richToolbar, shrinkImage, cleanHtml, localISO, esc, once, discardBox } from './util.js';

const PRESETS = {
  hetzner: { label: 'Hetzner Webhosting (konsoleH)', imap_host: 'mail.your-server.de', imap_port: 993, imap_secure: true, smtp_host: 'mail.your-server.de', smtp_port: 587, smtp_secure: false },
  icloud: { label: 'iCloud', imap_host: 'imap.mail.me.com', imap_port: 993, imap_secure: true, smtp_host: 'smtp.mail.me.com', smtp_port: 587, smtp_secure: false },
  custom: { label: 'Anderer Anbieter / eigener Server' },
};
const CALDAV_PRESETS = {
  icloud: { name: 'iCloud', url: 'https://caldav.icloud.com', hint: 'Benutzername = Apple-ID, Passwort = app-spezifisches Passwort (appleid.apple.com → Anmeldung und Sicherheit).' },
  nextcloud: { name: 'Nextcloud', url: 'https://cloud.example.de/remote.php/dav', hint: 'Adresse deiner Nextcloud + /remote.php/dav. Am besten ein App-Passwort verwenden.' },
  custom: { name: 'CalDAV', url: 'https://', hint: 'CalDAV-Adresse deines Anbieters (z. B. Mailcow: https://mail.example.de/SOGo/dav).' },
};

let dlg = null;
let dirty = null; // Seite mit ungespeicherten Änderungen? (Signaturen, Abwesenheit)
const mayLeave = async () => !dirty?.() || await discardBox();
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
window.addEventListener('mbs:open-settings', (e) => openSettings(e.detail));

export function openSettings(tab = 'general', opts = {}) {
  dlg?.close();
  const tabs = [
    ['general', 'Allgemein', 'sliders'], ['accounts', 'Postfächer', 'server'], ['signatures', 'Signaturen', 'sign'],
    ['autoreply', 'Abwesenheit', 'plane'], ['calendars', 'Kalender', 'calendar'], ['security', 'Sicherheit', 'shield'],
    ...(state.me.isAdmin ? [['users', 'Benutzer', 'users'], ['limits', 'Anhänge', 'clip'], ['ldap', 'LDAP / AD', 'server'], ['audit', 'Protokoll', 'shield']] : []),
  ];
  const section = h('section');
  const navBtns = tabs.map(([k, l, ic]) => h('button', { 'data-k': k, onclick: async () => { if (await mayLeave()) show(k); } }, icon(ic), l));
  const show = (k, o = {}) => {
    dirty = null;
    navBtns.forEach((b) => b.classList.toggle('active', b.dataset.k === k));
    section.replaceChildren(h('div', { class: 'loading-row' }, h('span', { class: 'spinner' })));
    Promise.resolve(PAGES[k](section, o)).catch(fail);
  };
  const version = state.me.version ? h('div', { class: 'small muted', style: { padding: '12px 10px 0' } }, `Version ${state.me.version}`) : null;
  dlg = dialog({ title: 'Einstellungen', wide: true, dirty: () => !!dirty?.(), body: h('div', { class: 'settings' }, h('nav', {}, navBtns, version), section), onClose: () => { dlg = null; dirty = null; } });
  show(tab, opts);
}

const changed = () => window.dispatchEvent(new Event('mbs:accounts-changed'));
async function refreshState() { state.accounts = await get('/api/accounts'); state.signatures = await get('/api/signatures'); changed(); }
const head = (title, lead) => [h('h4', {}, title), lead ? h('p', { class: 'lead' }, lead) : null];

const PAGES = {
  // ---------- Allgemein ----------
  async general(sec) {
    const s = state.me.settings;
    const name = h('input', { class: 'input', value: state.me.displayName });
    const markRead = h('select', { class: 'input' }, [['open', 'Beim Öffnen im Lesebereich'], ['never', 'Nie automatisch']].map(([v, l]) => h('option', { value: v, selected: (s.markRead || 'open') === v }, l)));
    const loadImages = h('input', { type: 'checkbox', checked: !!s.loadImages });
    const autoAdvance = h('input', { type: 'checkbox', checked: s.autoAdvance !== false });
    const notify = h('input', { type: 'checkbox', checked: !!s.desktopNotify });
    const save = async () => {
      if (notify.checked && 'Notification' in window && Notification.permission !== 'granted') {
        const p = await Notification.requestPermission();
        if (p !== 'granted') { notify.checked = false; toast('Der Browser hat Benachrichtigungen nicht erlaubt.', 'error'); }
      }
      try {
        state.me = await put('/api/me', { displayName: name.value.trim(), settings: { markRead: markRead.value, loadImages: loadImages.checked, autoAdvance: autoAdvance.checked, desktopNotify: notify.checked } });
        toast('Gespeichert');
      } catch (e) { fail(e); }
    };
    fill(sec, ...head('Allgemein', 'Darstellung und Verhalten des Mailclients.'),
      h('div', { class: 'stack', style: { maxWidth: '520px' } },
        h('label', { class: 'field' }, 'Anzeigename', name),
        h('label', { class: 'field' }, 'Nachrichten als gelesen markieren', markRead),
        h('label', { class: 'check' }, autoAdvance, 'Nach dem Löschen automatisch die nächste Nachricht öffnen'),
        h('label', { class: 'check' }, loadImages, 'Externe Bilder in E-Mails immer laden (nicht empfohlen – ermöglicht Tracking)'),
        h('label', { class: 'check' }, notify, 'Desktop-Benachrichtigung bei neuen E-Mails und Termin-Erinnerungen'),
        h('div', {}, h('button', { class: 'btn primary', onclick: save }, 'Speichern')),
        h('div', { class: 'card small muted', style: { marginTop: '10px' } }, h('b', { style: { color: 'var(--text)' } }, 'Tastenkürzel: '),
          'Strg+N Neue E-Mail · Strg+R Antworten · Strg+Umschalt+R Allen antworten · Strg+F Weiterleiten · Entf Löschen · Strg+Q gelesen · Strg+U ungelesen · ↑/↓ blättern · Strg+Enter Senden · Strg+S Entwurf speichern')));
  },

  // ---------- Postfächer ----------
  async accounts(sec, opts = {}) {
    await refreshState();
    const list = h('div');
    const render = () => list.replaceChildren(...(state.accounts.length ? state.accounts.map((a) => h('div', { class: 'card' }, h('div', { class: 'card-row' },
      icon('mail'), h('div', { class: 'grow' }, h('div', { class: 't' }, a.name, ' ', a.autoreplyActive ? h('span', { class: 'tag orange' }, 'Abwesend') : null), h('div', { class: 'small muted' }, `${a.email} · ${a.imap_host}`)),
      h('button', { class: 'btn', onclick: () => accountDialog(a, () => PAGES.accounts(sec)) }, 'Bearbeiten'),
      h('button', { class: 'icon-btn', title: 'Entfernen', onclick: async () => {
        if (!await confirmBox(`Postfach „${a.name}“ aus MAILbutSMART entfernen? Die Mails auf dem Server bleiben erhalten.`, { ok: 'Entfernen', danger: true })) return;
        try { await del(`/api/accounts/${a.id}`); toast('Postfach entfernt'); PAGES.accounts(sec); } catch (e) { fail(e); }
      } }, icon('trash'))))) : [h('div', { class: 'card muted' }, 'Noch kein Postfach eingerichtet.')]));
    render();
    fill(sec, ...head('Postfächer', 'Deine E-Mail-Konten (IMAP & SMTP). Passwörter werden verschlüsselt gespeichert.'),
      list, h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn primary', onclick: () => accountDialog(null, () => PAGES.accounts(sec)) }, icon('plus'), 'Postfach hinzufügen')));
    if (opts.addAccount && sec.isConnected) accountDialog(null, () => PAGES.accounts(sec));
  },

  // ---------- Signaturen ----------
  async signatures(sec) {
    await refreshState();
    let current = state.signatures[0] || null;
    const listEl = h('div', { class: 'stack', style: { gap: '6px' } });
    const editor = h('div', { class: 'editor', contenteditable: 'true', 'data-ph': 'Signatur gestalten – Name, Funktion, Kontakt, Logo …' });
    const name = h('input', { class: 'input', placeholder: 'Name der Signatur' });
    const tb = richToolbar(() => editor, { full: true, onImage: async (f) => {
      const url = await shrinkImage(f, 320); editor.focus();
      document.execCommand('insertHTML', false, `<img src="${url}" alt="Logo" style="max-width:220px;height:auto">`);
    } });
    const assign = h('div', { class: 'stack' });
    const now = () => name.value + editor.innerHTML;
    let saved = now();
    const select = (s) => { current = s; name.value = s?.name || ''; editor.innerHTML = s ? cleanHtml(s.html) : ''; saved = now(); renderList(); renderAssign(); };
    const renderList = () => listEl.replaceChildren(...state.signatures.map((s) => h('button', { class: `btn ${current?.id === s.id ? 'primary' : ''}`, style: { justifyContent: 'flex-start' }, onclick: async () => { if (current?.id !== s.id && await mayLeave()) select(s); } }, icon('sign', 'sm'), s.name)),
      h('button', { class: 'btn ghost', onclick: async () => {
        if (!await mayLeave()) return;
        const r = await post('/api/signatures', { name: `Signatur ${state.signatures.length + 1}`, html: '' });
        await refreshState(); select(state.signatures.find((s) => s.id === r.id));
        name.focus(); name.select();
      } }, icon('plus', 'sm'), 'Neue Signatur'));
    const renderAssign = () => {
      if (!state.accounts.length || !state.signatures.length) { assign.replaceChildren(); return; }
      assign.replaceChildren(h('h4', { style: { fontSize: '14px', marginTop: '18px' } }, 'Standard-Signaturen je Postfach'),
        ...state.accounts.map((a) => {
          const opt = (val) => [h('option', { value: '' }, '(keine)'), ...state.signatures.map((s) => h('option', { value: s.id, selected: s.id === val }, s.name))];
          const sn = h('select', { class: 'input' }, opt(a.sig_new)), sr = h('select', { class: 'input' }, opt(a.sig_reply));
          const upd = async () => { try { await put(`/api/accounts/${a.id}`, { sig_new: sn.value ? Number(sn.value) : null, sig_reply: sr.value ? Number(sr.value) : null }); await refreshState(); toast('Zuordnung gespeichert'); } catch (e) { fail(e); } };
          sn.onchange = upd; sr.onchange = upd;
          return h('div', { class: 'card' }, h('div', { class: 't', style: { marginBottom: '8px' } }, `${a.name} (${a.email})`),
            h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Neue Nachrichten', sn), h('label', { class: 'field' }, 'Antworten / Weiterleitungen', sr)));
        }));
    };
    const save = async () => {
      if (!current) return;
      try { await put(`/api/signatures/${current.id}`, { name: name.value.trim() || 'Signatur', html: cleanHtml(editor.innerHTML) }); await refreshState(); select(state.signatures.find((s) => s.id === current.id)); toast('Signatur gespeichert'); } catch (e) { fail(e); }
    };
    const remove = async () => {
      if (!current || !await confirmBox(`Signatur „${current.name}“ löschen?`, { ok: 'Löschen', danger: true })) return;
      await del(`/api/signatures/${current.id}`); await refreshState(); select(state.signatures[0] || null);
    };
    const template = () => {
      const n = esc(state.me.displayName || 'Vorname Nachname');
      const em = esc(state.accounts[0]?.email || 'name@itbutsmart.de');
      editor.innerHTML = `<table cellpadding="0" cellspacing="0" style="font-family:Inter,Arial,sans-serif;font-size:13px;color:#1F3A5F"><tr>
        <td style="padding-right:14px;border-right:3px solid #F28C28;vertical-align:top"><b style="font-size:15px">${n}</b><br><span style="color:#5E7390">Systemingenieur</span></td>
        <td style="padding-left:14px;vertical-align:top"><b>IT<span style="font-weight:300;color:#8FB8E8">but</span><span style="color:#F28C28">SMART</span></b><br>
        <a href="mailto:${em}" style="color:#1F3A5F;text-decoration:none">${em}</a><br><a href="https://itbutsmart.de" style="color:#F28C28;text-decoration:none">itbutsmart.de</a></td></tr></table>`;
    };
    const editorArea = h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('label', { class: 'field', style: { flex: 1 } }, 'Name', name)),
      h('div', { class: 'mini-editor' }, tb, editor),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Speichern'), h('button', { class: 'btn', onclick: template, title: 'Füllt den Editor mit einer Vorlage im ITbutSMART-Design' }, icon('star', 'sm'), 'ITbutSMART-Vorlage'),
        h('span', { class: 'spacer' }), h('button', { class: 'btn danger', onclick: remove }, icon('trash', 'sm'), 'Löschen')),
      h('div', { class: 'small muted' }, 'Tipp: Logos werden direkt in die Signatur eingebettet (kein externer Link), damit sie bei Empfängern immer angezeigt werden. Tabellen und Formatierungen aus Word oder Outlook können per Kopieren & Einfügen übernommen werden.'));
    fill(sec, ...head('Signaturen', 'Lege beliebig viele Signaturen an und bestimme, welche pro Postfach automatisch eingefügt wird.'),
      h('div', { style: { display: 'grid', gridTemplateColumns: '200px 1fr', gap: '18px', alignItems: 'start' } }, listEl, h('div', {}, editorArea)), assign);
    select(current);
    if (editor.isConnected) dirty = () => editor.isConnected && !!current && now() !== saved;
    if (!current) editorArea.style.display = 'none';
    const obs = new MutationObserver(() => { editorArea.style.display = current ? '' : 'none'; });
    obs.observe(listEl, { childList: true });
  },

  // ---------- Abwesenheit ----------
  async autoreply(sec) {
    await refreshState();
    if (!state.accounts.length) { fill(sec, ...head('Abwesenheit'), h('div', { class: 'card muted' }, 'Bitte zuerst ein Postfach einrichten.')); return; }
    const accSel = h('select', { class: 'input' }, state.accounts.map((a) => h('option', { value: a.id }, `${a.name} (${a.email})`)));
    const body = h('div', { class: 'stack' });
    const load = async () => {
      const r = await get(`/api/accounts/${accSel.value}/autoreply`);
      const enabled = h('input', { type: 'checkbox', checked: r.enabled });
      const useRange = h('input', { type: 'checkbox', checked: !!(r.start_at || r.end_at) });
      const start = h('input', { class: 'input', type: 'datetime-local', value: r.start_at ? localISO(r.start_at) : localISO(new Date()) });
      const end = h('input', { class: 'input', type: 'datetime-local', value: r.end_at ? localISO(r.end_at) : localISO(new Date(Date.now() + 7 * 86400000)) });
      const subject = h('input', { class: 'input', value: r.subject });
      const editor = h('div', { class: 'editor', contenteditable: 'true', 'data-ph': 'Vielen Dank für Ihre Nachricht …' });
      editor.innerHTML = r.html ? cleanHtml(r.html) : `Vielen Dank für Ihre Nachricht.<br><br>Ich bin bis einschließlich <b>${new Date(Date.now() + 7 * 86400000).toLocaleDateString('de-DE')}</b> nicht im Büro und habe nur eingeschränkt Zugriff auf meine E-Mails. Ab dem Folgetag bin ich wieder für Sie erreichbar.<br><br>Mit freundlichen Grüßen<br>${esc(state.me.displayName)}`;
      const rangeBox = h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Von', start), h('label', { class: 'field' }, 'Bis', end));
      const sync = () => { rangeBox.style.display = useRange.checked ? '' : 'none'; };
      useRange.onchange = sync; sync();
      const status = r.active ? h('span', { class: 'tag ok' }, 'aktiv') : r.enabled ? h('span', { class: 'tag orange' }, 'geplant') : h('span', { class: 'tag' }, 'aus');
      const save = async () => {
        if (useRange.checked && (!start.value || !end.value)) return toast('Bitte Beginn und Ende vollständig angeben.', 'error');
        try {
          await put(`/api/accounts/${accSel.value}/autoreply`, {
            enabled: enabled.checked, subject: subject.value.trim(), html: cleanHtml(editor.innerHTML),
            start_at: useRange.checked ? new Date(start.value).toISOString() : null, end_at: useRange.checked ? new Date(end.value).toISOString() : null,
          });
          toast(enabled.checked ? 'Abwesenheitsnotiz gespeichert und eingeschaltet' : 'Abwesenheitsnotiz ausgeschaltet');
          await refreshState(); load();
        } catch (e) { fail(e); }
      };
      const now = () => JSON.stringify([enabled.checked, useRange.checked, start.value, end.value, subject.value, editor.innerHTML]);
      const saved = now();
      dirty = () => editor.isConnected && now() !== saved;
      body.replaceChildren(
        h('div', { class: 'card' }, h('div', { class: 'card-row' }, h('label', { class: 'check grow', style: { fontWeight: 600 } }, enabled, 'Automatische Antworten senden'), status)),
        h('label', { class: 'check' }, useRange, 'Nur in diesem Zeitraum senden'), rangeBox,
        h('label', { class: 'field' }, 'Betreff-Präfix', subject),
        h('div', { class: 'field' }, h('span', { class: 'small muted' }, 'Antworttext'), h('div', { class: 'mini-editor' }, richToolbar(() => editor), editor)),
        h('div', {}, h('button', { class: 'btn primary', onclick: save }, 'Speichern')),
        h('div', { class: 'card small muted' }, icon('info', 'sm'), ' Jeder Absender erhält höchstens alle 4 Tage eine Antwort. Newsletter, Mailinglisten, „noreply“-Adressen und andere automatische Mails werden nicht beantwortet. MAILbutSMART prüft alle 2 Minuten auf neue Nachrichten – der Container muss dafür laufen.'));
    };
    let shown = accSel.value;
    accSel.onchange = async () => { if (!await mayLeave()) { accSel.value = shown; return; } shown = accSel.value; load(); };
    fill(sec, ...head('Abwesenheitsnotiz', 'Automatische Antwort, z. B. im Urlaub. Funktioniert mit jedem Anbieter, auch mit Hetzner.'),
      h('div', { class: 'stack', style: { maxWidth: '680px' } }, h('label', { class: 'field' }, 'Postfach', accSel), body));
    load();
  },

  // ---------- Kalender ----------
  async calendars(sec) {
    const list = await get('/api/caldav');
    const preset = h('select', { class: 'input' }, Object.entries(CALDAV_PRESETS).map(([k, p]) => h('option', { value: k }, p.name)));
    const name = h('input', { class: 'input', value: 'iCloud' });
    const url = h('input', { class: 'input', value: CALDAV_PRESETS.icloud.url });
    const user = h('input', { class: 'input', autocomplete: 'off' });
    const pass = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
    const hint = h('div', { class: 'small muted' }, CALDAV_PRESETS.icloud.hint);
    const err = h('div', { class: 'err' });
    preset.onchange = () => { const p = CALDAV_PRESETS[preset.value]; name.value = p.name; url.value = p.url; hint.textContent = p.hint; };
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = ''; btn.disabled = true;
      try { const r = await post('/api/caldav', { name: name.value, url: url.value, username: user.value, password: pass.value }); toast(`Verbunden – ${r.calendars} Kalender gefunden`); PAGES.calendars(sec); window.dispatchEvent(new Event('mbs:calendars-changed')); }
      catch (e) { err.textContent = e.message; btn.disabled = false; }
    } }, 'Verbinden');
    fill(sec, ...head('Kalender', 'Verbinde CalDAV-Kalender (iCloud, Nextcloud, Mailcow …). Termine werden direkt dort gespeichert und erscheinen auf allen Geräten. Zusätzlich gibt es immer den lokalen „Mein Kalender“.'),
      ...list.map((c) => h('div', { class: 'card' }, h('div', { class: 'card-row' }, icon('calendar'), h('div', { class: 'grow' }, h('div', { class: 't' }, c.name), h('div', { class: 'small muted' }, `${c.url} · ${c.username}`)),
        h('button', { class: 'icon-btn', title: 'Verbindung entfernen', onclick: async () => { if (!await confirmBox(`Verbindung „${c.name}“ entfernen? Die Termine beim Anbieter bleiben erhalten.`, { ok: 'Entfernen', danger: true })) return; try { await del(`/api/caldav/${c.id}`); PAGES.calendars(sec); window.dispatchEvent(new Event('mbs:calendars-changed')); } catch (e) { fail(e); } } }, icon('trash'))))),
      h('div', { class: 'card', style: { marginTop: '14px', maxWidth: '640px' } }, h('div', { class: 'stack' },
        h('div', { class: 't' }, 'Neuen Kalender verbinden'),
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Anbieter', preset), h('label', { class: 'field' }, 'Bezeichnung', name)),
        h('label', { class: 'field' }, 'CalDAV-Adresse', url), hint,
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Benutzername', user), h('label', { class: 'field' }, 'Passwort', pass)),
        err, h('div', {}, btn))));
  },

  // ---------- Sicherheit ----------
  async security(sec) {
    const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
    const np = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
    const np2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
    const pwErr = h('div', { class: 'err' });
    const changePw = async () => {
      pwErr.textContent = '';
      if (np.value !== np2.value) { pwErr.textContent = 'Die neuen Passwörter stimmen nicht überein.'; return; }
      try { await post('/api/me/password', { current: cur.value, password: np.value }); toast('Passwort geändert'); cur.value = np.value = np2.value = ''; } catch (e) { pwErr.textContent = e.message; }
    };
    const totpBox = h('div', { class: 'stack' });
    const renderTotp = () => {
      if (state.me.totp && state.me.totpRequired) {
        totpBox.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'tag ok' }, 'aktiv'), h('span', { class: 'tag orange' }, 'Pflicht'),
          state.me.isAdmin ? 'Für Administratoren ist die Zwei-Faktor-Anmeldung vorgeschrieben.' : 'Dein Administrator hat die Zwei-Faktor-Anmeldung verpflichtend gemacht.'),
          h('div', { class: 'small muted' }, 'Neues Handy? Ein anderer Administrator kann die 2FA zurücksetzen – danach richtest du sie bei der nächsten Anmeldung neu ein.'));
      } else if (state.me.totp) {
        const code = h('input', { class: 'input', inputmode: 'numeric', placeholder: 'Aktueller Code zur Bestätigung', style: { maxWidth: '240px' } });
        totpBox.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'tag ok' }, 'aktiv'), 'Zwei-Faktor-Anmeldung ist eingeschaltet.'),
          h('div', { class: 'row' }, code, h('button', { class: 'btn danger', onclick: async () => { try { await del('/api/me/totp', { token: code.value }); state.me.totp = false; toast('Zwei-Faktor-Anmeldung ausgeschaltet'); renderTotp(); } catch (e) { fail(e); } } }, 'Ausschalten')));
      } else {
        totpBox.replaceChildren(h('div', { class: 'muted' }, 'Schütze dein Konto zusätzlich mit einem Code aus einer Authenticator-App (Microsoft/Google Authenticator, Bitwarden, 2FAS …).'),
          h('div', {}, h('button', { class: 'btn primary', onclick: async () => {
            const r = await post('/api/me/totp/setup');
            const code = h('input', { class: 'input', inputmode: 'numeric', placeholder: '6-stelliger Code', style: { maxWidth: '200px' } });
            totpBox.replaceChildren(h('div', {}, '1. QR-Code mit der Authenticator-App scannen:'), h('img', { class: 'qr', src: r.qr, alt: 'QR-Code' }),
              h('div', { class: 'small muted' }, 'Oder manuell eingeben: ', h('code', {}, r.secret)),
              h('div', {}, '2. Angezeigten Code eingeben:'), h('div', { class: 'row' }, code, h('button', { class: 'btn primary', onclick: async () => {
                try { await post('/api/me/totp/enable', { token: code.value }); state.me.totp = true; toast('Zwei-Faktor-Anmeldung eingeschaltet'); renderTotp(); } catch (e) { fail(e); }
              } }, 'Aktivieren')));
            code.focus();
          } }, icon('shield'), 'Einrichten')));
      }
    };
    renderTotp();
    const ldapUser = state.me.authSource === 'ldap';
    fill(sec, ...head('Sicherheit', 'Anmeldung an MAILbutSMART.'),
      ldapUser ? h('div', { class: 'card', style: { maxWidth: '560px' } }, h('div', { class: 'row' }, icon('server'), h('div', {}, h('div', { class: 't' }, 'Anmeldung über das Verzeichnis (LDAP/AD)'),
        h('div', { class: 'small muted' }, 'Dein Passwort ist dein Windows-/Domänenpasswort und wird dort geändert.')))) : null,
      ldapUser ? null : h('div', { class: 'card', style: { maxWidth: '560px' } }, h('div', { class: 'stack' }, h('div', { class: 't' }, 'Passwort ändern'),
        h('label', { class: 'field' }, 'Aktuelles Passwort', cur), h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Neues Passwort', np), h('label', { class: 'field' }, 'Wiederholen', np2)),
        pwErr, h('div', {}, h('button', { class: 'btn primary', onclick: changePw }, 'Ändern')))),
      h('div', { class: 'card', style: { maxWidth: '560px' } }, h('div', { class: 'stack' }, h('div', { class: 't' }, 'Zwei-Faktor-Anmeldung (2FA)'), totpBox)),
      sessionsCard());
  },

  // ---------- Benutzer (Admin) ----------
  async users(sec) {
    const users = await get('/api/admin/users');
    const tfa = (u) => u.totp ? h('span', { class: 'tag ok' }, u.isAdmin || u.requireTotp ? 'an · Pflicht' : 'an')
      : (u.isAdmin || u.requireTotp) ? h('span', { class: 'tag orange', title: 'Wird bei der nächsten Anmeldung eingerichtet' }, 'Pflicht · offen') : h('span', { class: 'muted' }, 'aus');
    const tbl = h('table', { class: 'users' }, h('tr', {}, ['Benutzer', 'Anzeigename', 'Quelle', 'Rolle', '2FA', 'Letzte Anmeldung', 'Postfächer', 'Sitzungen', ''].map((t) => h('th', {}, t))),
      users.map((u) => h('tr', {}, h('td', {}, u.username), h('td', {}, u.displayName), h('td', {}, u.authSource === 'ldap' ? h('span', { class: 'tag' }, 'LDAP') : 'Lokal'),
        h('td', {}, u.isAdmin ? h('span', { class: 'tag orange' }, 'Admin') : 'Benutzer'),
        h('td', {}, tfa(u)), h('td', { class: 'small muted' }, u.lastLogin ? new Date(u.lastLogin.replace(' ', 'T') + 'Z').toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–'), h('td', {}, u.accounts), h('td', {}, u.sessions),
        h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn', onclick: () => userDialog(u, () => PAGES.users(sec)) }, 'Bearbeiten')))));
    fill(sec, ...head('Benutzerverwaltung', 'Jeder Benutzer hat seinen eigenen Login und eigene Postfächer, Signaturen und Kalender. Für Administratoren ist die Zwei-Faktor-Anmeldung immer Pflicht, für Benutzer kannst du sie einzeln verlangen. Benutzer aus LDAP/AD werden bei der ersten Anmeldung automatisch angelegt.'),
      tbl, h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn primary', onclick: () => userDialog(null, () => PAGES.users(sec)) }, icon('plus'), 'Benutzer anlegen')));
  },
};

// ---------- Angemeldete Geräte ----------
const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–');
function browserName(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [b, os].filter(Boolean).join(' auf ') || (ua ? ua.slice(0, 60) : 'Unbekannter Browser');
}
function sessionsCard() {
  const list = h('div', { class: 'stack' }, h('div', { class: 'loading-row' }, h('span', { class: 'spinner' })));
  const load = async () => {
    const rows = await get('/api/me/sessions');
    const others = rows.filter((r) => !r.current).length;
    list.replaceChildren(
      ...rows.map((r) => h('div', { class: 'card-row' }, icon('shield'),
        h('div', { class: 'grow' }, h('div', {}, browserName(r.userAgent), r.current ? h('span', { class: 'tag ok', style: { marginLeft: '8px' } }, 'dieses Gerät') : null),
          h('div', { class: 'small muted' }, `${r.ip || 'unbekannte Adresse'} · angemeldet ${fmtTime(r.created)} · zuletzt aktiv ${fmtTime(r.lastSeen)}`)),
        r.current ? null : h('button', { class: 'btn', onclick: async () => { try { await del(`/api/me/sessions/${r.id}`); toast('Sitzung beendet'); load(); } catch (e) { fail(e); } } }, 'Abmelden'))),
      h('div', {}, h('button', { class: 'btn danger', disabled: !others, onclick: async () => {
        if (!await confirmBox('Auf allen anderen Geräten abmelden? Dieses Gerät bleibt angemeldet.', { ok: 'Überall abmelden', danger: true })) return;
        try { const r = await post('/api/me/sessions/logout-others'); toast(`${r.ended} Sitzung(en) beendet`); load(); } catch (e) { fail(e); }
      } }, 'Auf allen anderen Geräten abmelden')));
  };
  load().catch(fail);
  return h('div', { class: 'card', style: { maxWidth: '560px' } }, h('div', { class: 'stack' }, h('div', { class: 't' }, 'Angemeldete Geräte'),
    h('div', { class: 'small muted' }, 'Unbekanntes Gerät dabei? Abmelden und das Passwort ändern.'), list));
}

// ---------- Protokoll (Audit-Log, Admin) ----------
const AUDIT_LABEL = {
  login: 'Anmeldung', logout: 'Abmeldung', setup: 'Ersteinrichtung', 'password.change': 'Passwort geändert', 'totp.enable': '2FA eingeschaltet', 'totp.disable': '2FA ausgeschaltet',
  'session.end': 'Sitzung beendet', 'ldap.revoked': 'LDAP: Zugang entzogen', 'admin.user.create': 'Benutzer angelegt', 'admin.user.update': 'Benutzer geändert',
  'admin.user.delete': 'Benutzer gelöscht', 'admin.limits': 'Anhang-Grenzen geändert', 'admin.ldap': 'LDAP-Einstellungen geändert',
  'account.create': 'Postfach hinzugefügt', 'account.update': 'Postfach geändert', 'account.delete': 'Postfach entfernt', 'caldav.create': 'CalDAV verbunden', 'caldav.delete': 'CalDAV entfernt',
};
PAGES.audit = async (sec) => {
  const search = h('input', { class: 'input', placeholder: 'Suchen (Benutzer, IP, Ereignis …)', style: { maxWidth: '280px' } });
  const onlyFailed = h('input', { type: 'checkbox' });
  const body = h('tbody');
  const more = h('button', { class: 'btn', style: { display: 'none' } }, 'Ältere laden');
  let before = 0;
  const load = async (reset) => {
    if (reset) { before = 0; body.replaceChildren(); }
    const r = await get(`/api/admin/audit?${new URLSearchParams({ q: search.value, failed: onlyFailed.checked ? '1' : '', ...(before ? { before } : {}) })}`);
    for (const e of r.entries) {
      body.append(h('tr', {}, h('td', { class: 'small muted', style: { whiteSpace: 'nowrap' } }, fmtTime(e.ts)), h('td', {}, e.username || '–'),
        h('td', {}, e.ok ? null : h('span', { class: 'tag orange', style: { marginRight: '6px' } }, 'fehlgeschlagen'), AUDIT_LABEL[e.action] || e.action),
        h('td', { class: 'small' }, e.detail), h('td', { class: 'small muted' }, e.ip)));
    }
    before = r.entries.at(-1)?.id || before;
    more.style.display = r.more ? '' : 'none';
    if (!body.children.length) body.append(h('tr', {}, h('td', { colspan: 5, class: 'muted' }, 'Keine Einträge.')));
  };
  let t;
  search.oninput = () => { clearTimeout(t); t = setTimeout(() => load(true).catch(fail), 300); };
  onlyFailed.onchange = () => load(true).catch(fail);
  more.onclick = () => load(false).catch(fail);
  fill(sec, ...head('Protokoll', 'Sicherheitsrelevante Ereignisse: Anmeldungen (auch fehlgeschlagene), Passwort- und 2FA-Änderungen, beendete Sitzungen und Änderungen durch Administratoren. Einträge werden nach 365 Tagen gelöscht (AUDIT_DAYS).'),
    h('div', { class: 'row', style: { marginBottom: '10px' } }, search, h('label', { class: 'check' }, onlyFailed, 'Nur fehlgeschlagene')),
    h('table', { class: 'users' }, h('thead', {}, h('tr', {}, ['Zeit', 'Benutzer', 'Ereignis', 'Details', 'IP-Adresse'].map((x) => h('th', {}, x)))), body),
    h('div', { style: { marginTop: '10px' } }, more));
  await load(true);
};

// ---------- LDAP / Active Directory ----------
PAGES.ldap = async (sec) => {
  const c = await get('/api/admin/ldap');
  const inp = (k, ph = '', type = 'text') => h('input', { class: 'input', type, value: c[k] ?? '', placeholder: ph, autocomplete: 'off', spellcheck: 'false' });
  const chk = (k) => h('input', { type: 'checkbox', checked: !!c[k] });
  const f = {
    enabled: chk('enabled'), url: inp('url', 'ldaps://dc01.firma.local:636'), startTls: chk('startTls'), rejectUnauthorized: chk('rejectUnauthorized'),
    caCert: h('textarea', { class: 'input', rows: 3, placeholder: '-----BEGIN CERTIFICATE----- … (optional, Stammzertifikat der Domäne)', style: { fontFamily: 'monospace', fontSize: '12px' } }, c.caCert || ''),
    bindDn: inp('bindDn', 'CN=svc-mail,OU=Dienstkonten,DC=firma,DC=local'),
    bindPassword: h('input', { class: 'input', type: 'password', placeholder: c.hasBindPassword ? '(gespeichert – leer lassen = unverändert)' : 'Passwort des Dienstkontos', autocomplete: 'new-password' }),
    baseDn: inp('baseDn', 'DC=firma,DC=local'), userFilter: inp('userFilter'),
    usernameAttr: inp('usernameAttr'), displayNameAttr: inp('displayNameAttr'), mailAttr: inp('mailAttr'),
    userGroup: inp('userGroup', 'CN=GG_MAILbutSMART_Benutzer,OU=Gruppen,DC=firma,DC=local'),
    adminGroup: inp('adminGroup', 'CN=GG_MAILbutSMART_Admins,OU=Gruppen,DC=firma,DC=local'),
    nestedGroups: chk('nestedGroups'),
  };
  const data = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]));
  const presets = { ad: { usernameAttr: 'sAMAccountName', displayNameAttr: 'displayName', mailAttr: 'mail', userFilter: '(&(objectClass=user)(objectCategory=person)(|(sAMAccountName={{username}})(userPrincipalName={{username}})))', nestedGroups: true },
    openldap: { usernameAttr: 'uid', displayNameAttr: 'cn', mailAttr: 'mail', userFilter: '(&(objectClass=inetOrgPerson)(uid={{username}}))', nestedGroups: false } };
  const preset = (k) => { for (const [a, v] of Object.entries(presets[k])) { if (f[a].type === 'checkbox') f[a].checked = v; else f[a].value = v; } };
  const out = h('div', { class: 'small', style: { minHeight: '18px' } });
  const testUser = h('input', { class: 'input', placeholder: 'Benutzername zum Testen (optional)', style: { maxWidth: '260px' } });
  const testBtn = h('button', { class: 'btn', onclick: async () => {
    out.style.color = 'var(--muted)'; out.textContent = 'Teste …'; testBtn.disabled = true;
    try { const r = await post('/api/admin/ldap/test', { ...data(), testUser: testUser.value }); out.style.color = r.found === false || r.allowed === false ? 'var(--orange)' : 'var(--ok)'; out.textContent = r.message; }
    catch (e) { out.style.color = 'var(--danger)'; out.textContent = e.message; } finally { testBtn.disabled = false; }
  } }, icon('refresh', 'sm'), 'Testen');
  const save = async () => {
    try { await put('/api/admin/ldap', data()); toast(f.enabled.checked ? 'LDAP-Anmeldung gespeichert und aktiv' : 'Gespeichert (LDAP ausgeschaltet)'); PAGES.ldap(sec); } catch (e) { fail(e); }
  };
  // Warnung, sobald die Zertifikatsprüfung ausgeschaltet ist
  const tlsWarn = h('div', { class: 'small', style: { color: 'var(--danger)', fontWeight: 600 } },
    'Achtung: Ohne Zertifikatsprüfung kann jemand im Netz die Verbindung abfangen und Passwörter mitlesen. Besser das CA-Zertifikat der Domäne hinterlegen.');
  const updTlsWarn = () => { tlsWarn.style.display = f.rejectUnauthorized.checked ? 'none' : ''; };
  f.rejectUnauthorized.addEventListener('change', updTlsWarn); updTlsWarn();
  const section = (title, ...kids) => h('div', { class: 'card stack' }, h('div', { class: 't' }, title), ...kids);
  fill(sec, ...head('LDAP / Active Directory', 'Benutzer melden sich mit ihrem Windows-Konto an. Beim ersten Login wird der Benutzer automatisch angelegt. Lokale Konten (wie dein Admin) funktionieren weiterhin.'),
    h('div', { class: 'stack', style: { maxWidth: '760px' } },
      h('div', { class: 'card' }, h('div', { class: 'card-row' }, h('label', { class: 'check grow', style: { fontWeight: 600 } }, f.enabled, 'Anmeldung über LDAP/AD aktivieren'),
        h('button', { class: 'btn ghost small', onclick: () => preset('ad') }, 'Vorlage Active Directory'), h('button', { class: 'btn ghost small', onclick: () => preset('openldap') }, 'Vorlage OpenLDAP'))),
      section('Server',
        h('label', { class: 'field' }, 'Adresse (ldaps://server:636 oder ldap://server:389)', f.url),
        h('div', { class: 'row', style: { gap: '22px', flexWrap: 'wrap' } }, h('label', { class: 'check' }, f.startTls, 'StartTLS (bei ldap://)'), h('label', { class: 'check' }, f.rejectUnauthorized, 'Zertifikat prüfen (empfohlen)')),
        tlsWarn,
        h('label', { class: 'field' }, 'CA-Zertifikat (PEM)', f.caCert)),
      section('Dienstkonto & Suche',
        h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Bind-DN (Dienstkonto, nur Leserechte)', f.bindDn), h('label', { class: 'field' }, 'Passwort', f.bindPassword)),
        h('label', { class: 'field' }, 'Basis-DN für die Benutzersuche', f.baseDn),
        h('label', { class: 'field' }, 'Benutzerfilter ({{username}} = eingegebener Name)', f.userFilter),
        h('div', { class: 'grid3' }, h('label', { class: 'field' }, 'Attribut Benutzername', f.usernameAttr), h('label', { class: 'field' }, 'Attribut Anzeigename', f.displayNameAttr), h('label', { class: 'field' }, 'Attribut E-Mail', f.mailAttr))),
      section('Berechtigungen',
        h('label', { class: 'field' }, 'Zugriffsgruppe (DN) – leer = alle gefundenen Benutzer', f.userGroup),
        h('label', { class: 'field' }, 'Admin-Gruppe (DN) – Mitglieder werden Administrator', f.adminGroup),
        h('label', { class: 'check' }, f.nestedGroups, 'Verschachtelte Gruppen auflösen (nur Active Directory)'),
        h('div', { class: 'small muted' }, 'Administratoren müssen die Zwei-Faktor-Anmeldung immer einrichten – auch wenn sie über LDAP kommen. Deaktivierte AD-Konten werden abgewiesen.')),
      h('div', { class: 'card stack' }, h('div', { class: 't' }, 'Testen'), h('div', { class: 'row', style: { flexWrap: 'wrap' } }, testUser, testBtn), out),
      h('div', {}, h('button', { class: 'btn primary', onclick: save }, 'Speichern'))));
};

// ---------- Anhang-Grenzen (Admin) ----------
PAGES.limits = async (sec) => {
  const c = await get('/api/admin/limits');
  const num = (k) => h('input', { class: 'input', type: 'number', min: c.range[k][0], max: c.range[k][1], step: 1, value: c[k], style: { maxWidth: '140px' } });
  const mb = num('maxAttachmentMb'), files = num('maxAttachmentFiles');
  const apply = (r) => { state.me.limits = { maxAttachmentMb: r.maxAttachmentMb, maxAttachmentFiles: r.maxAttachmentFiles }; PAGES.limits(sec); };
  const save = async () => {
    try { apply(await put('/api/admin/limits', { maxAttachmentMb: Number(mb.value), maxAttachmentFiles: Number(files.value) })); toast('Anhang-Grenzen gespeichert'); } catch (e) { fail(e); }
  };
  const reset = async () => {
    try { apply(await put('/api/admin/limits', { reset: true })); toast('Standardwerte wiederhergestellt'); } catch (e) { fail(e); }
  };
  fill(sec, ...head('Anhänge', 'Wie groß die Anhänge einer E-Mail sein dürfen. Die Grenze gilt für alle Benutzer und sofort – auch für Entwürfe.'),
    h('div', { class: 'stack', style: { maxWidth: '560px' } },
      h('div', { class: 'card stack' },
        h('label', { class: 'field' }, `Maximale Größe der Anhänge einer E-Mail (MB, ${c.range.maxAttachmentMb[0]}–${c.range.maxAttachmentMb[1]})`, mb),
        h('label', { class: 'field' }, `Maximale Anzahl Anhänge pro E-Mail (${c.range.maxAttachmentFiles[0]}–${c.range.maxAttachmentFiles[1]})`, files),
        h('div', { class: 'small muted' }, c.custom
          ? `Eigene Einstellung aktiv. Standard aus der Container-Konfiguration: ${c.defaults.maxAttachmentMb} MB, ${c.defaults.maxAttachmentFiles} Anhänge.`
          : 'Es gelten die Standardwerte aus der Container-Konfiguration (MAX_ATTACHMENT_MB, MAX_ATTACHMENT_FILES).')),
      h('div', { class: 'banner' }, icon('info'), 'Auch der Mailserver hat eine Obergrenze für die Größe einer Nachricht, und beim Versand werden Anhänge um etwa ein Drittel größer. Den Wert hier am besten etwas unter der Grenze des Mailservers wählen, sonst lehnt er große Mails beim Senden ab.'),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Speichern'), c.custom ? h('button', { class: 'btn', onclick: reset }, 'Auf Standard zurücksetzen') : null)));
};

// ---------- Dialog: Postfach ----------
function accountDialog(a, done) {
  const isNew = !a;
  const f = {
    preset: h('select', { class: 'input' }, Object.entries(PRESETS).map(([k, p]) => h('option', { value: k, selected: isNew ? k === 'hetzner' : (a.imap_host === p.imap_host ? true : k === 'custom' && !Object.values(PRESETS).some((x) => x.imap_host === a.imap_host)) }, p.label))),
    email: h('input', { class: 'input', type: 'email', value: a?.email || '', placeholder: 'name@itbutsmart.de' }),
    sender_name: h('input', { class: 'input', value: a?.sender_name || state.me.displayName || '' }),
    name: h('input', { class: 'input', value: a?.name || '', placeholder: 'z. B. ITbutSMART' }),
    username: h('input', { class: 'input', value: a?.username || '', placeholder: 'meist die E-Mail-Adresse', autocomplete: 'off' }),
    password: h('input', { class: 'input', type: 'password', placeholder: isNew ? '' : '(unverändert)', autocomplete: 'new-password' }),
    imap_host: h('input', { class: 'input', value: a?.imap_host || PRESETS.hetzner.imap_host }),
    imap_port: h('input', { class: 'input', type: 'number', value: a?.imap_port || 993 }),
    imap_secure: h('select', { class: 'input' }, h('option', { value: '1', selected: a ? a.imap_secure : true }, 'SSL/TLS'), h('option', { value: '0', selected: a ? !a.imap_secure : false }, 'STARTTLS')),
    smtp_host: h('input', { class: 'input', value: a?.smtp_host || PRESETS.hetzner.smtp_host }),
    smtp_port: h('input', { class: 'input', type: 'number', value: a?.smtp_port || 587 }),
    smtp_secure: h('select', { class: 'input' }, h('option', { value: '0', selected: a ? !a.smtp_secure : true }, 'STARTTLS'), h('option', { value: '1', selected: a ? a.smtp_secure : false }, 'SSL/TLS')),
  };
  const server = h('div', { class: 'stack' },
    h('div', { class: 'grid3' }, h('label', { class: 'field' }, 'IMAP-Server (Empfang)', f.imap_host), h('label', { class: 'field' }, 'Port', f.imap_port), h('label', { class: 'field' }, 'Verschlüsselung', f.imap_secure)),
    h('div', { class: 'grid3' }, h('label', { class: 'field' }, 'SMTP-Server (Versand)', f.smtp_host), h('label', { class: 'field' }, 'Port', f.smtp_port), h('label', { class: 'field' }, 'Verschlüsselung', f.smtp_secure)));
  const applyPreset = () => {
    const p = PRESETS[f.preset.value];
    if (p.imap_host) { f.imap_host.value = p.imap_host; f.imap_port.value = p.imap_port; f.imap_secure.value = p.imap_secure ? '1' : '0'; f.smtp_host.value = p.smtp_host; f.smtp_port.value = p.smtp_port; f.smtp_secure.value = p.smtp_secure ? '1' : '0'; }
  };
  f.preset.onchange = applyPreset;
  f.email.addEventListener('input', () => { if (!f.username.dataset.touched) f.username.value = f.email.value; if (!f.name.dataset.touched) f.name.value = f.email.value.split('@')[1]?.split('.')[0]?.replace(/^./, (c) => c.toUpperCase()) || ''; });
  f.username.addEventListener('input', () => { f.username.dataset.touched = 1; });
  f.name.addEventListener('input', () => { f.name.dataset.touched = 1; });
  if (!isNew) { f.username.dataset.touched = 1; f.name.dataset.touched = 1; }
  const err = h('div', { class: 'err' });
  const data = () => ({ id: a?.id, email: f.email.value.trim(), sender_name: f.sender_name.value.trim(), name: f.name.value.trim(), username: f.username.value.trim(), password: f.password.value,
    imap_host: f.imap_host.value.trim(), imap_port: Number(f.imap_port.value), imap_secure: f.imap_secure.value === '1', smtp_host: f.smtp_host.value.trim(), smtp_port: Number(f.smtp_port.value), smtp_secure: f.smtp_secure.value === '1' });
  const busy = (b, label) => { b.disabled = true; b.dataset.l = b.textContent; b.replaceChildren(h('span', { class: 'spinner' }), label); };
  const unbusy = (b) => { b.disabled = false; b.textContent = b.dataset.l; };
  const testBtn = h('button', { class: 'btn', onclick: async () => {
    err.textContent = ''; busy(testBtn, 'Teste …');
    try { await post('/api/accounts/test', data()); toast('Verbindung erfolgreich – Empfang und Versand funktionieren'); } catch (e) { err.textContent = e.message; } finally { unbusy(testBtn); }
  } }, 'Verbindung testen');
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    err.textContent = ''; busy(saveBtn, 'Prüfe Verbindung …');
    try { isNew ? await post('/api/accounts', data()) : await put(`/api/accounts/${a.id}`, data()); d.close(); toast(isNew ? 'Postfach hinzugefügt' : 'Gespeichert'); await refreshState(); done?.(); }
    catch (e) { err.textContent = e.message; unbusy(saveBtn); }
  } }, isNew ? 'Hinzufügen' : 'Speichern');
  const d = dialog({
    title: isNew ? 'Postfach hinzufügen' : `Postfach bearbeiten`,
    body: h('div', { class: 'dialog-body stack' },
      h('label', { class: 'field' }, 'Anbieter', f.preset),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'E-Mail-Adresse', f.email), h('label', { class: 'field' }, 'Absendername', f.sender_name)),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Benutzername', f.username), h('label', { class: 'field' }, 'Passwort', f.password)),
      h('label', { class: 'field' }, 'Bezeichnung in der Ordnerliste', f.name),
      h('details', { open: f.preset.value === 'custom' }, h('summary', { style: { cursor: 'pointer', color: 'var(--ice)', marginBottom: '12px' } }, 'Servereinstellungen'), server),
      err),
    foot: [testBtn, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: () => d.close() }, 'Abbrechen'), saveBtn],
  });
  setTimeout(() => (isNew ? f.email : f.password).focus(), 40);
}

// ---------- Dialog: Benutzer ----------
function userDialog(u, done) {
  const isNew = !u;
  const username = h('input', { class: 'input', value: u?.username || '', disabled: !isNew });
  const displayName = h('input', { class: 'input', value: u?.displayName || '' });
  const password = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: isNew ? 'mind. 10 Zeichen' : 'leer lassen = unverändert' });
  const isLdap = u?.authSource === 'ldap';
  const isAdmin = h('input', { type: 'checkbox', checked: !!u?.isAdmin });
  const requireTotp = h('input', { type: 'checkbox', checked: !!u?.requireTotp || !!u?.isAdmin });
  const syncReq = () => { requireTotp.disabled = isAdmin.checked; if (isAdmin.checked) requireTotp.checked = true; };
  isAdmin.addEventListener('change', syncReq); syncReq();
  const resetTotp = h('input', { type: 'checkbox' });
  const logoutAll = h('input', { type: 'checkbox' });
  const err = h('div', { class: 'err' });
  const save = once(async () => {
    err.textContent = '';
    try {
      const reqT = isAdmin.checked ? !!u?.requireTotp : requireTotp.checked;
      if (isNew) await post('/api/admin/users', { username: username.value, displayName: displayName.value, password: password.value, isAdmin: isAdmin.checked, requireTotp: reqT });
      else await put(`/api/admin/users/${u.id}`, { displayName: displayName.value, password: (!isLdap && password.value) || undefined, isAdmin: isAdmin.checked, resetTotp: resetTotp.checked, requireTotp: reqT, logoutAll: logoutAll.checked || undefined });
      d.close(); toast('Gespeichert'); done();
    } catch (e) { err.textContent = e.message; }
  });
  const remove = async () => {
    if (!await confirmBox(`Benutzer „${u.username}“ mit allen Einstellungen, Postfach-Verbindungen und lokalen Terminen löschen?`, { ok: 'Löschen', danger: true })) return;
    try { await del(`/api/admin/users/${u.id}`); d.close(); toast('Benutzer gelöscht'); done(); } catch (e) { fail(e); }
  };
  const d = dialog({
    title: isNew ? 'Benutzer anlegen' : `Benutzer ${u.username}`,
    body: h('div', { class: 'dialog-body stack' },
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Benutzername', username), h('label', { class: 'field' }, 'Anzeigename', displayName)),
      isLdap ? h('div', { class: 'banner' }, icon('server'), 'Anmeldung über LDAP/AD – Passwort und Name kommen aus dem Verzeichnis.')
        : h('label', { class: 'field' }, isNew ? 'Passwort' : 'Neues Passwort', password),
      h('label', { class: 'check' }, isAdmin, 'Administrator (darf Benutzer und LDAP verwalten)'),
      isLdap ? h('div', { class: 'small muted', style: { marginTop: '-8px' } }, 'Ist in den LDAP-Einstellungen eine Admin-Gruppe hinterlegt, wird diese Rolle bei jeder Anmeldung aus der Gruppe übernommen.') : null,
      h('label', { class: 'check' }, requireTotp, 'Zwei-Faktor-Anmeldung verpflichtend', isAdmin.checked ? h('span', { class: 'small muted' }, ' (für Admins immer)') : null),
      !isNew && u.totp ? h('label', { class: 'check' }, resetTotp, 'Zwei-Faktor-Anmeldung zurücksetzen (z. B. bei verlorenem Handy)') : null,
      !isNew && u.id !== state.me.id && u.sessions ? h('label', { class: 'check' }, logoutAll, `Auf allen Geräten abmelden (${u.sessions} Sitzung${u.sessions === 1 ? '' : 'en'})`) : null, err),
    foot: [!isNew && u.id !== state.me.id ? h('button', { class: 'btn danger', style: { marginRight: 'auto' }, onclick: remove }, icon('trash', 'sm'), 'Löschen') : null,
      h('button', { class: 'btn', onclick: () => d.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onclick: save }, 'Speichern')],
  });
}
