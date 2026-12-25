'use strict';

const VERB_GROUPS = Object.freeze([
  Object.freeze({ title: 'Read', verbs: Object.freeze(['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'holds']) }),
  Object.freeze({ title: 'Events', verbs: Object.freeze(['events']) }),
  Object.freeze({ title: 'Can message the lead as you', verbs: Object.freeze(['message_lead', 'request_status']) }),
  Object.freeze({ title: 'Can answer for you', verbs: Object.freeze(['answer_permission']) }),
]);

const VERB_LABELS = Object.freeze({
  board: 'Board',
  ticket: 'Tickets',
  team: 'Team info',
  seats: 'Seats',
  seat_output: 'Seat output',
  seat_files: 'Seat files',
  holds: 'See permission requests',
  events: 'Live updates',
  message_lead: 'Send a message',
  request_status: 'Ask for status',
  answer_permission: 'Answer permission requests',
});

const ALL_VERBS = Object.freeze(VERB_GROUPS.flatMap((g) => g.verbs));

function grantTable(teamNames, client) {
  const onNode = (Array.isArray(teamNames) ? teamNames : []).filter((s) => typeof s === 'string' && s);
  const all = (client && client.grants) || [];
  const granted = new Map(all.filter((g) => !g.gone).map((g) => [g.team, g.verbs || []]));
  const names = [...new Set([...onNode, ...granted.keys()])].sort();
  const rows = names.map((team) => ({
    team,
    onNode: onNode.includes(team),
    gone: false,
    verbs: ALL_VERBS.filter((v) => (granted.get(team) || []).includes(v)),
  }));
  for (const g of all.filter((x) => x.gone)) {
    rows.push({ team: g.team, onNode: false, gone: true, verbs: ALL_VERBS.filter((v) => (g.verbs || []).includes(v)) });
  }
  return rows.sort((a, b) => (a.team < b.team ? -1 : a.team > b.team ? 1 : Number(a.gone) - Number(b.gone)));
}

function grantsOf(rows) {
  const picked = new Set(rows.filter((r) => !r.gone && r.verbs.length > 0).map((r) => r.team));
  const replaced = new Set(rows.filter((r) => r.gone).map((r) => r.team));
  return rows
    .filter((r) => r.verbs.length > 0 && (!r.gone || !picked.has(r.team)))
    .map((r) => ({
      team: r.team,
      verbs: ALL_VERBS.filter((v) => r.verbs.includes(v)),
      ...(!r.gone && replaced.has(r.team) ? { rebind: true } : {}),
    }));
}

function parseScopes(text) {
  return [...new Set(String(text || '').split(/[\s,]+/).filter(Boolean))];
}

function createOperatorClientsDialog({ api, doc, clipboard, fmtTime = (ms) => new Date(ms).toLocaleString() }) {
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

  function button(text, act, className) {
    return el('button', { type: 'button', textContent: text, className: className || '', data: { act } });
  }

  function open() {
    if (closeFn) return;
    const status = el('div', { className: 'opclients-status' });
    const setStatus = (text) => { status.textContent = text || ''; };
    const tokenBox = el('div', { className: 'opclients-token hidden' });
    const listBox = el('div', { className: 'opclients-list' });
    const nameInput = el('input', { type: 'text', placeholder: 'Name, for example: My assistant', spellcheck: false, data: { f: 'label' } });
    const createBtn = button('Create', 'create');
    const closeBtn = button('Close', 'close', 'secondary');
    const overlay = el('div', { className: 'prompt-modal-overlay opclients-overlay' },
      el('div', { className: 'prompt-modal opclients-dialog' },
        el('h3', { textContent: 'Operator Clients' }),
        el('p', {
          className: 'hint-text',
          textContent: 'An operator client is a program outside Clodex, such as an assistant, that connects with its own key. '
            + 'It can read and do only what you tick here, team by team. A team added later starts with nothing ticked.',
        }),
        el('div', { className: 'opclients-create' }, nameInput, createBtn),
        tokenBox,
        status,
        listBox,
        el('div', { className: 'dialog-actions' }, el('div', { className: 'opclients-spacer' }), closeBtn)));

    let shown = null;
    const dropToken = () => {
      shown = null;
      tokenBox.replaceChildren();
      tokenBox.classList.add('hidden');
    };
    const showToken = (label, token) => {
      shown = token;
      const copy = button('Copy', 'copy', 'secondary');
      copy.addEventListener('click', () => {
        if (!shown || !clipboard) return;
        Promise.resolve(clipboard.writeText(shown)).then(() => { copy.textContent = 'Copied'; }, () => {});
      });
      const done = button('Done', 'token-done');
      done.addEventListener('click', dropToken);
      tokenBox.replaceChildren(
        el('p', { textContent: `Key for ${label}:` }),
        el('input', { type: 'text', readOnly: true, value: token, className: 'opclients-token-value' }),
        el('p', { className: 'hint-text', textContent: 'This is shown once. Copy it now: it will not be shown again.' }),
        el('div', { className: 'dialog-actions' }, copy, done));
      tokenBox.classList.remove('hidden');
    };

    function editor(c, teams) {
      const rows = grantTable(teams, c);
      const box = el('div', { className: 'opclients-editor' });
      if (rows.length === 0) {
        box.append(el('p', { className: 'hint-text', textContent: 'This Clodex has no teams yet.' }));
      } else {
        const groupRow = el('tr', {}, el('th', {}));
        for (const g of VERB_GROUPS) groupRow.append(el('th', { colSpan: g.verbs.length, textContent: g.title }));
        const verbRow = el('tr', {}, el('th', { textContent: 'Team' }));
        for (const v of ALL_VERBS) verbRow.append(el('th', { textContent: VERB_LABELS[v] }));
        const body = el('tbody');
        for (const row of rows) {
          const name = row.gone ? `${row.team} (given for a team that no longer exists)` : row.onNode ? row.team : `${row.team} (no longer on this Clodex)`;
          const tr = el('tr', {}, el('td', { textContent: name }));
          for (const v of ALL_VERBS) {
            const cb = el('input', { type: 'checkbox', checked: row.verbs.includes(v), data: { team: row.team, verb: v, ...(row.gone ? { gone: '1' } : {}) } });
            cb.addEventListener('change', () => {
              const has = row.verbs.filter((x) => x !== v);
              row.verbs = cb.checked ? [...has, v] : has;
            });
            tr.append(el('td', {}, cb));
          }
          body.append(tr);
        }
        box.append(el('table', { className: 'opclients-grants' }, el('thead', {}, groupRow, verbRow), body));
      }
      const records = el('input', { type: 'text', value: (c.records || []).join(', '), spellcheck: false, data: { f: 'records' } });
      const inbox = el('input', { type: 'checkbox', checked: c.inbox === true, data: { f: 'inbox' } });
      const save = button('Save', 'save');
      save.addEventListener('click', async () => {
        save.disabled = true;
        let r;
        try {
          r = await api.opClientsSetGrants(c.id, grantsOf(rows), { records: parseScopes(records.value), inbox: inbox.checked === true });
        } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
        save.disabled = false;
        if (!closeFn) return;
        if (!r || !r.ok) { setStatus((r && r.error) || 'Could not save.'); return; }
        setStatus(`Saved what ${c.label} may do.`);
        await refresh();
      });
      box.append(
        el('label', { className: 'opclients-field' }, el('span', { textContent: 'Project records it may read (names, separated by commas)' }), records),
        el('label', { className: 'opclients-check' }, inbox, el('span', { textContent: 'It may read the inbox' })),
        el('div', { className: 'dialog-actions' }, save));
      return box;
    }

    function clientRow(c, teams) {
      const meta = `Created ${fmtTime(c.created)}${c.revoked != null ? ` · Revoked ${fmtTime(c.revoked)}` : ''}`;
      const head = el('div', { className: 'opclients-row-head' },
        el('strong', { textContent: c.label }),
        el('span', { className: 'hint-text', textContent: meta }));
      const row = el('div', { className: `opclients-row${c.revoked != null ? ' revoked' : ''}`, data: { id: c.id } }, head);
      const slot = el('div', { className: 'opclients-slot' });
      if (c.revoked != null) {
        const removeBtn = button('Remove…', 'remove', 'secondary');
        removeBtn.addEventListener('click', () => {
          const yes = button('Remove', 'remove-confirm', 'danger');
          const no = button('Keep', 'remove-cancel', 'secondary');
          no.addEventListener('click', () => slot.replaceChildren());
          yes.addEventListener('click', async () => {
            yes.disabled = true;
            let r;
            try { r = await api.opClientsRemove(c.id); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
            if (!closeFn) return;
            setStatus(r && r.ok ? `${c.label} is removed.` : ((r && r.error) || 'Could not remove.'));
            await refresh();
          });
          slot.replaceChildren(el('div', { className: 'opclients-confirm' },
            el('span', { textContent: `Remove ${c.label} from the list? Its record and permissions are deleted.` }), yes, no));
        });
        head.append(removeBtn);
        row.append(slot);
        return row;
      }
      const permsBtn = button('Permissions…', 'perms', 'secondary');
      const revokeBtn = button('Revoke…', 'revoke', 'secondary');
      permsBtn.addEventListener('click', () => {
        const opening = slot.dataset.open !== 'perms';
        if (opening) slot.replaceChildren(editor(c, teams));
        else slot.replaceChildren();
        slot.dataset.open = opening ? 'perms' : '';
      });
      revokeBtn.addEventListener('click', () => {
        const yes = button('Revoke', 'revoke-confirm', 'danger');
        const no = button('Keep', 'revoke-cancel', 'secondary');
        no.addEventListener('click', () => { slot.replaceChildren(); slot.dataset.open = ''; });
        yes.addEventListener('click', async () => {
          yes.disabled = true;
          let r;
          try { r = await api.opClientsRevoke(c.id); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
          if (!closeFn) return;
          setStatus(r && r.ok ? `${c.label} is revoked.` : ((r && r.error) || 'Could not revoke.'));
          await refresh();
        });
        slot.replaceChildren(el('div', { className: 'opclients-confirm' },
          el('span', { textContent: `Revoke ${c.label}? Its key stops working at once and cannot be turned back on.` }), yes, no));
        slot.dataset.open = 'revoke';
      });
      head.append(permsBtn, revokeBtn);
      row.append(slot);
      return row;
    }

    async function refresh() {
      let clients = [];
      let teams = [];
      try {
        const r = await api.opClientsList();
        if (r && r.ok && Array.isArray(r.clients)) clients = r.clients;
        else if (r && r.error) setStatus(r.error);
      } catch (e) { setStatus(String((e && e.message) || e)); }
      try {
        const t = await api.teamNames();
        if (t && Array.isArray(t.names)) teams = t.names;
      } catch {}
      if (!closeFn) return;
      if (clients.length === 0) {
        listBox.replaceChildren(el('p', { className: 'hint-text', textContent: 'No operator clients yet.' }));
        return;
      }
      listBox.replaceChildren(...clients.map((c) => clientRow(c, teams)));
    }

    async function create() {
      const label = String(nameInput.value || '').trim();
      if (!label) { setStatus('Give the client a name first.'); return; }
      createBtn.disabled = true;
      let r;
      try { r = await api.opClientsCreate({ label }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      createBtn.disabled = false;
      if (!closeFn) return;
      if (!r || !r.ok || typeof r.token !== 'string') { setStatus((r && r.error) || 'Could not create the client.'); return; }
      nameInput.value = '';
      setStatus('');
      showToken(label, r.token);
      await refresh();
    }

    createBtn.addEventListener('click', create);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
    closeBtn.addEventListener('click', () => closeFn && closeFn());
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape' && closeFn) closeFn(); });
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && closeFn) closeFn(); });

    closeFn = () => {
      closeFn = null;
      dropToken();
      nameInput.value = '';
      listBox.replaceChildren();
      overlay.remove();
    };
    doc.body.append(overlay);
    nameInput.focus();
    refresh();
  }

  return {
    open,
    close: () => { if (closeFn) closeFn(); },
    isOpen: () => !!closeFn,
  };
}

module.exports = { createOperatorClientsDialog, grantTable, grantsOf, parseScopes, VERB_GROUPS, VERB_LABELS };
