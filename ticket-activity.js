'use strict';

const { titleLine, mustFixTitles, TASK_DIR_ABS_RE, TASK_DIR_REL_RE } = require('./tickets-store');
const { parseTeamLedger, TEAM_LEDGER_FILE } = require('./team-cost');
const { maskSecrets, maskBareTokens } = require('./log-mask');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_MS = DAY_MS;
const MAX_WINDOW_MS = 31 * DAY_MS;
const ROWS_MAX_BYTES = 11 * 1024;
const COMPACT_MAX_BYTES = 32 * 1024;
const COMPACT_TITLE_CHARS = 190;
const TITLE_CHARS = 100;
const REASON_CHARS = 100;
const SHA_CHARS = 12;
const ROW_ROUND = Object.freeze({ shown: 1, chars: 80 });
const TICKET_ROUND = Object.freeze({ shown: 3, chars: 120 });
const REASON_NOT_KEPT = 'reason not kept';
const TOP_TICKETS = 5;
const KINDS = Object.freeze(['filed', 'merged', 'done', 'cancelled', 'escalated', 'merge-failed', 'held', 'parked', 'spawn-failed', 'rejected', 'reworked']);
const AFTER_RE = /^\d{1,9}$/;
const REVIEW_CAUSE = 'review REWORK';
const RELEASES_MAX = 40;
const RELEASE_TICKETS_MAX = 8;
const RELEASE_TICKET_BYTES = 5 * 1024;
const LOOP_SEAT = 'ticket-loop';
const REJECT_LINES = 3;
const REJECT_LINE_CHARS = 160;
const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const RELEASE_GIT_TIMEOUT_MS = 3000;
const SUBJECT_CHARS = 160;
const RELEASES_NONE = Object.freeze({
  checkout: 'the team root is not a git repository',
  noTags: 'the team root has no version tags',
  noRoot: 'the team has no root directory here',
  runner: 'no git runner is wired here',
  failed: 'git failed',
  timeout: `git timed out after ${RELEASE_GIT_TIMEOUT_MS / 1000} s`,
});

const WINDOW_ERRORS = Object.freeze({
  since: 'since is not an ISO time',
  until: 'until is not an ISO time',
  order: 'since is not before until',
  wide: 'the window is over 31 days; ask for a shorter one',
});

