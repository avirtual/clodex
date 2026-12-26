'use strict';

const nodeFs = require('fs');
const nodePath = require('path');
const nodeCrypto = require('crypto');

const TABLE_FILE = 'members.json';
const NODE_FILE = 'node.json';
const FRONT = 'front';
const LABEL_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const PEERS_FILE = 'peers.json';
const NODE_RE = /^n[0-9a-f]{16}$/;
const PEER_ID_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const PEER_ONLY = 'a team on another Clodex is assigned only by the operator, at the desktop';
const TEAM_ID_RE = /^((?!\.+@)[a-zA-Z0-9._-]{1,64})@(\d{1,16})$/;
const PEER_TEAM_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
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
  if (!s || typeof s !== 'object') return false;
  if (s.peer !== undefined && s.peer !== true) return false;
  if (s.teamId !== undefined && (s.peer !== true || !PEER_TEAM_RE.test(String(s.teamId)))) return false;
  const nodeOk = s.peer ? PEER_ID_RE.test(String(s.node)) && !NODE_RE.test(String(s.node)) : NODE_RE.test(String(s.node));
  return nodeOk && Number.isSafeInteger(s.nodeGen) && s.nodeGen > 0
    && typeof s.team === 'string' && !!nameOf(s.team) && LABEL_RE.test(nameOf(s.team));
}

function fingerprint(dest, token, crypto = nodeCrypto) {
  return crypto.createHash('sha256').update(`${String(dest || '')}\n${String(token || '')}`).digest('hex').slice(0, 16);
}

function peerLabelOf(raw, id) {
  const s = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64);
  return LABEL_RE.test(s) ? s : `peer-${String(id || '').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 8)}`;
}

