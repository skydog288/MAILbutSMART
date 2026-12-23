// MAILbutSMART – Neue E-Mail / Antworten / Weiterleiten
import { api, get, h, icon, state, toast, fail, esc, longDate, fmtSize, richToolbar, shrinkImage, cleanHtml, releaseRemote, dialog, menu, confirmBox } from './util.js';

const PREFIX_RE = /^((re|aw|antw|wg|fw|fwd|wtr)(\[\d+\])?:\s*)+/i;
const isEmail = (s) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);

function parseAddress(raw) {
  raw = raw.trim().replace(/[;,]$/, '');
  const m = raw.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
  return m ? { name: m[1].trim(), address: m[2].trim() } : { name: '', address: raw };
}

// Empfängerfeld mit "Pillen" und Vorschlägen
function recipientField(initial = [], onChange = () => {}) {
  let list = [...initial];
  const box = h('div', { class: 'rcpts' });
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
  let sug = null, sugIdx = 0, sugItems = [], t;
  const render = () => {
    box.replaceChildren(...list.map((r, i) => h('span', { class: `pill ${isEmail(r.address) ? '' : 'invalid'}`, title: r.address },
      r.name || r.address, h('button', { type: 'button', title: 'Entfernen', onclick: () => { list.splice(i, 1); onChange(); render(); input.focus(); } }, icon('x', 'sm')))), input);
    if (sug) box.append(sug);
  };
  const commit = (txt = input.value) => {
    const parts = txt.split(/[;,\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const p of parts) { const a = parseAddress(p); if (a.address && !list.some((x) => x.address.toLowerCase() === a.address.toLowerCase())) { list.push(a); onChange(); } }
    input.value = ''; hideSug(); render(); input.focus();
  };
  const hideSug = () => { sug?.remove(); sug = null; };
  const showSug = async () => {
    const v = input.value.trim();
    if (v.length < 2) return hideSug();
    try { sugItems = await get(`/api/recipients?q=${encodeURIComponent(v)}`); } catch { sugItems = []; }
    if (!sugItems.length || input.value.trim() !== v) return hideSug();
    sugIdx = 0;
    hideSug();
    sug = h('div', { class: 'suggest' }, sugItems.map((s, i) => h('div', { class: i === 0 ? 'on' : '', onmousedown: (e) => { e.preventDefault(); pick(s); } }, h('span', {}, s.name || s.address), s.name ? h('span', { class: 'a' }, s.address) : null)));
    box.append(sug);
  };
  const pick = (s) => { if (!list.some((x) => x.address.toLowerCase() === s.address.toLowerCase())) { list.push({ name: s.name, address: s.address }); onChange(); } input.value = ''; hideSug(); render(); input.focus(); };
  input.addEventListener('input', () => { if (/[;,]$/.test(input.value)) return commit(); clearTimeout(t); t = setTimeout(showSug, 180); });
  input.addEventListener('keydown', (e) => {
    if (sug && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); sugIdx = (sugIdx + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length;
      [...sug.children].forEach((c, i) => c.classList.toggle('on', i === sugIdx));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (sug) { e.preventDefault(); pick(sugItems[sugIdx]); } else if (input.value.trim()) { e.preventDefault(); commit(); }
    } else if (e.key === 'Backspace' && !input.value && list.length) { list.pop(); onChange(); render(); }
    else if (e.key === 'Escape' && sug) { e.stopPropagation(); hideSug(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (input.value.trim()) commit(); hideSug(); }, 150));
  input.addEventListener('paste', (e) => { const txt = e.clipboardData.getData('text'); if (/[;,\n]/.test(txt)) { e.preventDefault(); commit(txt); } });
  box.addEventListener('click', (e) => { if (e.target === box) input.focus(); });
  render();
  return { el: box, input, get: () => { if (input.value.trim()) commit(); return list; }, set: (l) => { list = [...l]; render(); } };
}

// Bilder aus der eigenen API (Inline-Bilder der Originalnachricht) in data-URLs umwandeln
async function inlineLocalImages(root) {
  for (const img of root.querySelectorAll('img[src^="/api/"]')) {
    try {
      const blob = await (await fetch(img.getAttribute('src'), { credentials: 'same-origin' })).blob();
      if (blob.size > 2 * 1024 * 1024) { img.remove(); continue; }
      img.src = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    } catch { img.remove(); }
  }
}

function quoteHeader(msg) {
  const list = (l) => l.map((a) => (a.name ? `${esc(a.name)} &lt;${esc(a.address)}&gt;` : esc(a.address))).join('; ');
  return `<div style="border-top:1px solid #c9d5e5;padding-top:8px;margin-top:14px;font-size:13px;color:#333">
    <b>Von:</b> ${list(msg.from)}<br><b>Gesendet:</b> ${esc(msg.date ? longDate(msg.date) : '')}<br><b>An:</b> ${list(msg.to)}<br>${msg.cc.length ? `<b>Cc:</b> ${list(msg.cc)}<br>` : ''}<b>Betreff:</b> ${esc(msg.subject)}</div><br>`;
}

// Offene Verfassen-Fenster, z. B. um sie vor dem Abmelden zu sichern. Liefert false, wenn das bei einem nicht geklappt hat.
const openWindows = new Set();
export const hasOpenDrafts = () => openWindows.size > 0;
export async function saveOpenDrafts() {
  for (const c of [...openWindows]) await c.close();
  return openWindows.size === 0;
}

export function openCompose({ mode = 'new', accountId, msg, to = [], container, folders, files: initialFiles = [], onClose }) {
  const ctl = { popped: false };
  let dirty = false, closed = false, closing = false, sending = false, draftOf = null;
  // Auch auf HTTP-LAN funktioniert getRandomValues; randomUUID braucht HTTPS.
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
  // Verweis auf die Originalnachricht – immer mit ihrem Postfach, denn „Von“ kann beim Verfassen gewechselt werden
  const msgRef = msg ? { accountId: msg.accountId ?? accountId, folder: msg.folder, uid: msg.uid } : undefined;
  if (mode === 'draft') draftOf = msgRef;
  let files = [...initialFiles]; // neue Anhänge und die eines geöffneten Entwurfs (File)
  let fwdAtts = [];             // Original-Anhänge beim Weiterleiten
  const account = () => state.accounts.find((a) => a.id === Number(fromSel.value));

  // ---------- Felder ----------
  const fromSel = h('select', { class: 'plain' }, state.accounts.map((a) => h('option', { value: a.id, selected: a.id === accountId }, `${a.sender_name || a.name} <${a.email}>`)));
  let toInit = to, ccInit = [], bccInit = [], subj = '';
  const own = new Set(state.accounts.map((a) => a.email.toLowerCase()));
  if (msg && (mode === 'reply' || mode === 'replyAll')) {
    // Antwort auf eine selbst gesendete Nachricht geht wieder an deren Empfänger, nicht an mich selbst
    const me = account()?.email.toLowerCase();
    const others = msg.to.filter((a) => !own.has(a.address.toLowerCase()));
    const ownSent = others.length > 0 && msg.from[0]?.address.toLowerCase() === me;
    toInit = ownSent ? others : msg.replyTo.length ? msg.replyTo : msg.from;
    if (mode === 'replyAll') {
      const seen = new Set(toInit.map((a) => a.address.toLowerCase()));
      ccInit = [...(ownSent ? [] : msg.to), ...msg.cc].filter((a) => { const k = a.address.toLowerCase(); if (own.has(k) || seen.has(k)) return false; seen.add(k); return true; });
    }
    toInit = toInit.filter((a) => !own.has(a.address.toLowerCase()) || toInit.length === 1);
    subj = `AW: ${(msg.subject || '').replace(PREFIX_RE, '')}`;
  } else if (msg && mode === 'forward') {
    subj = `WG: ${(msg.subject || '').replace(PREFIX_RE, '')}`;
    fwdAtts = msg.attachments.map((a) => ({ ...a, keep: true }));
  } else if (msg && mode === 'draft') {
    toInit = msg.to; ccInit = msg.cc; bccInit = msg.bcc || []; subj = msg.subject;
  }
  const changed = () => { dirty = true; };
  const toF = recipientField(toInit, changed), ccF = recipientField(ccInit, changed), bccF = recipientField(bccInit, changed);
  const ccRow = h('div', { class: `cf ${ccInit.length ? '' : 'hidden'}` }, h('span', { class: 'lbl' }, 'Cc'), ccF.el);
  const bccRow = h('div', { class: `cf ${bccInit.length ? '' : 'hidden'}` }, h('span', { class: 'lbl' }, 'Bcc'), bccF.el);
  const subject = h('input', { class: 'plain', placeholder: 'Betreff hinzufügen', value: subj });
  const editor = h('div', { class: 'editor', contenteditable: 'true', 'data-ph': 'Nachricht verfassen …', spellcheck: 'true' });
  let priority = mode === 'draft' && msg.priority === 'high' ? 'high' : 'normal', readReceipt = mode === 'draft' && !!msg.readReceipt;
  const heldNote = h('div', { class: 'banner hidden' }, icon('shield'), 'Externe Bilder werden hier zum Schutz deiner Privatsphäre nicht geladen, beim Senden aber übernommen.');

  // ---------- Signatur ----------
  const sigFor = (acc) => {
    const id = mode === 'new' ? acc?.sig_new : (mode === 'draft' ? null : acc?.sig_reply);
    return state.signatures.find((s) => s.id === id);
  };
  const sigBlock = () => editor.querySelector('.sig-block');
  const setSignature = (sig) => {
    let b = sigBlock();
    if (!sig) { b?.remove(); return; }
    if (!b) {
      b = h('div', { class: 'sig-block' });
      const quote = editor.querySelector('.mbs-quote');
      if (quote) editor.insertBefore(b, quote); else editor.append(b);
    }
    b.innerHTML = `<br>${cleanHtml(sig.html)}`;
  };

  // ---------- Inhalt vorbereiten ----------
  const prepare = async () => {
    const quoted = msg && cleanHtml(mode === 'draft' ? msg.html.replace(/^<div[^>]*>([\s\S]*)<\/div>$/, '$1') : msg.html, { holdRemote: !msg.imagesShown });
    if (msg && mode === 'draft') {
      editor.innerHTML = quoted;
      await inlineLocalImages(editor);
    } else if (msg) {
      editor.innerHTML = '<div><br></div><div><br></div>';
      const q = h('div', { class: 'mbs-quote' });
      q.innerHTML = quoteHeader(msg) + (mode === 'forward' ? quoted : `<blockquote style="margin:0;padding-left:12px;border-left:3px solid #c9d5e5">${quoted}</blockquote>`);
      await inlineLocalImages(q);
      editor.append(q);
    } else editor.innerHTML = '<div><br></div>';
    heldNote.classList.toggle('hidden', !editor.querySelector('[data-mbs-src], [data-mbs-style]'));
    setSignature(sigFor(account()));
    dirty = false;
    renderAtts();
    // Cursor an den Anfang
    const r = document.createRange(); r.setStart(editor.firstChild || editor, 0); r.collapse(true);
    if (mode === 'new' && !toInit.length) toF.input.focus();
    else { editor.focus(); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  };

  fromSel.addEventListener('change', () => { setSignature(sigFor(account())); dirty = true; });
  [subject, editor].forEach((el) => el.addEventListener('input', () => { dirty = true; }));

  // Einfügen: Bilder als Inline-Bild, HTML bereinigt
  editor.addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((i) => i.type.startsWith('image/'));
    if (img) { e.preventDefault(); const url = await shrinkImage(img.getAsFile(), 900); document.execCommand('insertHTML', false, `<img src="${url}" style="max-width:100%">`); return; }
    const html = e.clipboardData.getData('text/html');
    if (html) { e.preventDefault(); document.execCommand('insertHTML', false, cleanHtml(html.replace(/<!--[\s\S]*?-->/g, ''))); }
  });

  // ---------- Anhänge ----------
  const attsEl = h('div', { class: 'compose-atts' });
  function renderAtts() {
    const chips = [
      ...fwdAtts.filter((a) => a.keep).map((a) => chip(a.filename, a.size, () => { a.keep = false; renderAtts(); })),
      ...files.map((f, i) => chip(f.name, f.size, () => { files.splice(i, 1); renderAtts(); })),
    ];
    attsEl.replaceChildren(...chips);
    attsEl.classList.toggle('hidden', !chips.length);
  }
  function chip(name, size, remove) {
    return h('span', { class: 'att' }, h('span', { class: 'ext' }, (name.split('.').pop() || '').slice(0, 4)),
      h('span', { style: { minWidth: 0 } }, h('div', { class: 'fn' }, name), h('div', { class: 'sz' }, fmtSize(size))),
      h('button', { class: 'icon-btn', title: 'Entfernen', onclick: remove }, icon('x', 'sm')));
  }
  // Grenzen vom Admin (Einstellungen → Anhänge) schon beim Anhängen prüfen, nicht erst beim Senden
  const limits = () => state.me.limits || { maxAttachmentMb: 25, maxAttachmentFiles: 20 };
  const attTotal = () => files.reduce((n, f) => n + f.size, 0) + fwdAtts.filter((a) => a.keep).reduce((n, a) => n + (a.size || 0), 0);
  const attProblem = () => {
    const L = limits();
    if (files.length + fwdAtts.filter((a) => a.keep).length > L.maxAttachmentFiles) return `Höchstens ${L.maxAttachmentFiles} Anhänge pro E-Mail.`;
    if (attTotal() > L.maxAttachmentMb * 1024 * 1024) return `Die Anhänge sind zusammen größer als ${L.maxAttachmentMb} MB.`;
    return null;
  };
  const addFiles = (list) => {
    const L = limits();
    for (const f of list) {
      if (f.size > L.maxAttachmentMb * 1024 * 1024) { toast(`„${f.name}“ ist zu groß (${fmtSize(f.size)}, höchstens ${L.maxAttachmentMb} MB).`, 'error'); continue; }
      files.push(f);
      const p = attProblem();
      if (p) { files.pop(); toast(`„${f.name}“ wurde nicht angehängt: ${p}`, 'error'); }
    }
    dirty = true; renderAtts();
  };
  const fileInput = h('input', { type: 'file', multiple: true, class: 'hidden', onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });

  // ---------- Senden / Entwurf ----------
  const collect = () => ({
    to: toF.get(), cc: ccF.get(), bcc: bccF.get(), subject: subject.value, html: editorHtml(),
    priority, readReceipt, draftOf,
    inReplyTo: msg && mode !== 'forward' && mode !== 'draft' ? msg.messageId : mode === 'draft' ? msg.inReplyTo : undefined,
    references: msg && mode !== 'forward' && mode !== 'draft' ? [...(msg.references || []), msg.messageId].filter(Boolean) : mode === 'draft' ? msg.references : undefined,
    replyOf: msg && (mode === 'reply' || mode === 'replyAll') ? msgRef : undefined,
    forwardOf: mode === 'forward' ? msgRef : undefined,
    forwardAttachments: fwdAtts.filter((a) => a.keep).map((a) => a.index),
  });
  function editorHtml() {
    const c = releaseRemote(editor);
    c.querySelectorAll('.sig-block, .mbs-quote').forEach((n) => n.removeAttribute('class'));
    return c.innerHTML;
  }
  const formData = (data) => { const fd = new FormData(); fd.append('data', JSON.stringify(data)); files.forEach((f) => fd.append('files', f, f.name)); return fd; };

  const sendBtn = h('button', { class: 'btn primary', onclick: () => send() }, icon('send'), 'Senden');
  async function send() {
    if (sending || closing || closed) return;
    sending = true;
    try {
      const data = collect();
      const all = [...data.to, ...data.cc, ...data.bcc];
      if (!all.length) { toast('Bitte mindestens einen Empfänger angeben.', 'error'); toF.input.focus(); return; }
      const invalid = all.filter((r) => !isEmail(r.address));
      if (invalid.length) { toast(`Ungültige Adresse: ${invalid[0].address}`, 'error'); return; }
      if (!data.subject.trim() && !await confirmBox('Die Nachricht hat keinen Betreff. Trotzdem senden?', { ok: 'Trotzdem senden', title: 'Kein Betreff' })) return;
      const ownEl = editor.cloneNode(true); ownEl.querySelectorAll('.mbs-quote, .sig-block').forEach((n) => n.remove());
      const own = ownEl.textContent.toLowerCase();
      if (/(anhang|anlage|angehängt|beigefügt|attached)/.test(own) && !files.length && !data.forwardAttachments.length && !await confirmBox('Im Text ist von einem Anhang die Rede, aber es ist keiner angehängt. Trotzdem senden?', { ok: 'Trotzdem senden', title: 'Anhang vergessen?' })) return;
      const tooBig = attProblem();
      if (tooBig) { toast(tooBig, 'error'); return; }
      sendBtn.disabled = true; sendBtn.replaceChildren(h('span', { class: 'spinner' }), 'Wird gesendet …');
      await saving; // läuft noch eine Entwurfs-Sicherung, erst deren neuen Entwurf kennen – sonst bliebe er übrig
      data.draftOf = draftOf;
      data.requestId = requestId;
      const r = await api(`/api/accounts/${fromSel.value}/send`, { method: 'POST', form: formData(data) });
      if (r.rejected?.length) {
        const d = dialog({ title: 'Nicht an alle zugestellt', body: h('div', { class: 'dialog-body' }, `Der Mailserver hat ${r.rejected.length === 1 ? 'diesen Empfänger' : 'diese Empfänger'} abgelehnt: ${r.rejected.join(', ')}. Für alle anderen wurde die Nachricht vom Mailserver angenommen.`),
          foot: [h('button', { class: 'btn primary', onclick: () => d.close() }, 'OK')] });
      } else toast('Nachricht gesendet');
      if (r.copyFailed) toast('Die Nachricht wurde gesendet, die Kopie konnte aber nicht in „Gesendet“ abgelegt werden.', 'error');
      dirty = false; close(true);
    } catch (e) { fail(e); }
    finally { sending = false; if (!closed) { sendBtn.disabled = false; sendBtn.replaceChildren(icon('send'), 'Senden'); } }
  }
  // Sicherungen laufen nacheinander, damit jede den Entwurf der vorigen ersetzt. Liefert, ob es geklappt hat.
  let saving = Promise.resolve(true);
  function saveDraft(quiet) { saving = saving.then(() => storeDraft(quiet)); return saving; }
  async function storeDraft(quiet) {
    const data = collect();
    dirty = false; // was ab jetzt getippt wird, gehört zur nächsten Sicherung
    try {
      const r = await api(`/api/accounts/${fromSel.value}/draft`, { method: 'POST', form: formData(data) });
      if (r?.uid) draftOf = { accountId: r.accountId, folder: r.folder, uid: r.uid }; else draftOf = null;
      if (!quiet) toast('Entwurf gespeichert');
      return true;
    } catch (e) { dirty = true; if (!quiet) fail(e); return false; }
  }
  // Automatisch alle 90 Sekunden als Entwurf sichern
  const autosave = setInterval(() => { if (dirty && !closing && !sending && (editor.innerText.trim().length > 20 || subject.value)) saveDraft(true); }, 90_000);

  async function discard() {
    if (sending) return;
    if (dirty || draftOf) {
      const ok = await new Promise((res) => {
        const d = dialog({ title: 'Nachricht verwerfen?', body: h('div', { class: 'dialog-body' }, draftOf ? 'Der gespeicherte Entwurf wird ebenfalls gelöscht.' : 'Deine Änderungen gehen verloren.'),
          foot: [h('button', { class: 'btn', onclick: () => { d.close(); res(false); } }, 'Abbrechen'), h('button', { class: 'btn danger solid', onclick: () => { d.close(); res(true); } }, 'Verwerfen')] });
      });
      if (!ok) return;
      await saving;
      if (draftOf) await api(`/api/accounts/${draftOf.accountId}/messages/delete`, { method: 'POST', body: { folder: draftOf.folder, uids: [draftOf.uid], permanent: true } }).catch(() => {});
    }
    dirty = false; close(!!draftOf);
  }

  // changed: Ordnerliste danach auffrischen (gesendet, verworfen oder als Entwurf gesichert)
  async function close(changed = false) {
    if (closed || closing) return;
    [toF, ccF, bccF].forEach((f) => f.get()); // noch nicht bestätigte Eingaben übernehmen
    closing = true;
    root.remove();
    // Beim Wegklicken nichts verlieren: als Entwurf sichern. Klappt das nicht, kommt das Fenster zurück.
    if (dirty) {
      if (!await saveDraft(true)) {
        closing = false; ctl.popped = true;
        root.classList.add('popout'); document.body.append(root);
        toast('Der Entwurf konnte nicht gespeichert werden – das Fenster bleibt offen.', 'error');
        return;
      }
      toast('Als Entwurf gespeichert', 'info'); changed = true;
    }
    closed = true; clearInterval(autosave); openWindows.delete(ctl);
    document.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onUnload);
    onClose?.(changed);
  }
  let closeRun = null;
  ctl.close = () => sending ? Promise.resolve(false) : (closeRun ??= close().finally(() => { closeRun = null; }));
  openWindows.add(ctl);

  // Tab schließen oder neu laden: Der Browser fragt nach, solange etwas nicht gesichert oder noch unterwegs ist
  const onUnload = (e) => { if (dirty || sending || closing) e.preventDefault(); };
  window.addEventListener('beforeunload', onUnload);

  const onKey = (e) => {
    if (!root.isConnected || !root.contains(e.target) || document.querySelector('.overlay')) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!e.repeat) send(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!sending && !e.repeat) saveDraft(); }
  };
  document.addEventListener('keydown', onKey);

  // ---------- Layout ----------
  const sigSelect = h('select', { title: 'Signatur', onchange: (e) => { setSignature(state.signatures.find((s) => String(s.id) === e.target.value)); dirty = true; } },
    h('option', { value: '' }, 'Keine Signatur'), state.signatures.map((s) => h('option', { value: s.id, selected: s.id === sigFor(account())?.id }, s.name)));
  const tb = richToolbar(() => editor, { full: true, onImage: async (f) => { const url = await shrinkImage(f, 900); editor.focus(); document.execCommand('insertHTML', false, `<img src="${url}" style="max-width:100%">`); } });
  tb.append(h('span', { class: 'sep' }), h('button', { class: 'icon-btn', title: 'Datei anhängen', onclick: () => fileInput.click() }, icon('clip', 'sm')), fileInput,
    h('span', { class: 'sep' }), icon('sign', 'sm'), sigSelect);

  const popBtn = h('button', { class: 'icon-btn', title: 'In eigenem Fenster', onclick: () => {
    ctl.popped = !ctl.popped;
    root.classList.toggle('popout', ctl.popped);
    (ctl.popped ? document.body : container).append(root);
  } }, icon('popout'));

  const root = h('div', { class: 'compose' },
    h('div', { class: 'compose-bar' }, sendBtn,
      h('button', { class: 'btn ghost', onclick: () => fileInput.click() }, icon('clip'), 'Anfügen'),
      h('button', { class: 'btn ghost', onclick: () => saveDraft() }, icon('draft'), 'Entwurf'),
      h('button', { class: 'btn ghost', onclick: (e) => menu(e, [
        { label: `${priority === 'high' ? '✓ ' : ''}Wichtigkeit: hoch`, icon: 'alert', fn: () => { dirty = true; priority = priority === 'high' ? 'normal' : 'high'; toast(priority === 'high' ? 'Wichtigkeit: hoch' : 'Wichtigkeit: normal', 'info'); } },
        { label: `${readReceipt ? '✓ ' : ''}Lesebestätigung anfordern`, icon: 'check', fn: () => { dirty = true; readReceipt = !readReceipt; toast(readReceipt ? 'Lesebestätigung wird angefordert' : 'Keine Lesebestätigung', 'info'); } },
      ]) }, icon('sliders'), 'Optionen'),
      h('span', { class: 'spacer' }), popBtn,
      h('button', { class: 'icon-btn', title: 'Verwerfen', onclick: discard }, icon('trash')),
      h('button', { class: 'icon-btn', title: 'Schließen (als Entwurf sichern)', onclick: () => ctl.close() }, icon('x'))),
    h('div', { class: 'compose-fields' },
      state.accounts.length > 1 ? h('div', { class: 'cf' }, h('span', { class: 'lbl' }, 'Von'), fromSel) : h('div', { class: 'hidden' }, fromSel),
      h('div', { class: 'cf' }, h('span', { class: 'lbl' }, 'An'), toF.el,
        h('span', { class: 'lbl link', style: { width: 'auto' }, onclick: () => { ccRow.classList.toggle('hidden'); ccF.input.focus(); } }, 'Cc'),
        h('span', { class: 'lbl link', style: { width: 'auto' }, onclick: () => { bccRow.classList.toggle('hidden'); bccF.input.focus(); } }, 'Bcc')),
      ccRow, bccRow,
      h('div', { class: 'cf' }, h('span', { class: 'lbl' }, 'Betreff'), subject)),
    attsEl, heldNote, tb, h('div', { class: 'editor-wrap' }, editor));

  // Dateien per Drag & Drop anhängen
  let dz = null;
  root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); if (!dz) { dz = h('div', { class: 'dropzone' }, 'Dateien hier ablegen zum Anhängen'); root.append(dz); } } });
  root.addEventListener('dragleave', (e) => { if (e.target === root || !root.contains(e.relatedTarget)) { dz?.remove(); dz = null; } });
  root.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } dz?.remove(); dz = null; });

  container.append(root);
  prepare();
  return ctl;
}