function parseWindow({ since, until } = {}, nowMs = Date.now()) {
  const at = (v) => (typeof v === 'string' && v.trim() ? Date.parse(v) : NaN);
  let end = nowMs;
  if (until !== undefined && until !== null && until !== '') {
    end = at(until);
    if (!Number.isFinite(end)) return { error: WINDOW_ERRORS.until };
  }
  let start = end - DEFAULT_WINDOW_MS;
  if (since !== undefined && since !== null && since !== '') {
    start = at(since);
    if (!Number.isFinite(start)) return { error: WINDOW_ERRORS.since };
  }
  if (start >= end) return { error: WINDOW_ERRORS.order };
  if (end - start > MAX_WINDOW_MS) return { error: WINDOW_ERRORS.wide };
  return { since: start, until: end };
}

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const isoMinute = (ms) => (Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16)}Z` : null);
const isoSecond = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const eventsOf = (t) => (Array.isArray(t.events) ? t.events.filter((e) => e && typeof e === 'object' && !Array.isArray(e)) : []);
const idNum = (id) => Number((/(\d+)$/.exec(String(id || '')) || [])[1] || 0);

const TASK_DIR_TAIL_RE = new RegExp(`[\\s—–-]*(?:${TASK_DIR_ABS_RE.source}|${TASK_DIR_REL_RE.source})\\s*$`);

function wholeTitle(t) {
  const line = titleLine(t.spec || '').replace(TASK_DIR_TAIL_RE, '').trim();
  return line || (typeof t.title === 'string' ? t.title : '');
}

function firstLine(text, max) {
  const line = String(text == null ? '' : text).split('\n').map((l) => l.trim()).find(Boolean) || '';
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
}

function reasonNear(t, at) {
  const reasons = Array.isArray(t.reworkReasons) ? t.reworkReasons.filter((r) => r && typeof r === 'object') : [];
  let best = null;
  for (const r of reasons) {
    const d = Math.abs((num(r.at) ?? Infinity) - at);
    if (d <= 60 * 1000 && (!best || d < best.d)) best = { d, r };
  }
  return best ? best.r : null;
}

function rejectReason(t, ev) {
  const r = reasonNear(t, ev.at);
  if (r) return firstLine(r.reason, REASON_CHARS);
  if (typeof ev.cause === 'string' && ev.cause) return firstLine(ev.cause, REASON_CHARS);
  return null;
}

function headline(item, chars) {
  const bold = /^\*\*(.+?)\*\*/.exec(item);
  return firstLine(bold ? bold[1] : item, chars);
}

function mustFixText(t, ev, rejects) {
  const entry = Array.isArray(t.rounds) ? t.rounds.find((r) => r && typeof r === 'object' && Number(r.round) === Number(ev.round)) : null;
  if (entry && typeof entry.mustFix === 'string' && entry.mustFix.trim()) return entry.mustFix;
  const sent = rejects.find((e) => e.cause === REVIEW_CAUSE && e.at >= ev.at && e.at - ev.at <= 60 * 1000);
  const r = sent ? reasonNear(t, sent.at) : null;
  const m = r && /\nMUST-FIX:\n([\s\S]*?)(?:\n\n(?:FULL VERDICT|The full verdict)|$)/.exec(String(r.reason || ''));
  return m ? m[1] : null;
}

function reviewOf(t, ev, rejects, { shown, chars }) {
  const out = { round: num(ev.round), verdict: typeof ev.verdict === 'string' ? ev.verdict : null, verdict_at: isoMinute(ev.at) };
  if (ev.verdict !== 'REWORK') return out;
  const items = mustFixTitles(mustFixText(t, ev, rejects)).map((x) => [headline(x, chars), headline(x, Infinity)]).filter(([x]) => x);
  if (!items.length) return { ...out, reason: REASON_NOT_KEPT };
  out.must_fix = items.slice(0, shown).map(([x]) => x);
  if (items.slice(0, shown).some(([x, whole]) => x !== whole)) out.cut = chars;
  if (items.length > shown) out.more = items.length - shown;
  return out;
}

function reviewRounds(t) {
  const evs = eventsOf(t).filter((e) => num(e.at) !== null);
  const rejects = evs.filter((e) => e.kind === 'reject');
  return evs.filter((e) => e.kind === 'verdict').map((e) => ({ ...reviewOf(t, e, rejects, TICKET_ROUND), verdict_at: isoSecond(e.at) }));
}

function leadRejects(t) {
  return eventsOf(t).filter((e) => e.kind === 'reject' && num(e.at) !== null && e.by !== LOOP_SEAT).map((e) => {
    const r = reasonNear(t, e.at);
    const all = r ? String(r.reason == null ? '' : r.reason).split('\n').map((l) => l.trim()).filter(Boolean) : [];
    const out = { round: r ? num(r.round) : null, rejected_at: isoSecond(e.at), by: typeof e.by === 'string' && e.by ? e.by : null, lines: all.slice(0, REJECT_LINES).map((l) => firstLine(l, REJECT_LINE_CHARS)) };
    if (all.length > REJECT_LINES) out.more = all.length - REJECT_LINES;
    return out;
  });
}

const stepOf = (e) => (typeof e.step === 'string' && e.step ? e.step : null);
const SPAWN_STEP_RE = /spawn/i;
const isSpawnFailure = (e) => e.kind === 'undelivered' || (e.kind === 'escalated' && SPAWN_STEP_RE.test(String(e.step || '')));

function ticketRow(t, w) {
  const evs = eventsOf(t).filter((e) => num(e.at) !== null);
  const inWin = (ms) => ms !== null && ms >= w.since && ms < w.until;
  const won = evs.filter((e) => inWin(e.at));
  const opened = num(t.openedAt);
  if (!won.length && !inWin(opened)) return null;
  const of = (kind) => evs.filter((e) => e.kind === kind);
  const has = (kind) => won.some((e) => e.kind === kind);
  const count = (pred) => won.filter(pred).length;
  const merges = of('merged').filter((e) => typeof e.sha === 'string' && e.sha);
  const accepts = of('accept');
  const closeAt = accepts.length ? accepts[accepts.length - 1].at : num(t.closedAt);
  const cancels = of('cancel');
  const verdicts = of('verdict');
  const rejects = of('reject');
  const dones = of('done');
  const rounds = verdicts.length;
  const flags = {
    filed: of('add').length ? has('add') : inWin(opened),
    merged: has('merged'),
    done: t.state === 'done' && !merges.length && inWin(closeAt),
    cancelled: has('cancel') || (t.state === 'cancelled' && !cancels.length && inWin(num(t.closedAt))),
    escalated: has('escalated'),
    'merge-failed': has('merge-failed'),
    held: has('verify-hold'),
    parked: has('restart-park'),
    'spawn-failed': won.some(isSpawnFailure),
    rejected: has('reject'),
    reworked: rounds >= 2,
  };
  const events = {
    mergeFailures: count((e) => e.kind === 'merge-failed'),
    holds: count((e) => e.kind === 'verify-hold'),
    parks: count((e) => e.kind === 'restart-park'),
    spawnFailures: count(isSpawnFailure),
  };
  const last = Math.max(won.length ? won[won.length - 1].at : -Infinity, inWin(opened) ? opened : -Infinity);
  const row = {
    id: t.id,
    title: firstLine(wholeTitle(t), TITLE_CHARS) || '(untitled)',
    role: typeof t.role === 'string' && t.role ? t.role : null,
    state: typeof t.state === 'string' ? t.state : null,
  };
  if (opened !== null) row.filed_at = isoMinute(opened);
  if (dones.length) row.done_at = isoMinute(dones[dones.length - 1].at);
  if (t.state === 'cancelled') row.cancelled_at = isoMinute(cancels.length ? cancels[cancels.length - 1].at : num(t.closedAt));
  else if (t.state !== 'open' && num(t.closedAt) !== null) row.closed_at = isoMinute(num(t.closedAt));
  if (merges.length) {
    row.merged_at = isoMinute(merges[merges.length - 1].at);
    row.merge_sha = merges[merges.length - 1].sha.slice(0, SHA_CHARS);
  }
  const lists = {
    reviews: verdicts.map((e) => reviewOf(t, e, rejects, ROW_ROUND)),
    rejects: rejects.filter((e) => e.cause !== REVIEW_CAUSE).map((e) => ({ rejected_at: isoMinute(e.at), by: typeof e.by === 'string' ? e.by : null, why: rejectReason(t, e) })),
    escalations: of('escalated').map((e) => ({ escalated_at: isoMinute(e.at), step: stepOf(e) })),
    merge_failures: of('merge-failed').map((e) => ({ failed_at: isoMinute(e.at), step: stepOf(e) })),
    holds: of('verify-hold').map((e) => ({ held_at: isoMinute(e.at), step: stepOf(e) })),
    parks: of('restart-park').map((e) => ({ parked_at: isoMinute(e.at) })),
    spawn_failures: evs.filter(isSpawnFailure).map((e) => ({ failed_at: isoMinute(e.at), step: e.kind === 'undelivered' ? 'dispatch' : stepOf(e) })),
  };
  for (const [k, v] of Object.entries(lists)) if (v.length) row[k] = v;
  if (cancels.length) row.cancel = firstLine(cancels[cancels.length - 1].reason, REASON_CHARS) || null;
  return { row, flags, events, last, title: wholeTitle(t) || '(untitled)' };
}

const ALARMS = ['escalations', 'merge_failures', 'holds', 'parks', 'spawn_failures'];

function tier(row) {
  if (ALARMS.some((k) => row[k])) return 0;
  if (row.state === 'cancelled') return 1;
  if ((row.reviews || []).length >= 2) return 2;
  return 3;
}

const COUNT_OF_FLAG = Object.freeze({
  filed: 'filed', merged: 'merged', done: 'doneWithoutMerge', cancelled: 'cancelled', escalated: 'escalated',
  'merge-failed': 'mergeFailed', held: 'held', parked: 'parked', 'spawn-failed': 'spawnFailed', rejected: 'rejected',
});

function activityOf(tickets, { team = null, since, until, kind = null, after = null, costs = null } = {}, nowMs = Date.now()) {
  const w = parseWindow({ since, until }, nowMs);
  if (w.error) return { error: w.error };
  if (kind !== null && kind !== undefined && !KINDS.includes(kind)) return { error: `kind must be one of ${KINDS.join(', ')}` };
  if (after !== null && after !== undefined && !AFTER_RE.test(String(after))) return { error: 'after is not a cursor this read gave' };
  const list = (Array.isArray(tickets) ? tickets : []).filter((t) => t && typeof t.id === 'string' && (team === null || !t.team || t.team === team));
  const counts = { filed: 0, merged: 0, doneWithoutMerge: 0, cancelled: 0, escalated: 0, mergeFailed: 0, held: 0, parked: 0, spawnFailed: 0, rejected: 0, openNow: 0, mergeFailures: 0, holds: 0, parks: 0, spawnFailures: 0 };
  const hits = [];
  for (const t of list) {
    if (t.state === 'open') counts.openNow += 1;
    const r = ticketRow(t, w);
    if (!r) continue;
    for (const [flag, key] of Object.entries(COUNT_OF_FLAG)) if (r.flags[flag]) counts[key] += 1;
    for (const [key, n] of Object.entries(r.events)) counts[key] += n;
    if (!kind || r.flags[kind]) hits.push(r);
  }
  hits.sort((a, b) => (tier(a.row) - tier(b.row)) || (b.last - a.last) || (idNum(b.row.id) - idNum(a.row.id)));
  const start = after === null || after === undefined ? 0 : Number(after);
  const fullBytes = (h) => Buffer.byteLength(JSON.stringify(h.row)) + 1;
  const sum = (list, size) => list.reduce((a, h) => a + size(h), 0);
  let mode = 'full';
  let titleChars = null;
  let shape = (h) => h.row;
  let size = fullBytes;
  let budget = ROWS_MAX_BYTES;
  if (sum(hits, fullBytes) > ROWS_MAX_BYTES) {
    const usdOf = (id) => (costs && typeof costs.get === 'function' && Number.isFinite(costs.get(id)) ? costs.get(id) : null);
    const compactRow = (h) => ({ id: h.row.id, outcome: h.row.merge_sha ? 'merged' : h.row.state || '?', rounds: (h.row.reviews || []).length, usd: usdOf(h.row.id), title: firstLine(h.title, COMPACT_TITLE_CHARS) || '(untitled)' });
    mode = 'compact';
    budget = COMPACT_MAX_BYTES;
    titleChars = COMPACT_TITLE_CHARS;
    shape = compactRow;
    size = (h) => Buffer.byteLength(compactLine(compactRow(h))) + 1;
  }
  const rows = [];
  let used = 0;
  for (const h of hits.slice(start)) {
    const n = size(h);
    if (rows.length && used + n > budget) break;
    rows.push(shape(h));
    used += n;
  }
  const truncated = start + rows.length < hits.length;
  return {
    team,
    since: iso(w.since),
    until: iso(w.until),
    kind: kind || null,
    counts,
    total: hits.length,
    from: start,
    mode,
    title_chars: titleChars,
    rows,
    truncated,
    next: truncated ? String(start + rows.length) : null,
  };
}

const usdText = (v) => (Number.isFinite(v) ? v.toFixed(v < 10 ? 1 : 0) : '-');

function compactLine(r) {
  return `${r.id} ${r.outcome} r${Number(r.rounds) || 0} ${usdText(r.usd)} ${r.title}`;
}

function ticketCosts(ledgerRows) {
  const hand = new Map();
  const reviews = new Map();
  for (const r of Array.isArray(ledgerRows) ? ledgerRows : []) {
    if (!r || typeof r.ticket !== 'string' || num(r.usd) === null) continue;
    if (r.kind === 'review') reviews.set(r.ticket, round6((reviews.get(r.ticket) || 0) + r.usd));
    else if (r.kind === 'ticket' && r.attribution !== 'seat-lifetime') {
      const prev = hand.get(r.ticket);
      if (!prev || (num(r.at) ?? -Infinity) >= (num(prev.at) ?? -Infinity)) hand.set(r.ticket, r);
    }
  }
  const out = new Map();
  for (const id of new Set([...hand.keys(), ...reviews.keys()])) out.set(id, round6((hand.has(id) ? hand.get(id).usd : 0) + (reviews.get(id) || 0)));
  return out;
}

const round6 = (v) => Math.round(v * 1e6) / 1e6;

function costOf(ledgerRows, { team = null, since, until } = {}, nowMs = Date.now()) {
  const w = parseWindow({ since, until }, nowMs);
  if (w.error) return { error: w.error };
  const rows = (Array.isArray(ledgerRows) ? ledgerRows : []).filter((r) => r && typeof r === 'object' && num(r.at) !== null && (team === null || !r.team || r.team === team));
  const inWin = (r) => r.at >= w.since && r.at < w.until;
  const usd = { tickets: 0, reviews: 0, seats: 0, total: 0 };
  const counts = { tickets: 0, reviews: 0, seats: 0, unattributed: 0, unpriced: 0 };
  const byTicket = new Map();
  const add = (id, v) => { if (id) byTicket.set(id, round6((byTicket.get(id) || 0) + v)); };
  const before = new Map();
  const latest = new Map();
  for (const r of rows) {
    if (r.kind !== 'ticket' || !r.ticket) continue;
    const into = r.at < w.since ? before : inWin(r) ? latest : null;
    if (!into) continue;
    const prev = into.get(r.ticket);
    if (!prev || r.at >= prev.at) into.set(r.ticket, r);
  }
  for (const [id, r] of latest) {
    counts.tickets += 1;
    const v = num(r.usd);
    if (v === null || r.attribution === 'seat-lifetime') { counts.unattributed += 1; continue; }
    const base = before.get(id);
    const grew = round6(Math.max(0, v - (base && base.attribution !== 'seat-lifetime' ? num(base.usd) || 0 : 0)));
    usd.tickets = round6(usd.tickets + grew);
    add(id, grew);
  }
  for (const r of rows) {
    if (!inWin(r)) continue;
    const v = num(r.usd);
    if (r.kind === 'review') {
      counts.reviews += 1;
      if (v === null) { counts.unpriced += 1; continue; }
      usd.reviews = round6(usd.reviews + v);
      add(r.ticket, v);
    } else if (r.kind === 'seat') {
      counts.seats += 1;
      if (v === null) { counts.unpriced += 1; continue; }
      usd.seats = round6(usd.seats + v);
    }
  }
  usd.total = round6(usd.tickets + usd.reviews + usd.seats);
  const top = [...byTicket].sort((a, b) => (b[1] - a[1]) || (idNum(b[0]) - idNum(a[0]))).slice(0, TOP_TICKETS).map(([ticket, v]) => ({ ticket, usd: v }));
  return { team, since: iso(w.since), until: iso(w.until), usd, counts, top };
}

function createTeamReads({ ticketsStore, loadManifest, teamsDir = null, fs, path, execFile = null, now = Date.now, handoffJournal = null, registryRoot = null, bornOf = null, savedNotesOf = null }) {
  const manifestOf = (team) => {
    if (typeof team !== 'string' || !team) return null;
    try { return loadManifest(team) || null; } catch { return null; }
  };

  function activity({ team, since, until, kind, after } = {}) {
    const m = manifestOf(team);
    if (!m || typeof m.root !== 'string') return { ok: false, code: 'not found', error: 'Team not found' };
    let tickets;
    try { tickets = ticketsStore.withArchive(m.root, ticketsStore.read(m.root)); } catch (e) { return { ok: false, code: 'error', error: `the board could not be read: ${(e && e.message) || e}` }; }
    let byTicket = null;
    const costs = {
      get: (id) => {
        if (!byTicket) {
          let text = '';
          try { text = teamsDir ? fs.readFileSync(path.join(teamsDir, team, TEAM_LEDGER_FILE), 'utf8') : ''; } catch { text = ''; }
          byTicket = ticketCosts(parseTeamLedger(text).rows);
        }
        return byTicket.has(id) ? byTicket.get(id) : null;
      },
    };
    const out = activityOf(tickets, { team, since, until, kind, after, costs }, now());
    return out.error ? { ok: false, code: 'invalid', error: out.error } : { ok: true, value: out };
  }

  function cost({ team, since, until } = {}) {
    if (!manifestOf(team)) return { ok: false, code: 'not found', error: 'Team not found' };
    if (!teamsDir) return { ok: false, code: 'error', error: 'no team directory is wired here' };
    let text = '';
    try { text = fs.readFileSync(path.join(teamsDir, team, TEAM_LEDGER_FILE), 'utf8'); } catch (e) {
      if (!e || e.code !== 'ENOENT') return { ok: false, code: 'error', error: `the cost file could not be read: ${(e && e.message) || e}` };
    }
    const parsed = parseTeamLedger(text);
    const out = costOf(parsed.rows, { team, since, until }, now());
    return out.error ? { ok: false, code: 'invalid', error: out.error } : { ok: true, value: { ...out, malformed: parsed.malformed } };
  }

  function tagList(root) {
    return new Promise((resolve) => {
      if (typeof execFile !== 'function') { resolve({ why: RELEASES_NONE.runner }); return; }
      try {
        execFile('git', [...RELEASE_TAG_ARGS], { cwd: root, timeout: RELEASE_GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
          if (!err) { resolve({ out: String(stdout) }); return; }
          const said = `${err.message || ''} ${stderr || ''}`;
          if (err.killed || err.signal) resolve({ why: RELEASES_NONE.timeout });
          else if (err.code === 'ENOENT' || /not a git repository/i.test(said)) resolve({ why: RELEASES_NONE.checkout });
          else resolve({ why: RELEASES_NONE.failed });
        });
      } catch { resolve({ why: RELEASES_NONE.failed }); }
    });
  }

  async function releases({ team, since, until, after } = {}) {
    const m = manifestOf(team);
    if (!m) return { ok: false, code: 'not found', error: 'Team not found' };
    const out = releasesOf(null, { team, since, until, after }, now());
    if (out.error) return { ok: false, code: 'invalid', error: out.error };
    if (typeof m.root !== 'string' || !m.root) return { ok: true, value: { ...out, none: RELEASES_NONE.noRoot } };
    const r = await tagList(m.root);
    if (r.why) return { ok: true, value: { ...out, none: r.why } };
    let tickets = [];
    try { tickets = ticketsStore.withArchive(m.root, ticketsStore.read(m.root)); } catch { tickets = []; }
    let changelog = null;
    try { changelog = fs.readFileSync(path.join(m.root, 'CHANGELOG.md'), 'utf8'); } catch { changelog = null; }
    const own = (Array.isArray(tickets) ? tickets : []).filter((t) => t && (!t.team || t.team === team));
    return { ok: true, value: releasesOf(r.out, { team, since, until, after, contents: { tickets: own, changelog } }, now()) };
  }

  const leadOf = (m) => (typeof m.lead === 'string' && m.lead ? m.lead : null);

  function bornNow(seat) {
    try { return typeof bornOf === 'function' ? bornOf(seat) : null; } catch { return null; }
  }

  function brief({ team, back = 0 } = {}) {
    const m = manifestOf(team);
    if (!m) return { ok: false, code: 'not found', error: 'Team not found' };
    if (!Number.isInteger(back) || back < 0 || back > BRIEF_BACK_MAX) return { ok: false, code: 'invalid', error: `back must be an integer from 0 to ${BRIEF_BACK_MAX}` };
    const lead = leadOf(m);
    const none = (why, seen = { leftOut: 0, skipped: 0 }) => ({ ok: true, value: { team, lead, none: why, ...seen } });
    if (!lead) return none(BRIEF_NONE.lead);
    if (!handoffJournal || !registryRoot) return none(BRIEF_NONE.journal);
    const isOwn = (e) => e.team === team && e.seat === lead;
    let got = handoffJournal.newest({ root: registryRoot, seat: lead, limit: back + 1 + BRIEF_OLDER_MAX });
    if (!got.entries.every(isOwn)) got = handoffJournal.newest({ root: registryRoot, seat: lead });
    const own = got.entries.filter(isOwn);
    const seen = { leftOut: got.entries.length - own.length, skipped: got.skipped };
    if (!own.length) return none(BRIEF_NONE.note, seen);
    const e = own[back];
    if (!e) return none(BRIEF_NONE.back(own.length, back), seen);
    const { body, cut } = headBytes(e.body, BRIEF_BODY_BYTES);
    const born = bornNow(lead);
    return {
      ok: true,
      value: {
        team, lead, at: e.at, kind: e.kind, bytes: e.bytes, body, cut,
        earlierSeat: Number.isFinite(born) && e.born !== born,
        older: own.slice(back + 1, back + 1 + BRIEF_OLDER_MAX).map((x) => ({ at: x.at, kind: x.kind, bytes: x.bytes })),
        ...seen,
      },
    };
  }

  function lastNote({ team } = {}) {
    const m = manifestOf(team);
    const lead = m && leadOf(m);
    if (!lead || !handoffJournal || !registryRoot) return null;
    const last = handoffJournal.latest({ root: registryRoot, seat: lead });
    return last && { lead, ...last };
  }

  function notes({ team, words, pinned } = {}) {
    const m = manifestOf(team);
    if (!m) return { ok: false, code: 'not found', error: 'Team not found' };
    const lead = leadOf(m);
    const none = (why, saved = 0) => ({ ok: true, value: { team, lead, none: why, saved } });
    if (!lead) return none(NOTES_NONE.lead);
    if (typeof savedNotesOf !== 'function') return none(NOTES_NONE.source);
    const listed = savedNotesOf(lead);
    const units = (Array.isArray(listed) ? listed : []).map(savedNote).sort((a, b) => b.ms - a.ms);
    if (!units.length) return none(NOTES_NONE.unit);
    const needle = typeof words === 'string' ? words.trim().toLowerCase() : '';
    const kept = units.filter((u) => (pinned !== true || u.pinned)
      && (!needle || [u.scope, u.tags, u.body].some((x) => x.toLowerCase().includes(needle))));
    if (!kept.length) return none(NOTES_NONE.match, units.length);
    return {
      ok: true,
      value: {
        team, lead, saved: units.length, matched: kept.length, narrowed: !!needle || pinned === true,
        units: kept.slice(0, NOTES_SHOWN).map((u) => {
          const scope = headBytes(u.scope, NOTES_LABEL_BYTES);
          const tags = headBytes(u.tags, NOTES_LABEL_BYTES);
          const body = headBytes(u.body, NOTES_BODY_BYTES);
          return { at: u.at, id: u.id, pinned: u.pinned, scope: scope.body, tags: tags.body, body: body.body, cut: { scope: scope.cut, tags: tags.cut, body: body.cut } };
        }),
      },
    };
  }

  return { activity, cost, releases, brief, lastNote, notes };
}

const NOTES_SHOWN = 12;
const NOTES_BODY_BYTES = 1500;
const NOTES_LABEL_BYTES = 200;
const NOTES_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T|$)/;
const NOTES_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const NOTES_NONE = Object.freeze({
  lead: 'the team has no lead',
  source: 'this process has no source of saved notes',
  unit: 'no saved note was found under the name of the present lead',
  match: 'no saved note matches what was asked for',
});
const scrubbed = (v) => maskBareTokens(maskSecrets(String(v == null ? '' : v)));

function savedNote(u) {
  const ms = typeof u.learned_at === 'string' && NOTES_DATE_RE.test(u.learned_at) ? Date.parse(u.learned_at) : NaN;
  const dated = Number.isFinite(ms);
  const id = typeof u.id === 'string' && NOTES_ID_RE.test(u.id) && !/operator/i.test(u.id) && scrubbed(u.id) === u.id ? u.id : null;
  return {
    ms: dated ? ms : -Number.MAX_VALUE, at: dated ? new Date(ms).toISOString() : null, id,
    pinned: u.pinned === true || u.operatorPinned === true, scope: scrubbed(u.scope), tags: scrubbed(u.tags), body: scrubbed(u.body),
  };
}

const BRIEF_BACK_MAX = 5;
const BRIEF_OLDER_MAX = 5;
const BRIEF_BODY_BYTES = 24576;
const BRIEF_NONE = Object.freeze({
  lead: 'the team has no lead',
  note: 'no note is kept yet: Clodex began to keep these notes with the version that added this read, or the lead handed off without a text',
  journal: 'this process has no journal of handoff notes',
  back: (n, back) => `only ${n} note${n === 1 ? ' is' : 's are'} kept, so there is none ${back} before the newest`,
});

function headBytes(text, cap) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= cap) return { body: text, cut: 0 };
  let end = cap;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { body: buf.subarray(0, end).toString('utf8'), cut: buf.length - end };
}

const RELEASE_TAG_ARGS = Object.freeze(['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)%00%(creatordate:unix)%00%(*subject)%00%(subject)', 'refs/tags']);

function mergedTickets(tickets) {
  const out = [];
  for (const t of Array.isArray(tickets) ? tickets : []) {
    if (!t || typeof t.id !== 'string') continue;
    const merges = eventsOf(t).filter((e) => e.kind === 'merged' && num(e.at) !== null);
    if (!merges.length) continue;
    out.push({ id: t.id, at: merges[merges.length - 1].at, title: firstLine(wholeTitle(t), COMPACT_TITLE_CHARS) || '(untitled)' });
  }
  return out.sort((a, b) => (b.at - a.at) || (idNum(b.id) - idNum(a.id)));
}

function changelogBullets(text) {
  if (typeof text !== 'string') return null;
  const out = new Map();
  let key = null;
  for (const line of text.split('\n')) {
    const h = /^## (\d+\.\d+\.\d+)\b/.exec(line);
    if (h) { key = h[1]; out.set(key, 0); continue; }
    if (/^## /.test(line)) { key = null; continue; }
    if (key && /^- /.test(line)) out.set(key, out.get(key) + 1);
  }
  return out;
}

function releasesOf(gitOut, { team = null, since, until, after = null, contents = null } = {}, nowMs = Date.now()) {
  const w = parseWindow({ since, until }, nowMs);
  if (w.error) return { error: w.error };
  if (after !== null && after !== undefined && !AFTER_RE.test(String(after))) return { error: 'after is not a cursor this read gave' };
  const start = after === null || after === undefined ? 0 : Number(after);
  const head = { team, since: iso(w.since), until: iso(w.until), tags: [], total: 0, from: start, capped: false, next: null, none: null };
  if (gitOut === null) return head;
  const all = [];
  for (const line of String(gitOut).split('\n')) {
    const [tag, unix, peeled, own] = line.split('\0');
    if (!RELEASE_TAG_RE.test(tag || '')) continue;
    const at = Number(unix) * 1000;
    if (Number.isFinite(at)) all.push({ tag, at, subject: firstLine(peeled || own || '', SUBJECT_CHARS) });
  }
  if (!all.length) return { ...head, none: RELEASES_NONE.noTags };
  all.sort((a, b) => b.at - a.at);
  const hit = all.filter((x) => x.at >= w.since && x.at < w.until);
  const merges = contents ? mergedTickets(contents.tickets) : null;
  const sections = contents ? changelogBullets(contents.changelog) : null;
  let room = RELEASE_TICKET_BYTES;
  const tags = hit.slice(start, start + RELEASES_MAX).map((x) => {
    const row = { tag: x.tag, tagged_at: isoSecond(x.at), subject: x.subject };
    if (!merges) return row;
    const prev = all[all.indexOf(x) + 1];
    const mine = merges.filter((m) => m.at <= x.at && (!prev || m.at > prev.at));
    const listed = [];
    for (const m of mine.slice(0, RELEASE_TICKETS_MAX)) {
      const n = Buffer.byteLength(m.id) + Buffer.byteLength(m.title) + 8;
      if (n > room) break;
      listed.push({ id: m.id, title: m.title });
      room -= n;
    }
    const key = x.tag.slice(1);
    return { ...row, previous_tag: prev ? prev.tag : null, merged_total: mine.length, merged: listed, changelog_bullets: sections && sections.has(key) ? sections.get(key) : null };
  });
  const capped = start + tags.length < hit.length;
  return {
    ...head,
    tags,
    total: hit.length,
    capped,
    next: capped ? String(start + tags.length) : null,
  };
}

module.exports = { createTeamReads, activityOf, compactLine, ticketCosts, costOf, releasesOf, reviewRounds, leadRejects, parseWindow, KINDS, WINDOW_ERRORS, ROWS_MAX_BYTES, COMPACT_MAX_BYTES, COMPACT_TITLE_CHARS, MAX_WINDOW_MS, DEFAULT_WINDOW_MS, RELEASES_MAX, RELEASE_TICKETS_MAX, RELEASES_NONE, RELEASE_TAG_ARGS, REASON_NOT_KEPT, BRIEF_NONE, BRIEF_BODY_BYTES, NOTES_NONE, NOTES_SHOWN, NOTES_BODY_BYTES, NOTES_LABEL_BYTES };
