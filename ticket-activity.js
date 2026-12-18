'use strict';

const { titleLine } = require('./tickets-store');
const { parseTeamLedger, TEAM_LEDGER_FILE } = require('./team-cost');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_MS = DAY_MS;
const MAX_WINDOW_MS = 31 * DAY_MS;
const ROWS_MAX_BYTES = 11 * 1024;
const TITLE_CHARS = 100;
const REASON_CHARS = 160;
const TOP_TICKETS = 5;
const KINDS = Object.freeze(['filed', 'merged', 'done', 'cancelled', 'escalated', 'rejected', 'reworked']);
const AFTER_RE = /^\d{1,9}$/;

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
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const eventsOf = (t) => (Array.isArray(t.events) ? t.events.filter((e) => e && typeof e === 'object' && !Array.isArray(e)) : []);
const idNum = (id) => Number((/(\d+)$/.exec(String(id || '')) || [])[1] || 0);

function firstLine(text, max) {
  const line = String(text == null ? '' : text).split('\n').map((l) => l.trim()).find(Boolean) || '';
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
}

function rejectReason(t, ev) {
  const reasons = Array.isArray(t.reworkReasons) ? t.reworkReasons.filter((r) => r && typeof r === 'object') : [];
  let best = null;
  for (const r of reasons) {
    const d = Math.abs((num(r.at) ?? Infinity) - ev.at);
    if (d <= 60 * 1000 && (!best || d < best.d)) best = { d, r };
  }
  if (best) return firstLine(best.r.reason, REASON_CHARS);
  if (typeof ev.cause === 'string' && ev.cause) return firstLine(ev.cause, REASON_CHARS);
  return null;
}

function ticketRow(t, w) {
  const evs = eventsOf(t).filter((e) => num(e.at) !== null);
  const inWin = (ms) => ms !== null && ms >= w.since && ms < w.until;
  const won = evs.filter((e) => inWin(e.at));
  const opened = num(t.openedAt);
  if (!won.length && !inWin(opened)) return null;
  const of = (kind) => evs.filter((e) => e.kind === kind);
  const has = (kind) => won.some((e) => e.kind === kind);
  const merges = of('merged').filter((e) => typeof e.sha === 'string' && e.sha);
  const accepts = of('accept');
  const closeAt = accepts.length ? accepts[accepts.length - 1].at : num(t.closedAt);
  const cancels = of('cancel');
  const rounds = of('verdict').length;
  const flags = {
    filed: of('add').length ? has('add') : inWin(opened),
    merged: has('merged'),
    done: t.state === 'done' && !merges.length && inWin(closeAt),
    cancelled: has('cancel') || (t.state === 'cancelled' && !cancels.length && inWin(num(t.closedAt))),
    escalated: has('escalated'),
    rejected: has('reject'),
    reworked: rounds >= 2,
  };
  const last = Math.max(won.length ? won[won.length - 1].at : -Infinity, inWin(opened) ? opened : -Infinity);
  const row = {
    id: t.id,
    title: firstLine(t.title || titleLine(t.spec || ''), TITLE_CHARS) || '(untitled)',
    role: typeof t.role === 'string' && t.role ? t.role : null,
    state: typeof t.state === 'string' ? t.state : null,
    closedAt: t.state === 'open' ? null : iso(num(t.closedAt)),
    rounds,
    rejects: of('reject').map((e) => ({ at: iso(e.at), why: rejectReason(t, e) })),
    escalations: of('escalated').map((e) => ({ at: iso(e.at), step: typeof e.step === 'string' && e.step ? e.step : null })),
    cancel: cancels.length ? firstLine(cancels[cancels.length - 1].reason, REASON_CHARS) || null : null,
    merged: merges.length ? merges[merges.length - 1].sha : null,
    last: iso(last),
  };
  return { row, flags, last };
}

function tier(row) {
  if (row.escalations.length) return 0;
  if (row.state === 'cancelled') return 1;
  if (row.rounds >= 2) return 2;
  return 3;
}

function activityOf(tickets, { team = null, since, until, kind = null, after = null } = {}, nowMs = Date.now()) {
  const w = parseWindow({ since, until }, nowMs);
  if (w.error) return { error: w.error };
  if (kind !== null && kind !== undefined && !KINDS.includes(kind)) return { error: `kind must be one of ${KINDS.join(', ')}` };
  if (after !== null && after !== undefined && !AFTER_RE.test(String(after))) return { error: 'after is not a cursor this read gave' };
  const list = (Array.isArray(tickets) ? tickets : []).filter((t) => t && typeof t.id === 'string' && (team === null || !t.team || t.team === team));
  const counts = { filed: 0, merged: 0, doneWithoutMerge: 0, cancelled: 0, escalated: 0, rejected: 0, openNow: 0 };
  const hits = [];
  for (const t of list) {
    if (t.state === 'open') counts.openNow += 1;
    const r = ticketRow(t, w);
    if (!r) continue;
    if (r.flags.filed) counts.filed += 1;
    if (r.flags.merged) counts.merged += 1;
    if (r.flags.done) counts.doneWithoutMerge += 1;
    if (r.flags.cancelled) counts.cancelled += 1;
    if (r.flags.escalated) counts.escalated += 1;
    if (r.flags.rejected) counts.rejected += 1;
    if (!kind || r.flags[kind]) hits.push(r);
  }
  hits.sort((a, b) => (tier(a.row) - tier(b.row)) || (b.last - a.last) || (idNum(b.row.id) - idNum(a.row.id)));
  const start = after === null || after === undefined ? 0 : Number(after);
  const rows = [];
  let used = 0;
  for (const h of hits.slice(start)) {
    const n = Buffer.byteLength(JSON.stringify(h.row)) + 1;
    if (rows.length && used + n > ROWS_MAX_BYTES) break;
    rows.push(h.row);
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
    rows,
    truncated,
    next: truncated ? String(start + rows.length) : null,
  };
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

function createTeamReads({ ticketsStore, loadManifest, teamsDir = null, fs, path, now = Date.now }) {
  const manifestOf = (team) => {
    if (typeof team !== 'string' || !team) return null;
    try { return loadManifest(team) || null; } catch { return null; }
  };

  function activity({ team, since, until, kind, after } = {}) {
    const m = manifestOf(team);
    if (!m || typeof m.root !== 'string') return { ok: false, code: 'not found', error: 'Team not found' };
    let tickets;
    try { tickets = ticketsStore.withArchive(m.root, ticketsStore.read(m.root)); } catch (e) { return { ok: false, code: 'error', error: `the board could not be read: ${(e && e.message) || e}` }; }
    const out = activityOf(tickets, { team, since, until, kind, after }, now());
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

  return { activity, cost };
}

module.exports = { createTeamReads, activityOf, costOf, parseWindow, KINDS, WINDOW_ERRORS, ROWS_MAX_BYTES, MAX_WINDOW_MS, DEFAULT_WINDOW_MS };
