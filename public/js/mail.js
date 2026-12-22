// MAILbutSMART – E-Mail-Ansicht (Ordner, Liste, Lesebereich)
import { get, post, put, del, q, h, $, $$, icon, avatar, menu, state, toast, fail, listDate, longDate, groupLabel, fmtSize, confirmBox, promptBox, esc, dialog } from './util.js';
import { openCompose } from './compose.js';

const FOLDER_ICON = { '\\Inbox': 'inbox', '\\Sent': 'send', '\\Drafts': 'draft', '\\Trash': 'trash', '\\Junk': 'junk', '\\Archive': 'archive' };

// Sperrt im Mail-Rahmen jedes Nachladen externer Inhalte, solange der Benutzer die Bilder nicht freigegeben hat –
// zusätzlich zur Bereinigung auf dem Server und unabhängig davon, wie die Adresse in der Mail geschrieben ist
const mailCsp = (msg) => (msg.imagesShown ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${location.origin} data:; style-src 'unsafe-inline'; font-src data:">`);

const PAGE = 50; // Seitengröße des Servers (listMessages)

export class MailView {
  constructor() {
    this.folders = {};      // accountId -> Ordnerliste
    this.collapsed = new Set(JSON.parse(localStorage.getItem('mbs.collapsed') || '[]'));
    this.accountId = null; this.folder = null;
    this.messages = []; this.total = 0; this.loading = false;
    this.selected = new Set(); this.anchor = null; this.current = null;
    this.query = ''; this.filter = '';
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
    this.listPane = h('div', { class: 'list-pane' },
      h('div', { class: 'list-head' },
        h('button', { class: 'icon-btn back-btn', title: 'Ordner', onclick: () => this.el.classList.add('show-nav') }, icon('menu')),
        this.listTitle,
        h('button', { class: 'icon-btn', title: 'Aktualisieren', onclick: () => this.refresh() }, icon('refresh')),
        h('button', { class: 'icon-btn', title: 'Weitere Aktionen', onclick: (e) => this.folderMenu(e, this.accountId, this.folder) }, icon('more'))),
      h('div', { class: 'filters' }, this.filterChips), this.msgsEl);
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
        const active = a.id === this.accountId && f.path === this.folder;
        const showCount = f.special === '\\Drafts' ? f.total : f.special === '\\Trash' || f.special === '\\Sent' ? 0 : f.unseen;
        const el = h('div', {
          class: `folder ${active ? 'active' : ''}`, title: f.path, style: { paddingLeft: `${10 + depthOf(f) * 16}px`, opacity: f.noselect ? 0.6 : 1 },
          onclick: () => { if (!f.noselect) { this.openFolder(a.id, f.path); this.el.classList.remove('show-nav'); } },
          oncontextmenu: (e) => { e.preventDefault(); this.folderMenu(e, a.id, f.path); },
        }, icon(FOLDER_ICON[f.special] || 'folder', 'sm'), h('span', { class: 'name' }, f.label), showCount ? h('span', { class: 'count', style: f.special === '\\Drafts' ? { color: 'var(--muted)' } : null }, showCount) : null);
        // Nachrichten per Drag & Drop in Ordner verschieben
        el.addEventListener('dragover', (e) => { if (this.dragging && this.dragging.accountId === a.id && !f.noselect) { e.preventDefault(); el.classList.add('drop'); } });
        el.addEventListener('dragleave', () => el.classList.remove('drop'));
        el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drop'); if (this.dragging) this.moveTo(f.path, this.dragging.uids); });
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
        try { const r = await put(`/api/accounts/${accId}/folders`, { path, name }); if (this.folder === path) this.folder = r.path; await this.loadFolders(accId); this.renderNav(); } catch (err) { fail(err); }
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
    const f = this.folderList().find((x) => x.path === path);
    this.listTitle.textContent = this.query ? `Suche: „${this.query}“` : (f?.label || path);
    this.renderNav();
    this.loadList(true);
  }

  // Vor Suche und Filter: Sonst blieben Nachrichten ausgewählt, die danach nicht mehr zu sehen sind – und „Löschen“ träfe sie
  clearSelection() { this.selected.clear(); this.anchor = null; this.closeReader(); }

  setFilter(k) {
    this.filter = k; this.clearSelection();
    this.filterChips.forEach((c, i) => c.classList.toggle('active', ['', 'unseen', 'flagged', 'attachment'][i] === k));
    this.loadList(true);
  }

  search(qs) {
    this.query = qs; this.clearSelection();
    const f = this.folderList().find((x) => x.path === this.folder);
    this.listTitle.textContent = qs ? `Suche: „${qs}“` : (f?.label || this.folder);
    this.loadList(true);
  }

  async loadList(reset, { keep = false } = {}) {
    if (!this.accountId) return;
    const token = (this.listToken = Symbol());
    this.moreError = false;
    if (reset && !keep) { this.messages = []; this.msgsEl.replaceChildren(h('div', { class: 'loading-row' }, h('span', { class: 'spinner' }))); }
    this.loading = true;
    try {
      // Nachladen setzt dort an, wo die Liste aufhört. Seitengrenzen verschieben sich, wenn Mails dazukommen oder
      // gelöscht werden – darum nach UID abgleichen und weitergehen, bis etwas Neues dabei ist.
      const known = new Set(reset ? [] : this.messages.map((m) => m.uid));
      let msgs = [], total = 0, end = false;
      const load = async (p) => {
        const r = await get(`/api/accounts/${this.accountId}/messages?${q({ folder: this.folder, page: p, search: this.query, filter: this.filter })}`);
        for (const m of r.messages) if (!known.has(m.uid)) { known.add(m.uid); msgs.push(m); }
        total = r.total; end = !r.messages.length;
      };
      if (reset) {
        const pages = keep ? Math.max(1, Math.ceil(this.messages.length / PAGE)) : 1;
        for (let p = 0; p < pages; p++) await load(p);
      } else {
        for (let p = Math.floor(this.messages.length / PAGE); !msgs.length && !end && token === this.listToken; p++) await load(p);
      }
      if (token !== this.listToken) return;
      this.messages = reset ? msgs : this.messages.concat(msgs);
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
    const shown = new Set(this.messages.map((m) => m.uid));
    for (const uid of this.selected) if (!shown.has(uid)) this.selected.delete(uid);
    if (!this.messages.length) {
      const s = icon(this.query ? 'search' : 'inbox');
      this.msgsEl.replaceChildren(h('div', { class: 'list-empty' }, s, h('div', {}, this.query ? 'Keine Treffer gefunden.' : this.filter ? 'Keine passenden Nachrichten.' : 'Dieser Ordner ist leer.')));
      return;
    }
    const isSent = ['\\Sent', '\\Drafts'].includes(this.folderList().find((f) => f.path === this.folder)?.special);
    const frag = [];
    let lastGroup = null;
    for (const m of this.messages) {
      const g = groupLabel(m.date);
      if (g !== lastGroup) { frag.push(h('div', { class: 'group-head' }, g)); lastGroup = g; }
      const who = isSent ? (m.to[0] ? (m.to[0].name || m.to[0].address) + (m.to.length > 1 ? ` +${m.to.length - 1}` : '') : '(kein Empfänger)') : (m.from.name || m.from.address || '(unbekannt)');
      const whoAddr = isSent ? m.to[0]?.address : m.from.address;
      const box = h('input', { type: 'checkbox', checked: this.selected.has(m.uid), onclick: (e) => { e.stopPropagation(); this.toggleSel(m.uid); } });
      const row = h('div', {
        class: `msg ${m.seen ? '' : 'unread'} ${this.selected.has(m.uid) ? 'selected' : ''}`, draggable: 'true', 'data-uid': m.uid,
        onclick: (e) => this.clickMsg(m.uid, e),
        ondblclick: () => { if (this.folderList().find((f) => f.path === this.folder)?.special === '\\Drafts') this.editDraft(m.uid); },
        oncontextmenu: (e) => { e.preventDefault(); if (!this.selected.has(m.uid)) this.clickMsg(m.uid, {}); this.msgMenu(e); },
        ondragstart: (e) => { const uids = this.selected.has(m.uid) ? [...this.selected] : [m.uid]; this.dragging = { accountId: this.accountId, uids }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', `${uids.length} Nachricht(en)`); },
        ondragend: () => { this.dragging = null; },
      },
      avatar(isSent ? m.to[0]?.name : m.from.name, whoAddr), h('div', { class: 'sel-box' }, box),
      h('div', { class: 'who' }, who), h('div', { class: 'date' }, listDate(m.date)),
      h('div', { class: 'subj' }, m.subject || '(Kein Betreff)'),
      h('div', { class: 'icons' }, m.answered ? icon('reply', 'sm') : null, m.attachment ? icon('clip', 'sm') : null, m.flagged ? icon('flag', 'sm flagged') : null),
      h('div', { class: 'prev' }, m.preview || '\u00a0'),
      h('div', { class: 'quick' },
        h('button', { class: 'icon-btn', title: m.seen ? 'Als ungelesen markieren' : 'Als gelesen markieren', onclick: (e) => { e.stopPropagation(); this.setFlag([m.uid], { seen: !m.seen }); } }, icon(m.seen ? 'unread' : 'read', 'sm')),
        h('button', { class: 'icon-btn', title: m.flagged ? 'Kennzeichnung entfernen' : 'Kennzeichnen', onclick: (e) => { e.stopPropagation(); this.setFlag([m.uid], { flagged: !m.flagged }); } }, icon('flag', 'sm')),
        h('button', { class: 'icon-btn', title: 'Löschen', onclick: (e) => { e.stopPropagation(); this.deleteMsgs([m.uid]); } }, icon('trash', 'sm'))));
      frag.push(row);
    }
    if (this.messages.length < this.total) frag.push(h('div', { class: 'loadmore' }, this.moreError
      ? h('button', { class: 'btn', onclick: () => { this.moreError = false; this.renderList(); this.loadMore(); } }, 'Weitere laden')
      : h('span', { class: 'spinner' })));
    this.msgsEl.replaceChildren(...frag);
    this.listPane.classList.toggle('multi', this.selected.size > 1);
  }

  clickMsg(uid, e) {
    if (e.ctrlKey || e.metaKey) return this.toggleSel(uid);
    if (e.shiftKey && this.anchor != null) {
      const ids = this.messages.map((m) => m.uid);
      const [a, b] = [ids.indexOf(this.anchor), ids.indexOf(uid)].sort((x, y) => x - y);
      this.selected = new Set(ids.slice(a, b + 1));
      this.renderList(); this.renderRibbon(); this.showMultiInfo();
      return;
    }
    this.selected = new Set([uid]); this.anchor = uid;
    this.renderList();
    this.openMessage(uid);
    this.el.classList.add('show-read');
  }

  toggleSel(uid) {
    this.selected.has(uid) ? this.selected.delete(uid) : this.selected.add(uid);
    this.anchor = uid;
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
  async openMessage(uid) {
    this.closeCompose(true);
    const token = (this.readToken = Symbol());
    this.reader.className = 'reader';
    this.reader.replaceChildren(h('div', { class: 'loading-row' }, h('span', { class: 'spinner' })));
    try {
      const msg = await get(`/api/accounts/${this.accountId}/message?${q({ folder: this.folder, uid, images: state.me.settings.loadImages ? 1 : '' })}`);
      if (token !== this.readToken) return;
      msg.accountId = this.accountId; msg.imagesShown = !!state.me.settings.loadImages;
      this.current = msg;
      const lm = this.messages.find((m) => m.uid === uid);
      if (lm && !lm.seen) { lm.seen = true; this.renderList(); this.bumpUnread(-1); }
      this.renderReader(msg);
      this.renderRibbon();
    } catch (e) {
      if (token === this.readToken) this.reader.replaceChildren(h('div', { class: 'banner' }, icon('alert'), e.message));
    }
  }

  bumpUnread(n) {
    const f = this.folderList().find((x) => x.path === this.folder);
    if (f) { f.unseen = Math.max(0, f.unseen + n); this.renderNav(); }
  }

  async showImages(msg) {
    try {
      const full = await get(`/api/accounts/${msg.accountId}/message?${q({ folder: msg.folder, uid: msg.uid, peek: 1, images: 1 })}`);
      full.accountId = msg.accountId; full.remoteImages = 0; full.imagesShown = true;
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
    const sel = this.selectedUids();
    const one = !!this.current && sel.length <= 1;
    const any = sel.length > 0;
    const isDraft = this.folderList().find((f) => f.path === this.folder)?.special === '\\Drafts';
    const b = (ic, label, fn, enabled = true, title, pri = false) => h('button', { class: `btn ghost ${pri ? 'pri' : ''}`, disabled: !enabled, onclick: fn, title: title || label }, icon(ic), h('span', {}, label));
    const first = this.messages.find((m) => m.uid === sel[0]);
    this.ribbon.replaceChildren(...[
      h('button', { class: 'icon-btn back-btn', title: 'Zurück', onclick: () => this.el.classList.remove('show-read') }, icon('left')),
      b('trash', 'Löschen', () => this.deleteMsgs(sel), any, 'Löschen (Entf)', true),
      b('archive', 'Archivieren', () => this.archive(sel), any),
      b('move', 'Verschieben', (e) => this.moveMenu(e, sel), any),
      h('span', { class: 'sep' }),
      isDraft && one ? b('draft', 'Bearbeiten', () => this.editDraft(this.current.uid), true) : null,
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

  selectedUids() { return this.selected.size ? [...this.selected] : this.current ? [this.current.uid] : []; }

  msgMenu(e) {
    const sel = this.selectedUids();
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
      { label: 'Original herunterladen (.eml)', icon: 'code', fn: () => { location.href = `/api/accounts/${this.accountId}/message/source?${q({ folder: this.folder, uid: sel[0] })}`; } });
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

  moveMenu(e, uids) {
    const all = this.folderList();
    const ns = all.some((f) => f.path.toUpperCase().startsWith('INBOX' + (f.delimiter || '.')));
    const depth = (f) => { let d = 0, p = f.parent; while (p) { if (!(ns && p.toUpperCase() === 'INBOX')) d++; p = all.find((x) => x.path === p)?.parent; } return d; };
    const list = all.filter((f) => !f.noselect && f.path !== this.folder);
    menu(e, [{ head: 'Verschieben nach' }, ...list.map((f) => ({ label: f.label, indent: depth(f), icon: FOLDER_ICON[f.special] || 'folder', fn: () => this.moveTo(f.path, uids) })),
      '-', { label: 'Neuer Ordner …', icon: 'plus', fn: async () => {
        const name = await promptBox('Neuer Ordner', 'Name des Ordners'); if (!name) return;
        try { const r = await post(`/api/accounts/${this.accountId}/folders`, { parent: '', name }); await this.moveTo(r.path, uids); await this.loadFolders(this.accountId); this.renderNav(); } catch (err) { fail(err); }
      } }]);
  }

  removeFromList(uids) {
    const set = new Set(uids);
    const idx = this.messages.findIndex((m) => set.has(m.uid));
    this.messages = this.messages.filter((m) => !set.has(m.uid));
    this.total -= uids.length;
    this.selected.clear();
    const next = this.messages[Math.min(Math.max(idx, 0), this.messages.length - 1)];
    this.renderList();
    if (next && this.current && set.has(this.current.uid) && state.me.settings.autoAdvance !== false) { this.selected.add(next.uid); this.renderList(); this.openMessage(next.uid); }
    else this.closeReader();
  }

  async moveTo(target, uids) {
    if (!uids?.length) return;
    try {
      await post(`/api/accounts/${this.accountId}/messages/move`, { folder: this.folder, uids, target });
      const label = this.folderList().find((f) => f.path === target)?.label || target;
      this.removeFromList(uids);
      toast(`${uids.length === 1 ? 'Nachricht' : `${uids.length} Nachrichten`} nach „${label}“ verschoben`);
      this.loadFolders(this.accountId).then(() => this.renderNav());
    } catch (e) { fail(e); }
  }

  async deleteMsgs(uids, permanent = false) {
    if (!uids.length) return;
    const inTrash = this.folderList().find((f) => f.path === this.folder)?.special === '\\Trash';
    if ((permanent || inTrash) && !await confirmBox(`${uids.length === 1 ? 'Diese Nachricht' : `${uids.length} Nachrichten`} endgültig löschen? Das kann nicht rückgängig gemacht werden.`, { ok: 'Endgültig löschen', danger: true })) return;
    try {
      await post(`/api/accounts/${this.accountId}/messages/delete`, { folder: this.folder, uids, permanent: permanent || inTrash });
      this.removeFromList(uids);
      toast(permanent || inTrash ? 'Endgültig gelöscht' : `${uids.length === 1 ? 'Nachricht' : `${uids.length} Nachrichten`} gelöscht`);
      this.loadFolders(this.accountId).then(() => this.renderNav());
    } catch (e) { fail(e); }
  }

  async archive(uids) {
    try {
      await post(`/api/accounts/${this.accountId}/messages/archive`, { folder: this.folder, uids });
      this.removeFromList(uids); toast('Archiviert');
      this.loadFolders(this.accountId).then(() => this.renderNav());
    } catch (e) { fail(e); }
  }

  async setFlag(uids, flags) {
    try {
      await post(`/api/accounts/${this.accountId}/messages/flags`, { folder: this.folder, uids, ...flags });
      let delta = 0;
      for (const m of this.messages) if (uids.includes(m.uid)) {
        if (flags.seen !== undefined && m.seen !== flags.seen) delta += flags.seen ? -1 : 1;
        Object.assign(m, flags);
      }
      if (delta) this.bumpUnread(delta);
      this.renderList(); this.renderRibbon();
    } catch (e) { fail(e); }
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
  async editDraft(uid) {
    const accountId = this.accountId;
    try {
      const msg = await get(`/api/accounts/${accountId}/message?${q({ folder: this.folder, uid, peek: 1, images: 1 })}`);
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
      onClose: (sent) => { if (this.compose === ctl) this.compose = null; if (sent) { this.loadFolders(this.accountId).then(() => this.renderNav()); if (['\\Sent', '\\Drafts'].includes(this.folderList().find((f) => f.path === this.folder)?.special)) this.loadList(true, { keep: true }); } },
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
    else if (ctrl && k === 'q') { e.preventDefault(); this.setFlag(this.selectedUids(), { seen: true }); }
    else if (ctrl && k === 'u') { e.preventDefault(); this.setFlag(this.selectedUids(), { seen: false }); }
    else if (k === 'delete' || (k === 'backspace' && ctrl)) { e.preventDefault(); this.deleteMsgs(this.selectedUids(), e.shiftKey); }
    else if (k === 'arrowdown' || k === 'arrowup' || k === 'j' || k === 'k') {
      if (!this.messages.length) return;
      e.preventDefault();
      const cur = this.current?.uid ?? this.anchor;
      let i = this.messages.findIndex((m) => m.uid === cur);
      i = (k === 'arrowdown' || k === 'j') ? Math.min(this.messages.length - 1, i + 1) : Math.max(0, i - 1);
      const m = this.messages[i];
      this.clickMsg(m.uid, {});
      this.msgsEl.querySelector(`[data-uid="${m.uid}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (k === 'f5') { e.preventDefault(); this.refresh(); }
  }
}
