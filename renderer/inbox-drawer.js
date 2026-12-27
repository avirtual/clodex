const { fmtAgo } = require('./lib/format');
const { scanLinks } = require('./lib/path-scan');
const { coverageText } = require('../open-requests');
const { dayClock } = require('../day-clock');
const { MAX_TEXT } = require('./lib/web-drafts');

const REFRESH_MS = 30000;

function createInboxDrawer({ openFilePeek, showToast, focusSeat, webDrafts = null }) {
  const drawer = document.getElementById('inbox-drawer');
  const listEl = document.getElementById('inbox-list');
  const emptyEl = document.getElementById('inbox-empty');
  const coverageEl = document.getElementById('inbox-coverage');
  const markAllBtn = document.getElementById('inbox-mark-all');
  const closeBtn = document.getElementById('inbox-close');
  const openBtn = document.getElementById('inbox-open');
  const countEl = document.getElementById('inbox-count');
  const filterEl = document.getElementById('inbox-filter');
  let filter = 'all';
  let rows = new Map();
  let lastWsNames = new Map();
  let loaded = { shouts: 30, other: 30, resolved: 30 };
  let otherOpen = false;
  let resolvedOpen = false;
  let openReply = null;
  let focusReply = false;
  let renderGen = 0;
  let tick = null;
  const drafts = new Map();
  if (webDrafts) {
    let saved = null;
    try { saved = JSON.parse(webDrafts.take('inbox') || '[]'); } catch {}
    for (const pair of Array.isArray(saved) ? saved : []) {
      if (Array.isArray(pair) && typeof pair[1] === 'string') drafts.set(pair[0], pair[1]);
    }
    webDrafts.register('inbox', () => {
      const typed = [...drafts].filter(([, text]) => text.trim() && text.length <= MAX_TEXT);
      return typed.length ? JSON.stringify(typed) : '';
    });
  }
  const replyStatus = new Map();
  const sending = new Set();

  async function refreshBadge() {
    let n = 0;
    try {
      const c = await window.api.openRequestCount();
      n = (c && Number(c.open)) || 0;
    } catch { n = 0; }
    countEl.textContent = String(n);
    countEl.classList.toggle('zero', !n);
  }

  // Resolve workspaceId -> display name at render time (renames stay correct;
  // a deleted workspace falls back to a label, never a crash).
  async function workspaceNames() {
    const map = new Map();
    try {
      for (const w of (await window.api.listWorkspaces()) || []) map.set(w.id, w.name);
    } catch { /* empty map → every row uses the fallback */ }
    return map;
  }

  function wsLabelOf(wsNames, workspaceId) {
    if (workspaceId == null) return '';
    return wsNames.get(workspaceId) || (workspaceId ? '(deleted workspace)' : '');
  }

  function span(className, text) {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  }

  function button(className, text, title, onClick) {
    const b = document.createElement('button');
    b.className = className;
    b.type = 'button';
    if (title) b.title = title;
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  const AUTHOR_MARKS = { host: 'app', peer: 'peer', plugin: 'plugin', assistant: 'assistant' };

  function rowHead({ kind, author, from, wsLabel, ago }) {
    const head = document.createElement('div');
    head.className = 'inbox-item-head';
    if (kind) head.appendChild(span('inbox-kind', kind));
    head.appendChild(span('inbox-from', from));
    if (Object.hasOwn(AUTHOR_MARKS, author)) head.appendChild(span('inbox-author', AUTHOR_MARKS[author]));
    if (wsLabel) head.appendChild(span('inbox-ws', wsLabel));
    head.appendChild(span('inbox-ago', ago));
    return head;
  }

  // The note body is AGENT-AUTHORED text and this renderer runs
  // nodeIntegration:true, so an injection here is arbitrary local code. Build it
  // out of DOM nodes ONLY — never by splicing generated <a>/<button> markup into
  // an escaped string. textContent is the whole defence.
  function renderBody(note) {
    const body = document.createElement('div');
    body.className = 'inbox-body';
    for (const span of scanLinks(note.body)) {
      if (span.kind === 'url') {
        // A <button>, not an <a>: an anchor without href is not focusable, and
        // an href here would be a real navigation target in a nodeIntegration
        // renderer. Both link kinds being buttons keeps Tab order complete.
        const a = document.createElement('button');
        a.className = 'inbox-link';
        a.textContent = span.text;
        // No scheme gate here: scanLinks already dropped everything that is not
        // http/https, and ipc-handlers.js's openExternal re-gates main-side,
        // which is the authority.
        a.addEventListener('click', () => window.api.openExternal(span.text));
        body.appendChild(a);
      } else if (span.kind === 'path') {
        const b = document.createElement('button');
        b.className = 'inbox-path';
        b.textContent = span.text;
        b.addEventListener('click', async () => {
          const res = await window.api.fileResolve(note.from, span.path, null)
            .catch((e) => ({ ok: false, error: String(e) }));
          if (!res || !res.ok) {
            // Misses are ORDINARY here, not exceptional: notes outlive their
            // author, and resolveFilePath answers "Session not running" once the
            // seat has exited. Suppressing the link for a dead session would
            // need the live session map, which this drawer deliberately cannot
            // reach — so toast the miss, exactly as the terminal does.
            showToast((res && res.error) || `Can't find "${span.path}"`, { kind: 'warn', duration: 4000 });
            return;
          }
          openFilePeek(note.from, res.path, 'file', span.line);
        });
        body.appendChild(b);
      } else {
        body.appendChild(document.createTextNode(span.text));
      }
    }
    return body;
  }

  async function revealRequest(req, wsLabel) {
    if (focusSeat(req.name)) { closeDrawer(); return; }
    const res = await window.api.revealSession(req.name).catch((e) => ({ ok: false, error: String(e) }));
    if (res && res.ok) { closeDrawer(); return; }
    showToast(`${req.name} is in workspace ${wsLabel || req.workspaceId || '(unknown)'} — open it to ${req.kind === 'inject-stuck' ? 'submit the stuck message' : req.kind === 'context-stuck' ? 'release the held messages' : 'answer the dialog'}`,
      { kind: 'warn', duration: 5000 });
  }

  function renderRequest(req, wsNames) {
    const wsLabel = wsLabelOf(wsNames, req.workspaceId);
    const el = document.createElement('div');
    el.className = 'inbox-item request';
    const head = rowHead({
      kind: req.kind || 'permission',
      from: String(req.name),
      wsLabel,
      ago: `since ${dayClock(req.ts)} · ${fmtAgo(req.ts)}`,
    });
    if (req.pending > 1) head.insertBefore(span('inbox-pending', `${req.pending} dialogs`), head.lastChild);
    el.appendChild(head);
    const msg = document.createElement('div');
    msg.className = 'inbox-body';
    msg.textContent = req.message == null ? '' : String(req.message);
    el.appendChild(msg);
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', () => revealRequest(req, wsLabel));
    el.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      revealRequest(req, wsLabel);
    });
    return el;
  }

  function renderReplyBox(note) {
    const box = document.createElement('div');
    box.className = 'inbox-reply';
    const ta = document.createElement('textarea');
    ta.className = 'inbox-reply-input';
    ta.rows = 1;
    ta.placeholder = `Reply to ${note.from}`;
    ta.value = drafts.get(note.id) || '';
    const grow = () => {
      ta.style.height = 'auto';
      ta.style.height = `${ta.scrollHeight}px`;
    };
    const status = document.createElement('div');
    status.className = 'inbox-reply-status';
    status.textContent = replyStatus.get(note.id) || '';
    const sendBtn = button('inbox-reply-send', 'Send', 'Send this reply to the seat', () => send());
    sendBtn.disabled = sending.has(note.id);
    async function send() {
      const text = ta.value;
      if (!text.trim() || sending.has(note.id)) return;
      sending.add(note.id);
      sendBtn.disabled = true;
      const res = await window.api.replyNotification(note.id, text)
        .catch((e) => ({ ok: false, error: String(e) }));
      sending.delete(note.id);
      if (res && res.ok) {
        drafts.delete(note.id);
        if (openReply === note.id) openReply = null;
        if (res.warn) replyStatus.set(note.id, res.warn);
        else replyStatus.delete(note.id);
        await renderList();
        await refreshBadge();
        return;
      }
      const why = res && res.code === 'gone'
        ? `${note.from} is no longer running — this note stays open; Done resolves it without a reply.`
        : (res && res.error) || 'The reply could not be sent.';
      replyStatus.set(note.id, why);
      await renderList();
    }
    ta.addEventListener('input', () => {
      drafts.set(note.id, ta.value);
      grow();
    });
    ta.addEventListener('keydown', (ev) => {
      if (ev.isComposing) return;
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        send();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        openReply = null;
        renderList();
      }
    });
    ta.addEventListener('click', (ev) => ev.stopPropagation());
    const row = document.createElement('div');
    row.className = 'inbox-reply-row';
    row.appendChild(ta);
    row.appendChild(sendBtn);
    box.appendChild(row);
    box.appendChild(status);
    requestAnimationFrame(grow);
    return { box, ta };
  }

  function closureText(note) {
    const by = note.closedBy && typeof note.closedBy === 'object' ? note.closedBy : {};
    const state = String(note.closedState || 'closed');
    const label = state === 'handled' ? 'Marked handled' : state.charAt(0).toUpperCase() + state.slice(1);
    let who = 'you';
    if (by.kind === 'seat') {
      who = String(by.seat || 'a seat');
      const raiser = note.raisedBy && note.raisedBy.seat;
      if (by.onBehalf && raiser) who += ` on behalf of ${raiser}`;
    }
    let text = `${label} by ${who} · ${dayClock(note.closedAt)}`;
    if (by.kind === 'seat' && note.closedReason) text += ` · the agent's claim: "${note.closedReason}"`;
    return text;
  }

  function askControl(note) {
    if (note.closedAt == null) {
      return button('inbox-action inbox-handled', 'Handled', 'Close this question: you handled it', (ev) => {
        ev.stopPropagation();
        askCall(window.api.markNotificationHandled, note.id);
      });
    }
    return button('inbox-action inbox-reopen', 'Reopen', 'Mark this question open again', (ev) => {
      ev.stopPropagation();
      askCall(window.api.reopenNotification, note.id);
    });
  }

  async function askCall(fn, id) {
    const res = await Promise.resolve().then(() => fn(id)).catch((e) => ({ ok: false, error: String(e) }));
    if (!res || !res.ok) showToast((res && res.error) || 'The question could not be updated.', { kind: 'warn', duration: 4000 });
  }

  function renderNote(note, wsNames, focusTarget) {
    const el = document.createElement('div');
    const asked = note.ask === true;
    const askClosed = asked && note.closedAt != null;
    el.className = 'inbox-item' + (note.readAt == null ? ' unread' : '') + (askClosed ? ' ask-closed' : '');
    rows.set(note.id, el);
    const resolvedMeta = note.readAt == null
      ? ''
      : note.repliedAt ? `replied ${dayClock(note.repliedAt)}` : `read ${dayClock(note.readAt)}`;
    const head = rowHead({
      kind: note.kind === 'shout' ? 'shout' : '',
      author: note.author,
      from: String(note.from),
      wsLabel: wsLabelOf(wsNames, note.workspaceId),
      ago: resolvedMeta ? `${fmtAgo(note.createdAt)} · ${resolvedMeta}` : fmtAgo(note.createdAt),
    });
    if (asked) {
      head.insertBefore(span(askClosed ? 'inbox-ask closed' : 'inbox-ask', askClosed ? `Question · ${note.closedState || 'closed'}` : 'Question'), head.firstChild);
    }
    if (asked) head.appendChild(askControl(note));
    if (note.replyable) {
      head.appendChild(button('inbox-action inbox-reply-toggle', 'Reply', `Reply to ${note.from}`, (ev) => {
        ev.stopPropagation();
        openReply = openReply === note.id ? null : note.id;
        focusReply = openReply === note.id;
        renderList();
      }));
    }
    if (note.readAt == null) {
      head.appendChild(button('inbox-action inbox-done', 'Done', 'Resolve without a reply', async (ev) => {
        ev.stopPropagation();
        try { await window.api.markNotificationRead(note.id); } catch { return; }
        if (openReply === note.id) openReply = null;
        await renderList();
        await refreshBadge();
      }));
    }
    const del = document.createElement('button');
    del.className = 'inbox-delete';
    del.type = 'button';
    del.title = 'Delete this note';
    del.textContent = '×';
    del.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try { await window.api.removeNotification(note.id); } catch { return; }
      drafts.delete(note.id);
      if (openReply === note.id) openReply = null;
      await renderList();
      await refreshBadge();
    });
    head.appendChild(del);
    el.appendChild(head);
    if (askClosed) el.appendChild(span('inbox-ask-closure', closureText(note)));
    el.appendChild(renderBody(note));
    if (note.repliedAt && note.reply) {
      const r = document.createElement('div');
      r.className = 'inbox-reply-text';
      r.textContent = note.reply;
      el.appendChild(r);
    }
    if (note.replyable && openReply === note.id) {
      const { box, ta } = renderReplyBox(note);
      el.appendChild(box);
      focusTarget.ta = ta;
    } else if (replyStatus.has(note.id)) {
      const s = document.createElement('div');
      s.className = 'inbox-reply-status';
      s.textContent = replyStatus.get(note.id);
      el.appendChild(s);
    }
    return el;
  }

  function sectionHead(title, n) {
    const h = document.createElement('div');
    h.className = 'inbox-section';
    h.textContent = `${title} (${n})`;
    return h;
  }

  function fold(title, n, isOpen, onToggle) {
    const d = document.createElement('details');
    d.className = 'inbox-fold';
    d.open = isOpen;
    const s = document.createElement('summary');
    s.className = 'inbox-section';
    s.textContent = `${title} (${n})`;
    d.appendChild(s);
    d.addEventListener('toggle', () => onToggle(d.open));
    return d;
  }

  function renderFilter(totals) {
    if (!filterEl) return;
    const t = totals && typeof totals === 'object' ? totals : {};
    const n = (v) => (Number.isFinite(v) ? v : 0);
    filterEl.innerHTML = '';
    for (const [key, text] of [
      ['all', 'All'],
      ['open-asks', `Open questions (${n(t.asksOpen)})`],
      ['closed-for-you', `Closed on your behalf, last 7 days (${n(t.asksClosedForYou)})`],
    ]) {
      const b = button(`inbox-filter-btn${filter === key ? ' active' : ''}`, text, '', () => {
        if (filter === key) return;
        filter = key;
        loaded = { shouts: 30, other: 30, resolved: 30 };
        renderList();
      });
      b.setAttribute('data-filter', key);
      b.setAttribute('aria-pressed', filter === key ? 'true' : 'false');
      filterEl.appendChild(b);
    }
  }

  function findNote(snap, id) {
    const lists = [snap.shouts, snap.other, snap.resolved && snap.resolved.items];
    for (const list of lists) {
      const hit = Array.isArray(list) ? list.find((n) => n && n.id === id) : null;
      if (hit) return hit;
    }
    return null;
  }

  async function patchRow(id) {
    const el = rows.get(id);
    if (!el) { refreshFromEvent(); return; }
    const gen = renderGen;
    const snap = await window.api.openRequests({ limits: { ...loaded }, keep: id }).catch(() => null);
    if (!snap || gen !== renderGen || rows.get(id) !== el) return;
    const note = findNote(snap, id);
    if (!note) return;
    const next = renderNote(note, lastWsNames, { ta: null });
    el.replaceWith(next);
    renderFilter(snap.totals);
  }

  async function renderList() {
    const gen = ++renderGen;
    const [snap, wsNames] = await Promise.all([
      window.api.openRequests({ limits: { ...loaded }, keep: openReply, filter }).catch(() => null),
      workspaceNames(),
    ]);
    if (gen !== renderGen) return;
    rows = new Map();
    lastWsNames = wsNames;
    renderFilter(snap && snap.totals);
    const active = document.activeElement;
    const refocus = focusReply || !!(active && active.classList && active.classList.contains('inbox-reply-input'));
    focusReply = false;
    listEl.innerHTML = '';
    if (!snap) {
      coverageEl.textContent = 'Could not load requests.';
      emptyEl.style.display = 'none';
      return;
    }
    coverageEl.textContent = coverageText({ open: snap.open, at: snap.at, blindSeats: snap.blindSeats });
    const requests = Array.isArray(snap.requests) ? snap.requests : [];
    const shouts = Array.isArray(snap.shouts) ? snap.shouts : [];
    const other = Array.isArray(snap.other) ? snap.other : [];
    const resolved = (snap.resolved && Array.isArray(snap.resolved.items)) ? snap.resolved.items : [];
    const totals = snap.totals && typeof snap.totals === 'object' ? snap.totals : {};
    const totalOf = (key, items) => (Number.isFinite(totals[key]) ? totals[key] : items.length);
    const resolvedTotal = Number.isFinite(totals.resolved)
      ? totals.resolved
      : `${resolved.length}${snap.resolved && snap.resolved.hasMore ? '+' : ''}`;
    const loadOlder = (key) => button('inbox-load-older', 'Load older', '', async () => {
      loaded[key] += 30;
      await renderList();
    });
    const ids = new Set([...shouts, ...other, ...resolved].map((n) => n.id));
    if (openReply != null && !ids.has(openReply)) openReply = null;
    emptyEl.style.display = (requests.length + shouts.length + other.length + resolved.length) ? 'none' : '';
    const focusTarget = { ta: null };
    if (requests.length) {
      listEl.appendChild(sectionHead('Permission dialogs', requests.length));
      for (const req of requests) listEl.appendChild(renderRequest(req, wsNames));
    }
    if (shouts.length) {
      listEl.appendChild(sectionHead('Shouts', totalOf('shouts', shouts)));
      for (const note of shouts) listEl.appendChild(renderNote(note, wsNames, focusTarget));
      if (totalOf('shouts', shouts) > shouts.length) listEl.appendChild(loadOlder('shouts'));
    }
    if (other.length) {
      const d = fold('Other notes', totalOf('other', other), otherOpen, (v) => { otherOpen = v; });
      for (const note of other) d.appendChild(renderNote(note, wsNames, focusTarget));
      if (totalOf('other', other) > other.length) d.appendChild(loadOlder('other'));
      listEl.appendChild(d);
    }
    if (resolved.length) {
      const d = fold('Resolved', resolvedTotal, resolvedOpen, (v) => { resolvedOpen = v; });
      for (const note of resolved) d.appendChild(renderNote(note, wsNames, focusTarget));
      if (snap.resolved.hasMore) d.appendChild(loadOlder('resolved'));
      listEl.appendChild(d);
    }
    if (refocus && focusTarget.ta) {
      const ta = focusTarget.ta;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }

  function openDrawer() {
    drawer.classList.remove('hidden');
    loaded = { shouts: 30, other: 30, resolved: 30 };
    filter = 'all';
    otherOpen = false;
    resolvedOpen = false;
    clearInterval(tick);
    tick = setInterval(refreshFromEvent, REFRESH_MS);
    renderList();
    refreshBadge();
  }
  function closeDrawer() {
    drawer.classList.add('hidden');
    clearInterval(tick);
    tick = null;
  }
  const isOpen = () => !drawer.classList.contains('hidden');

  openBtn.addEventListener('click', openDrawer);
  closeBtn.addEventListener('click', closeDrawer);
  markAllBtn.addEventListener('click', async () => {
    try { await window.api.markAllNotificationsRead(); } catch { /* no-op */ }
    await renderList();
    await refreshBadge();
  });

  function refreshFromEvent() {
    refreshBadge();
    if (isOpen()) renderList();
  }

  window.api.onIpcMessage((msg) => {
    if (!msg || msg.type !== 'notify') return;
    refreshFromEvent();
  });
  window.api.onNotificationsChanged((payload) => {
    const k = payload && payload.kind;
    if ((k === 'closed' || k === 'reopened') && payload.id && isOpen()) { refreshBadge(); patchRow(payload.id); return; }
    refreshFromEvent();
  });
  window.api.onAttentionChanged(() => refreshFromEvent());
  window.addEventListener('focus', refreshBadge);

  window.api.onRequestOpenInboxDrawer(() => openDrawer());

  refreshBadge();
  return { openDrawer, closeDrawer };
}

module.exports = { createInboxDrawer };
