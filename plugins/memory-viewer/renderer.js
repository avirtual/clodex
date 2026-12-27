'use strict';

/**
 * memory-viewer — renderer half. One activation per window; all state lives in
 * this closure. Displays the memory store, with exactly one mutation: delete.
 *
 * Pull-on-open, with no ambient state: nothing is fetched until the overlay is
 * opened. A session-row badge was removed deliberately — a standing count is
 * not something a user needs at all times, and carrying one is what forced a
 * poll, a cache and a staleness bound onto a surface that otherwise has none.
 */

function fmtWhen(iso) {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The text the user actually decides on, and the ONLY safeguard on an
 * irreversible unlink — hence module scope, so it can be asserted directly.
 *
 * An id is unidentifiable: confirming `mem-1785440884251-q4d5j2` is confirming
 * a string, so the body leads. The pinned state is its own line, never folded
 * into the body text — a pinned unit is served in full to every new session of
 * that agent, so deleting one is a bigger decision than deleting an index
 * entry.
 */
function confirmText(agent, u) {
  const MAX_CHARS = 400;
  const MAX_LINES = 12;
  // Collapsed before interpolation: these land OUTSIDE the fence, in the region
  // the fence declares trustworthy, and a filename may legally contain a
  // newline. Same reasoning as the fence itself.
  const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const key = flat(u.key);
  const id = flat(u.id);
  let body = String(u.body || '');
  let clipped = body.length > MAX_CHARS;
  if (clipped) body = body.slice(0, MAX_CHARS);
  // Lines as well as characters: 400 characters of short lines is ~200 dialog
  // lines, which pushes the trailer and the buttons off-screen — and a dialog
  // whose "This cannot be undone." is not visible is not a safeguard.
  const lines = body.split('\n');
  if (lines.length > MAX_LINES) { body = lines.slice(0, MAX_LINES).join('\n'); clipped = true; }
  if (clipped) body += '\n…';

  const out = [`Delete this memory from ${flat(agent)}?`, ''];
  if (u.operatorPinned) out.push('THIS UNIT IS PINNED — it is served in full to every new session of this agent.', '');
  if (u.idMismatch) out.push(`Note: this unit's id line says "${id}" but its filename is "${key}". The filename is what gets deleted.`, '');
  // Fenced: an unfenced body ending in `saved: …` or `This cannot be undone.`
  // would impersonate the dialog's own metadata, and the user cannot tell which
  // lines are the app talking and which are the memory.
  out.push('----- memory -----', body || '(empty)', '------------------', '');
  if (u.scope) out.push(`scope: ${flat(u.scope)}`);
  out.push(`file: ${key}`);
  out.push(`saved: ${fmtWhen(u.learned_at) || 'unknown'}`, '');
  out.push('This cannot be undone.');
  return out.join('\n');
}

/**
 * A failed delete, in words the user can act on.
 *
 * This surface lists every `*.md` with frontmatter in the agent's folder, but
 * core only deletes units matching its own id grammar, so a hand-authored
 * `project-notes.md` gets a button, a confirmation, and then a refusal. The
 * grammar is deliberately NOT mirrored here — a second copy would drift from
 * core's — so the refusal is translated after the fact instead.
 */
function deleteErrorText(res) {
  const raw = (res && res.error) || 'unknown error';
  if (/^invalid unit id\b/.test(raw)) {
    return 'This file was not created by [agent:memory remember] or this viewer, so Clodex will not delete it from here. Remove it by hand if you meant to.';
  }
  return `Could not delete: ${raw}`;
}

function unitMatches(u, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const fields = [u.body, u.scope, u.key, u.id, u.source].map((v) => String(v ?? '').toLowerCase());
  return words.every((w) => fields.some((f) => f.includes(w)));
}

module.exports.confirmText = confirmText;
module.exports.deleteErrorText = deleteErrorText;
module.exports.unitMatches = unitMatches;

module.exports.activate = (rhost) => {
  let torn = false;

  const alive = () => !torn;

  /**
   * Resolves to the agent rows, or null if they could not be read — callers
   * render those two differently. Every call re-reads the disk: the overlay's
   * freshness bound is "as of open", which is only true if nothing caches.
   */
  function fetchAgents() {
    if (!alive()) return Promise.resolve(null);
    // Through Promise.resolve().then, not called bare: a synchronous throw out
    // of invoke() would otherwise escape into whoever asked.
    return Promise.resolve()
      .then(() => rhost.invoke('agents'))
      .then((res) => {
        if (!alive() || !res || res.ok !== true) return null;
        return Array.isArray(res.agents) ? res.agents : [];
      })
      .catch((e) => {
        rhost.log.error('agents fetch failed', e);
        return null;
      });
  }

  // --- overlay -------------------------------------------------------------

  let refresh = null; // assigned by mount; mount always precedes onOpen

  const surface = rhost.ui.surfaces.overlay({
    id: 'main',
    mount(rootEl) { refresh = wire(rootEl); },
    onOpen() { if (refresh) refresh(); },
  });

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    // textContent, never innerHTML: memory bodies and agent names are user
    // content and must render as text.
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function wire(rootEl) {
    rootEl.innerHTML = '';
    const modal = el('div', 'mv-modal');
    const topbar = el('div', 'mv-topbar');
    topbar.appendChild(el('div', 'mv-title', 'Memories'));
    topbar.appendChild(el('div', 'mv-subtitle', 'bodies on disk — deleting is permanent'));
    const closeBtn = el('button', 'mv-close', '×');
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', () => surface.close());
    topbar.appendChild(closeBtn);

    const body = el('div', 'mv-body');
    const agentsPane = el('div', 'mv-agents');
    const mainPane = el('div', 'mv-main');
    const composeBar = el('div', 'mv-compose');
    const searchBar = el('div', 'mv-searchbar');
    const search = el('input', 'mv-search');
    search.type = 'search';
    search.placeholder = "Search this agent's memories";
    search.setAttribute('aria-label', "Search this agent's memories");
    const searchCount = el('span', 'mv-search-count', '');
    searchBar.appendChild(search);
    searchBar.appendChild(searchCount);
    const unitsPane = el('div', 'mv-units');
    body.appendChild(agentsPane);
    mainPane.appendChild(composeBar);
    mainPane.appendChild(searchBar);
    mainPane.appendChild(unitsPane);
    body.appendChild(mainPane);
    modal.appendChild(topbar);
    modal.appendChild(body);
    rootEl.appendChild(modal);

    let selected = null;
    let selectSeq = 0;
    let reloadSeq = 0;
    const counts = new Map();
    let query = '';
    let shownAgent = null;
    let shownUnits = null;
    let cardOf = new Map();
    const openEditors = new Set();

    function countText(count, pinned) {
      return pinned > 0 ? `${count} · ${pinned} pinned` : String(count);
    }

    function updateSearchCount() {
      if (!query.trim() || !shownUnits) {
        searchCount.textContent = '';
        return;
      }
      const hits = shownUnits.filter((u) => unitMatches(u, query)).length;
      searchCount.textContent = `${hits} of ${shownUnits.length}`;
    }

    function emptyLine(agent) {
      return shownUnits && shownUnits.length
        ? el('div', 'mv-empty', `No memories match "${query}".`)
        : el('div', 'mv-empty', `No memories for ${agent}.`);
    }

    function paintUnits(agent) {
      updateSearchCount();
      unitsPane.innerHTML = '';
      let any = false;
      for (const u of shownUnits) {
        if (!unitMatches(u, query) && !openEditors.has(u)) continue;
        unitsPane.appendChild(cardOf.get(u));
        any = true;
      }
      if (!any) unitsPane.appendChild(emptyLine(agent));
    }

    function repaintIfShown(u) {
      if (shownUnits && shownUnits.includes(u)) paintUnits(shownAgent);
    }

    function setQuery(q) {
      query = q;
      if (shownUnits) paintUnits(shownAgent);
      else updateSearchCount();
    }

    search.addEventListener('input', () => setQuery(String(search.value ?? '')));
    search.addEventListener('search', () => setQuery(String(search.value ?? '')));
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !search.value) return;
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      setQuery('');
    });

    function dropUnit(agent, u) {
      const c = counts.get(agent);
      if (c) {
        c.count -= 1;
        if (u.operatorPinned) c.pinned -= 1;
        c.span.textContent = countText(c.count, c.pinned);
      }
      if (shownAgent !== agent || !shownUnits) return;
      const i = shownUnits.indexOf(u);
      if (i === -1) return;
      shownUnits.splice(i, 1);
      cardOf.delete(u);
      openEditors.delete(u);
      paintUnits(agent);
    }

    async function deleteUnit(agent, u, btn) {
      // Re-entrancy guard: a double-click would otherwise raise two dialogs and
      // fire a second forget that fails with `no unit`, reading as a broken
      // delete rather than a duplicate one.
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        // The same primitive core and the workbench pilot use; a custom modal
        // here would be a second confirmation idiom for no gain.
        if (!confirm(confirmText(agent, u))) return;
        let res;
        try {
          // u.key, NOT u.id: core resolves a unit as `<dir>/<key>.md`, so the
          // basename is what gets unlinked. Deleting by the `id:` frontmatter
          // would aim at a different file than the one just confirmed.
          res = await rhost.invoke('forget', { agent, id: u.key, learned_at: u.learned_at });
        } catch (e) {
          rhost.log.error('forget failed', e);
          res = null;
        }
        if (!alive()) return;
        if (res && res.stale) {
          rhost.ui.showToast(res.error, { kind: 'error' });
          await reload();
          return;
        }
        if (!res || res.ok !== true) {
          rhost.ui.showToast(deleteErrorText(res), { kind: 'error' });
          return;
        }
        dropUnit(agent, u);
      } finally {
        if (alive() && btn.isConnected) btn.disabled = false;
      }
    }

    // No confirmation: a pin is cheap and reversible by the same button, and a
    // dialog on every toggle would make curating a store tedious enough not to
    // do. The delete path keeps its confirmation because it is terminal.
    async function togglePin(agent, u, btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        let res;
        try {
          // u.key for the same reason delete uses it: core resolves a unit as
          // `<dir>/<key>.md`, so the basename is the real identity.
          res = await rhost.invoke('setPin', { agent, id: u.key, on: !u.operatorPinned });
        } catch (e) {
          rhost.log.error('setPin failed', e);
          res = null;
        }
        if (!alive()) return;
        if (!res || res.ok !== true) {
          // The cap refusal names its own limit and the remedy, so it is shown
          // verbatim rather than reworded into something vaguer.
          rhost.ui.showToast((res && res.error) || 'Could not change the pin', { kind: 'error' });
          return;
        }
        await reload();
      } finally {
        if (alive() && btn.isConnected) btn.disabled = false;
      }
    }

    function openComposer(agent) {
      composeBar.innerHTML = '';
      const form = el('div', 'mv-compose-form');
      form.appendChild(el('div', 'mv-compose-title', `New directive for ${agent}`));
      const text = el('textarea', 'mv-compose-text');
      text.placeholder = 'What should this agent always know?';
      const tags = el('input', 'mv-compose-tags');
      tags.placeholder = 'tags (optional, comma-separated)';
      const pinLabel = el('label', 'mv-compose-pin');
      const pinBox = el('input', 'mv-compose-pin-box');
      pinBox.type = 'checkbox';
      pinBox.checked = true;
      pinLabel.appendChild(pinBox);
      pinLabel.appendChild(el('span', '', ' operator-pinned (served in full at session start)'));
      const save = el('button', 'mv-compose-save', 'Save');
      const cancel = el('button', 'mv-compose-cancel', 'Cancel');
      cancel.addEventListener('click', () => renderComposeBar(agent));
      save.addEventListener('click', () => {
        submitDirective(agent, { text: String(text.value ?? ''), tags: String(tags.value ?? ''), operatorPinned: !!pinBox.checked }, save)
          .catch((e) => rhost.log.error('add failed', e));
      });
      const actions = el('div', 'mv-actions');
      actions.appendChild(save);
      actions.appendChild(cancel);
      for (const n of [text, tags, pinLabel, actions]) form.appendChild(n);
      composeBar.appendChild(form);
    }

    function renderComposeBar(agent) {
      composeBar.innerHTML = '';
      if (!agent) return;
      const add = el('button', 'mv-add', '+ directive');
      add.title = `Write a directive for ${agent}`;
      add.addEventListener('click', () => openComposer(agent));
      composeBar.appendChild(add);
    }

    async function submitDirective(agent, { text, tags, operatorPinned }, btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        let res;
        try {
          res = await rhost.invoke('add', { agent, text, scope: 'operator', tags, operatorPinned });
        } catch (e) {
          rhost.log.error('add failed', e);
          res = null;
        }
        if (!alive()) return;
        if (!res || res.ok !== true) {
          rhost.ui.showToast((res && res.error) || 'Could not save the directive', { kind: 'error' });
          return;
        }
        renderComposeBar(agent);
        await reload();
      } finally {
        if (alive() && btn.isConnected) btn.disabled = false;
      }
    }

    function openEditor(agent, u, card, bodyEl) {
      if (bodyEl.parentNode !== card) return;
      const editor = el('div', 'mv-edit');
      const text = el('textarea', 'mv-edit-text');
      text.value = u.body || '';
      const save = el('button', 'mv-edit-save', 'Save');
      const cancel = el('button', 'mv-edit-cancel', 'Cancel');
      const close = () => {
        if (editor.parentNode !== card) return;
        card.removeChild(editor);
        card.appendChild(bodyEl);
        openEditors.delete(u);
        repaintIfShown(u);
      };
      cancel.addEventListener('click', close);
      save.addEventListener('click', () => {
        saveEdit(agent, u, text.value, save, () => { bodyEl.textContent = u.body; close(); })
          .catch((e) => rhost.log.error('edit failed', e));
      });
      const actions = el('div', 'mv-actions');
      actions.appendChild(save);
      actions.appendChild(cancel);
      for (const n of [text, actions]) editor.appendChild(n);
      card.removeChild(bodyEl);
      card.appendChild(editor);
      openEditors.add(u);
    }

    async function saveEdit(agent, u, text, btn, done) {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        let res;
        try {
          res = await rhost.invoke('edit', { agent, id: u.key, text });
        } catch (e) {
          rhost.log.error('edit failed', e);
          res = null;
        }
        if (!alive()) return;
        if (!res || res.ok !== true) {
          rhost.ui.showToast((res && res.error) || 'Could not save the edit', { kind: 'error' });
          return;
        }
        u.body = String(text).trim();
        done();
      } finally {
        if (alive() && btn.isConnected) btn.disabled = false;
      }
    }

    function renderUnits(agent, units) {
      shownAgent = agent;
      shownUnits = units;
      cardOf = new Map();
      openEditors.clear();
      for (const u of units) {
        const card = el('div', u.operatorPinned ? 'mv-unit mv-pinned' : 'mv-unit');
        const head = el('div', 'mv-unit-head');
        // Only the operator's pin gets the badge. The agent's own `pinned` is a
        // recency boost that guarantees nothing, so badging it here would
        // promise a delivery the digest does not make.
        if (u.operatorPinned) head.appendChild(el('span', 'mv-pin-mark', 'pinned'));
        if (u.scope) head.appendChild(el('span', 'mv-scope', u.scope));
        head.appendChild(el('span', 'mv-when', fmtWhen(u.learned_at)));
        if (u.source && u.source !== agent) {
          head.appendChild(el('span', 'mv-source', `from ${u.source}`));
        }
        if (u.idMismatch) {
          const warn = el('span', 'mv-id-mismatch', `id≠file (${u.key})`);
          warn.title = `The id line says "${u.id}" but the file is "${u.key}". Deleting removes the file.`;
          head.appendChild(warn);
        }
        const pin = el('button', u.operatorPinned ? 'mv-pin mv-pin-on' : 'mv-pin', '📌');
        pin.title = u.operatorPinned
          ? `Unpin ${u.key} — it will stop being served in full at session start`
          : `Pin ${u.key} — serve it in full to every new session of this agent`;
        pin.setAttribute('aria-label', pin.title);
        pin.addEventListener('click', () => {
          togglePin(agent, u, pin).catch((e) => rhost.log.error('pin failed', e));
        });
        head.appendChild(pin);
        const bodyEl = el('div', 'mv-unit-body', u.body);
        const edit = el('button', 'mv-edit-btn', '✎');
        edit.title = `Edit ${u.key}`;
        edit.setAttribute('aria-label', `Edit memory ${u.key}`);
        edit.addEventListener('click', () => openEditor(agent, u, card, bodyEl));
        head.appendChild(edit);
        const del = el('button', 'mv-delete', '✕');
        // u.key, never u.id: a unit with no `id:` line would otherwise label
        // itself `Delete ` — and the label must name what actually gets deleted.
        del.title = `Delete ${u.key}`;
        del.setAttribute('aria-label', `Delete memory ${u.key}`);
        // The promise is discarded, so it needs its own catch: an unhandled
        // rejection out of a click handler is invisible to the user.
        del.addEventListener('click', () => {
          deleteUnit(agent, u, del).catch((e) => rhost.log.error('delete failed', e));
        });
        head.appendChild(del);
        card.appendChild(head);
        card.appendChild(bodyEl);
        cardOf.set(u, card);
      }
      paintUnits(agent);
    }

    async function selectAgent(agent) {
      // A monotonic token, not `selected !== agent`: agent identity cannot tell
      // two requests for the SAME agent apart.
      const my = ++selectSeq;
      selected = agent;
      renderComposeBar(agent);
      for (const row of agentsPane.querySelectorAll('.mv-agent-row')) {
        row.classList.toggle('mv-selected', row.dataset.mvAgent === agent);
      }
      shownUnits = null;
      updateSearchCount();
      unitsPane.innerHTML = '';
      unitsPane.appendChild(el('div', 'mv-empty', 'Loading…'));
      let res;
      try {
        res = await rhost.invoke('units', agent);
      } catch (e) {
        rhost.log.error('units fetch failed', e);
        res = null;
      }
      if (!alive() || my !== selectSeq) return;
      if (!res || res.ok !== true) {
        unitsPane.innerHTML = '';
        unitsPane.appendChild(el('div', 'mv-empty',
          `Could not read memories: ${(res && res.error) || 'unknown error'}`));
        return;
      }
      renderUnits(agent, res.units || []);
    }

    function renderAgents(agents) {
      agentsPane.innerHTML = '';
      counts.clear();
      shownUnits = null;
      updateSearchCount();
      if (!agents) {
        // Not the same as an empty store, and the difference is the whole
        // point: one says "nothing saved", the other says "do not believe me".
        agentsPane.appendChild(el('div', 'mv-empty', 'Could not read the memory store.'));
        unitsPane.innerHTML = '';
        composeBar.innerHTML = '';
        return;
      }
      if (!agents.length) {
        agentsPane.appendChild(el('div', 'mv-empty', 'No saved memories.'));
        unitsPane.innerHTML = '';
        composeBar.innerHTML = '';
        return;
      }
      for (const a of agents) {
        const row = el('div', 'mv-agent-row');
        row.dataset.mvAgent = a.agent;
        const dot = el('span', a.live ? 'mv-live mv-live-on' : 'mv-live');
        dot.title = a.live ? 'Session is running' : 'No running session';
        row.appendChild(dot);
        row.appendChild(el('span', 'mv-agent-name', a.agent));
        const span = el('span', 'mv-agent-count', countText(a.count, a.pinned));
        counts.set(a.agent, { count: a.count, pinned: a.pinned, span });
        row.appendChild(span);
        row.addEventListener('click', () => selectAgent(a.agent));
        agentsPane.appendChild(row);
      }
      if (!selected || !agents.some((a) => a.agent === selected)) {
        selected = agents[0].agent;
      }
      selectAgent(selected);
    }

    async function reload() {
      // Its own token, matching selectSeq: two overlapping reloads can otherwise
      // repaint stale COUNTS while selectSeq keeps the units pane correct,
      // leaving the two panes disagreeing about the same store.
      const my = ++reloadSeq;
      agentsPane.innerHTML = '';
      agentsPane.appendChild(el('div', 'mv-empty', 'Loading…'));
      const agents = await fetchAgents();
      if (!alive() || my !== reloadSeq) return;
      renderAgents(agents);
    }

    return () => {
      search.value = '';
      query = '';
      return reload();
    };
  }

  // --- slot: footer button -------------------------------------------------

  rhost.ui.sidebar.footerButton({
    id: 'open',
    glyph: '◈',
    label: 'Memories',
    tip: 'Browse agents’ saved memories',
    onClick: () => surface.open(),
  });

  return () => { torn = true; };
};
