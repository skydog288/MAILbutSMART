// MAILbutSMART – E-Mail-Ansicht (Ordner, Liste, Lesebereich)
import { api, get, post, put, del, q, h, $, $$, icon, avatar, menu, state, toast, fail, listDate, longDate, groupLabel, fmtSize, confirmBox, promptBox, esc, dialog } from './util.js';
import { openCompose } from './compose.js';

const FOLDER_ICON = { '\\Inbox': 'inbox', '\\Sent': 'send', '\\Drafts': 'draft', '\\Trash': 'trash', '\\Junk': 'junk', '\\Archive': 'archive' };

// Sperrt im Mail-Rahmen jedes Nachladen externer Inhalte, solange der Benutzer die Bilder nicht freigegeben hat –
// zusätzlich zur Bereinigung auf dem Server und unabhängig davon, wie die Adresse in der Mail geschrieben ist
const mailCsp = (msg) => (msg.imagesShown ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${location.origin} data:; style-src 'unsafe-inline'; font-src data:">`);

const PAGE = 50; // Seitengröße des Servers (listMessages)

// UIDs gelten nur innerhalb eines Ordners. In der Suche über alle Ordner stehen Nachrichten aus mehreren Ordnern
// nebeneinander – Auswahl und Aktionen arbeiten darum immer mit dem Schlüssel „UID@Ordner“.
const keyOf = (folder, uid) => `${uid}@${folder}`;
const parseKey = (key) => { const i = key.indexOf('@'); return { uid: Number(key.slice(0, i)), folder: key.slice(i + 1) }; };
const plural = (n) => (n === 1 ? 'Nachricht' : `${n} Nachrichten`);

export class MailView {
  constructor() {
    this.folders = {};      // accountId -> Ordnerliste
    this.collapsed = new Set(JSON.parse(localStorage.getItem('mbs.collapsed') || '[]'));
    this.accountId = null; this.folder = null;
    this.messages = []; this.total = 0; this.loading = false;
    this.selected = new Set(); this.anchor = null; this.current = null;
    this.query = ''; this.filter = '';
    this.everywhere = false; this.failed = []; // Suche über alle Ordner, dabei nicht durchsuchbare Ordner
    this.compose = null;
    this.build();
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  // ---------- Grundgerüst ----------
  build() {
    this.navEl = h('div', { class: 'folders' });
    this.listTitle = h('h3', {}, 'Posteingang');
    this.msgsEl = h('div', { class: 'msgs' });
    this.msgsEl.addEventListener('scroll', () => {
      if (this.msgsEl.scrollTop + this.msgsEl.clientHeight > this.msgsEl.scrollHeight - 300) this.loadMore();
    });
    this.filterChips = [['', 'Alle'], ['unseen', 'Ungelesen'], ['flagged', 'Gekennzeichnet'], ['attachment', 'Mit Anhang']].map(([k, l]) =>
      h('button', { class: `chip ${k === '' ? 'active' : ''}`, onclick: () => this.setFilter(k) }, l));
    this.scopeChips = [[false, 'Dieser Ordner'], [true, 'Alle Ordner']].map(([all, l]) =>
      h('button', { class: 'chip', onclick: () => this.setScope(all) }, l));
    this.scopeEl = h('div', { class: 'filters scope', role: 'group', 'aria-label': 'Suchbereich' }, h('span', {}, 'Suchen in'), this.scopeChips);
    this.scopeEl.hidden = true;
    this.moreBtn = h('button', { class: 'icon-btn', title: 'Weitere Aktionen', onclick: (e) => this.folderMenu(e, this.accountId, this.folder) }, icon('more'));
    this.listPane = h('div', { class: 'list-pane' },
      h('div', { class: 'list-head' },
        h('button', { class: 'icon-btn back-btn', title: 'Ordner', onclick: () => this.el.classList.add('show-nav') }, icon('menu')),
        this.listTitle,
        h('button', { class: 'icon-btn', title: 'Aktualisieren', onclick: () => this.refresh() }, icon('refresh')),
        this.moreBtn),
      this.scopeEl, h('div', { class: 'filters' }, this.filterChips), this.msgsEl);
    this.ribbon = h('div', { class: 'ribbon' });
    this.reader = h('div', { class: 'reader-empty' }, this.emptyReader());
    this.readPane = h('div', { class: 'read-pane' }, this.ribbon, this.reader);
    this.el = h('div', { class: 'mail' },
      h('aside', { class: 'nav' },
        h('div', { class: 'nav-top' }, h('button', { class: 'btn primary', onclick: () => this.newMail() }, icon('plus'), 'Neue E-Mail')),
        this.navEl,
        h('div', { class: 'nav-foot' },
          h('button', { class: 'btn ghost small', onclick: () => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'accounts' })) }, icon('plus', 'sm'), 'Konto hinzufügen'))),
      this.listPane, this.readPane);
    this.renderRibbon();
  }

  emptyReader() {
    return h('div', {}, (() => { const s = icon('mail', 'big'); s.style.strokeWidth = '1'; return s; })(), h('div', { style: { marginTop: '10px' } }, 'Wähle eine Nachricht zum Lesen aus'),
      h('div', { class: 'small', style: { marginTop: '6px' } }, 'Tipp: Strg+N neue E-Mail · Strg+R Antworten · Entf Löschen'));
  }

  activate() { if (!this.loaded) { this.loaded = true; this.reloadNav(); } }

  get account() { return state.accounts.find((a) => a.id === this.accountId); }
  folderList(accId = this.accountId) { return this.folders[accId] || []; }
  folderBy(special, accId = this.accountId) { return this.folderList(accId).find((f) => f.special === special); }

  folderOf(path) { return this.folderList().find((f) => f.path === path); }
  special(path) { return this.folderOf(path)?.special; }
  get wide() { return this.everywhere && !!this.query; } // Liste zeigt gerade Treffer aus allen Ordnern

  // ---------- Navigation ----------
  async reloadNav() {
    if (!state.accounts.length) { this.navEl.replaceChildren(h('div', { class: 'list-empty small' }, 'Noch kein Postfach eingerichtet.')); this.msgsEl.replaceChildren(); return; }
    if (!state.accounts.find((a) => a.id === this.accountId)) { this.accountId = state.accounts[0].id; this.folder = 'INBOX'; }
    await Promise.all(state.accounts.map((a) => this.loadFolders(a.id)));
    this.renderNav();
    const inbox = this.folderBy('\\Inbox');
    if (!this.folderList().find((f) => f.path === this.folder)) this.folder = inbox?.path || 'INBOX';
    this.openFolder(this.accountId, this.folder);
  }

  async loadFolders(accId) {
    try { this.folders[accId] = await get(`/api/accounts/${accId}/folders`); this.folderError = null; }
    catch (e) { this.folders[accId] = []; this.folders[`err${accId}`] = e.message; }
  }

  renderNav() {
    const out = [];
    let totalUnread = 0;
    for (const a of state.accounts) {
      const list = this.folderList(a.id);
      const collapsed = this.collapsed.has(a.id);
      const head = h('div', { class: `acc-head ${collapsed ? 'collapsed' : ''}`, onclick: () => { collapsed ? this.collapsed.delete(a.id) : this.collapsed.add(a.id); localStorage.setItem('mbs.collapsed', JSON.stringify([...this.collapsed])); this.renderNav(); }, oncontextmenu: (e) => { e.preventDefault(); this.accountMenu(e, a); } },
        icon('chev', 'sm chev'), h('span', { class: 'em' }, a.name), a.autoreplyActive ? h('span', { class: 'badge-ooo', title: 'Abwesenheitsnotiz aktiv' }, 'Abwesend') : null);
      out.push(head);
      if (collapsed) continue;
      if (this.folders[`err${a.id}`] && !list.length) { out.push(h('div', { class: 'folder', style: { color: 'var(--danger)', height: 'auto', padding: '6px 10px' } }, h('span', { class: 'small' }, this.folders[`err${a.id}`]))); continue; }
      const ns = list.filter((f) => f.path.toUpperCase() !== 'INBOX').length > 0 && list.filter((f) => f.path.toUpperCase() !== 'INBOX').every((f) => f.path.toUpperCase().startsWith('INBOX' + (f.delimiter || '.')));
      const depthOf = (f) => { let d = 0, p = f.parent; while (p) { if (!(ns && p.toUpperCase() === 'INBOX')) d++; const par = list.find((x) => x.path === p); p = par?.parent; } return d; };
      for (const f of list) {
        if (f.special === '\\Inbox') totalUnread += f.unseen;
        const active = a.id === this.accountId && f.path === this.folder && !this.wide;
        const showCount = f.special === '\\Drafts' ? f.total : f.special === '\\Trash' || f.special === '\\Sent' ? 0 : f.unseen;
        const el = h('div', {
          class: `folder ${active ? 'active' : ''}`, title: f.path, style: { paddingLeft: `${10 + depthOf(f) * 16}px`, opacity: f.noselect ? 0.6 : 1 },
          onclick: () => { if (!f.noselect) { this.everywhere = false; this.openFolder(a.id, f.path); this.el.classList.remove('show-nav'); } },
          oncontextmenu: (e) => { e.preventDefault(); this.folderMenu(e, a.id, f.path); },
        }, icon(FOLDER_ICON[f.special] || 'folder', 'sm'), h('span', { class: 'name' }, f.label), showCount ? h('span', { class: 'count', style: f.special === '\\Drafts' ? { color: 'var(--muted)' } : null }, showCount) : null);
        // Nachrichten per Drag & Drop in Ordner verschieben
        el.addEventListener('dragover', (e) => { if (this.dragging && this.dragging.accountId === a.id && !f.noselect) { e.preventDefault(); el.classList.add('drop'); } });
        el.addEventListener('dragleave', () => el.classList.remove('drop'));
        el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drop'); if (this.dragging) this.moveTo(f.path, this.dragging.keys); });
        out.push(el);
      }
    }
    this.navEl.replaceChildren(...out);
    document.title = totalUnread > 0 ? `(${totalUnread}) MAILbutSMART` : 'MAILbutSMART';
  }

  accountMenu(e, a) {
    menu(e, [
      { label: 'Neuer Ordner', icon: 'plus', fn: () => this.createFolder(a.id, '') },
      { label: 'Ordner aktualisieren', icon: 'refresh', fn: async () => { await this.loadFolders(a.id); this.renderNav(); } },
      { label: 'Abwesenheitsnotiz', icon: 'plane', fn: () => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'autoreply' })) },
      { label: 'Kontoeinstellungen', icon: 'gear', fn: () => window.dispatchEvent(new CustomEvent('mbs:open-settings', { detail: 'accounts' })) },
    ]);
  }

  folderMenu(e, accId, path) {
    const f = this.folderList(accId).find((x) => x.path === path);
    if (!f) return;
    const items = [
      { label: 'Alle als gelesen markieren', icon: 'read', fn: () => this.run(post(`/api/accounts/${accId}/folders/read`, { path }), 'Alle als gelesen markiert', true) },
      { label: 'Neuer Unterordner', icon: 'plus', fn: () => this.createFolder(accId, path) },
    ];
    if (!f.special) {
      items.push({ label: 'Umbenennen', icon: 'draft', fn: async () => {
        const name = await promptBox('Ordner umbenennen', 'Neuer Name', f.name);
        if (!name || name === f.name) return;
        try { const r = await put(`/api/accounts/${accId}/folders`, { path, name }); const shown = this.folder === path || this.wide; if (this.folder === path) this.folder = r.path; await this.loadFolders(accId); this.renderNav();
          if (shown && accId === this.accountId) { this.clearSelection(); this.loadList(true); } } catch (err) { fail(err); }
      } });
    }
    if (f.special === '\\Trash' || f.special === '\\Junk') items.push('-', { label: 'Ordner leeren', icon: 'trash', danger: true, fn: async () => {
      if (!await confirmBox(`Alle Nachrichten in „${f.label}“ endgültig löschen?`, { ok: 'Endgültig löschen', danger: true })) return;
      this.run(post(`/api/accounts/${accId}/folders/empty`, { path }), 'Ordner geleert', true);
    } });
    if (!f.special) items.push('-', { label: 'Ordner löschen', icon: 'trash', danger: true, fn: async () => {
      if (!await confirmBox(`Ordner „${f.label}“ samt Inhalt endgültig löschen?`, { ok: 'Löschen', danger: true })) return;
      try { await del(`/api/accounts/${accId}/folders`, { path }); if (this.folder === path) this.folder = this.folderBy('\\Inbox', accId)?.path || 'INBOX'; await this.loadFolders(accId); this.renderNav(); this.openFolder(this.accountId, this.folder); } catch (err) { fail(err); }
    } });
    menu(e, items);
  }

  async createFolder(accId, parent) {
    const name = await promptBox(parent ? 'Neuer Unterordner' : 'Neuer Ordner', 'Name des Ordners');
    if (!name) return;
    try { await post(`/api/accounts/${accId}/folders`, { parent, name }); await this.loadFolders(accId); this.renderNav(); toast('Ordner angelegt'); } catch (e) { fail(e); }
  }

  async run(promise, okMsg, refresh) {
    try { await promise; if (okMsg) toast(okMsg); if (refresh) await this.refresh(); } catch (e) { fail(e); }
  }

  // ---------- Liste ----------
  openFolder(accId, path) {
    this.accountId = accId; this.folder = path;
    this.selected.clear(); this.current = null; this.closeReader();
    this.renderHead();
    this.renderNav();
    this.loadList(true);
  }

  renderHead() {
    this.listTitle.textContent = this.query ? `Suche: „${this.query}“` : (this.folderOf(this.folder)?.label || this.folder);
    this.scopeEl.hidden = !this.query;
    this.scopeChips.forEach((c, i) => { c.classList.toggle('active', this.everywhere === !!i); c.setAttribute('aria-pressed', this.everywhere === !!i); });
    this.moreBtn.hidden = this.wide; // die Ordner-Aktionen beträfen sonst einen Ordner, der gar nicht zu sehen ist
  }

  // Vor Suche und Filter: Sonst blieben Nachrichten ausgewählt, die danach nicht mehr zu sehen sind – und „Löschen“ träfe sie
  clearSelection() { this.selected.clear(); this.anchor = null; this.closeReader(); }

  setFilter(k) {
    this.filter = k; this.clearSelection();
    this.filterChips.forEach((c, i) => c.classList.toggle('active', ['', 'unseen', 'flagged', 'attachment'][i] === k));
    this.loadList(true);
  }

  search(qs) {
    if (qs === this.query) return;
    if (!this.query) this.everywhere = localStorage.getItem('mbs.searchAll') === '1'; // neue Suche: zuletzt gewählter Bereich
    this.query = qs; this.clearSelection();
    this.renderHead(); this.renderNav();
    this.loadList(true);
  }

  setScope(all) {
    localStorage.setItem('mbs.searchAll', all ? '1' : '0');
    if (all === this.everywhere) return;
    this.everywhere = all; this.clearSelection();
    this.renderHead(); this.renderNav();
    this.loadList(true);
  }

  async loadList(reset, { keep = false } = {}) {
    if (!this.accountId) return;
    const token = (this.listToken = Symbol());
    this.listAbort?.abort(); // die vorige Abfrage interessiert nicht mehr
    const abort = (this.listAbort = new AbortController());
    const { wide, folder } = this;
    this.moreError = false;
    if (reset && !keep) { this.messages = []; this.msgsEl.replaceChildren(h('div', { class: 'loading-row' }, h('span', { class: 'spinner' }), wide ? h('span', { class: 'muted' }, 'Alle Ordner werden durchsucht …') : null)); }
    this.loading = true;
    try {
      // Nachladen setzt dort an, wo die Liste aufhört. Seitengrenzen verschieben sich, wenn Mails dazukommen oder
      // gelöscht werden – darum nach UID abgleichen und weitergehen, bis etwas Neues dabei ist.
      const known = new Set(reset ? [] : this.messages.map((m) => m.key));
      let msgs = [], total = 0, end = false, failed = [];
      const load = async (p) => {
        const r = await api(`/api/accounts/${this.accountId}/messages?${q({ ...(wide ? { all: 1, more: reset ? '' : 1 } : { folder }), page: p, search: this.query, filter: this.filter })}`, { signal: abort.signal });
        for (const m of r.messages) {
          m.folder ??= folder; m.key = keyOf(m.folder, m.uid);
          if (!known.has(m.key)) { known.add(m.key); msgs.push(m); }
        }
        failed = r.failed || []; total = r.total; end = !r.messages.length;
      };
      if (reset) {
        const pages = keep ? Math.max(1, Math.ceil(this.messages.length / PAGE)) : 1;
        for (let p = 0; p < pages; p++) await load(p);
      } else {
        for (let p = Math.floor(this.messages.length / PAGE); !msgs.length && !end && token === this.listToken; p++) await load(p);
      }
      if (token !== this.listToken) return;
      this.messages = reset ? msgs : this.messages.concat(msgs);
      if (wide) this.messages.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      this.failed = failed;
      this.total = end ? this.messages.length : total;
      this.renderList();
    } catch (e) {
      if (token !== this.listToken) return;
      if (reset && !this.messages.length) this.msgsEl.replaceChildren(h('div', { class: 'list-empty' }, icon('alert'), h('div', {}, e.message)));
      else { // Was schon da ist, bleibt stehen
        fail(e);
        if (!reset) { this.moreError = true; this.renderList(); }
      }
    } finally { if (token === this.listToken) this.loading = false; }
  }

  loadMore() {
    if (this.loading || this.moreError || this.messages.length >= this.total) return;
    this.loadList(false);
  }

  async refresh() {
    await this.loadFolders(this.accountId);
    this.renderNav();
    await this.loadList(true, { keep: true });
  }

  renderList() {
    // Nur auswählbar, was auch in der Liste steht (z. B. nach dem Auffrischen verschwundene Nachrichten)
    const shown = new Set(this.messages.map((m) => m.key));
    for (const key of this.selected) if (!shown.has(key)) this.selected.delete(key);
    const { wide } = this;
    const note = wide && this.failed.length ? h('div', { class: 'list-note small' }, icon('alert', 'sm'),
      `Nicht durchsucht werden konnte: ${this.failed.map((p) => this.folderOf(p)?.label || p).join(', ')}`) : null;
    if (!this.messages.length) {
      const s = icon(this.query ? 'search' : 'inbox');
      this.msgsEl.replaceChildren(...[note, h('div', { class: 'list-empty' }, s, h('div', {}, this.query ? (wide ? 'Keine Treffer gefunden.' : 'Keine Treffer in diesem Ordner.') : this.filter ? 'Keine passenden Nachrichten.' : 'Dieser Ordner ist leer.'),
        this.query && !wide ? h('button', { class: 'btn', style: { margin: '14px auto 0' }, onclick: () => this.setScope(true) }, 'In allen Ordnern suchen') : null)].filter(Boolean));
      return;
    }
    const outgoing = new Set(this.folderList().filter((f) => ['\\Sent', '\\Drafts'].includes(f.special)).map((f) => f.path));
    const frag = note ? [note] : [];
    let lastGroup = null;
    for (const m of this.messages) {
      const isSent = outgoing.has(m.folder);
      const g = groupLabel(m.date);
      if (g !== lastGroup) { frag.push(h('div', { class: 'group-head' }, g)); lastGroup = g; }
      const who = isSent ? (m.to[0] ? (m.to[0].name || m.to[0].address) + (m.to.length > 1 ? ` +${m.to.length - 1}` : '') : '(kein Empfänger)') : (m.from.name || m.from.address || '(unbekannt)');
      const whoAddr = isSent ? m.to[0]?.address : m.from.address;
      const box = h('input', { type: 'checkbox', checked: this.selected.has(m.key), onclick: (e) => { e.stopPropagation(); this.toggleSel(m.key); } });
      const row = h('div', {
        class: `msg ${m.seen ? '' : 'unread'} ${this.selected.has(m.key) ? 'selected' : ''}`, draggable: 'true', 'data-key': m.key,
        onclick: (e) => this.clickMsg(m.key, e),
        ondblclick: () => { if (this.special(m.folder) === '\\Drafts') this.editDraft(m.key); },
        oncontextmenu: (e) => { e.preventDefault(); if (!this.selected.has(m.key)) this.clickMsg(m.key, {}); this.msgMenu(e); },
        ondragstart: (e) => { const keys = this.selected.has(m.key) ? [...this.selected] : [m.key]; this.dragging = { accountId: this.accountId, keys }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', `${keys.length} Nachricht(en)`); },
        ondragend: () => { this.dragging = null; },
      },
      avatar(isSent ? m.to[0]?.name : m.from.name, whoAddr), h('div', { class: 'sel-box' }, box),
      h('div', { class: 'who' }, who), h('div', { class: 'date' }, listDate(m.date)),
      h('div', { class: 'subj' }, m.subject || '(Kein Betreff)'),
      h('div', { class: 'icons' }, m.answered ? icon('reply', 'sm') : null, m.attachment ? icon('clip', 'sm') : null, m.flagged ? icon('flag', 'sm flagged') : null),
      h('div', { class: 'prev' }, wide ? h('span', { class: 'in', title: m.folder }, this.folderOf(m.folder)?.label || m.folder) : null, m.preview || '\u00a0'),
      h('div', { class: 'quick' },
        h('button', { class: 'icon-btn', title: m.seen ? 'Als ungelesen markieren' : 'Als gelesen markieren', onclick: (e) => { e.stopPropagation(); this.setFlag([m.key], { seen: !m.seen }); } }, icon(m.seen ? 'unread' : 'read', 'sm')),
        h('button', { class: 'icon-btn', title: m.flagged ? 'Kennzeichnung entfernen' : 'Kennzeichnen', onclick: (e) => { e.stopPropagation(); this.setFlag([m.key], { flagged: !m.flagged }); } }, icon('flag', 'sm')),
        h('button', { class: 'icon-btn', title: 'Löschen', onclick: (e) => { e.stopPropagation(); this.deleteMsgs([m.key]); } }, icon('trash', 'sm'))));
      frag.push(row);
    }
    if (this.messages.length < this.total) frag.push(h('div', { class: 'loadmore' }, this.moreError
      ? h('button', { class: 'btn', onclick: () => { this.moreError = false; this.renderList(); this.loadMore(); } }, 'Weitere laden')
      : h('span', { class: 'spinner' })));
    this.msgsEl.replaceChildren(...frag);
    this.listPane.classList.toggle('multi', this.selected.size > 1);
  }

  clickMsg(key, e) {
    if (e.ctrlKey || e.metaKey) return this.toggleSel(key);
    if (e.shiftKey && this.anchor != null) {
      const ids = this.messages.map((m) => m.key);
      const [a, b] = [ids.indexOf(this.anchor), ids.indexOf(key)].sort((x, y) => x - y);
      this.selected = new Set(ids.slice(a, b + 1));
      this.renderList(); this.renderRibbon(); this.showMultiInfo();
      return;
    }
    this.selected = new Set([key]); this.anchor = key;
    this.renderList();
    this.openMessage(key);
    this.el.classList.add('show-read');
  }

  toggleSel(key) {
    this.selected.has(key) ? this.selected.delete(key) : this.selected.add(key);
    this.anchor = key;
    this.renderList(); this.renderRibbon();
    if (this.selected.size > 1) this.showMultiInfo();
    else if (this.selected.size === 1) this.openMessage([...this.selected][0]);
    else this.closeReader();
  }

  showMultiInfo() {
    this.current = null;
    this.reader.className = 'reader-empty';
    this.reader.replaceChildren(h('div', {}, icon('check', 'big'), h('div', { style: { marginTop: '10px', fontSize: '16px', color: 'var(--text)' } }, `${this.selected.size} Nachrichten ausgewählt`),
      h('div', { class: 'small', style: { marginTop: '6px' } }, 'Aktionen in der Leiste oben gelten für alle ausgewählten Nachrichten.')));
    this.renderRibbon();
  }

  closeReader() {
    this.current = null; this.readToken = null; // eine noch ladende Nachricht nicht mehr anzeigen
    this.reader.className = 'reader-empty';
    this.reader.replaceChildren(this.emptyReader());
    this.renderRibbon();
  }

  // ---------- Lesebereich ----------
  async openMessage(key) {
    const { uid, folder } = parseKey(key);
    this.closeCompose(true);
    const token = (this.readToken = Symbol());
    this.reader.className = 'reader';
    this.reader.replaceChildren(h('div', { class: 'loading-row' }, h('span', { class: 'spinner' })));
    try {
      const msg = await get(`/api/accounts/${this.accountId}/message?${q({ folder, uid, images: state.me.settings.loadImages ? 1 : '' })}`);
      if (token !== this.readToken) return;
      msg.accountId = this.accountId; msg.key = key; msg.imagesShown = !!state.me.settings.loadImages;
      this.current = msg;
      const lm = this.messages.find((m) => m.key === key);
      if (lm && !lm.seen) { lm.seen = true; this.renderList(); this.bumpUnread(folder, -1); }
      this.renderReader(msg);
      this.renderRibbon();
    } catch (e) {
      if (token === this.readToken) this.reader.replaceChildren(h('div', { class: 'banner' }, icon('alert'), e.message));
    }
  }

  bumpUnread(folder, n) {
    const f = this.folderOf(folder);
    if (f) { f.unseen = Math.max(0, f.unseen + n); this.renderNav(); }
  }

  async showImages(msg) {
    try {
      const full = await get(`/api/accounts/${msg.accountId}/message?${q({ folder: msg.folder, uid: msg.uid, peek: 1, images: 1 })}`);
      full.accountId = msg.accountId; full.key = msg.key; full.remoteImages = 0; full.imagesShown = true;
      this.current = full; this.renderReader(full);
    } catch (e) { fail(e); }
  }

  renderReader(msg) {
    const from = msg.from[0] || { name: '', address: '' };
    const fmtList = (l) => l.map((a) => a.name ? `${a.name} <${a.address}>` : a.address).join('; ');
    const parts = [h('h1', {}, msg.subject || '(Kein Betreff)')];
    parts.push(h('div', { class: 'sender' }, avatar(from.name, from.address),
      h('div', { class: 'meta' },
        h('div', {}, h('span', { class: 'name' }, from.name || from.address), from.name ? h('span', { class: 'addr' }, `<${from.address}>`) : null),
        h('div', { class: 'rcpt', title: fmtList(msg.to) }, 'An: ', fmtList(msg.to) || '–'),
        msg.cc.length ? h('div', { class: 'rcpt', title: fmtList(msg.cc) }, 'Cc: ', fmtList(msg.cc)) : null),
      h('div', { class: 'when' }, msg.date ? longDate(msg.date) : ''),
    ));
    if (msg.calendar) parts.push(h('div', { class: 'banner accent' }, icon('calendar'), 'Diese Nachricht enthält einen Termin.',
      h('button', { class: 'btn primary', onclick: (e) => this.importInvite(e, msg) }, 'In Kalender übernehmen')));
    if (msg.remoteImages) parts.push(h('div', { class: 'banner' }, icon('shield'), `Externe Inhalte wurden zum Schutz deiner Privatsphäre blockiert.`,
      h('button', { class: 'btn', onclick: () => this.showImages(msg) }, 'Bilder anzeigen')));
    if (msg.attachments.length) {
      const base = `/api/accounts/${msg.accountId}/message/attachment?${q({ folder: msg.folder, uid: msg.uid })}`;
      parts.push(h('div', { class: 'atts' }, msg.attachments.map((a) => {
        const ext = (a.filename.split('.').pop() || '').slice(0, 4);
        return h('a', { class: 'att', href: `${base}&index=${a.index}`, target: '_blank', title: `${a.filename} öffnen` },
          h('span', { class: 'ext' }, ext), h('span', { style: { minWidth: 0 } }, h('div', { class: 'fn' }, a.filename), h('div', { class: 'sz' }, fmtSize(a.size))),
          h('span', { class: 'icon-btn', title: 'Herunterladen', onclick: (e) => { e.preventDefault(); e.stopPropagation(); location.href = `${base}&index=${a.index}&download=1`; } }, icon('download', 'sm')));
      })));
    }
    const html = msg.html;
    const frame = h('iframe', { sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', title: 'Nachricht', referrerpolicy: 'no-referrer' });
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">${mailCsp(msg)}<base target="_blank"><style>
      html,body{margin:0;padding:0;background:#fff;color:#1a1a1a;font:14px/1.55 Inter,'Segoe UI',Arial,sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
      img{max-width:100%;height:auto} img[src=""]{display:none} pre{white-space:pre-wrap} blockquote{margin:0 0 0 4px;padding-left:12px;border-left:3px solid #c9d5e5;color:#445}
      table{max-width:100%} a{color:#1f5fbf}</style></head><body>${html}</body></html>`;
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument; if (!doc) return;
      const fit = () => { frame.style.height = `${Math.max(60, doc.documentElement.scrollHeight)}px`; };
      fit();
      try { new ResizeObserver(fit).observe(doc.body); } catch { /* ältere Browser */ }
      doc.querySelectorAll('img').forEach((i) => i.addEventListener('load', fit));
      // mailto:-Links öffnen das eigene Verfassen-Fenster
      doc.addEventListener('click', (e) => {
        const a = e.target.closest('a[href^="mailto:"]');
        if (a) { e.preventDefault(); const addr = decodeURIComponent(a.getAttribute('href').slice(7).split('?')[0]); this.newMail([{ name: '', address: addr }]); }
      });
    });
    parts.push(h('div', { class: 'paper' }, frame));
    this.reader.replaceChildren(...parts);
    this.reader.scrollTop = 0;
  }

  async importInvite(e, msg) {
    const cals = await get('/api/calendars').catch(() => [{ id: 'local', name: 'Mein Kalender' }]);
    const doImport = async (calendarId) => {
      try { const r = await post('/api/calendar/import', { accountId: msg.accountId, folder: msg.folder, uid: msg.uid, calendarId }); const t = r.count > 1 ? `${r.count} Termine` : `Termin „${r.title || 'Ohne Titel'}“`;
        if (r.count > 1) toast(`${t} übernommen`);
        else if (r.action === 'unknown') toast(`${t} wurde abgesagt, steht aber nicht in deinem Kalender`, 'info');
        else toast(`${t} ${{ updated: 'aktualisiert', cancelled: 'wurde abgesagt und entfernt' }[r.action] || 'übernommen'}`);
        window.dispatchEvent(new Event('mbs:calendars-changed'));
      }
      catch (err) { fail(err); }
    };
    const usable = cals.filter((c) => !c.error);
    if (usable.length === 1) return doImport(usable[0].id);
    menu(e, [{ head: 'In welchen Kalender?' }, ...usable.map((c) => ({ label: `${c.name} (${c.source})`, icon: 'calendar', fn: () => doImport(c.id) }))]);
  }

  // ---------- Aktionsleiste ----------
  renderRibbon() {
    const sel = this.selectedKeys();
    const one = !!this.current && sel.length <= 1;
    const any = sel.length > 0;
    const isDraft = one && this.special(this.current.folder) === '\\Drafts';
    const b = (ic, label, fn, enabled = true, title, pri = false) => h('button', { class: `btn ghost ${pri ? 'pri' : ''}`, disabled: !enabled, onclick: fn, title: title || label }, icon(ic), h('span', {}, label));
    const first = this.messages.find((m) => m.key === sel[0]);
    this.ribbon.replaceChildren(...[
      h('button', { class: 'icon-btn back-btn', title: 'Zurück', onclick: () => this.el.classList.remove('show-read') }, icon('left')),
      b('trash', 'Löschen', () => this.deleteMsgs(sel), any, 'Löschen (Entf)', true),
      b('archive', 'Archivieren', () => this.archive(sel), any),
      b('move', 'Verschieben', (e) => this.moveMenu(e, sel), any),
      h('span', { class: 'sep' }),
      isDraft && one ? b('draft', 'Bearbeiten', () => this.editDraft(this.current.key), true) : null,
      b('reply', 'Antworten', () => this.reply('reply'), one && !isDraft, 'Antworten (Strg+R)', true),
      b('replyAll', 'Allen antworten', () => this.reply('replyAll'), one && !isDraft, 'Allen antworten (Strg+Umschalt+R)'),
      b('forward', 'Weiterleiten', () => this.reply('forward'), one, 'Weiterleiten (Strg+F)', true),
      h('span', { class: 'sep' }),
      b(first && !first.seen ? 'read' : 'unread', first && !first.seen ? 'Gelesen' : 'Ungelesen', () => this.setFlag(sel, { seen: !first?.seen }), any),
      b('flag', first?.flagged ? 'Kennz. entfernen' : 'Kennzeichnen', () => this.setFlag(sel, { flagged: !first?.flagged }), any),
      h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', title: 'Weitere Aktionen', disabled: !one, onclick: (e) => this.msgMenu(e) }, icon('more')),
    ].filter(Boolean));
  }

  selectedKeys() { return this.selected.size ? [...this.selected] : this.current ? [this.current.key] : []; }

  msgMenu(e) {
    const sel = this.selectedKeys();
    if (!sel.length) return;
    const items = [
      { label: 'Antworten', icon: 'reply', fn: () => this.reply('reply') },
      { label: 'Allen antworten', icon: 'replyAll', fn: () => this.reply('replyAll') },
      { label: 'Weiterleiten', icon: 'forward', fn: () => this.reply('forward') },
      '-',
      { label: 'Als gelesen markieren', icon: 'read', fn: () => this.setFlag(sel, { seen: true }) },
      { label: 'Als ungelesen markieren', icon: 'unread', fn: () => this.setFlag(sel, { seen: false }) },
      { label: 'Kennzeichnen', icon: 'flag', fn: () => this.setFlag(sel, { flagged: true }) },
      { label: 'Kennzeichnung entfernen', icon: 'flag', fn: () => this.setFlag(sel, { flagged: false }) },
      '-',
      { label: 'Verschieben …', icon: 'move', fn: () => this.moveMenu(e, sel) },
      { label: 'Als Junk markieren', icon: 'junk', fn: () => { const j = this.folderBy('\\Junk'); j ? this.moveTo(j.path, sel) : toast('Kein Junk-Ordner vorhanden', 'error'); } },
    ];
    if (sel.length === 1) items.push('-',
      { label: 'Drucken', icon: 'print', fn: () => this.print() },
      { label: 'Original herunterladen (.eml)', icon: 'code', fn: () => { location.href = `/api/accounts/${this.accountId}/message/source?${q(parseKey(sel[0]))}`; } });
    items.push('-', { label: 'Endgültig löschen', icon: 'trash', danger: true, fn: () => this.deleteMsgs(sel, true) });
    if (sel.length > 1) items.splice(0, 4);
    menu(e, items);
  }

  print() {
    const f = this.reader.querySelector('iframe');
    if (!f || !this.current) return;
    const m = this.current;
    const w = window.open('', '_blank');
    if (!w) return toast('Popup wurde blockiert', 'error');
    w.document.write(`<!doctype html>${mailCsp(m)}<title>${esc(m.subject)}</title><style>body{font:14px/1.5 Arial,sans-serif;margin:30px}h1{font-size:20px}.m{color:#555;margin-bottom:18px;border-bottom:1px solid #ccc;padding-bottom:10px}</style>
      <h1>${esc(m.subject)}</h1><div class="m">Von: ${esc(m.from.map((a) => `${a.name} <${a.address}>`).join(', '))}<br>An: ${esc(m.to.map((a) => a.address).join(', '))}<br>Datum: ${esc(longDate(m.date))}</div>${f.contentDocument.body.innerHTML}`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
  }

  moveMenu(e, keys) {
    const all = this.folderList();
    const ns = all.some((f) => f.path.toUpperCase().startsWith('INBOX' + (f.delimiter || '.')));
    const depth = (f) => { let d = 0, p = f.parent; while (p) { if (!(ns && p.toUpperCase() === 'INBOX')) d++; p = all.find((x) => x.path === p)?.parent; } return d; };
    const from = new Set(keys.map((k) => parseKey(k).folder));
    const list = all.filter((f) => !f.noselect && !(from.size === 1 && from.has(f.path)));
    menu(e, [{ head: 'Verschieben nach' }, ...list.map((f) => ({ label: f.label, indent: depth(f), icon: FOLDER_ICON[f.special] || 'folder', fn: () => this.moveTo(f.path, keys) })),
      '-', { label: 'Neuer Ordner …', icon: 'plus', fn: async () => {
        const name = await promptBox('Neuer Ordner', 'Name des Ordners'); if (!name) return;
        try { const r = await post(`/api/accounts/${this.accountId}/folders`, { parent: '', name }); await this.moveTo(r.path, keys); await this.loadFolders(this.accountId); this.renderNav(); } catch (err) { fail(err); }
      } }]);
  }

  removeFromList(keys) {
    const set = new Set(keys);
    const idx = this.messages.findIndex((m) => set.has(m.key));
    const before = this.messages.length;
    this.messages = this.messages.filter((m) => !set.has(m.key));
    this.total -= before - this.messages.length;
    this.selected.clear();
    const next = this.messages[Math.min(Math.max(idx, 0), this.messages.length - 1)];
    this.renderList();
    if (next && this.current && set.has(this.current.key) && state.me.settings.autoAdvance !== false) { this.selected.add(next.key); this.renderList(); this.openMessage(next.key); }
    else this.closeReader();
  }

  // Führt eine Aktion je Ordner aus und liefert, was geklappt hat – scheitert ein Ordner, sind die anderen trotzdem erledigt
  async perFolder(keys, action, body) {
    const groups = new Map(), done = [];
    for (const key of keys) { const { folder } = parseKey(key); groups.set(folder, [...(groups.get(folder) || []), key]); }
    for (const [folder, list] of groups) {
      try { await post(`/api/accounts/${this.accountId}/messages/${action}`, { folder, uids: list.map((k) => parseKey(k).uid), ...body }); done.push(...list); }
      catch (e) { fail(e); }
    }
    return done;
  }

  async moveTo(target, keys) {
    if (!keys?.length) return;
    const label = this.folderOf(target)?.label || target;
    const move = keys.filter((k) => parseKey(k).folder !== target);
    if (!move.length) return toast(`Liegt bereits in „${label}“`, 'info');
    this.moved(await this.perFolder(move, 'move', { target }), (n) => `${plural(n)} nach „${label}“ verschoben`);
  }

  async deleteMsgs(keys, permanent = false) {
    if (!keys.length) return;
    const forever = keys.filter((k) => permanent || this.special(parseKey(k).folder) === '\\Trash');
    const rest = keys.filter((k) => !forever.includes(k));
    if (forever.length && !await confirmBox(rest.length
      ? `${forever.length} von ${keys.length} Nachrichten liegen bereits in „Gelöschte Elemente“ und werden endgültig gelöscht. Das kann nicht rückgängig gemacht werden.`
      : `${keys.length === 1 ? 'Diese Nachricht' : plural(keys.length)} endgültig löschen? Das kann nicht rückgängig gemacht werden.`, { ok: 'Endgültig löschen', danger: true })) return;
    const done = [...await this.perFolder(rest, 'delete', { permanent: false }), ...await this.perFolder(forever, 'delete', { permanent: true })];
    this.moved(done, (n) => (rest.length ? `${plural(n)} gelöscht` : 'Endgültig gelöscht'));
  }

  async archive(keys) {
    const target = this.folderBy('\\Archive')?.path;
    const move = keys.filter((k) => parseKey(k).folder !== target);
    if (!move.length) return toast('Liegt bereits im Archiv', 'info');
    this.moved(await this.perFolder(move, 'archive'), () => 'Archiviert');
  }

  moved(done, text) {
    if (!done.length) return;
    this.removeFromList(done); toast(text(done.length));
    this.loadFolders(this.accountId).then(() => this.renderNav());
  }

  async setFlag(keys, flags) {
    const done = new Set(await this.perFolder(keys, 'flags', flags));
    if (!done.size) return;
    for (const m of this.messages) if (done.has(m.key)) {
      if (flags.seen !== undefined && m.seen !== flags.seen) this.bumpUnread(m.folder, flags.seen ? -1 : 1);
      Object.assign(m, flags);
    }
    this.renderList(); this.renderRibbon();
  }

  // ---------- Verfassen ----------
  newMail(to) {
    if (!state.accounts.length) return toast('Bitte zuerst ein Postfach einrichten.', 'error');
    this.openComposer({ mode: 'new', accountId: this.accountId || state.accounts[0].id, to });
  }
  async reply(mode) {
    if (!this.current) return;
    let msg = this.current;
    // Die Bilder stehen dann im Zitat, werden beim Verfassen aber nicht geladen (imagesShown ist nicht gesetzt)
    if (msg.remoteImages) {
      try { msg = await get(`/api/accounts/${this.accountId}/message?${q({ folder: msg.folder, uid: msg.uid, peek: 1, images: 1 })}`); msg.accountId = this.accountId; } catch { /* dann ohne Bilder */ }
    }
    this.openComposer({ mode, accountId: this.accountId, msg });
  }
  async editDraft(key) {
    const accountId = this.accountId;
    const { uid, folder } = parseKey(key);
    try {
      const msg = await get(`/api/accounts/${accountId}/message?${q({ folder, uid, peek: 1, images: 1 })}`);
      msg.accountId = accountId; msg.imagesShown = !!state.me.settings.loadImages;
      // Anhänge mitladen: Beim Speichern ersetzt der neue Entwurf den alten vollständig. Klappt das Laden nicht,
      // wird der Entwurf nicht geöffnet – sonst gingen sie beim nächsten Speichern verloren.
      const files = await Promise.all(msg.attachments.map(async (a) => {
        const r = await fetch(`/api/accounts/${accountId}/message/attachment?${q({ folder: msg.folder, uid: msg.uid, index: a.index, download: 1 })}`, { credentials: 'same-origin' });
        if (!r.ok) throw new Error(`Der Anhang „${a.filename}“ konnte nicht geladen werden – der Entwurf wurde nicht geöffnet.`);
        return new File([await r.blob()], a.filename, { type: a.contentType });
      }));
      this.openComposer({ mode: 'draft', accountId, msg, files });
    } catch (e) { fail(e); }
  }
  openComposer(opts) {
    this.closeCompose(true);
    this.el.classList.add('show-read');
    const ctl = openCompose({
      ...opts, container: this.readPane, folders: this.folders,
      onClose: (sent) => { if (this.compose === ctl) this.compose = null; if (sent) { this.loadFolders(this.accountId).then(() => this.renderNav()); if (this.wide ? opts.mode === 'draft' : ['\\Sent', '\\Drafts'].includes(this.special(this.folder))) this.loadList(true, { keep: true }); } },
    });
    this.compose = ctl;
  }
  closeCompose(silent) { if (this.compose && !this.compose.popped) { this.compose.close(silent); this.compose = null; } }

  // ---------- Push ----------
  onPush(d) {
    clearTimeout(this.pushT);
    this.pushT = setTimeout(async () => {
      await this.loadFolders(d.accountId);
      this.renderNav();
      const inbox = this.folderBy('\\Inbox', d.accountId);
      if (d.accountId === this.accountId && (this.folder === inbox?.path || this.folder === 'INBOX') && !this.query) await this.loadList(true, { keep: true });
    }, 600);
  }

  // ---------- Tastatur ----------
  onKey(e) {
    if (!this.el.isConnected || document.querySelector('.overlay')) return;
    const t = e.target;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && k === 'n') { e.preventDefault(); this.newMail(); }
    else if (ctrl && e.shiftKey && k === 'r') { e.preventDefault(); this.reply('replyAll'); }
    else if (ctrl && k === 'r') { e.preventDefault(); this.reply('reply'); }
    else if (ctrl && k === 'f' && this.current) { e.preventDefault(); this.reply('forward'); }
    else if (ctrl && k === 'q') { e.preventDefault(); this.setFlag(this.selectedKeys(), { seen: true }); }
    else if (ctrl && k === 'u') { e.preventDefault(); this.setFlag(this.selectedKeys(), { seen: false }); }
    else if (k === 'delete' || (k === 'backspace' && ctrl)) { e.preventDefault(); this.deleteMsgs(this.selectedKeys(), e.shiftKey); }
    else if (k === 'arrowdown' || k === 'arrowup' || k === 'j' || k === 'k') {
      if (!this.messages.length) return;
      e.preventDefault();
      const cur = this.current?.key ?? this.anchor;
      let i = this.messages.findIndex((m) => m.key === cur);
      i = (k === 'arrowdown' || k === 'j') ? Math.min(this.messages.length - 1, i + 1) : Math.max(0, i - 1);
      const m = this.messages[i];
      this.clickMsg(m.key, {});
      this.msgsEl.querySelector(`[data-key="${CSS.escape(m.key)}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (k === 'f5') { e.preventDefault(); this.refresh(); }
  }
}
