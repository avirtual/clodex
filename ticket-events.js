'use strict';

const { ticketTitle } = require('./tickets-store');

const FIXED_FIELDS = ['root', 'team', 'ticket', 'index', 'kind', 'by', 'at', 'state', 'assignee', 'title'];

function createTicketEvents({ store, teamsOfRoot = () => [], now = Date.now, warn = () => {} } = {}) {
  if (!store || typeof store.onSave !== 'function') throw new Error('createTicketEvents: store with onSave required');
  const startedAt = now();
  const counts = new Map();
  const listeners = new Set();

  function teamOf(root, row) {
    if (typeof row.team === 'string' && row.team) return row.team;
    let teams;
    try { teams = teamsOfRoot(root); } catch { return null; }
    return Array.isArray(teams) && teams.length === 1 ? teams[0] : null;
  }

  function shape(root, row, index, entry) {
    const ev = {};
    for (const [k, v] of Object.entries(entry)) {
      if (FIXED_FIELDS.includes(k) || (v !== null && typeof v === 'object')) continue;
      ev[k] = v;
    }
    return {
      root,
      team: teamOf(root, row),
      ticket: row.id,
      index,
      kind: entry.kind,
      by: typeof entry.by === 'string' ? entry.by : null,
      at: Number.isFinite(entry.at) ? entry.at : null,
      state: typeof row.state === 'string' ? row.state : null,
      assignee: typeof row.assignee === 'string' ? row.assignee : null,
      title: typeof row.title === 'string' ? row.title : ticketTitle(row.spec),
      ...ev,
    };
  }

  function diff(root, tickets) {
    const prev = counts.get(root);
    const next = new Map();
    const out = [];
    for (const row of Array.isArray(tickets) ? tickets : []) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) continue;
      const events = Array.isArray(row.events) ? row.events : [];
      next.set(row.id, events.length);
      const known = prev && prev.has(row.id);
      for (let i = known ? prev.get(row.id) : 0; i < events.length; i++) {
        const entry = events[i];
        if (!entry || typeof entry !== 'object' || typeof entry.kind !== 'string' || !entry.kind) continue;
        if (!known && !(Number.isFinite(entry.at) && entry.at >= startedAt)) continue;
        out.push(shape(root, row, i, entry));
      }
    }
    counts.set(root, next);
    return out;
  }

  function handleSave(root, tickets) {
    let out;
    try { out = diff(root, tickets); } catch (e) { warn(`ticket-events: diff failed: ${(e && e.message) || e}`); return; }
    for (const ev of out) {
      for (const fn of [...listeners]) {
        try { fn(ev); } catch (e) { warn(`ticket-events: listener failed: ${(e && e.message) || e}`); }
      }
    }
  }

  const unsubscribe = store.onSave(handleSave);

  function on(fn) {
    if (typeof fn !== 'function') throw new Error('ticket-events: listener must be a function');
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function seen(root) {
    const m = counts.get(root);
    return m ? Object.fromEntries(m) : null;
  }

  function dispose() {
    unsubscribe();
    listeners.clear();
    counts.clear();
  }

  return { on, seen, dispose };
}

module.exports = { createTicketEvents };
