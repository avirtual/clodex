'use strict';

const { maskBareTokens } = require('./log-mask');
const { defuseSenderLines, quoteBodyLines } = require('./review-gate');
const { dmsOutcomeLabel } = require('./dm-outcome');

const DM_STORE_FILE = 'dm-store.sqlite';
const MESSAGES_CHANGED = 'messages:changed';
const DM_BODY_CAP = 64 * 1024;
const DM_RETAIN_DAYS_DEFAULT = 90;
const DM_RETAIN_DAYS_MAX = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;
const DM_KINDS = new Set(['dm', 'operator', 'assistant']);
const TICKET_HINT_RE = /(?<![A-Za-z0-9_])t\d+(?![A-Za-z0-9_])/;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS dm (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, '
    + 'from_name TEXT, from_gen INTEGER, from_peer TEXT, to_name TEXT, to_gen INTEGER, to_peer TEXT, '
    + 'team TEXT, ticket_hint TEXT, urgent INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, '
    + 'outcome TEXT, outcome_ts INTEGER, body TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS dm_ts ON dm (ts)',
  "CREATE VIRTUAL TABLE IF NOT EXISTS dm_fts USING fts5(body, content='dm', content_rowid='rowid')",
  'CREATE TRIGGER IF NOT EXISTS dm_fts_ai AFTER INSERT ON dm BEGIN '
    + 'INSERT INTO dm_fts (rowid, body) VALUES (new.rowid, new.body); END',
  'CREATE TRIGGER IF NOT EXISTS dm_fts_ad AFTER DELETE ON dm BEGIN '
    + "INSERT INTO dm_fts (dm_fts, rowid, body) VALUES ('delete', old.rowid, old.body); END",
  'CREATE TRIGGER IF NOT EXISTS dm_fts_au AFTER UPDATE OF body ON dm BEGIN '
    + "INSERT INTO dm_fts (dm_fts, rowid, body) VALUES ('delete', old.rowid, old.body); "
    + 'INSERT INTO dm_fts (rowid, body) VALUES (new.rowid, new.body); END',
];

function sanitizeRetainDays(v) {
  return Number.isInteger(v) && v >= 0 && v <= DM_RETAIN_DAYS_MAX ? v : DM_RETAIN_DAYS_DEFAULT;
}

function ticketHintOf(text) {
  const m = TICKET_HINT_RE.exec(text);
  return m ? m[0] : null;
}

const REFUSAL_CODES = [
  [/timed? ?out|timeout|no response|ECONN|EHOST|ENOTFOUND|EPIPE|socket hang up|cut short|not reachable/i, null],
  [/no such agent|no local agent/i, 'no-such-agent'],
  [/operator client/i, 'operator-client-only'],
  [/too large/i, 'too-large'],
  [/dm (?:intent )?(?:is )?off|intent .*off/i, 'dm-off'],
  [/offline/i, 'peer-offline'],
];

function dmRefusalOutcome(why) {
  const s = String(why == null ? '' : why);
  for (const [re, code] of REFUSAL_CODES) if (re.test(s)) return code ? `refused:${code}` : 'unknown';
  return 'refused:other';
}

function capBytes(text, cap) {
  const buf = Buffer.from(text, 'utf8');
  return buf.length <= cap ? text : buf.subarray(0, cap).toString('utf8');
}

function strOrNull(v) {
  return typeof v === 'string' && v ? v : null;
}

function intOrNull(v) {
  return Number.isFinite(v) ? Math.trunc(v) : null;
}

const DMS_LIMIT_DEFAULT = 10;
const DMS_LIMIT_MAX = 30;
const DMS_SNIPPET_CHARS = 160;
const DMS_BODY_CAP = 16 * 1024;
const ALL_LIMIT_DEFAULT = 50;
const ALL_LIMIT_MAX = 200;
const TEAM_WINDOW_MS = DAY_MS;
const ROW_COLS = 'dm.id AS id, dm.ts AS ts, dm.kind AS kind, dm.from_name AS from_name, dm.from_gen AS from_gen, '
  + 'dm.from_peer AS from_peer, dm.to_name AS to_name, dm.to_gen AS to_gen, dm.to_peer AS to_peer, '
  + 'dm.outcome AS outcome, dm.bytes AS bytes';

function visibleWhere(t) {
  return `((${t}.from_name = :name AND ${t}.from_gen = :gen AND ${t}.from_peer IS NULL) `
    + `OR (${t}.to_name = :name AND ${t}.to_gen = :gen AND ${t}.to_peer IS NULL))`;
}

