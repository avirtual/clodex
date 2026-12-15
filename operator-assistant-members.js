'use strict';

const nodeFs = require('fs');
const nodePath = require('path');
const nodeCrypto = require('crypto');

const TABLE_FILE = 'members.json';
const NODE_FILE = 'node.json';
const FRONT = 'front';
const LABEL_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const NODE_RE = /^n[0-9a-f]{16}$/;
const TEAM_ID_RE = /^((?!\.+@)[a-zA-Z0-9._-]{1,64})@(\d{1,16})$/;
const CHANGES = Object.freeze(['add-member', 'rename-label', 'remove-member', 'add-source', 'remove-source', 'move-source']);
const PROPOSE_VERB = 'propose_assignment';

const coded = (code, detail) => ({ ok: false, code, detail });
const label = (v) => typeof v === 'string' && LABEL_RE.test(v);
const memberId = (v) => label(v) && v !== FRONT && v !== '__proto__';

function teamIdOf(name, stamp) {
  return `${name}@${Number.isSafeInteger(stamp) && stamp > 0 ? stamp : 0}`;
}

function nameOf(teamId) {
  const m = TEAM_ID_RE.exec(String(teamId));
  return m ? m[1] : null;
}

function keyOf(source) {
  return `${source.node}:${source.nodeGen}:${source.team}`;
}

function validSource(s) {
  return !!s && typeof s === 'object' && NODE_RE.test(String(s.node)) && Number.isSafeInteger(s.nodeGen) && s.nodeGen > 0
    && typeof s.team === 'string' && !!nameOf(s.team) && LABEL_RE.test(nameOf(s.team));
}

function validTable(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
  if (!Number.isSafeInteger(t.rev) || t.rev < 0) return false;
  if (!t.members || typeof t.members !== 'object' || Array.isArray(t.members)) return false;
  const keys = new Set();
  for (const [id, m] of Object.entries(t.members)) {
    if (!memberId(id) || !m || typeof m !== 'object') return false;
    if (!label(m.label)) return false;
    if (m.scope !== undefined && m.scope !== id) return false;
    if (!Array.isArray(m.sources)) return false;
    for (const s of m.sources) {
      if (!validSource(s)) return false;
      const k = keyOf(s);
      if (keys.has(k)) return false;
      keys.add(k);
    }
  }
  return true;
}