function peerDest(r) {
  const port = r.remotePort === undefined || r.remotePort === null ? '' : String(r.remotePort);
  if (typeof r.url === 'string' && r.url) return `url ${r.url} ${port}`;
  if (typeof r.sshHost === 'string' && r.sshHost) return `ssh ${r.sshHost} ${port}`;
  const blocks = Object.keys(r).filter((k) => r[k] && typeof r[k] === 'object' && !Array.isArray(r[k])).sort().map((k) => `${k} ${JSON.stringify(r[k])}`);
  return `cloud ${blocks.join(' ')} ${port}`;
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
  scopes = () => [], teams = () => [], defaultTeam = () => null, log = null, peers = () => [],
}) {
  const tableFile = path.join(home, TABLE_FILE);
  const nodeFile = path.join(home, NODE_FILE);
  const peersFile = path.join(home, PEERS_FILE);
  let nodeCache = null;

  function readGens() {
    let o = null;
    try { o = JSON.parse(fs.readFileSync(peersFile, 'utf8')); } catch { o = null; }
    const out = Object.create(null);
    const rows = o && o.peers && typeof o.peers === 'object' && !Array.isArray(o.peers) ? o.peers : {};
    for (const [id, r] of Object.entries(rows)) {
      if (!PEER_ID_RE.test(id) || !r || !Number.isSafeInteger(r.gen) || r.gen < 1 || typeof r.fp !== 'string') continue;
      out[id] = { gen: r.gen, fp: r.fp, label: typeof r.label === 'string' ? r.label : '', present: r.present === true };
    }
    return out;
  }

  function observe() {
    let list = [];
    try { list = peers() || []; } catch { list = []; }
    const gens = readGens();
    const before = JSON.stringify(gens);
    const bumped = [];
    const now = new Map();
    for (const p of list) {
      if (!p || !PEER_ID_RE.test(String(p.id)) || NODE_RE.test(String(p.id)) || now.has(String(p.id))) continue;
      now.set(String(p.id), p);
    }
    const fresh = [...now].filter(([id]) => !gens[id]).map(([, p]) => String(p.label || ''));
    for (const [id, g] of Object.entries(gens)) {
      if (now.has(id)) continue;
      g.present = false;
      if (fresh.includes(g.label)) { g.gen += 1; bumped.push(id); }
    }
    for (const [id, p] of now) {
      const fp = fingerprint(p.dest, p.token, crypto);
      const g = gens[id];
      if (!g) gens[id] = { gen: 1, fp, label: String(p.label || ''), present: true };
      else {
        if (g.fp !== fp) { g.gen += 1; g.fp = fp; bumped.push(id); }
        g.label = String(p.label || '');
        g.present = true;
      }
    }
    if (JSON.stringify(gens) !== before) {
      try { writeAtomic(peersFile, { v: 1, peers: gens }); } catch (e) { if (log) log.warn('assistant-members', `${peersFile} not written: ${(e && e.message) || e}`); }
    }
    const live = new Map();
    for (const [id, p] of now) {
      const names = Array.isArray(p.teams) ? [...new Set(p.teams.filter(label))].sort() : null;
      const ids = p.ids && typeof p.ids === 'object' ? p.ids : null;
      live.set(id, { id, label: String(p.label || id), gen: gens[id].gen, online: p.online === true, teams: names, ids });
    }
    return { gens, live, bumped };
  }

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
    let unlisted = false;
    try { list = teams() || []; } catch { unlisted = true; }
    const n = node();
    const out = new Map();
    for (const t of list) {
      if (!t || !label(t.name) || out.has(t.name)) continue;
      out.set(t.name, { node: n.id, nodeGen: n.gen, team: teamIdOf(t.name, t.stamp) });
    }
    out.unlisted = unlisted;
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
    const seen = observe();
    const peerLive = new Map();
    for (const p of seen.live.values()) {
      for (const name of p.teams || []) {
        const s = { node: p.id, nodeGen: p.gen, team: teamIdOf(name, 0), peer: true };
        const reported = p.ids && Object.hasOwn(p.ids, name) && PEER_TEAM_RE.test(String(p.ids[name])) ? String(p.ids[name]) : null;
        peerLive.set(keyOf(s), { ...s, name, peerLabel: p.label, online: p.online, reported });
      }
    }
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
        if (!s.peer) return { ...s, key, name: nameOf(s.team), live: liveKeys.has(key) };
        const g = seen.gens[s.node];
        const p = seen.live.get(s.node);
        const now = peerLive.get(key);
        return {
          ...s, key, name: nameOf(s.team), live: peerLive.has(key), stale: !g || g.gen !== s.nodeGen,
          replaced: typeof s.teamId === 'string' && !!now && !!now.reported && now.reported !== s.teamId,
          peerLabel: p ? p.label : (g && !/^-*https?--/i.test(g.label) && g.label) || s.node, online: !!p && p.online, configured: !!p,
        };
      });
      members[id] = { id, label: m.label, ...(m.scope ? { scope: m.scope } : {}), stored: has || !t.file, sources };
    }
    const unassigned = [...live].sort((x, y) => (x[0] < y[0] ? -1 : 1)).filter(([, s]) => !owner.has(keyOf(s))).map(([name, s]) => ({ name, key: keyOf(s) }));
    const peerUnassigned = [...peerLive.entries()].filter(([k]) => !owner.has(k)).map(([key, s]) => ({ name: s.name, key, node: s.node, peerLabel: s.peerLabel, online: s.online }))
      .sort((x, y) => (`${x.peerLabel}\u0000${x.name}` < `${y.peerLabel}\u0000${y.name}` ? -1 : 1));
    const peerNodes = [...seen.live.values()].map((p) => ({ id: p.id, label: p.label, online: p.online, gen: p.gen, teams: p.teams }));
    return { rev: t.rev, file: t.file, invalid: t.invalid, unlisted: live.unlisted, members, owner, live, unassigned, peerLive, peerUnassigned, peerNodes, bumped: seen.bumped };
  }

  function teamsOf(id, v = view()) {
    const m = v.members[id];
    return m ? m.sources.filter((s) => s.live && !s.peer).map((s) => s.name).sort() : [];
  }

  function peerSourcesOf(id, v = view()) {
    const m = v.members[id];
    return m ? m.sources.filter((s) => s.peer) : [];
  }

  function peerSources(v = view()) {
    return Object.values(v.members).flatMap((m) => m.sources.filter((s) => s.peer).map((s) => ({ ...s, member: m.id })));
  }

  function ownerOfTeam(name, v = view()) {
    const s = v.live.get(name);
    return s ? { member: v.owner.get(keyOf(s)) || null, key: keyOf(s) } : null;
  }

  function apply({ rev, change } = {}, { desktop = false } = {}) {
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
      if (change.peer !== undefined && !desktop) return coded('refused', PEER_ONLY);
      const peerSrc = change.peer !== undefined && label(change.team) ? [...v.peerLive.values()].find((s) => s.node === change.peer && s.name === change.team) : null;
      const src = change.peer !== undefined
        ? (peerSrc ? { node: peerSrc.node, nodeGen: peerSrc.nodeGen, team: peerSrc.team, peer: true, ...(peerSrc.reported ? { teamId: peerSrc.reported } : {}) } : null)
        : label(change.team) ? v.live.get(change.team) : null;
      if (!src) return coded('invalid', change.peer !== undefined ? `no team ${change.team} on a connected peer ${change.peer}` : `no local team ${change.team}`);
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
      if (!desktop && v.members[from].sources.some((s) => s.key === change.key && s.peer)) return coded('refused', PEER_ONLY);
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

  function bindPeer(key, teamId) {
    const r = read();
    if (!r.table) return null;
    const s = Object.values(r.table.members).flatMap((m) => m.sources).find((x) => x.peer === true && keyOf(x) === key);
    if (!s) return null;
    if (typeof s.teamId === 'string') return s.teamId;
    if (!PEER_TEAM_RE.test(String(teamId))) return null;
    s.teamId = String(teamId);
    writeAtomic(tableFile, r.table);
    return s.teamId;
  }

  return { node, view, table, computed, teamsOf, peerSourcesOf, peerSources, ownerOfTeam, apply, observe, bindPeer, stored: () => read().table, file: tableFile };
}

module.exports = { createMembers, keyOf, teamIdOf, nameOf, validTable, fingerprint, TABLE_FILE, NODE_FILE, PEERS_FILE, CHANGES, PROPOSE_VERB, LABEL_RE, PEER_ONLY, PEER_TEAM_RE, peerLabelOf, peerDest };
