'use strict';

const DM_STORE_FILE = 'dm-store.sqlite';
const DM_BODY_CAP = 64 * 1024;
const DM_RETAIN_DAYS_DEFAULT = 90;
const DM_RETAIN_DAYS_MAX = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;
const DM_KINDS = new Set(['dm', 'operator']);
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
  [/timed? ?out|timeout|no response|ECONN|EHOST|ENOTFOUND|EPIPE|socket hang up|not reachable/i, null],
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
      const masked = capBytes(String(maskSecrets(raw)), DM_BODY_CAP);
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

  return { available: !!stmts, record, outcome, sweep, stats, scheduleSweeps, close };
}

module.exports = { createDmStore, dmRefusalOutcome, sanitizeRetainDays, ticketHintOf, DM_STORE_FILE, DM_BODY_CAP, DM_RETAIN_DAYS_DEFAULT, DM_RETAIN_DAYS_MAX };
