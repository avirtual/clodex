'use strict';

const OUTPUT_CAP = 8 * 1024;
const GIT_CAP = 6 * 1024;
const PEEK_CAP = 6 * 1024;
const NOTE_CAP = 400;
const OPEN_NOTE_CAP = 1500;
const MAY_NEED_CAP = 5;
const MAY_NEED_BYTES = 200;
const QUESTION_CAP = 5;
const CLOSED_CAP = 10;
const CLOSED_WINDOW_MS = 7 * 24 * 3600 * 1000;
const REASON_KEEP_BYTES = 4 * 1024;
const GIT_TIMEOUT_MS = 5000;
const RELEASE_GIT_TIMEOUT_MS = 2000;
const RELEASE_TAGS = 'v[0-9]*';
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const NOT_READ = 'unavailable';
const RELEASE_WHY = Object.freeze({
  runner: 'no git runner is wired here',
  noCheckout: 'the team has no project checkout here',
  checkout: 'the team root is not a git checkout',
  noTag: 'no version tag is reachable from HEAD',
  sha: 'the merge sha is not a commit id',
  timeout: `git timed out after ${RELEASE_GIT_TIMEOUT_MS / 1000} s`,
  failed: 'git failed',
});
const STATUS_ARGS = Object.freeze(['status', '--porcelain']);
const STAT_ARGS = Object.freeze(['diff', '--stat']);
const SCOPE_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const NO_SOURCE = Symbol('no source');
const retrieve = require('./operator-assistant-retrieve.js');
const { safeGitArgsFor } = require('./git-safe');
const { shownTemplateDiff } = require('./plugin-template-view');
const { terms } = require('./hint-retrieve.js');
const { unwrapInjected, RUNTIME_RE } = require('./transcript-records');

const { RECORDS_MAX_BYTES } = retrieve;

function headBytes(text, cap) {
  const buf = Buffer.from(String(text), 'utf8');
  if (buf.length <= cap) return String(text);
  let end = cap;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function tailBytes(text, cap) {
  const buf = Buffer.from(String(text), 'utf8');
  if (buf.length <= cap) return String(text);
  let start = buf.length - cap;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

function idleText(ts, nowMs) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
  const s = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (s < 60) return `last ${s}s`;
  if (s < 3600) return `last ${Math.floor(s / 60)}m`;
  return `last ${Math.floor(s / 3600)}h`;
}

const TICKET_NAMED_RE = /(?<![A-Za-z0-9_-])t\d{2,9}(?![A-Za-z0-9_-])/g;
const BLOCKED_NOTE_RE = /^Seat ([A-Za-z0-9._-]{1,64})( \((?:ticket (t\d{2,9})|spawned by [^)]*)\))? (?:is waiting on a permission dialog|cannot start):/;
const UNTRUSTED_DIR_RE = /^seat ([A-Za-z0-9._-]{1,64}): messages dir not trusted — /;
const HOST_NOTE_RES = [
  BLOCKED_NOTE_RE,
  /^Claude plan \(account [^)\n]*\): [^\n]* (?:at \d+%|EXHAUSTED) — resets /,
  UNTRUSTED_DIR_RE,
];
const hostRaised = (n) => n.author === 'host' || ((typeof n.author !== 'string' || n.author === 'peer')
  && ((typeof n.kind === 'string' && n.kind !== '') || HOST_NOTE_RES.some((re) => re.test(String(n.body == null ? '' : n.body)))));
const noteSeat = (n) => {
  if (n.author !== 'host') return n.from;
  const body = String(n.body == null ? '' : n.body);
  const named = BLOCKED_NOTE_RE.exec(body) || UNTRUSTED_DIR_RE.exec(body);
  return named ? named[1] : n.from;
};
const CLOSED_TICKET_STATES = ['done', 'cancelled'];
const ASSISTANT_SENDER_RE = /^Assistant · (.+)$/;
const SETTLING_KINDS = ['decision', 'outcome'];
const ASK_KINDS = ['question', 'commitment'];
const ANSWERED_ROW_STATES = ['answered', 'fulfilled', 'dropped', 'withdrawn'];

function noteFacts(n, nowMs) {
  const at = Number.isFinite(n.createdAt) ? n.createdAt : NaN;
  return { read: n.readAt != null, ageMs: Number.isFinite(at) ? Math.max(0, nowMs - at) : null };
}

function noteRow(n, facts) {
  const body = String(n.body == null ? '' : n.body);
  const cap = !facts.read && facts.closed !== true ? OPEN_NOTE_CAP : NOTE_CAP;
  const size = Buffer.byteLength(body);
  const text = size <= cap ? body : `${headBytes(body, cap)}… [note ${n.id} cut at ${cap} of its ${size} bytes]`;
  return {
    id: n.id,
    from: typeof n.from === 'string' ? n.from : null,
    time: Number.isFinite(n.createdAt) ? new Date(n.createdAt).toISOString() : null,
    text,
    ...facts,
  };
}

function ticketId(t) {
  if (t && typeof t === 'object') return typeof t.id === 'string' ? t.id : null;
  return typeof t === 'string' ? t : null;
}

function shownMessages(messages, limit, after, speakers = false) {
  const cursor = after === undefined ? null : Number(after);
  const kept = (m) => (m.role === 'assistant' && !m.interim) || (speakers && m.role === 'user');
  let list = messages.filter((m) => m && typeof m.text === 'string' && m.text && kept(m));
  if (cursor !== null && Number.isFinite(cursor)) list = list.filter((m) => m.seq > cursor);
  return list.slice(-Math.max(1, limit));
}

