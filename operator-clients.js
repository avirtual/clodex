'use strict';

const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const FILE_NAME = 'operator-clients.json';
const TOKEN_PREFIX = 'opc_';
const TEAM_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const ID_RE = /^opc-[0-9a-f]{16}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const TEAM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const READ_VERBS = Object.freeze(['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'events', 'holds']);
const ACT_VERBS = Object.freeze(['message_lead', 'request_status', 'answer_permission']);
const VERBS = Object.freeze([...READ_VERBS, ...ACT_VERBS]);
const LABEL_MAX = 80;
const WATCH_MS = 1000;

function isClientToken(v) {
  return typeof v === 'string' && v.startsWith(TOKEN_PREFIX);
}

function publicRow(r) {
  return {
    id: r.id,
    label: r.label,
    created: r.created,
    revoked: r.revoked,
    grants: r.grants.map((g) => ({ team: g.team, verbs: g.verbs.slice(), teamId: g.teamId || null })),
    records: Array.isArray(r.records) ? r.records.slice() : [],
    inbox: r.inbox === true,
  };
}

function validRow(r) {
  return !!r && typeof r === 'object' && ID_RE.test(r.id) && typeof r.label === 'string'
    && HASH_RE.test(r.hash) && Array.isArray(r.grants)
    && r.grants.every((g) => g && TEAM_RE.test(g.team) && Array.isArray(g.verbs) && g.verbs.every((v) => VERBS.includes(v))
      && (g.teamId === undefined || (typeof g.teamId === 'string' && TEAM_ID_RE.test(g.teamId))))
    && (r.records === undefined || (Array.isArray(r.records) && r.records.every((s) => typeof s === 'string' && TEAM_RE.test(s))))
    && (r.inbox === undefined || typeof r.inbox === 'boolean');
}

function normalizeRecords(records) {
  if (!Array.isArray(records)) return { error: 'records must be a list of scopes' };
  const out = [];
  for (const s of records) {
    if (typeof s !== 'string' || s === '' || s.includes('*') || !TEAM_RE.test(s)) {
      return { error: `bad record scope: ${JSON.stringify(s)}` };
    }
    if (!out.includes(s)) out.push(s);
  }
  return { records: out };
}

function normalizeGrants(grants) {
  if (!Array.isArray(grants)) return { error: 'grants must be a list' };
  const out = [];
  for (const g of grants) {
    if (!g || typeof g !== 'object') return { error: 'each grant is { team, verbs }' };
    const team = g.team;
    if (typeof team !== 'string' || team === '' || team.includes('*') || !TEAM_RE.test(team)) {
      return { error: `bad team name: ${JSON.stringify(team)}` };
    }
    if (out.some((x) => x.team === team)) return { error: `team listed twice: ${team}` };
    if (!Array.isArray(g.verbs)) return { error: `verbs for ${team} must be a list` };
    if (g.rebind !== undefined && typeof g.rebind !== 'boolean') return { error: `rebind for ${team} must be true or false` };
    const verbs = [];
    for (const v of g.verbs) {
      if (!VERBS.includes(v)) return { error: `unknown verb: ${JSON.stringify(v)}` };
      if (!verbs.includes(v)) verbs.push(v);
    }
    out.push({ team, verbs: VERBS.filter((v) => verbs.includes(v)), rebind: g.rebind === true });
  }
  return { grants: out };
}

function createOperatorClients({ dir, fs, crypto, now = Date.now, pollMs = WATCH_MS, setIntervalFn = setInterval, clearIntervalFn = clearInterval, identityOf = null }) {
  const file = path.join(dir, FILE_NAME);
  const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
  const wired = typeof identityOf === 'function';

  function currentOf(team) {
    if (!wired) return null;
    let v = null;
    try { v = identityOf(team); } catch { v = null; }
    return typeof v === 'string' && TEAM_ID_RE.test(v) ? v : null;
  }

  function annotate(g) {
    if (!wired) return { ...g, gone: false };
    const cur = currentOf(g.team);
    if (g.teamId == null) return { ...g, teamId: null, gone: false };
    return cur === g.teamId ? { ...g, gone: false } : { ...g, teamId: null, gone: true };
  }

  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      return e && e.code === 'ENOENT' ? { ok: true, rows: [] } : { ok: false, rows: [] };
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { ok: false, rows: [] }; }
    if (!parsed || !Array.isArray(parsed.clients)) return { ok: false, rows: [] };
    return { ok: true, rows: parsed.clients };
  }

  function read() {
    return load().rows.filter(validRow);
  }

  const listeners = new Set();
  let watcher = null;
  let seen = null;

  function signature() {
    try {
      const st = fs.statSync(file);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch { return 'absent'; }
  }

  function fire() {
    for (const fn of [...listeners]) {
      try { fn(); } catch {}
    }
  }

  function poll() {
    const sig = signature();
    if (sig === seen) return;
    seen = sig;
    fire();
  }

  function write(rows) {
    atomicWriteFileSync(file, JSON.stringify({ v: 1, clients: rows }, null, 2) + '\n');
    try { fs.chmodSync(file, 0o600); } catch {}
    if (watcher) seen = signature();
    fire();
  }

  function on(fn) {
    listeners.add(fn);
    if (!watcher && pollMs > 0) {
      seen = signature();
      watcher = setIntervalFn(poll, pollMs);
      if (watcher && typeof watcher.unref === 'function') watcher.unref();
    }
    return () => {
      listeners.delete(fn);
      if (listeners.size === 0 && watcher) {
        clearIntervalFn(watcher);
        watcher = null;
      }
    };
  }

  function mutate(fn) {
    const state = load();
    if (!state.ok) return { ok: false, error: `${FILE_NAME} is unreadable; refusing to overwrite it` };
    return fn(state.rows, state.rows.filter(validRow));
  }

  function create(q) {
    const label = q && typeof q.label === 'string' ? q.label.trim() : '';
    if (!label || label.length > LABEL_MAX || /[\x00-\x1f\x7f]/.test(label)) {
      return { ok: false, error: `label must be 1-${LABEL_MAX} printable characters` };
    }
    return mutate((rows) => {
      const id = `opc-${crypto.randomBytes(8).toString('hex')}`;
      const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('hex');
      rows.push({ id, label, hash: sha256(token), created: now(), revoked: null, grants: [] });
      write(rows);
      return { ok: true, id, token };
    });
  }

  function list() {
    return read().map((r) => { const p = publicRow(r); return { ...p, grants: p.grants.map(annotate) }; });
  }

  function revoke(id) {
    return mutate((rows, valid) => {
      const row = valid.find((r) => r.id === id);
      if (!row) return { ok: false, error: 'no such client' };
      if (row.revoked == null) {
        row.revoked = now();
        write(rows);
      }
      return { ok: true, client: publicRow(row) };
    });
  }

  function remove(id) {
    return mutate((rows, valid) => {
      const row = valid.find((r) => r.id === id);
      if (!row) return { ok: false, error: 'no such client' };
      if (row.revoked == null) return { ok: false, error: 'revoke the client before removing it' };
      write(rows.filter((r) => r !== row));
      return { ok: true };
    });
  }

  function setGrants(id, grants, extra) {
    return mutate((rows, valid) => {
      const row = valid.find((r) => r.id === id);
      if (!row) return { ok: false, error: 'no such client' };
      if (row.revoked != null) return { ok: false, error: 'client is revoked' };
      const n = normalizeGrants(grants);
      if (n.error) return { ok: false, error: n.error };
      const more = extra && typeof extra === 'object' ? extra : {};
      let records = null;
      if (more.records !== undefined) {
        const r = normalizeRecords(more.records);
        if (r.error) return { ok: false, error: r.error };
        records = r.records;
      }
      if (more.inbox !== undefined && typeof more.inbox !== 'boolean') return { ok: false, error: 'inbox must be true or false' };
      row.grants = n.grants.map(({ team, verbs, rebind }) => {
        const prev = row.grants.find((x) => x.team === team);
        const teamId = !rebind && prev && prev.teamId ? prev.teamId : currentOf(team);
        return teamId ? { team, verbs, teamId } : { team, verbs };
      });
      if (records) row.records = records;
      if (more.inbox !== undefined) row.inbox = more.inbox;
      write(rows);
      return { ok: true, client: publicRow(row) };
    });
  }

  function identify(token) {
    if (!isClientToken(token)) return null;
    const want = Buffer.from(sha256(token), 'hex');
    let hit = null;
    for (const r of read()) {
      if (crypto.timingSafeEqual(want, Buffer.from(r.hash, 'hex')) && r.revoked == null) hit = r;
    }
    return hit ? publicRow(hit) : null;
  }

  function get(id) {
    const row = read().find((r) => r.id === id && r.revoked == null);
    return row ? publicRow(row) : null;
  }

  function bindLegacy(id, team) {
    if (!wired) return;
    mutate((rows, valid) => {
      const row = valid.find((r) => r.id === id && r.revoked == null);
      if (!row) return { ok: false };
      let changed = false;
      for (const g of row.grants) {
        if (g.teamId !== undefined || (team != null && g.team !== team)) continue;
        const cur = currentOf(g.team);
        if (cur) { g.teamId = cur; changed = true; }
      }
      if (changed) write(rows);
      return { ok: true };
    });
  }

  function grantOf(id, team) {
    const row = get(id);
    return row ? row.grants.find((x) => x.team === team) || null : null;
  }

  function allows(id, team, verb) {
    if (!VERBS.includes(verb) || !TEAM_RE.test(String(team))) return false;
    let g = grantOf(id, team);
    if (!g || !g.verbs.includes(verb)) return false;
    if (!wired) return true;
    if (g.teamId == null) {
      bindLegacy(id, team);
      g = grantOf(id, team);
      if (!g || !g.verbs.includes(verb)) return false;
    }
    return g.teamId != null && currentOf(team) === g.teamId;
  }

  function view(id) {
    bindLegacy(id, null);
    const row = get(id);
    return row ? { ...row, grants: row.grants.map(annotate) } : null;
  }

  function allowsRecords(id, scope) {
    if (!TEAM_RE.test(String(scope))) return false;
    const row = get(id);
    return !!row && row.records.includes(scope);
  }

  function allowsInbox(id) {
    const row = get(id);
    return !!row && row.inbox === true;
  }

  return { create, list, revoke, remove, setGrants, identify, get, view, allows, allowsRecords, allowsInbox, on };
}

module.exports = { createOperatorClients, isClientToken, READ_VERBS, ACT_VERBS, TOKEN_PREFIX, FILE_NAME };