function createMembers({
  home, fs = nodeFs, path = nodePath, crypto = nodeCrypto,
  scopes = () => [], teams = () => [], defaultTeam = () => null, log = null,
}) {
  const tableFile = path.join(home, TABLE_FILE);
  const nodeFile = path.join(home, NODE_FILE);
  let nodeCache = null;

  function writeAtomic(file, value) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(value)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  }

  function node() {
    if (nodeCache) return nodeCache;
    let o = null;
    try { o = JSON.parse(fs.readFileSync(nodeFile, 'utf8')); } catch { o = null; }
    if (!o || !NODE_RE.test(String(o.id)) || !Number.isSafeInteger(o.gen) || o.gen < 1) {
      o = { id: `n${crypto.randomBytes(8).toString('hex')}`, gen: 1 };
      writeAtomic(nodeFile, o);
    }
    nodeCache = { id: o.id, gen: o.gen };
    return nodeCache;
  }

  function liveTeams() {
    let list = [];
    try { list = teams() || []; } catch { list = []; }
    const n = node();
    const out = new Map();
    for (const t of list) {
      if (!t || !label(t.name) || out.has(t.name)) continue;
      out.set(t.name, { node: n.id, nodeGen: n.gen, team: teamIdOf(t.name, t.stamp) });
    }
    return out;
  }

  function scopeNames() {
    try { return [...new Set((scopes() || []).filter(memberId))].sort(); } catch { return []; }
  }

  function computed() {
    const live = liveTeams();
    const members = {};
    const taken = new Set();
    for (const s of scopeNames()) {
      if (s === FRONT) continue;
      let team = null;
      try { team = defaultTeam(s); } catch { team = null; }
      const src = team ? live.get(team) : null;
      const sources = src && !taken.has(keyOf(src)) ? [src] : [];
      for (const x of sources) taken.add(keyOf(x));
      members[s] = { label: s, scope: s, sources };
    }
    return { rev: 0, members };
  }

  function read() {
    let raw;
    try { raw = fs.readFileSync(tableFile, 'utf8'); } catch { return { table: null, invalid: false }; }
    let t;
    try { t = JSON.parse(raw); } catch { t = null; }
    if (!validTable(t)) {
      if (log) log.warn('assistant-members', `${tableFile} is not a valid members table; the default applies`);
      return { table: null, invalid: true };
    }
    return { table: t, invalid: false };
  }

  function table() {
    const r = read();
    return r.table ? { ...r.table, file: true, invalid: false } : { ...computed(), file: false, invalid: r.invalid };
  }

  function view() {
    const t = table();
    const live = liveTeams();
    const liveKeys = new Map([...live].map(([name, s]) => [keyOf(s), name]));
    const owner = new Map();
    const members = Object.create(null);
    const ids = new Set(Object.keys(t.members));
    if (t.file) for (const s of scopeNames()) if (s !== FRONT) ids.add(s);
    for (const id of [...ids].sort()) {
      const has = Object.hasOwn(t.members, id);
      const m = has ? t.members[id] : { label: id, scope: id, sources: [] };
      const sources = m.sources.map((s) => {
        const key = keyOf(s);
        owner.set(key, id);
        return { ...s, key, name: nameOf(s.team), live: liveKeys.has(key) };
      });
      members[id] = { id, label: m.label, ...(m.scope ? { scope: m.scope } : {}), stored: has || !t.file, sources };
    }
    const unassigned = [...live].sort((x, y) => (x[0] < y[0] ? -1 : 1)).filter(([, s]) => !owner.has(keyOf(s))).map(([name, s]) => ({ name, key: keyOf(s) }));
    return { rev: t.rev, file: t.file, invalid: t.invalid, members, owner, live, unassigned };
  }

  function teamsOf(id, v = view()) {
    const m = v.members[id];
    return m ? m.sources.filter((s) => s.live).map((s) => s.name).sort() : [];
  }

  function ownerOfTeam(name, v = view()) {
    const s = v.live.get(name);
    return s ? { member: v.owner.get(keyOf(s)) || null, key: keyOf(s) } : null;
  }

  function apply({ rev, change } = {}) {
    if (!change || typeof change !== 'object' || !CHANGES.includes(change.kind)) return coded('invalid', `change must be one of ${CHANGES.join(', ')}`);
    const r = read();
    if (r.invalid) return coded('invalid', `${TABLE_FILE} is not valid; fix or remove it first`);
    const base = r.table || computed();
    if (rev !== base.rev) return coded('stale', `the table is at revision ${base.rev}; refresh and try again`);
    const v = view();
    const members = Object.create(null);
    for (const [id, m] of Object.entries(base.members)) members[id] = { ...m, sources: m.sources.map((s) => ({ ...s })) };
    const lost = [];
    const touched = new Set();
    const ensure = (id) => {
      if (!members[id] && v.members[id]) members[id] = { label: v.members[id].label, ...(v.members[id].scope ? { scope: v.members[id].scope } : {}), sources: [] };
      return members[id] || null;
    };
    const k = change.kind;
    if (k === 'add-member') {
      if (!memberId(change.id)) return coded('invalid', 'id must be a safe name and not front');
      if (members[change.id] || v.members[change.id]) return coded('invalid', `member ${change.id} exists`);
      const lab = change.label === undefined ? change.id : change.label;
      if (!label(lab)) return coded('invalid', 'label must be a safe name');
      members[change.id] = { label: lab, ...(scopeNames().includes(change.id) ? { scope: change.id } : {}), sources: [] };
      touched.add(change.id);
    } else if (k === 'rename-label') {
      const m = ensure(change.id);
      if (!m) return coded('invalid', `no member ${change.id}`);
      if (!label(change.label)) return coded('invalid', 'label must be a safe name');
      m.label = change.label;
    } else if (k === 'remove-member') {
      const m = members[change.id] || (v.members[change.id] ? { sources: [] } : null);
      if (!m) return coded('invalid', `no member ${change.id}`);
      for (const s of m.sources) lost.push({ member: change.id, key: keyOf(s) });
      delete members[change.id];
      touched.add(change.id);
    } else if (k === 'add-source') {
      const m = ensure(change.id);
      if (!m) return coded('invalid', `no member ${change.id}`);
      const src = label(change.team) ? v.live.get(change.team) : null;
      if (!src) return coded('invalid', `no local team ${change.team}`);
      if (change.key !== undefined && change.key !== keyOf(src)) return coded('stale', `team ${change.team} changed; refresh and try again`);
      const held = v.owner.get(keyOf(src));
      if (held) return coded('invalid', `team ${change.team} belongs to ${held}; move it instead`);
      m.sources.push({ ...src });
      touched.add(change.id);
    } else if (k === 'remove-source') {
      const m = ensure(change.id);
      const at = m ? m.sources.findIndex((s) => keyOf(s) === change.key) : -1;
      if (at < 0) return coded('invalid', `${change.id} has no source ${change.key}`);
      m.sources.splice(at, 1);
      lost.push({ member: change.id, key: change.key });
      touched.add(change.id);
    } else {
      const from = v.owner.get(change.key);
      if (!from) return coded('invalid', `no member holds ${change.key}`);
      if (change.from !== undefined && change.from !== from) return coded('stale', `${change.key} now belongs to ${from}; refresh and try again`);
      const to = ensure(change.to);
      if (!to || change.to === from) return coded('invalid', `no other member ${change.to}`);
      const src = ensure(from);
      const at = src.sources.findIndex((s) => keyOf(s) === change.key);
      const [moved] = src.sources.splice(at, 1);
      to.sources.push(moved);
      lost.push({ member: from, key: change.key });
      touched.add(from);
      touched.add(change.to);
    }
    const next = { rev: base.rev + 1, members };
    if (!validTable(next)) return coded('invalid', 'the change would make the table invalid');
    writeAtomic(tableFile, next);
    return { ok: true, rev: next.rev, lost, touched: [...touched].sort() };
  }

  return { node, view, table, computed, teamsOf, ownerOfTeam, apply, stored: () => read().table, file: tableFile };
}

module.exports = { createMembers, keyOf, teamIdOf, nameOf, validTable, TABLE_FILE, NODE_FILE, CHANGES, PROPOSE_VERB, LABEL_RE };
