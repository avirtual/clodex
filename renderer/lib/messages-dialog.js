'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 50;
const SINCE_CHOICES = Object.freeze([
  Object.freeze({ value: '1', label: '1 day', days: 1 }),
  Object.freeze({ value: '7', label: '7 days', days: 7 }),
  Object.freeze({ value: '30', label: '30 days', days: 30 }),
  Object.freeze({ value: 'all', label: 'All', days: null }),
]);

function addr(name, peer) {
  const n = name == null ? '?' : String(name);
  return peer ? `${n}@${peer}` : n;
}

function sinceTsOf(value, nowMs) {
  const c = SINCE_CHOICES.find((x) => x.value === value);
  return c && c.days ? nowMs - c.days * DAY_MS : undefined;
}

function gapDateOf(st) {
  if (!st || (!((st.failures || 0) > 0) && st.gapSince == null)) return null;
  const at = st.gapSince != null ? st.gapSince : st.lastFailureTs;
  return Number.isFinite(at) ? at : NaN;
}

function headText(st, fmtDate) {
  const n = Number(st.rows) || 0;
  let head = `${n} message${n === 1 ? '' : 's'} stored`;
  if (Number.isFinite(st.oldestTs)) head += `, oldest ${fmtDate(st.oldestTs)}`;
  const gap = gapDateOf(st);
  if (gap !== null) head += `, archive has gaps since ${Number.isFinite(gap) ? fmtDate(gap) : 'an unknown date'}`;
  return head;
}