const WITH_WHERE = '((dm.from_name = :name AND dm.from_gen = :gen AND dm.from_peer IS NULL AND dm.to_name = :wname AND dm.to_peer IS :wpeer) '
  + 'OR (dm.to_name = :name AND dm.to_gen = :gen AND dm.to_peer IS NULL AND dm.from_name = :wname AND dm.from_peer IS :wpeer))';

function validWho(who) {
  return !!who && typeof who.name === 'string' && who.name !== '' && Number.isFinite(who.gen);
}

function ftsQuery(words) {
  const toks = String(words == null ? '' : words).split(/\s+/).filter(Boolean);
  return toks.length ? toks.map((w) => `"${w.replace(/"/g, '""')}"`).join(' ') : null;
}

function clampLimit(v) {
  return Number.isInteger(v) && v > 0 ? Math.min(v, DMS_LIMIT_MAX) : DMS_LIMIT_DEFAULT;
}

function clampAllLimit(v) {
  return Number.isInteger(v) && v > 0 ? Math.min(v, ALL_LIMIT_MAX) : ALL_LIMIT_DEFAULT;
}

function isOutgoing(r, who) {
  return !!who && r.from_name === who.name && Number(r.from_gen) === who.gen && r.from_peer == null;
}

function rowAny(r, extra) {
  const { outgoing, ...row } = rowOut(r, null);
  return { ...row, outcomeLabel: dmsOutcomeLabel(r.outcome), ...extra };
}

function rowOut(r, who, snippet) {
  return {
    id: r.id, ts: Number(r.ts), kind: r.kind,
    fromName: r.from_name, fromPeer: r.from_peer, toName: r.to_name, toPeer: r.to_peer,
    outcome: r.outcome, bytes: Number(r.bytes) || 0, outgoing: isOutgoing(r, who),
    ...(snippet !== undefined ? { snippet } : {}),
  };
}

