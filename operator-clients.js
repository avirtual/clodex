'use strict';

const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const FILE_NAME = 'operator-clients.json';
const TOKEN_PREFIX = 'opc_';
const TEAM_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const ID_RE = /^opc-[0-9a-f]{16}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const READ_VERBS = Object.freeze(['board', 'ticket', 'team', 'seats', 'seat_output', 'events']);
const ACT_VERBS = Object.freeze(['message_lead', 'request_status']);
const VERBS = Object.freeze([...READ_VERBS, ...ACT_VERBS]);
const LABEL_MAX = 80;

function isClientToken(v) {
  return typeof v === 'string' && v.startsWith(TOKEN_PREFIX);
}

function publicRow(r) {
  return {
    id: r.id,
    label: r.label,
    created: r.created,
    revoked: r.revoked,
    grants: r.grants.map((g) => ({ team: g.team, verbs: g.verbs.slice() })),
  };
}

function validRow(r) {
  return !!r && typeof r === 'object' && ID_RE.test(r.id) && typeof r.label === 'string'
    && HASH_RE.test(r.hash) && Array.isArray(r.grants)
    && r.grants.every((g) => g && TEAM_RE.test(g.team) && Array.isArray(g.verbs) && g.verbs.every((v) => VERBS.includes(v)));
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
    const verbs = [];
    for (const v of g.verbs) {
      if (!VERBS.includes(v)) return { error: `unknown verb: ${JSON.stringify(v)}` };
      if (!verbs.includes(v)) verbs.push(v);
    }
    out.push({ team, verbs: VERBS.filter((v) => verbs.includes(v)) });
  }
  return { grants: out };
}

function createOperatorClients({ dir, fs, crypto, now = Date.now }) {
  const file = path.join(dir, FILE_NAME);
  const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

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

  function write(rows) {
    atomicWriteFileSync(file, JSON.stringify({ v: 1, clients: rows }, null, 2) + '\n');
    try { fs.chmodSync(file, 0o600); } catch {}
    for (const fn of [...listeners]) {
      try { fn(); } catch {}
    }
  }

  function on(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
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
    return read().map(publicRow);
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

  function setGrants(id, grants) {
    return mutate((rows, valid) => {
      const row = valid.find((r) => r.id === id);
      if (!row) return { ok: false, error: 'no such client' };
      if (row.revoked != null) return { ok: false, error: 'client is revoked' };
      const n = normalizeGrants(grants);
      if (n.error) return { ok: false, error: n.error };
      row.grants = n.grants;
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

  function allows(id, team, verb) {
    if (!VERBS.includes(verb) || !TEAM_RE.test(String(team))) return false;
    const row = get(id);
    if (!row) return false;
    const g = row.grants.find((x) => x.team === team);
    return !!g && g.verbs.includes(verb);
  }

  return { create, list, revoke, setGrants, identify, get, allows, on };
}

module.exports = { createOperatorClients, isClientToken, READ_VERBS, ACT_VERBS, TOKEN_PREFIX, FILE_NAME };
