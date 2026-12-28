'use strict';

const { chooseAccount, familyOf, familyWindowOf, isFresh, isRejectedReading, newestWindow, READING_MAX_AGE_S } = require('./account-chooser');
const { groupLabelsByOrg } = require('./quota-groups');
const { effectiveModel, LABEL_RE, DEFAULT_LABEL } = require('./accounts');

const RECORD_FILE = 'account-shadow.jsonl';
const MAX_ROWS = 2000;
const MODES = Object.freeze(['off', 'shadow']);
const MODE_REFUSED = 'the login choice for ticket seats is off or shadow; nothing else can be set';
const HOUR_S = 3600;
const UNKNOWN = 'unknown';

const labelsOf = (list) => [...new Set((Array.isArray(list) ? list : []).filter((l) => typeof l === 'string' && LABEL_RE.test(l)))];

function sanitizeAccountAuto(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  return { mode: MODES.includes(v.mode) ? v.mode : 'off', pool: labelsOf(v.pool) };
}

const poolRefusal = (row) => (!row ? 'not a registered account' : row.apiKey === true ? 'has an API key' : null);

function planAccountAuto(sent, current, accounts) {
  const cur = sanitizeAccountAuto(current);
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return { ok: false, error: MODE_REFUSED };
  if (sent.mode !== undefined && !MODES.includes(sent.mode)) return { ok: false, error: MODE_REFUSED };
  const mode = sent.mode === undefined ? cur.mode : sent.mode;
  if (sent.pool === undefined) return { ok: true, value: { mode, pool: cur.pool }, dropped: [] };
  const pool = [];
  const dropped = [];
  for (const label of new Set((Array.isArray(sent.pool) ? sent.pool : []).map(String))) {
    const why = poolRefusal(accounts.find((a) => a.label === label));
    if (why) dropped.push({ label, why });
    else pool.push(label);
  }
  return { ok: true, value: { mode, pool }, dropped };
}

const pct = (utilization) => (Number.isFinite(utilization) ? Math.round(utilization * 1000) / 10 : null);

function summaryOf(row) {
  if (row.kind === 'end') return { actualRefused: row.actualRefused === true, wouldPickRefused: row.wouldPickRefused === true };
  return {
    decision: true,
    wouldDiffer: row.differs === true,
    noneEligible: row.reason === 'none-eligible',
    unknownCandidate: Array.isArray(row.candidates) && row.candidates.some((c) => c && c.state === UNKNOWN),
    error: row.reason === 'error',
  };
}

function usedOf(label, readings, family, nowS) {
  const groups = groupLabelsByOrg(readings);
  if (!Object.hasOwn(groups, label)) return UNKNOWN;
  const group = readings.filter((r) => groups[r.account] === groups[label]);
  const newest = group.reduce((a, b) => (b.as_of > a.as_of ? b : a));
  if (!(nowS - newest.as_of <= READING_MAX_AGE_S)) return UNKNOWN;
  const used = {};
  const familyWindow = familyWindowOf(family);
  for (const name of ['7d', familyWindow].filter(Boolean)) {
    const w = name === familyWindow ? newestWindow(group, name, nowS) : newest.windows && newest.windows[name];
    if (w && Number.isFinite(w.utilization) && Number.isFinite(w.reset) && nowS < w.reset && isFresh(newest, w, nowS)) used[name] = pct(w.utilization);
  }
  return Object.keys(used).length ? used : UNKNOWN;
}