const DM_LINE_RE = /^\s*\[agent:dm ([^\s\]]+)(?: urgent)?\][ \t]?/;
const DONE_LINE_RE = /^\s*\[agent:task done ([^\s\]]+)(?: now)?\][ \t]?/;
const FROM_LINE_RE = /^\s*\[agent:from ([^\s\]]+)\][ \t]?/;
const INTENT_LINE_RE = /^\s*\\?\[agent:[a-z]/;
const END_LINE_RE = /^\s*\[agent:end\]\s*$/;
const COMPACT_LABEL = 'the host\'s summary of this seat\'s earlier conversation';

function ownParts(text) {
  const parts = [];
  let cur = { label: 'this seat wrote', lines: [] };
  const close = (next) => { parts.push(cur); cur = next; };
  for (const line of String(text).split('\n')) {
    const dm = DM_LINE_RE.exec(line);
    const done = dm ? null : DONE_LINE_RE.exec(line);
    if (dm) close({ label: `this seat sent to ${dm[1]}`, lines: [line.slice(dm[0].length)] });
    else if (done) close({ label: `this seat sent its report closing ticket ${done[1]}`, lines: [line.slice(done[0].length)] });
    else if (END_LINE_RE.test(line) && cur.body) close({ label: 'this seat wrote', lines: [] });
    else if (INTENT_LINE_RE.test(line) && cur.body) close({ label: 'this seat wrote', lines: [line] });
    else cur.lines.push(line);
    if (dm || done) cur.body = true;
  }
  parts.push(cur);
  return parts;
}

function userParts(text) {
  const parts = [];
  let cur = { label: 'the operator wrote to this seat', lines: [] };
  for (const line of unwrapInjected(text).split('\n')) {
    const from = FROM_LINE_RE.exec(line);
    const host = from ? null : RUNTIME_RE.exec(line.replace(/^\s+/, ''));
    if (!from && !host) { cur.lines.push(line); continue; }
    parts.push(cur);
    if (host) cur = { label: `the host told this seat ([agent:${host[1]}])`, lines: [line.replace(/^\s+/, '').slice(host[0].length)] };
    else if (from[1] === 'user') cur = { label: 'the operator wrote to this seat', lines: [line.slice(from[0].length)] };
    else cur = { label: `this seat received from ${from[1]}`, lines: [line.slice(from[0].length)] };
  }
  parts.push(cur);
  return parts;
}

function messageRows(m, speakers) {
  if (!speakers) return [`#${m.seq} ${m.text}`];
  const parts = m.role !== 'user' ? ownParts(m.text) : m.compact ? [{ label: COMPACT_LABEL, lines: [m.text] }] : userParts(m.text);
  return parts.map((p) => ({ label: p.label, text: p.lines.join('\n').trim() })).filter((p) => p.text).map((p) => `#${m.seq} [${p.label}] ${p.text}`);
}

function outputOf(messages, limit, after, times, speakers = false) {
  const rows = outputLines(messages, limit, after, speakers);
  if (!times) return rows;
  const list = shownMessages(messages, limit, after, speakers);
  const ts = list.length ? Date.parse(list[list.length - 1].ts) : NaN;
  return { rows, lastAt: Number.isFinite(ts) ? ts : null };
}

function outputLines(messages, limit, after, speakers = false) {
  const list = shownMessages(messages, limit, after, speakers);
  const out = [];
  let room = OUTPUT_CAP;
  for (let i = list.length - 1; i >= 0 && room > 0; i -= 1) {
    const lines = messageRows(list[i], speakers);
    const bytes = lines.reduce((n, l) => n + Buffer.byteLength(l), 0);
    if (bytes <= room) { out.unshift(...lines); room -= bytes; continue; }
    if (out.length) break;
    const last = lines[lines.length - 1];
    const head = speakers ? (/^#\d+ \[[^\]\n]*\] /.exec(last) || [''])[0] : '';
    out.unshift(`${head}${tailBytes(last.slice(head.length), Math.max(0, room - Buffer.byteLength(head)))}`);
    break;
  }
  return out;
}

function seatRow(r, team, nowMs) {
  return {
    name: r.name,
    role: typeof r.role === 'string' ? r.role : null,
    team,
    state: typeof r.activity === 'string' ? r.activity : null,
    activity: idleText(r.activityTs, nowMs),
    attention: typeof r.attention === 'string' ? r.attention : (r.attention && typeof r.attention.kind === 'string' ? r.attention.kind : null),
    ticket: ticketId(r.ticket),
  };
}

function teamShape(m) {
  const roles = {};
  for (const [name, def] of Object.entries(m.roles && typeof m.roles === 'object' ? m.roles : {})) {
    const d = def || {};
    roles[name] = { template: d.template || null, dispatch: d.dispatch || null };
  }
  const roster = (Array.isArray(m.roster) ? m.roster : []).map((r) => ({ seat: r && r.seat, role: r && r.role }));
  return { name: m.name, root: m.root, lead: m.lead, roles, roster };
}

const UNAVAILABLE = Symbol('unavailable');
const unavailable = (reason) => Object.freeze({ [UNAVAILABLE]: true, reason: String(reason) });
const isUnavailable = (v) => !!v && typeof v === 'object' && v[UNAVAILABLE] === true;
const TICKET_FIELDS = Object.freeze(['id', 'state', 'assignee', 'role', 'spec', 'report', 'events', 'reworkReasons', 'createdAt', 'startedAt', 'closedAt', 'acceptedAt', 'closedOut', 'mergeWaiting', 'loopStep', 'round', 'reworkRound', 'verdict', 'parked']);
const PEER_NO_FILES = 'the files of a seat on another Clodex are not read from here';
const PEER_NO_INBOX = 'the inbox of another Clodex is not read from here';
const NOT_YET = 'that machine cannot answer that yet: it runs an older Clodex that does not serve this read';
const PEER_GONE = 'this peer is no longer configured';
const RECORDS_WHY = Object.freeze({
  offline: 'that machine is offline',
  old: 'that machine runs an older Clodex that does not serve records',
  refused: 'that machine refused this connection\'s token (for example a connection set up for test runs only); updating it will not help',
  denied: 'that scope is not granted to the client token stored for that machine',
  link: 'that machine does not serve records over this link',
});
const REMOTE_RECORDS_LIMIT = 200;
const REMOTE_WORD_QUERIES = 6;
const INBOX_PAGE = 200;

function capped(parts, more, reserve = 0) {
  const out = [];
  let used = reserve;
  for (const part of parts) {
    const n = Buffer.byteLength(part) + 1;
    if (used + n + Buffer.byteLength(more(parts.length - out.length)) + 1 > RECORDS_MAX_BYTES) break;
    out.push(part);
    used += n;
  }
  return { out, left: parts.length - out.length };
}

const idsMore = (n) => `[${n} record${n === 1 ? '' : 's'} not shown: the reply is capped at ${RECORDS_MAX_BYTES} bytes; ask for ${n === 1 ? 'it' : 'them'} by ids in another call]`;
const linesMore = (n) => `[${n} more not shown: narrow the call with text, topic or since]`;
const wantedIds = (id, ids) => [...new Set([...(id !== undefined ? [id] : []), ...(Array.isArray(ids) ? ids : [])])];
const recordsWhere = (topic, since) => {
  const filters = [topic !== undefined ? `topic ${topic}` : '', since !== undefined ? `since ${since}` : ''].filter(Boolean).join(', ');
  return filters ? ` (${filters})` : '';
};

function cutTicket(t) {
  if (!t || typeof t !== 'object' || typeof t.id !== 'string') return null;
  const out = {};
  for (const k of TICKET_FIELDS) {
    const v = t[k];
    if (v === undefined) continue;
    if (k === 'events') { if (Array.isArray(v)) out.events = v.filter((e) => e && typeof e === 'object' && !Array.isArray(e)).map((e) => scalarsOf(e)); continue; }
    if (k === 'reworkReasons') {
      if (Array.isArray(v)) out.reworkReasons = v.filter((r) => r && typeof r === 'object' && !Array.isArray(r)).map((r) => ({ ...scalarsOf(r), reason: headBytes(String(r.reason == null ? '' : r.reason), REASON_KEEP_BYTES) }));
      continue;
    }
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
  }
  return out;
}

function scalarsOf(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
  return out;
}

function createPeerPorts({ connection, now = Date.now }) {
  const connOf = (node) => { try { return connection(node) || null; } catch { return null; } };
  const scrub = (conn, v) => {
    const token = conn && typeof conn._token === 'string' && conn._token ? conn._token : null;
    if (!token) return v;
    const s = JSON.stringify(v);
    return s === undefined || !s.includes(token) ? v : JSON.parse(s.split(token).join('[token]'));
  };
  const ask = (node, fn) => new Promise((resolve) => {
    const conn = connOf(node);
    if (!conn) return resolve({ conn: null, r: { ok: false, code: 'gone', error: 'this peer is no longer configured' } });
    try { fn(conn, (r) => resolve({ conn, r: r && typeof r === 'object' ? r : { ok: false, code: 'malformed', error: 'no result' } })); } catch (e) { resolve({ conn, r: { ok: false, code: 'error', error: String((e && e.message) || e) } }); }
  });
  const why = (r) => `${r.code || 'error'}: ${r.error || 'the peer could not be read'}`;
  const notYet = (node) => { const c = connOf(node); return unavailable(!c ? PEER_GONE : c.online === false ? RECORDS_WHY.offline : NOT_YET); };
  const liveSessions = (conn) => (Array.isArray(conn.sessions) ? conn.sessions : []).filter((r) => r && typeof r.name === 'string');

  async function board({ node, team } = {}) {
    const { conn, r } = await ask(node, (c, cb) => c.tickets({ team, state: 'all' }, cb));
    if (!r.ok) return unavailable(why(r));
    return scrub(conn, r.value.filter((t) => t && t.team === team).map(cutTicket).filter(Boolean));
  }

  async function ticket({ node, team, id } = {}) {
    const { conn, r } = await ask(node, (c, cb) => c.ticket({ team, id }, cb));
    if (!r.ok) return r.code === 'not found' ? null : unavailable(why(r));
    if (!r.value || r.value.team !== team) return null;
    return scrub(conn, cutTicket(r.value));
  }

  async function teamView({ node, team } = {}) {
    const { conn, r } = await ask(node, (c, cb) => c.teamGet(team, cb));
    if (!r.ok) return r.code === 'not found' ? null : unavailable(why(r));
    if (!r.value || typeof r.value !== 'object') return unavailable('malformed: the peer sent a team that is not an object');
    return scrub(conn, teamShape(r.value));
  }

  async function teamSeats(node, team) {
    const { conn, r } = await ask(node, (c, cb) => c.teamGet(team, cb));
    if (!r.ok) return { conn, out: r.code === 'not found' ? null : unavailable(why(r)) };
    if (!r.value || typeof r.value !== 'object') return { conn, out: unavailable('malformed: the peer sent a team that is not an object') };
    const m = teamShape(r.value);
    const out = m.roster.filter((x) => typeof x.seat === 'string' && x.seat).map((x) => ({ seat: x.seat, role: typeof x.role === 'string' ? x.role : null }));
    if (typeof m.lead === 'string' && m.lead && !out.some((x) => x.seat === m.lead)) out.unshift({ seat: m.lead, role: 'lead' });
    return { conn, out };
  }

  async function seats({ node, team } = {}) {
    const { conn, out: roster } = await teamSeats(node, team);
    if (!Array.isArray(roster)) return roster;
    const live = new Map(liveSessions(conn).map((r) => [r.name, r]));
    const { r: open } = await ask(node, (c, cb) => c.tickets({ team, state: 'open' }, cb));
    const held = new Map();
    if (open.ok && Array.isArray(open.value)) for (const t of open.value) if (t && t.team === team && typeof t.id === 'string' && typeof t.assignee === 'string' && !held.has(t.assignee)) held.set(t.assignee, t.id);
    const nowMs = now();
    return scrub(conn, roster.filter((x) => live.has(x.seat)).map((x) => {
      const s = live.get(x.seat);
      return seatRow({ name: x.seat, role: x.role, activity: s.activity, activityTs: s.activityTs, ticket: held.get(x.seat) || null }, team, nowMs);
    }));
  }

  async function seatOutput({ node, team, seat, limit = 20, after, times = false, speakers = false } = {}) {
    const { conn, out: roster } = await teamSeats(node, team);
    if (!Array.isArray(roster)) return roster;
    if (!roster.some((x) => x.seat === seat) || !liveSessions(conn).some((r) => r.name === seat)) return null;
    const { r } = await ask(node, (c, cb) => c.transcript(seat, { limit: 500 }, cb));
    if (!r.ok) return r.code === 'not found' ? null : unavailable(why(r));
    return scrub(conn, outputOf(r.value, limit, after, times, speakers));
  }

  return {
    board, ticket, team: teamView, seats, seatOutput,
    seatFiles: async () => unavailable(PEER_NO_FILES),
    inbox: async () => unavailable(PEER_NO_INBOX),
    activity: async ({ node } = {}) => notYet(node),
    cost: async ({ node } = {}) => notYet(node),
    releases: async ({ node } = {}) => notYet(node),
    records: async () => unavailable(RECORDS_WHY.link),
  };
}

const REMOTE_WHY = Object.freeze({
  denied: 'that machine does not allow this',
  unauthorized: 'this machine no longer accepts the Assistant; the operator reconnects it',
  unreachable: 'unreachable',
  'no token': 'the client token for that machine was removed or does not fit this connection',
  malformed: 'malformed: that machine sent an answer that could not be read',
});
const REMOTE_NO_PATH = 'invalid: filePeek needs the path of a file';
const REMOTE_NO_DIFF = 'that machine does not serve a file diff; ask for files or filePeek';
const PEER_PORTS = Object.freeze(['board', 'ticket', 'team', 'seats', 'seatOutput', 'seatFiles', 'inbox', 'records', 'activity', 'cost', 'releases']);

function createRemotePorts({ client, baseUrlOf, now = Date.now }) {
  async function get(node, route, query) {
    let base = null;
    try { base = baseUrlOf(node) || null; } catch { base = null; }
    if (!base) return { ok: false, code: 'unreachable' };
    try {
      const r = await client.forNode(node, base).get(route, query);
      return r && typeof r === 'object' ? r : { ok: false, code: 'malformed' };
    } catch { return { ok: false, code: 'error' }; }
  }
  const miss = (r) => (r.code === 'not found' ? null : unavailable(REMOTE_WHY[r.code] || `${r.code || 'error'}: that machine answered${r.status ? ` status ${r.status}` : ' with an error'}`));
  const malformed = () => unavailable(REMOTE_WHY.malformed);
  const listOf = (v, key) => (v && Array.isArray(v[key]) ? v[key] : null);

  async function board({ node, team } = {}) {
    const r = await get(node, ['teams', team, 'board']);
    if (!r.ok) return miss(r);
    const rows = listOf(r.value, 'tickets');
    return rows ? rows.filter((t) => t && t.team === team).map(cutTicket).filter(Boolean) : malformed();
  }

  async function ticket({ node, team, id } = {}) {
    const r = await get(node, ['teams', team, 'tickets', id]);
    if (!r.ok) return miss(r);
    const t = r.value && r.value.ticket;
    return t && t.team === team ? cutTicket(t) : null;
  }

  async function teamView({ node, team } = {}) {
    const r = await get(node, ['teams', team]);
    if (!r.ok) return miss(r);
    const m = r.value && r.value.team;
    return m && typeof m === 'object' && !Array.isArray(m) ? teamShape(m) : malformed();
  }

  async function seats({ node, team } = {}) {
    const r = await get(node, ['teams', team, 'seats']);
    if (!r.ok) return miss(r);
    const rows = listOf(r.value, 'seats');
    if (!rows) return malformed();
    const roles = new Map();
    const m = await get(node, ['teams', team]);
    if (m.ok && m.value && m.value.team && typeof m.value.team === 'object') {
      const shape = teamShape(m.value.team);
      for (const x of shape.roster) if (typeof x.seat === 'string' && typeof x.role === 'string') roles.set(x.seat, x.role);
      if (typeof shape.lead === 'string' && shape.lead && !roles.has(shape.lead)) roles.set(shape.lead, 'lead');
    }
    const held = new Map();
    const b = await get(node, ['teams', team, 'board']);
    for (const t of (b.ok && listOf(b.value, 'tickets')) || []) if (t && t.team === team && t.state === 'open' && typeof t.id === 'string' && typeof t.assignee === 'string' && !held.has(t.assignee)) held.set(t.assignee, t.id);
    const nowMs = now();
    return rows.filter((s) => s && typeof s.name === 'string').map((s) => seatRow({ name: s.name, role: roles.get(s.name) || null, activity: s.activity, activityTs: s.activityTs, attention: s.attention, ticket: held.get(s.name) || null }, team, nowMs));
  }

  async function seatOutput({ node, team, seat, limit = 20, after, times = false, speakers = false } = {}) {
    const query = { limit: 500 };
    const cursor = after === undefined || after === null ? NaN : Number(after);
    if (Number.isFinite(cursor)) query.since = Math.max(0, Math.floor(cursor) + 1);
    const r = await get(node, ['teams', team, 'seats', seat, 'output'], query);
    if (!r.ok) return miss(r);
    const messages = listOf(r.value, 'messages');
    return messages ? outputOf(messages, limit, undefined, times, speakers) : malformed();
  }

  async function seatFiles({ node, team, seat, kind, path: at } = {}) {
    if (kind === 'fileDiff') return unavailable(REMOTE_NO_DIFF);
    if (kind !== 'files' && kind !== 'filePeek') return null;
    if (kind === 'filePeek' && (typeof at !== 'string' || !at)) return unavailable(REMOTE_NO_PATH);
    const r = await get(node, ['teams', team, 'seats', seat, 'files'], kind === 'filePeek' ? { path: at } : null);
    if (!r.ok) return miss(r);
    return headBytes(`${kind === 'files' ? 'changed files' : 'file'} of ${seat} on that machine: ${JSON.stringify(r.value)}`, GIT_CAP * 2);
  }

  async function inbox({ node, team, unread = false, limit = 20, waiting = false, questionsFrom = 0 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 20));
    const from = Math.max(0, Math.floor(Number(questionsFrom) || 0));
    const page = () => get(node, ['inbox'], waiting === true ? { limit: INBOX_PAGE, waiting: 1, listed: cap, team, ...(from > 0 ? { questionsFrom: from } : {}) } : { limit: INBOX_PAGE });
    let r = waiting === true ? await page() : null;
    if (r && !r.ok) return miss(r);
    const g = r && r.value ? r.value.waiting : null;
    const t = g && g.tally;
    if (g && Array.isArray(g.notes) && Number.isFinite(g.total) && t && ['open', 'unknown', 'settled'].every((k) => Number.isFinite(t[k]))) {
      return {
        total: g.total, atLeast: false,
        notes: g.notes.filter((n) => n && typeof n.id === 'string').slice(0, cap),
        tally: { open: t.open, unknown: t.unknown, settled: t.settled },
        mayNeed: (Array.isArray(g.mayNeed) ? g.mayNeed : []).filter((n) => n && typeof n.id === 'string'),
        ...(g.guess && Number.isFinite(g.guess.k) && Number.isFinite(g.guess.of) ? { guess: { k: g.guess.k, of: g.guess.of } } : {}),
        ...(g.questions && Number.isFinite(g.questions.total) && Array.isArray(g.questions.rows) ? { questions: g.questions } : {}),
        ...(g.closedForYou && Number.isFinite(g.closedForYou.total) && Array.isArray(g.closedForYou.rows) ? { closedForYou: g.closedForYou } : {}),
      };
    }
    let members = null;
    if (team !== undefined) {
      const m = await get(node, ['teams', team]);
      if (!m.ok) return miss(m);
      const shown = m.value && m.value.team;
      if (!shown || typeof shown !== 'object' || Array.isArray(shown)) return malformed();
      const shape = teamShape(shown);
      members = new Set(shape.roster.map((x) => x.seat).filter((s) => typeof s === 'string'));
      if (typeof shape.lead === 'string' && shape.lead) members.add(shape.lead);
    }
    if (!r) r = await page();
    if (!r.ok) return miss(r);
    let notes = listOf(r.value, 'notes');
    if (!notes) return malformed();
    const served = notes.length;
    notes = notes.filter((n) => n && typeof n.id === 'string');
    if (members) notes = notes.filter((n) => typeof noteSeat(n) === 'string' && members.has(noteSeat(n)));
    if (unread) notes = notes.filter((n) => n.readAt == null);
    const counted = unread && !members && Number.isFinite(r.value.unread);
    const total = counted ? r.value.unread : notes.length;
    const atLeast = !counted && served >= INBOX_PAGE;
    const nowMs = now();
    return { total, atLeast, notes: notes.slice(0, cap).map((n) => noteRow(n, noteFacts(n, nowMs))), ...(waiting === true ? { pageOnly: true } : {}) };
  }

  async function teamRead(what, node, team, query) {
    const r = await get(node, ['teams', team, what], query);
    if (!r.ok) return r.code === 'not found' && r.error !== 'Team not found' ? unavailable(NOT_YET) : miss(r);
    const v = r.value && r.value[what];
    return v && typeof v === 'object' && !Array.isArray(v) ? v : malformed();
  }

  async function activity({ node, team, since, until, kind, after } = {}) {
    const v = await teamRead('activity', node, team, { since, until, kind, after });
    return v && !isUnavailable(v) && !Array.isArray(v.rows) ? malformed() : v;
  }

  async function cost({ node, team, since, until } = {}) {
    const v = await teamRead('cost', node, team, { since, until });
    return v && !isUnavailable(v) && !(v.usd && typeof v.usd === 'object') ? malformed() : v;
  }

  async function releases({ node, team, since, until, after } = {}) {
    const v = await teamRead('releases', node, team, { since, until, after });
    return v && !isUnavailable(v) && !Array.isArray(v.tags) ? malformed() : v;
  }

  function recordsMiss(r) {
    if (r.code === 'denied') return unavailable(RECORDS_WHY.denied);
    if (r.code === 'unreachable') return unavailable(RECORDS_WHY.offline);
    if (r.code === 'not found' && r.error === 'Scope not found') return null;
    if (r.code === 'not found' || r.status === 501) return unavailable(RECORDS_WHY.old);
    return miss(r);
  }

  async function records({ node, scope, id, ids, text, topic, since } = {}) {
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) return null;
    const wanted = wantedIds(id, ids);
    if (wanted.length) {
      const found = [];
      const missing = [];
      for (const x of wanted) {
        const r = await get(node, ['records', scope, x]);
        const rec = r.ok && r.value ? r.value.record : null;
        if (r.ok && (!rec || typeof rec.text !== 'string' || typeof rec.id !== 'string')) return malformed();
        if (r.ok) found.push(rec);
        else if (r.code === 'not found' && r.error === 'Record not found') missing.push(x);
        else return recordsMiss(r);
      }
      if (!found.length) return null;
      const show = (rec) => `record ${rec.id}, dated ${retrieve.recordDate(rec)}\n${rec.text.replace(/\n$/, '').split('\n').map((l) => (l ? `  ${l}` : '')).join('\n')}\n${retrieve.recordedLine(rec)}`;
      const { out, left } = capped(found.map(show), idsMore);
      return [...out, ...(missing.length ? [`not found in ${scope}: ${missing.join(', ')}`] : []), ...(left ? [idsMore(left)] : [])].join('\n');
    }
    const r = await get(node, ['records', scope], { ...(text !== undefined ? { q: text, match: 'most' } : {}), limit: REMOTE_RECORDS_LIMIT });
    if (!r.ok) return recordsMiss(r);
    const rows = listOf(r.value, 'records');
    if (!rows) return malformed();
    const valid = (list) => list.filter((m) => m && typeof m.id === 'string' && typeof m.recorded_at === 'string');
    const narrow = (list) => list
      .filter((m) => topic === undefined || (Array.isArray(m.topics) && m.topics.includes(topic)))
      .filter((m) => since === undefined || m.recorded_at.slice(0, 10) >= since);
    let metas = valid(rows);
    const where = recordsWhere(topic, since);
    const words = text === undefined ? [] : [...new Set(terms(text))];
    const ranked = text !== undefined && (r.value.match === 'most' || metas.some((m) => Number.isFinite(m.hits)));
    const perWord = text !== undefined && !ranked && !metas.length && words.length > 1;
    if (ranked || perWord) {
      let unread = 0;
      if (perWord) {
        const byId = new Map();
        const asked = words.map((w, i) => ({ w, i })).sort((a, b) => (b.w.length - a.w.length) || (a.i - b.i)).slice(0, REMOTE_WORD_QUERIES).map((x) => x.w);
        for (const w of asked) {
          const one = await get(node, ['records', scope], { q: w, limit: REMOTE_RECORDS_LIMIT });
          if (!one.ok) return recordsMiss(one);
          const got = listOf(one.value, 'records');
          if (!got) return malformed();
          for (const m of valid(got)) {
            const held = byId.get(m.id) || { ...m, hits: 0 };
            held.hits += 1;
            byId.set(m.id, held);
          }
        }
        metas = [...byId.values()].sort((a, b) => (b.hits - a.hits) || retrieve.newestFirst({ date: a.recorded_at, id: a.id }, { date: b.recorded_at, id: b.id }));
      } else {
        const cut = Math.max(0, (Number.isFinite(r.value.total) ? r.value.total : rows.length) - rows.length);
        metas = metas.filter((m) => Number.isFinite(m.hits) && m.hits > 0);
        unread = cut && metas.length && metas.every((m) => m.hits === metas[0].hits) ? cut : 0;
      }
      metas = narrow(metas);
      const most = metas.reduce((n, m) => Math.max(n, m.hits), 0);
      const tier = most ? metas.filter((m) => m.hits === most) : [];
      const n = tier.length;
      const how = perWord
        ? '; that machine runs an older Clodex that searches only for every word, so each word was asked for alone and the ranking was done here; metadata only, no status from another machine; read one whole with ids'
        : '; metadata only, read one whole with ids';
      const headLine = !words.length
        ? `records ${scope}${where}: 0 matches; the text has no word to search for`
        : `records ${scope}${where}: ${n} match${n === 1 ? '' : 'es'}${most < words.length && n ? `, none with all ${words.length} words; these have ${most}` : ''}, best first${how}`;
      const lines = tier.map((m) => `${m.id} ${m.recorded_at.slice(0, 10)} ${m.kind} [${(Array.isArray(m.topics) ? m.topics : []).join(', ')}]${typeof m.status === 'string' && !perWord ? ` ${m.status}` : ''}`);
      const shown = lines.slice(0, retrieve.SEARCH_LINES);
      const { out, left } = capped(shown, linesMore, Buffer.byteLength(headLine) + 1);
      const rest = left + lines.length - shown.length + unread;
      return [headLine, ...out, ...(rest ? [linesMore(rest)] : [])].join('\n');
    }
    metas = narrow(metas);
    const unread = Math.max(0, (Number.isFinite(r.value.total) ? r.value.total : rows.length) - rows.length);
    const n = metas.length;
    const headLine = text === undefined
      ? `records ${scope}${where}: ${n} record${n === 1 ? '' : 's'}, newest first; metadata only, no status from another machine; read one whole with ids`
      : `records ${scope}${where}: ${n} match${n === 1 ? '' : 'es'} holding every word, newest first; metadata only, no status from another machine; read one whole with ids`;
    const lines = metas.map((m) => `${m.id} ${m.recorded_at.slice(0, 10)} ${m.kind} [${(Array.isArray(m.topics) ? m.topics : []).join(', ')}]`);
    const shown = text !== undefined ? lines.slice(0, retrieve.SEARCH_LINES) : lines;
    const { out, left } = capped(shown, linesMore, Buffer.byteLength(headLine) + 1);
    const rest = left + lines.length - shown.length + unread;
    return [headLine, ...out, ...(rest ? [linesMore(rest)] : [])].join('\n');
  }

  return { board, ticket, team: teamView, seats, seatOutput, seatFiles, inbox, records, activity, cost, releases };
}