function createMessagesDialog({
  api, doc, now = () => Date.now(),
  fmtTime = (ms) => new Date(ms).toLocaleString(),
  fmtDate = (ms) => new Date(ms).toLocaleDateString(),
}) {
  let closeFn = null;

  function el(tag, props, ...kids) {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'data') Object.assign(e.dataset, v);
      else e[k] = v;
    }
    for (const k of kids) if (k) e.append(k);
    return e;
  }

  function open() {
    if (closeFn) return;
    const head = el('div', { className: 'messages-head' });
    const queryInput = el('input', { type: 'text', placeholder: 'Search words', spellcheck: false, data: { f: 'query' } });
    const nameInput = el('input', { type: 'text', placeholder: 'Participant', spellcheck: false, data: { f: 'name' } });
    const sinceSelect = el('select', { data: { f: 'since' } },
      ...SINCE_CHOICES.map((c) => el('option', { value: c.value, textContent: c.label })));
    sinceSelect.value = '7';
    const searchBtn = el('button', { type: 'button', textContent: 'Search', data: { act: 'search' } });
    const empty = el('div', { className: 'messages-empty hint-text' });
    const list = el('div', { className: 'messages-list' });
    const more = el('button', { type: 'button', textContent: 'More', className: 'messages-more secondary hidden', data: { act: 'more' } });
    const body = el('pre', { className: 'messages-body hidden' });
    const closeBtn = el('button', { type: 'button', textContent: 'Close', className: 'secondary', data: { act: 'close' } });
    const overlay = el('div', { className: 'prompt-modal-overlay messages-overlay' },
      el('div', { className: 'prompt-modal messages-dialog' },
        el('h3', { textContent: 'Messages' }),
        head,
        el('div', { className: 'messages-filters' }, queryInput, nameInput, sinceSelect, searchBtn),
        empty,
        list,
        more,
        body,
        el('div', { className: 'dialog-actions' }, el('div', { className: 'messages-spacer' }), closeBtn)));

    let gen = 0;
    let filters = {};
    let lastId = null;
    let shown = 0;

    const setEmpty = (text) => {
      empty.textContent = text || '';
      empty.classList[text ? 'remove' : 'add']('hidden');
    };

    function rowEl(r) {
      const row = el('div', { className: 'messages-row', data: { id: String(r.id) } },
        el('span', { className: 'messages-time', textContent: fmtTime(r.ts) }),
        el('span', { className: 'messages-who', textContent: `${addr(r.fromName, r.fromPeer)} → ${addr(r.toName, r.toPeer)}` }),
        el('span', { className: 'messages-outcome', textContent: String(r.outcomeLabel || '') }),
        el('span', { className: 'messages-size', textContent: `${Number(r.bytes) || 0} B` }),
        el('span', { className: 'messages-snippet', textContent: String(r.snippet || '') }));
      row.addEventListener('click', () => showBody(r.id));
      return row;
    }

    async function showBody(id) {
      const mine = gen;
      let r;
      try { r = await api.messagesGet(id); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      if (!closeFn || mine !== gen) return;
      body.classList.remove('hidden');
      if (!r || !r.ok || !r.row) { body.textContent = (r && r.error) || 'Could not read the message.'; return; }
      const m = r.row;
      body.textContent = `${fmtTime(m.ts)} · ${addr(m.fromName, m.fromPeer)} → ${addr(m.toName, m.toPeer)} · ${m.outcomeLabel} · ${m.bytes} B\n\n${m.body}`;
    }

    async function loadPage(beforeId) {
      const mine = gen;
      let r;
      try {
        r = await api.messagesSearch({ ...filters, limit: PAGE_SIZE, ...(beforeId ? { beforeId } : {}) });
      } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      if (!closeFn || mine !== gen) return;
      if (!r || !r.ok) { setEmpty((r && r.error) || 'Could not search the message store.'); more.classList.add('hidden'); return; }
      const rows = Array.isArray(r.rows) ? r.rows : [];
      for (const row of rows) list.append(rowEl(row));
      shown += rows.length;
      if (rows.length) lastId = rows[rows.length - 1].id;
      if (!shown) setEmpty('No message matches.');
      more.classList[rows.length > 0 && shown < (Number(r.total) || 0) ? 'remove' : 'add']('hidden');
    }

    async function refresh() {
      gen += 1;
      const mine = gen;
      list.replaceChildren();
      body.textContent = '';
      body.classList.add('hidden');
      more.classList.add('hidden');
      setEmpty('');
      shown = 0;
      lastId = null;
      filters = {
        query: String(queryInput.value || '').trim(),
        name: String(nameInput.value || '').trim(),
        sinceTs: sinceTsOf(sinceSelect.value, now()),
      };
      let st;
      try { st = await api.messagesStats(); } catch (e) { st = { ok: false, error: String((e && e.message) || e) }; }
      if (!closeFn || mine !== gen) return;
      if (!st || !st.ok) { head.textContent = ''; setEmpty((st && st.error) || 'The message store is unavailable.'); return; }
      if (st.retainDays === 0) {
        head.textContent = '';
        setEmpty('The message store is off: Preferences → Waiting messages keeps 0 days, so no message is stored.');
        return;
      }
      if (!st.available) { head.textContent = ''; setEmpty('The message store is unavailable on this host.'); return; }
      head.textContent = headText(st, fmtDate);
      await loadPage(null);
    }

    searchBtn.addEventListener('click', () => refresh());
    queryInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') refresh(); });
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') refresh(); });
    sinceSelect.addEventListener('change', () => refresh());
    more.addEventListener('click', () => { if (lastId) loadPage(lastId); });
    closeBtn.addEventListener('click', () => closeFn && closeFn());
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape' && closeFn) closeFn(); });
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && closeFn) closeFn(); });

    closeFn = () => {
      closeFn = null;
      gen += 1;
      list.replaceChildren();
      body.textContent = '';
      overlay.remove();
    };
    doc.body.append(overlay);
    queryInput.focus();
    return refresh();
  }

  return {
    open,
    close: () => { if (closeFn) closeFn(); },
    isOpen: () => !!closeFn,
  };
}

module.exports = { createMessagesDialog, headText, sinceTsOf, PAGE_SIZE, SINCE_CHOICES };