function createAccountShadow({ fs, path, dir, log, getSetting, getAccounts, getReadings, isKnownSeat, now = Date.now }) {
  const fileOf = () => path.join(dir, RECORD_FILE);
  let rows = null;
  let rewrite = false;
  let failures = 0;
  const open = new Map();

  const failed = (what, e) => {
    failures += 1;
    try { log.warn('accounts', `login shadow record: ${what} failed (${(e && (e.code || e.name)) || 'error'})`); } catch {}
  };

  function load() {
    if (rows) return;
    let text = '';
    try { text = fs.readFileSync(fileOf(), 'utf8'); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    const read = [];
    const left = new Map();
    for (const line of text.split('\n')) {
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { row = null; }
      if (!row || typeof row !== 'object') continue;
      read.push({ line, summary: summaryOf(row) });
      if (row.kind === 'end') left.delete(row.seat);
      else left.set(row.seat, { row, refused: new Set(), watched: false });
    }
    for (const [seat, o] of left) if (!open.has(seat)) open.set(seat, o);
    if (text && !text.endsWith('\n')) rewrite = true;
    if (read.length > MAX_ROWS) rewrite = true;
    rows = read.slice(-MAX_ROWS);
  }

  function append(row) {
    load();
    const file = fileOf();
    const entry = { line: JSON.stringify(row), summary: summaryOf(row) };
    const kept = [...rows, entry].slice(-MAX_ROWS);
    if (rewrite || kept.length <= rows.length) {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${kept.map((r) => r.line).join('\n')}\n`, { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
      rewrite = false;
    } else {
      try {
        fs.appendFileSync(file, `${entry.line}\n`, { mode: 0o600 });
        fs.chmodSync(file, 0o600);
      } catch (e) {
        rewrite = true;
        throw e;
      }
    }
    rows = kept;
  }

  function outstanding() {
    const out = {};
    for (const [seat, o] of open) {
      if (!isKnownSeat(seat)) { open.delete(seat); continue; }
      const label = o.row.wouldPick;
      if (label) out[label] = (Object.hasOwn(out, label) ? out[label] : 0) + 1;
    }
    return out;
  }

  function choose({ extraArgs, env }) {
    const store = getAccounts();
    const usable = new Set(store.listStrict().filter((a) => !poolRefusal(a)).map((a) => a.label));
    const readings = getReadings();
    const nowS = now() / 1000;
    const family = familyOf(effectiveModel({ extraArgs, env }, {
      settingsModelFor: typeof store.settingsModelResolver === 'function' ? store.settingsModelResolver() : null,
    }));
    const pool = sanitizeAccountAuto(getSetting()).pool.filter((label) => usable.has(label));
    const { pick, reason, candidates } = chooseAccount({ pool, readings, family, outstanding: outstanding(), now: nowS });
    const groups = groupLabelsByOrg(readings);
    const sameLogin = pick === DEFAULT_LABEL
      || (Object.hasOwn(groups, DEFAULT_LABEL) && groups[pick] === groups[DEFAULT_LABEL]);
    return {
      family,
      actual: DEFAULT_LABEL,
      wouldPick: pick,
      differs: pick !== null && !sameLogin,
      reason,
      candidates: candidates.map((c) => {
        const week = c.windows.find((w) => w.window === '7d');
        return {
          label: c.label,
          state: c.state,
          why: c.why,
          used: Object.fromEntries(c.windows.map((w) => [w.window, pct(w.utilization)])),
          weekResetH: week && Number.isFinite(week.reset) ? Math.round((week.reset - nowS) / HOUR_S * 10) / 10 : null,
        };
      }),
    };
  }

  const isOn = () => {
    try { return sanitizeAccountAuto(getSetting()).mode === 'shadow'; } catch { return false; }
  };

  function decide(seat) {
    if (!isOn()) return null;
    try {
      load();
      return choose(seat);
    } catch (e) {
      try { log.warn('accounts', `login shadow choice failed (${(e && (e.code || e.name)) || 'error'})`); } catch {}
      return { family: null, actual: DEFAULT_LABEL, wouldPick: null, differs: false, reason: 'error', candidates: [] };
    }
  }

  function start(decision, { team, role, ticket = null, seat }) {
    if (!decision) return;
    if (open.has(seat)) end(seat);
    try {
      const row = { kind: 'decision', at: now(), team, role, ticket, seat, ...decision };
      open.set(seat, { row, refused: new Set(), watched: true });
      append(row);
    } catch (e) { failed('a decision', e); }
  }

  function end(seat) {
    if (!isOn()) { open.delete(seat); return; }
    try {
      load();
      const o = open.get(seat);
      if (!o) return;
      open.delete(seat);
      const { at, team, role, ticket, family, actual, wouldPick } = o.row;
      const readings = getReadings();
      const refusedOf = (label) => {
        if (o.refused.has(label)) return true;
        if (o.watched) return false;
        const r = readings.find((x) => x.account === label);
        return r && r.last_429 >= at / 1000 ? true : UNKNOWN;
      };
      append({
        kind: 'end', at: now(), team, role, ticket, seat, actual, wouldPick,
        actualRefused: refusedOf(actual),
        wouldPickRefused: wouldPick ? refusedOf(wouldPick) : null,
        actualUsed: usedOf(actual, readings, family, now() / 1000),
        wouldPickUsed: wouldPick ? usedOf(wouldPick, readings, family, now() / 1000) : null,
      });
    } catch (e) { failed('an end line', e); }
  }

  function observe({ account, status }) {
    if (!account || (rows && !open.size)) return;
    if (!isOn()) { for (const o of open.values()) o.watched = false; return; }
    try { load(); } catch { return; }
    if (!open.size) return;
    try {
      const readings = getReadings();
      const groups = groupLabelsByOrg(readings);
      const reading = readings.find((r) => r.account === account) || null;
      const same = (label) => label === account || (Object.hasOwn(groups, account) && groups[label] === groups[account]);
      for (const o of open.values()) {
        const inLife = !!reading && reading.as_of >= o.row.at / 1000;
        if (status !== 429 && !(inLife && isRejectedReading(reading, o.row.family))) continue;
        for (const label of [o.row.actual, o.row.wouldPick]) if (label && same(label)) o.refused.add(label);
      }
    } catch (e) { failed('a reading', e); }
  }

  function counts() {
    try { load(); } catch {}
    const of = (key) => (rows || []).filter((r) => r.summary[key] === true).length;
    return {
      decisions: of('decision'),
      wouldDiffer: of('wouldDiffer'),
      noneEligible: of('noneEligible'),
      unknownCandidate: of('unknownCandidate'),
      error: of('error') + failures,
      actualRefused: of('actualRefused'),
      wouldPickRefused: of('wouldPickRefused'),
    };
  }

  return { decide, start, end, observe, counts };
}

module.exports = {
  createAccountShadow, sanitizeAccountAuto, planAccountAuto, MODES, MODE_REFUSED, RECORD_FILE, MAX_ROWS,
};