const PROBED_PORTS = new Set(['activity', 'cost', 'releases']);

function choosePeerPorts({ peer, remote, connected, probe = null }) {
  const has = (node) => { try { return connected(node) === true; } catch { return false; } };
  const reach = async (node) => {
    if (has(node) || typeof probe !== 'function') return null;
    try { return await probe(node); } catch { return 'unreachable'; }
  };
  const probed = (k) => async (q = {}) => {
    if (has(q.node)) return remote[k](q);
    const state = await reach(q.node);
    if (state === 'client' || state === 'unscoped') return remote[k](q);
    if (state === 'unreachable') return unavailable(RECORDS_WHY.offline);
    if (state === 'refused') return unavailable(RECORDS_WHY.refused);
    return peer[k](q);
  };
  const out = { connected: has };
  for (const k of PEER_PORTS) out[k] = PROBED_PORTS.has(k) ? probed(k) : (q = {}) => (has(q.node) ? remote : peer)[k](q);
  return out;
}

function reachVia(opClient) {
  return async (node) => (opClient.stored(node) ? 'client' : (await opClient.probe(node)).state);
}

function createLocalPorts({
  ticketsStore, loadManifest, teamOfSeat = null, sessions, transcriptPath, tailMessages,
  execFile, fs, path, notifications, recordsLib, recordsRoot, hostInfo = null, teamReads = null, archivedSeats = null, templateView = null, now = Date.now,
}) {
  const manifestOf = (team) => {
    if (typeof team !== 'string' || !team) return null;
    try { return loadManifest(team) || null; } catch { return null; }
  };

  const liveRows = () => {
    let rows;
    try { rows = sessions(); } catch { return []; }
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r.name === 'string') : [];
  };

  const rowOf = (seat) => (typeof seat === 'string' && seat ? liveRows().find((r) => r.name === seat) || null : null);

  const teamOfRow = (row) => {
    let t = null;
    if (typeof teamOfSeat === 'function') { try { t = teamOfSeat(row.name); } catch { t = null; } }
    return t || (typeof row.team === 'string' && row.team ? row.team : null);
  };

  function seatTeam(seat) {
    const row = rowOf(seat);
    return row ? teamOfRow(row) : null;
  }

  function seatLive(seat) {
    return !!rowOf(seat);
  }

  function boardRows(team) {
    const m = manifestOf(team);
    if (!m || typeof m.root !== 'string') return null;
    const rows = ticketsStore.withArchive(m.root, ticketsStore.read(m.root));
    return Array.isArray(rows) ? rows : [];
  }

  async function board({ team } = {}) {
    return boardRows(team);
  }

  async function ticket({ team, id } = {}) {
    const rows = boardRows(team);
    if (!rows) return null;
    const t = rows.find((r) => r && r.id === id) || null;
    if (!t) return null;
    const merges = (Array.isArray(t.events) ? t.events : []).filter((ev) => ev && ev.kind === 'merged' && typeof ev.sha === 'string' && ev.sha);
    if (!merges.length) return t;
    return { ...t, ...(await releasedIn(checkoutOf(team), merges[merges.length - 1].sha)) };
  }

  async function teamView({ team } = {}) {
    const m = manifestOf(team);
    if (!m) return null;
    return teamShape(m);
  }

  async function seats({ team } = {}) {
    if (typeof sessions !== 'function') return NO_SOURCE;
    if (!manifestOf(team)) return null;
    const nowMs = now();
    return liveRows().filter((r) => teamOfRow(r) === team).map((r) => seatRow(r, team, nowMs));
  }

  async function seatOutput({ seat, team, limit = 20, after, times = false, speakers = false } = {}) {
    const row = rowOf(seat);
    if (!row) return null;
    if (team !== undefined && teamOfRow(row) !== team) return null;
    let file;
    try { file = transcriptPath(seat); } catch { file = null; }
    if (!file) return null;
    const tail = tailMessages(file);
    if (!tail || !tail.ok || !Array.isArray(tail.messages)) return null;
    return outputOf(tail.messages, limit, after, times, speakers);
  }

  async function safeGit(cwd, args, timeout) {
    let failed = null;
    const run = (file, argv, opts, cb) => execFile(file, argv, { ...opts, timeout }, (err, stdout, stderr) => {
      if (err && (err.code !== 1 || err.killed)) failed = err;
      cb(err, stdout, stderr);
    });
    try {
      const argv = await safeGitArgsFor(cwd, args, { run });
      return await new Promise((resolve) => {
        execFile('git', argv, { cwd, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
      });
    } catch (e) { return { err: failed || e }; }
  }

  async function git(cwd, args) {
    const { err, stdout } = await safeGit(cwd, args, GIT_TIMEOUT_MS);
    return err ? null : String(stdout);
  }

  function checkoutOf(team) {
    const m = manifestOf(team);
    return m && typeof m.root === 'string' && m.root ? m.root : null;
  }

  async function releaseGit(root, args) {
    if (typeof execFile !== 'function') return { why: RELEASE_WHY.runner };
    const { err, stdout, stderr } = await safeGit(root, args, RELEASE_GIT_TIMEOUT_MS);
    if (!err) return { out: String(stdout).trim() };
    const said = `${err.message || ''} ${stderr || ''}`;
    if (err.killed || err.signal) return { why: RELEASE_WHY.timeout };
    if (err.code === 'ENOENT' || /not a git repository|cannot change to/i.test(said)) return { why: RELEASE_WHY.checkout };
    if (/no names found|cannot describe/i.test(said)) return { why: RELEASE_WHY.noTag };
    return { why: RELEASE_WHY.failed };
  }

  async function releasedIn(root, sha) {
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) return { releasedIn: NOT_READ, releasedInWhy: RELEASE_WHY.sha };
    if (!root) return { releasedIn: NOT_READ, releasedInWhy: RELEASE_WHY.noCheckout };
    const r = await releaseGit(root, ['tag', '--list', RELEASE_TAGS, '--sort=v:refname', '--contains', sha]);
    if (r.why) return { releasedIn: NOT_READ, releasedInWhy: r.why };
    return { releasedIn: r.out.split('\n').map((s) => s.trim()).find(Boolean) || 'not released' };
  }

  async function releaseFacts(root) {
    const none = (why) => ({ releaseTag: NOT_READ, releaseDate: NOT_READ, mergesSinceRelease: NOT_READ, releaseWhy: why });
    if (!root) return none(RELEASE_WHY.noCheckout);
    const described = await releaseGit(root, ['describe', '--tags', '--abbrev=0', '--match', RELEASE_TAGS, 'HEAD']);
    if (described.why) return none(described.why);
    if (!described.out) return none(RELEASE_WHY.noTag);
    const ref = `refs/tags/${described.out}`;
    const date = await releaseGit(root, ['log', '-1', '--format=%cI', ref]);
    const count = await releaseGit(root, ['rev-list', '--count', '--merges', `${ref}..HEAD`]);
    const n = count.why ? NaN : Number(count.out);
    const facts = {
      releaseTag: described.out,
      releaseDate: date.why || !date.out ? NOT_READ : date.out,
      mergesSinceRelease: count.out && Number.isInteger(n) ? n : NOT_READ,
    };
    const why = date.why || count.why || (facts.releaseDate === NOT_READ || facts.mergesSinceRelease === NOT_READ ? RELEASE_WHY.failed : null);
    return why ? { ...facts, releaseWhy: why } : facts;
  }

  function insideCwd(cwd, rel) {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel)) return null;
    const base = path.resolve(cwd);
    const full = path.resolve(base, rel);
    if (full !== base && !full.startsWith(base + path.sep)) return null;
    let real;
    let realBase;
    try { real = fs.realpathSync(full); realBase = fs.realpathSync(base); } catch { return null; }
    if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;
    return { full: real, rel: path.relative(realBase, real) };
  }

  function shownDiff(named, full, diff) {
    let file = false;
    try { file = fs.statSync(full).isFile(); } catch {}
    return !file || /^deleted file mode /m.test(diff) ? shownTemplateDiff(diff) : templateView.diff(named, { diff }).diff;
  }

  async function seatFiles({ seat, team, kind, path: rel } = {}) {
    const row = rowOf(seat);
    if (!row || typeof row.cwd !== 'string' || !row.cwd) return null;
    if (team !== undefined && teamOfRow(row) !== team) return null;
    const cwd = row.cwd;
    if (kind === 'files') {
      const status = await git(cwd, STATUS_ARGS);
      if (status === null) return null;
      const stat = await git(cwd, STAT_ARGS);
      return [`changed files of ${seat}:`, headBytes(status, GIT_CAP).trimEnd() || '(clean)', 'diff --stat:', headBytes(stat || '', GIT_CAP).trimEnd() || '(none)'].join('\n');
    }
    const at = insideCwd(cwd, rel);
    if (!at) return null;
    if (kind === 'fileDiff') {
      const diff = await git(cwd, ['--literal-pathspecs', 'diff', '--no-color', '--', at.rel]);
      if (diff === null) return null;
      const shown = templateView ? shownDiff(path.resolve(cwd, rel), at.full, diff) : diff;
      return [`diff of ${at.rel}:`, headBytes(shown, GIT_CAP).trimEnd() || '(no unstaged change)'].join('\n');
    }
    if (kind === 'filePeek') {
      let text;
      try {
        if (!fs.statSync(at.full).isFile()) return null;
        text = fs.readFileSync(at.full, 'utf8');
      } catch { return null; }
      if (templateView) text = templateView.text(path.resolve(cwd, rel), text);
      return [`${at.rel}:`, headBytes(text, PEEK_CAP)].join('\n');
    }
    return null;
  }

  async function inbox({ team, unread = false, limit = 20, waiting = false, may = null, questionsFrom = 0 } = {}) {
    let all;
    if (!notifications || typeof notifications.list !== 'function') return NO_SOURCE;
    try { all = notifications.list(); } catch (e) { return unavailable(`the inbox could not be read: ${(e && e.message) || e}`); }
    const store = (Array.isArray(all) ? all : []).filter((n) => n && typeof n.id === 'string');
    let list = waiting === true ? store.filter((n) => n.ask !== true) : store;
    if (unread || waiting === true) list = list.filter((n) => n.readAt == null);
    const subjectOf = subjects(team, may);
    if (team !== undefined) list = list.filter((n) => { const own = noteTeam(noteSeat(n)); return own === team || (own === null && subjectOf.cites(n.id)); });
    list = list.map((n, i) => ({ n, i })).sort((a, b) => ((b.n.createdAt || 0) - (a.n.createdAt || 0)) || (b.i - a.i)).map((e) => e.n);
    const nowMs = now();
    const row = (n) => noteRow(n, { ...noteFacts(n, nowMs), ...subjectOf(n) });
    const max = Math.max(1, limit);
    if (waiting !== true) return { total: list.length, atLeast: false, notes: list.slice(0, max).map(row) };
    const rows = list.map((n) => [n, row(n)]);
    const tally = { open: 0, unknown: 0, settled: 0 };
    for (const [, r] of rows) tally[r.closed === true ? 'settled' : r.closed === false ? 'open' : 'unknown'] += 1;
    const guessed = rows.filter(([n, r]) => r.closed == null && !r.read && isLead(n.from) && !hostRaised(n));
    const mayNeed = guessed.slice(0, MAY_NEED_CAP)
      .map(([n, r]) => ({ id: r.id, from: r.from, ageMs: r.ageMs, text: headBytes(String(n.body == null ? '' : n.body), MAY_NEED_BYTES) }));
    const notes = [...rows.filter(([, r]) => r.closed === false), ...rows.filter(([, r]) => r.closed !== false)].slice(0, max).map(([, r]) => r);
    return { total: list.length, atLeast: false, notes, tally, mayNeed, guess: { of: tally.unknown, k: guessed.length }, ...askGroups(store, team, nowMs, may, questionsFrom, max) };
  }

  function askTeam(n) {
    const by = n.raisedBy && typeof n.raisedBy === 'object' ? n.raisedBy : null;
    return (by && typeof by.team === 'string' && by.team) || noteTeam(n.from);
  }

  function askGroups(store, team, nowMs, may, questionsFrom, max) {
    const newest = (a, b) => ((b.n.createdAt || 0) - (a.n.createdAt || 0)) || (b.i - a.i);
    const asks = store.map((n, i) => ({ n, i, t: n.ask === true ? askTeam(n) : null })).filter((e) => e.n.ask === true);
    const inTeam = (e) => team === undefined || e.t === team;
    const open = asks.filter((e) => e.n.closedAt == null);
    const mine = open.filter(inTeam).sort(newest).map((e) => e.n);
    const from = Math.max(0, Math.floor(Number(questionsFrom) || 0));
    const size = from > 0 ? max : QUESTION_CAP;
    const page = mine.slice(from, from + size);
    const last = mine.length > from + size ? mine[mine.length - 1] : null;
    const row = (n) => ({ id: n.id, from: typeof n.from === 'string' ? n.from : null, team: askTeam(n), ageMs: Number.isFinite(n.createdAt) ? Math.max(0, nowMs - n.createdAt) : null, read: n.readAt != null, text: headBytes(String(n.body == null ? '' : n.body), MAY_NEED_BYTES) });
    const seen = (t) => !may || (typeof t === 'string' && !!t && may.seats(t));
    const shut = asks.filter((e) => inTeam(e) && e.n.closedAt != null && Number.isFinite(e.n.closedAt) && nowMs - e.n.closedAt <= CLOSED_WINDOW_MS
      && e.n.closedBy && e.n.closedBy.kind === 'seat').sort((a, b) => (b.n.closedAt - a.n.closedAt) || (b.i - a.i)).map((e) => e.n);
    const closedRow = (n) => ({
      id: n.id, from: typeof n.from === 'string' ? n.from : null, state: n.closedState || null,
      by: seen(n.closedBy.team) && typeof n.closedBy.seat === 'string' ? n.closedBy.seat : null,
      onBehalf: n.closedBy.onBehalf === true, agoMs: Math.max(0, nowMs - n.closedAt), reason: String(n.closedReason || ''),
    });
    return {
      questions: { total: mine.length, elsewhere: open.length - mine.length, from, rows: page.map(row), oldest: last ? row(last) : null, older: Math.max(0, mine.length - from - page.length - (last ? 1 : 0)) },
      closedForYou: { total: shut.length, rows: shut.slice(0, CLOSED_CAP).map(closedRow) },
    };
  }

  function isLead(from) {
    const team = noteTeam(from);
    const m = team ? manifestOf(team) : null;
    return !!(m && typeof m.lead === 'string' && m.lead === from);
  }

  function subjects(readTeam, may = null) {
    let archived = new Map();
    try { archived = new Map((typeof archivedSeats === 'function' ? archivedSeats() : null) || []); } catch { archived = new Map(); }
    const boards = new Map();
    const boardOf = (team) => {
      if (!boards.has(team)) { let rows = null; try { rows = may && !may.tickets(team) ? null : boardRows(team); } catch { rows = null; } boards.set(team, rows); }
      return boards.get(team);
    };
    const settled = new Map();
    const settledOf = (team) => {
      if (!settled.has(team)) { let map = null; try { map = may && !may.records(team) ? null : recordSettlements(team); } catch { map = null; } settled.set(team, map); }
      return settled.get(team);
    };
    const check = (n) => {
      const body = String(n.body == null ? '' : n.body);
      const team = noteTeam(noteSeat(n));
      const rows = team ? boardOf(team) : null;
      let open = [];
      const closed = [];
      const shut = new Set();
      for (const id of new Set(body.match(TICKET_NAMED_RE) || [])) {
        const t = Array.isArray(rows) ? rows.find((x) => x && x.id === id) : null;
        if (!t) continue;
        const merged = (Array.isArray(t.events) ? t.events : []).some((e) => e && e.kind === 'merged');
        const word = merged ? 'merged' : CLOSED_TICKET_STATES.includes(t.state) ? t.state : null;
        if (word) { closed.push(`${id} ${word}`); shut.add(id); } else open.push([id, `${id} ${typeof t.state === 'string' ? t.state : 'not closed'}`]);
      }
      const blocked = BLOCKED_NOTE_RE.exec(body);
      if (blocked && (!may || (team && may.seats(team)))) {
        const seat = blocked[1];
        if (archived.has(seat)) {
          closed.push(`seat ${seat} archived`);
          if (blocked[3]) open = open.filter(([id]) => id !== blocked[3]);
        }
        else if (blocked[2] && !(blocked[3] && shut.has(blocked[3])) && rowOf(seat)) open.push([seat, `seat ${seat} live`]);
      }
      if (!closed.length && !open.length) {
        const scope = readTeam !== undefined ? readTeam : team;
        const map = scope ? settledOf(scope) : null;
        const by = map ? map.settled.get(n.id) : null;
        return by ? { closed: true, subjects: [`record ${by}`], settledBy: by } : { closed: null, subjects: null };
      }
      return { closed: !open.length, subjects: [...closed, ...open.map(([, word]) => word)] };
    };
    check.cites = (id) => {
      const map = readTeam !== undefined ? settledOf(readTeam) : null;
      return !!(map && map.cited.has(id));
    };
    return check;
  }

  function noteTeam(from) {
    if (typeof from !== 'string' || !from) return null;
    let team = null;
    if (typeof teamOfSeat === 'function') { try { team = teamOfSeat(from) || null; } catch { team = null; } }
    if (team) return team;
    const label = ASSISTANT_SENDER_RE.exec(from);
    return label && manifestOf(label[1]) ? label[1] : null;
  }

  function recordSettlements(scope) {
    if (!recordsLib || !hasRecords(scope)) return null;
    const recs = recordsLib.loadScope(recordsRoot, scope).records.map((x) => x.record);
    const rowsOf = new Map();
    for (const row of recordsLib.buildIndex(recs).rows) {
      if (!rowsOf.has(row.record)) rowsOf.set(row.record, []);
      rowsOf.get(row.record).push(row);
    }
    const live = (id) => rowsOf.has(id) && rowsOf.get(id).every((r) => r.state === 'live');
    const out = new Map();
    const cited = new Set();
    const settle = (note, id) => { if (!out.has(note) || out.get(note) < id) out.set(note, id); };
    for (const r of recs) {
      const notes = r.sources.filter((s) => s.type === 'inbox').map((s) => String(s.ref).trim().split(/\s+/)[0]).filter(Boolean);
      if (!notes.length) continue;
      for (const note of notes) cited.add(note);
      const own = rowsOf.get(r.id) || [];
      let by = null;
      if (SETTLING_KINDS.includes(r.kind) && live(r.id)) by = r.id;
      else if (ASK_KINDS.includes(r.kind) && own.length && own.every((row) => ANSWERED_ROW_STATES.includes(row.state))) {
        by = [...new Set(own.flatMap((row) => row.by_records))].filter(live).sort().pop() || null;
      }
      if (by) for (const note of notes) settle(note, by);
    }
    return { settled: out, cited };
  }

  const teamRead = async (what, q) => {
    if (!teamReads || typeof teamReads[what] !== 'function') return NO_SOURCE;
    const r = await teamReads[what](q);
    if (r && r.ok) return r.value;
    return r && r.code === 'not found' ? null : unavailable((r && r.error) || `${what} failed`);
  };
  const activity = async ({ team, since, until, kind, after } = {}) => teamRead('activity', { team, since, until, kind, after });
  const cost = async ({ team, since, until } = {}) => teamRead('cost', { team, since, until });
  const releases = async ({ team, since, until, after } = {}) => teamRead('releases', { team, since, until, after });
  const brief = async ({ team, back } = {}) => teamRead('brief', { team, back });
  const notes = async ({ team, words, pinned } = {}) => teamRead('notes', { team, words, pinned });

  function showIds(scope, loaded, index, ids) {
    const found = ids.map((x) => loaded.records.find((e) => e.record.id === x)).filter(Boolean);
    if (!found.length) return null;
    const missing = ids.filter((x) => !found.some((e) => e.record.id === x));
    const more = idsMore;
    const metas = retrieve.catalog(loaded.records, index.rows);
    const show = (e) => {
      const m = metas.get(e.record.id);
      const part = m.full ? '' : ` in clause ${[...m.clauses.keys()].join(', ')}`;
      const mark = m.successors.length ? `${m.id} is superseded by ${m.by}${part}; read ${m.ends.join(', ')} for the current position.\n` : '';
      const shown = recordsLib.formatShow(e, loaded, index);
      const cut = shown.indexOf('\n');
      const first = cut < 0 ? shown : shown.slice(0, cut);
      return `${mark}${first}, dated ${retrieve.recordDate(e.record)}${cut < 0 ? '' : retrieve.markedText(shown.slice(cut), m, metas)}\n${retrieve.recordedLine(e.record)}`;
    };
    const { out, left } = capped(retrieve.currentFirst(found, (e) => metas.get(e.record.id)).map(show), more);
    return [...out, ...(missing.length ? [`not found in ${scope}: ${missing.join(', ')}`] : []), ...(left ? [more(left)] : [])].join('\n');
  }

  function hasRecords(scope) {
    return typeof scope === 'string' && SCOPE_RE.test(scope) && fs.existsSync(path.join(recordsRoot, scope, 'records'));
  }

  async function records({ scope, id, ids, text, topic, since } = {}) {
    if (!hasRecords(scope)) return null;
    let loaded;
    try { loaded = recordsLib.loadScope(recordsRoot, scope); } catch { return null; }
    const index = recordsLib.buildIndex(loaded.records.map((x) => x.record));
    const wanted = wantedIds(id, ids);
    if (wanted.length) return showIds(scope, loaded, index, wanted);
    const metas = retrieve.catalog(loaded.records, index.rows);
    const { matches, words, most } = retrieve.search(metas, { text, topic, since });
    const where = recordsWhere(topic, since);
    let headLine = `records ${scope}${where}: ${matches.length} record${matches.length === 1 ? '' : 's'}, newest first; metadata only, read one whole with ids`;
    if (text !== undefined) {
      headLine = !words
        ? `records ${scope}${where}: 0 matches; the text has no word to search for`
        : `records ${scope}${where}: ${matches.length} match${matches.length === 1 ? '' : 'es'}${most < words && matches.length ? `, none with all ${words} words; these have ${most}` : ''}, best first; metadata only, read one whole with ids`;
    }
    const lines = matches.map(retrieve.metaLine);
    const shown = text !== undefined ? lines.slice(0, retrieve.SEARCH_LINES) : lines;
    const more = linesMore;
    const { out, left } = capped(shown, more, Buffer.byteLength(headLine) + 1);
    const rest = left + lines.length - shown.length;
    return [headLine, ...out, ...(rest ? [more(rest)] : [])].join('\n');
  }

  async function host({ team } = {}) {
    if (typeof hostInfo !== 'function') return NO_SOURCE;
    const h = hostInfo() || {};
    const text = (v) => (typeof v === 'string' && v ? v : null);
    return {
      name: text(h.name),
      version: text(h.version),
      startedAt: Number.isFinite(h.startedAt) ? h.startedAt : null,
      node: text(h.node),
      packaged: h.packaged === true,
      note: text(h.note),
      ...(await releaseFacts(checkoutOf(team))),
    };
  }

  return { board, ticket, team: teamView, seats, seatOutput, seatFiles, inbox, records, hasRecords, host, seatTeam, seatLive, activity, cost, releases, brief, notes };
}

module.exports = { createLocalPorts, createPeerPorts, createRemotePorts, choosePeerPorts, reachVia, REMOTE_WHY, REMOTE_NO_DIFF, PEER_PORTS, unavailable, isUnavailable, cutTicket, PEER_NO_FILES, PEER_NO_INBOX, NOT_YET, RECORDS_WHY, NO_SOURCE, STATUS_ARGS, STAT_ARGS, GIT_TIMEOUT_MS, RELEASE_GIT_TIMEOUT_MS, RELEASE_WHY, OUTPUT_CAP, NOTE_CAP, OPEN_NOTE_CAP };