function utcTime(ts) {
  return `${new Date(ts).toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

function utcDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function addr(name, peer) {
  return peer ? `${name}@${peer}` : String(name);
}

function oneLineSnippet(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > DMS_SNIPPET_CHARS ? `${s.slice(0, DMS_SNIPPET_CHARS - 1)}…` : s;
}

function quoteAll(text) {
  return quoteBodyLines(`\n${defuseSenderLines(text)}`).slice(1);
}

function dmsHeader(shown, total, stats) {
  const st = stats || {};
  const since = Number.isFinite(st.oldestTs) ? utcDate(st.oldestTs) : '(empty)';
  let head = `[dms] historical, read-only: ${shown} of ${total} matching, store since ${since}`;
  if ((st.failures || 0) > 0 || st.gapSince != null) {
    const at = st.gapSince != null ? st.gapSince : st.lastFailureTs;
    head += `, archive has gaps since ${Number.isFinite(at) ? utcDate(at) : 'an unknown date'}`;
  }
  return head;
}

function dmsMetaLine(r) {
  const dir = r.outgoing ? `to ${addr(r.toName, r.toPeer)}` : `from ${addr(r.fromName, r.fromPeer)}`;
  return `${r.id} ${utcTime(r.ts)} ${dir} · ${dmsOutcomeLabel(r.outcome)} · ${r.bytes} B`;
}

function formatDmsList(result, stats) {
  const res = result || { rows: [], total: 0 };
  const lines = [dmsHeader(res.rows.length, res.total, stats)];
  for (const r of res.rows) lines.push(quoteAll(`${dmsMetaLine(r)} · ${oneLineSnippet(r.snippet)}`));
  return lines.join('\n');
}

function formatDmsBody(row, stats, id) {
  if (!row) return `${dmsHeader(0, 0, stats)}\n${quoteAll(`no message ${String(id).slice(0, 64)} is yours to read`)}`;
  const full = Buffer.byteLength(row.body, 'utf8');
  let text = capBytes(row.body, DMS_BODY_CAP);
  if (full > DMS_BODY_CAP) text += `\n… cut: ${Buffer.byteLength(text, 'utf8')} of ${full} stored bytes shown`;
  return `${dmsHeader(1, 1, stats)}\n${quoteAll(dmsMetaLine(row))}\n${quoteAll(text)}`;
}

function formatDmsTeam(team, traffic, stats) {
  const res = traffic || { pairs: [], total: 0 };
  const lines = [`${dmsHeader(res.pairs.length, res.total, stats)}, team ${team} pairs`];
  for (const p of res.pairs) lines.push(quoteAll(`${p.a} ↔ ${p.b}: ${p.count} message${p.count === 1 ? '' : 's'}, last ${utcTime(p.lastTs)}, ${p.bytes} B`));
  return lines.join('\n');
}

function createDmStore({
  dbPath,
  fs,
  maskSecrets,
  log,
  getRetainDays = () => DM_RETAIN_DAYS_DEFAULT,
  now = () => Date.now(),
  mintId = () => require('node:crypto').randomUUID(),
  openDatabase = (p) => { const { DatabaseSync } = require('node:sqlite'); return new DatabaseSync(p, { timeout: 0 }); },
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  let db = null;
  let stmts = null;
  let timer = null;
  let failures = 0;
  let lastFailureTs = null;
  let gapSince = null;
  const loggedKinds = new Set();

  const fail = (kind, e, gap = false) => {
    failures += 1;
    const at = now();
    lastFailureTs = at;
    if (gap && gapSince === null) gapSince = at;
    if (loggedKinds.has(kind)) return;
    loggedKinds.add(kind);
    try { log.warn('dm-store', `${kind} failed: ${(e && e.message) || e}`); } catch {}
  };

  const retainDays = () => {
    let v;
    try { v = getRetainDays(); } catch { v = undefined; }
    return sanitizeRetainDays(v);
  };

  try {
    const fd = fs.openSync(dbPath, 'a', 0o600);
    fs.closeSync(fd);
    fs.chmodSync(dbPath, 0o600);
    db = openDatabase(dbPath);
    for (const sql of SCHEMA) db.exec(sql);
    stmts = {
      insert: db.prepare('INSERT INTO dm (id, ts, kind, from_name, from_gen, from_peer, to_name, to_gen, to_peer, '
        + 'team, ticket_hint, urgent, bytes, outcome, outcome_ts, body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),
      outcome: db.prepare('UPDATE dm SET outcome = ?, outcome_ts = ? WHERE id = ?'),
      sweep: db.prepare('DELETE FROM dm WHERE ts < ?'),
      count: db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS oldest FROM dm'),
      meta: db.prepare('SELECT id, ts, kind, from_name, from_peer, to_name, to_peer, outcome, bytes FROM dm WHERE id = ?'),
    };
  } catch (e) {
    try { if (db) db.close(); } catch {}
    db = null;
    stmts = null;
    fail('open', e, true);
  }

  function record(msg) {
    try {
      if (retainDays() === 0) return null;
      if (!stmts) { fail('record', new Error('store unavailable'), true); return null; }
      const m = msg && typeof msg === 'object' ? msg : {};
      const kind = DM_KINDS.has(m.kind) ? m.kind : 'dm';
      const raw = typeof m.body === 'string' ? m.body : String(m.body == null ? '' : m.body);
      const masked = capBytes(maskBareTokens(String(maskSecrets(raw))), DM_BODY_CAP);
      const id = mintId();
      const ts = Number.isFinite(m.ts) ? m.ts : now();
      const outcome = strOrNull(m.outcome);
      stmts.insert.run(id, ts, kind,
        strOrNull(m.fromName), intOrNull(m.fromGen), strOrNull(m.fromPeer),
        strOrNull(m.toName), intOrNull(m.toGen), strOrNull(m.toPeer),
        strOrNull(m.team), ticketHintOf(masked), m.urgent === true ? 1 : 0,
        Buffer.byteLength(raw, 'utf8'), outcome, outcome ? ts : null, masked);
      return id;
    } catch (e) {
      fail('record', e, true);
      return null;
    }
  }

  function outcome(id, value) {
    try {
      if (!stmts || typeof id !== 'string' || !id || typeof value !== 'string' || !value) return false;
      return stmts.outcome.run(value, now(), id).changes > 0;
    } catch (e) {
      fail('outcome', e);
      return false;
    }
  }

  function sweep(at = now()) {
    try {
      if (!stmts) return 0;
      const days = retainDays();
      const cutoff = days === 0 ? Number.MAX_SAFE_INTEGER : at - days * DAY_MS;
      return Number(stmts.sweep.run(cutoff).changes) || 0;
    } catch (e) {
      fail('sweep', e);
      return 0;
    }
  }

  function stats() {
    let rows = 0;
    let oldestTs = null;
    try {
      if (stmts) {
        const r = stmts.count.get();
        rows = Number(r.n) || 0;
        oldestTs = r.oldest == null ? null : Number(r.oldest);
      }
    } catch (e) {
      fail('stats', e);
    }
    return { rows, oldestTs, failures, lastFailureTs, gapSince };
  }

  function search({ who, withName, withPeer, query, sinceTs, limit, beforeId } = {}) {
    const empty = { rows: [], total: 0 };
    try {
      if (!db || !validWho(who)) return empty;
      const p = { name: who.name, gen: who.gen };
      const where = [visibleWhere('dm')];
      if (strOrNull(withName)) { where.push(WITH_WHERE); p.wname = withName; p.wpeer = strOrNull(withPeer); }
      if (Number.isFinite(sinceTs)) { where.push('dm.ts >= :since'); p.since = Math.trunc(sinceTs); }
      const match = ftsQuery(query);
      let from = 'dm';
      let snip = 'substr(dm.body, 1, 400)';
      if (match) {
        from = 'dm JOIN dm_fts ON dm_fts.rowid = dm.rowid';
        where.push('dm_fts MATCH :q');
        snip = "snippet(dm_fts, 0, '', '', '…', 24)";
        p.q = match;
      }
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${where.join(' AND ')}`).get(p).n) || 0;
      if (strOrNull(beforeId)) {
        where.push(`(dm.ts, dm.rowid) < (SELECT c.ts, c.rowid FROM dm AS c WHERE c.id = :before AND ${visibleWhere('c')})`);
        p.before = beforeId;
      }
      p.limit = clampLimit(limit);
      const rows = db.prepare(`SELECT ${ROW_COLS}, ${snip} AS snippet FROM ${from} WHERE ${where.join(' AND ')} `
        + 'ORDER BY dm.ts DESC, dm.rowid DESC LIMIT :limit').all(p);
      return { rows: rows.map((r) => rowOut(r, who, String(r.snippet == null ? '' : r.snippet))), total };
    } catch (e) {
      fail('search', e);
      return empty;
    }
  }

  function labelsFor({ who, withName } = {}) {
    try {
      if (!db || !validWho(who) || !strOrNull(withName)) return [];
      return db.prepare(`SELECT to_peer AS peer FROM dm WHERE ${visibleWhere('dm')} `
        + 'AND from_name = :name AND from_gen = :gen AND from_peer IS NULL AND to_name = :wname AND to_peer IS NOT NULL '
        + `UNION SELECT from_peer AS peer FROM dm WHERE ${visibleWhere('dm')} `
        + 'AND to_name = :name AND to_gen = :gen AND to_peer IS NULL AND from_name = :wname AND from_peer IS NOT NULL '
        + 'ORDER BY peer').all({ name: who.name, gen: who.gen, wname: withName }).map((r) => String(r.peer));
    } catch (e) {
      fail('labelsFor', e);
      return [];
    }
  }

  function get({ who, id } = {}) {
    try {
      if (!db || !validWho(who) || !strOrNull(id)) return null;
      const r = db.prepare(`SELECT ${ROW_COLS}, dm.body AS body FROM dm WHERE dm.id = :id AND ${visibleWhere('dm')}`)
        .get({ id, name: who.name, gen: who.gen });
      return r ? { ...rowOut(r, who), body: String(r.body) } : null;
    } catch (e) {
      fail('get', e);
      return null;
    }
  }

  function searchAll({ query, name, peer, kind, sinceTs, limit, beforeId } = {}) {
    const empty = { rows: [], total: 0 };
    try {
      if (!db) return empty;
      const p = {};
      const where = ['1 = 1'];
      if (strOrNull(name)) {
        where.push("(instr(lower(COALESCE(dm.from_name, '')), lower(:name)) > 0 OR instr(lower(COALESCE(dm.to_name, '')), lower(:name)) > 0)");
        p.name = name;
      }
      if (strOrNull(peer)) { where.push('(dm.from_peer = :peer OR dm.to_peer = :peer)'); p.peer = peer; }
      if (DM_KINDS.has(kind)) { where.push('dm.kind = :kind'); p.kind = kind; }
      if (Number.isFinite(sinceTs)) { where.push('dm.ts >= :since'); p.since = Math.trunc(sinceTs); }
      const match = ftsQuery(query);
      let from = 'dm';
      let snip = 'substr(dm.body, 1, 400)';
      if (match) {
        from = 'dm JOIN dm_fts ON dm_fts.rowid = dm.rowid';
        where.push('dm_fts MATCH :q');
        snip = "snippet(dm_fts, 0, '', '', '…', 24)";
        p.q = match;
      }
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${where.join(' AND ')}`).get(p).n) || 0;
      if (strOrNull(beforeId)) {
        where.push('(dm.ts, dm.rowid) < (SELECT c.ts, c.rowid FROM dm AS c WHERE c.id = :before)');
        p.before = beforeId;
      }
      p.limit = clampAllLimit(limit);
      const rows = db.prepare(`SELECT ${ROW_COLS}, ${snip} AS snippet FROM ${from} WHERE ${where.join(' AND ')} `
        + 'ORDER BY dm.ts DESC, dm.rowid DESC LIMIT :limit').all(p);
      return { rows: rows.map((r) => rowAny(r, { snippet: oneLineSnippet(r.snippet) })), total };
    } catch (e) {
      fail('searchAll', e);
      return { ...empty, failed: true };
    }
  }

  function getAny(id) {
    try {
      if (!db || !strOrNull(id)) return null;
      const r = db.prepare(`SELECT ${ROW_COLS}, dm.body AS body FROM dm WHERE dm.id = :id`).get({ id });
      return r ? rowAny(r, { body: String(r.body) }) : null;
    } catch (e) {
      fail('getAny', e);
      return null;
    }
  }

  function meta(id) {
    try {
      if (!stmts || !strOrNull(id)) return null;
      const r = stmts.meta.get(id);
      if (!r) return null;
      return {
        id: String(r.id), ts: Number(r.ts), kind: String(r.kind),
        from: r.from_name == null ? null : String(r.from_name), fromPeer: r.from_peer == null ? null : String(r.from_peer),
        to: r.to_name == null ? null : String(r.to_name), toPeer: r.to_peer == null ? null : String(r.to_peer),
        outcome: r.outcome == null ? null : String(r.outcome), bytes: Number(r.bytes) || 0,
      };
    } catch (e) {
      fail('meta', e);
      return null;
    }
  }

  function teamTraffic({ team, sinceTs, limit } = {}) {
    const empty = { pairs: [], total: 0 };
    try {
      if (!db || !strOrNull(team)) return empty;
      const since = Number.isFinite(sinceTs) ? Math.trunc(sinceTs) : now() - TEAM_WINDOW_MS;
      const groups = db.prepare('SELECT CASE WHEN a <= b THEN a ELSE b END AS p1, CASE WHEN a <= b THEN b ELSE a END AS p2, '
        + 'COUNT(*) AS n, MAX(ts) AS last, SUM(bytes) AS bytes FROM (SELECT '
        + "COALESCE(dm.from_name, '?') || COALESCE('@' || dm.from_peer, '') AS a, "
        + "COALESCE(dm.to_name, '?') || COALESCE('@' || dm.to_peer, '') AS b, dm.ts AS ts, dm.bytes AS bytes "
        + 'FROM dm WHERE dm.team = :team AND dm.ts >= :since) GROUP BY p1, p2 ORDER BY last DESC').all({ team, since });
      const pairs = groups.slice(0, clampLimit(limit)).map((g) => ({
        a: g.p1, b: g.p2, count: Number(g.n), lastTs: Number(g.last), bytes: Number(g.bytes) || 0,
      }));
      return { pairs, total: groups.length };
    } catch (e) {
      fail('teamTraffic', e);
      return empty;
    }
  }

  function scheduleSweeps() {
    if (timer || !stmts) return;
    sweep();
    timer = setIntervalFn(() => sweep(), DAY_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function close() {
    try { if (timer) clearIntervalFn(timer); } catch {}
    timer = null;
    try { if (db) db.close(); } catch (e) { fail('close', e); }
    db = null;
    stmts = null;
  }

  return { available: !!stmts, record, outcome, sweep, stats, search, labelsFor, get, searchAll, getAny, meta, teamTraffic, scheduleSweeps, close };
}

function withDmEvents(store, emit) {
  const tell = (id) => {
    let m = null;
    try { m = store.meta(id); } catch { m = null; }
    if (!m) return;
    try { emit(m); } catch {}
  };
  return {
    ...store,
    record(msg) {
      const id = store.record(msg);
      if (id) tell(id);
      return id;
    },
    outcome(id, value) {
      const changed = store.outcome(id, value);
      if (changed) tell(id);
      return changed;
    },
  };
}

module.exports = {
  createDmStore, withDmEvents, MESSAGES_CHANGED, dmRefusalOutcome, sanitizeRetainDays, ticketHintOf, ftsQuery, dmsOutcomeLabel,
  formatDmsList, formatDmsBody, formatDmsTeam,
  DM_STORE_FILE, DM_BODY_CAP, DM_RETAIN_DAYS_DEFAULT, DM_RETAIN_DAYS_MAX, DMS_LIMIT_MAX, DMS_BODY_CAP,
};
