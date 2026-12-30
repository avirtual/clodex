'use strict';

// team-cost.js — cost attribution, per ticket and per team. A leaf: no git, no
// electron, and no file is read — the team ledger's reader takes an injected
// readFile. Every function but resolveTaskDir is a projection of what it is handed.
//
// Exists because the redesign's governing claim is cost-at-equal-quality, and
// a claim measured only AFTER the change is narrative. The baseline has to be
// collectable before the resolver and the packer land.
//
// Keep the requires to node builtins and pure leaves: the whole point of this
// module is that the rollup shapes are testable without booting an Electron
// main process.

const fs = require('fs');
const path = require('path');
const { confineOrThrow } = require('./path-confine');

// The wire label is a SINGLE path segment on the proxy route
// (`/agent/<label>/anthropic`), so the `<team>/<ticket>/<role>` of the design
// cannot be spelled with slashes: wire/route.js's AGENT_RE admits only
// [a-zA-Z0-9._-] and stops at the first `/`. Dots carry the hierarchy instead.
const LABEL_SEP = '.';
// `clodex-<label>-<8 hex>` is what proxy-util mints around this, and the whole
// id must survive the 64-char route cap: 7 prefix + 1 + 8 = 16 taken.
const MAX_LABEL = 48;

function sanitizePart(s) {
  const out = String(s == null ? '' : s).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return out;
}

// Truncation drops from the LEFT (the team, the most redundant part) rather
// than the right: a label cut to `clodex.t293` loses the role, which is the
// field the rollup groups by, while one cut to `293.hand` still attributes.
function clampLabel(label) {
  if (label.length <= MAX_LABEL) return label;
  return label.slice(label.length - MAX_LABEL).replace(/^[.\-_]+/, '');
}

// `<team>.<ticket-id>.<role>` — the ticket seat's wire label.
function wireLabelFor({ team, ticketId, role }) {
  const parts = [sanitizePart(team), sanitizePart(ticketId), sanitizePart(role)].filter(Boolean);
  if (!parts.length) return null;
  return clampLabel(parts.join(LABEL_SEP));
}

// `<team>.<ticket-id>.review-r<N>` — a reviewer spawn. The round is what makes
// two reviews of the same ticket separable in the rollup; without it round 2's
// spend lands on round 1's label and the cache-ordering claim becomes
// unmeasurable.
function reviewWireLabelFor({ team, ticketId, round }) {
  const n = Number(round);
  const r = Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
  const parts = [sanitizePart(team), sanitizePart(ticketId), `review-r${r}`].filter(Boolean);
  return clampLabel(parts.join(LABEL_SEP));
}

// A review is NOT ticket-scoped in the code: [agent:team-review] takes free
// text, and no field on the reviewer seat links it to a ticket. So the ticket
// id is recovered from the scope prose, which is where the lead in practice
// names it ("review t289's diff"). Absent one the label degrades to
// `<team>.review-r<N>` rather than inventing an id — a wrong ticket id would
// silently bill one ticket's review to another, which is worse than a review
// that rolls up only team-wide.
function ticketIdFromScope(scope) {
  const m = /\bt(\d+)\b/i.exec(String(scope == null ? '' : scope));
  return m ? `t${m[1]}` : null;
}

// A ticket's `taskDir` is the first line of an AGENT-WRITTEN spec, captured
// verbatim by tickets-store extractTaskDir — so it arrives in any shape an agent
// wrote, relative, tilde-prefixed or absolute, and is never trusted as a path.
// A writer that trusts the field mkdir -p's a literal `~` directory under the
// process cwd, silently, and the artifact never reaches the task dir at all.
//
// Two hazards, both handled here rather than at the write:
//  - shape: `~` must expand and a bare `tasks/…` must resolve against the
//    project's artifact dir (clodex-paths projectDirFor), never against cwd.
//  - containment: the charset extractTaskDir admits includes `.`, so
//    `tasks/../../..` parses fine. This is the first path derived from that
//    text that Clodex WRITES to, so it is confined positively — segment by
//    segment through path-confine, which is the same primitive the stores use
//    and cannot be walked around by a spelling nobody anticipated.
// Returns the resolved absolute dir, or null when it cannot be placed.
// Throws only on an escaping path — a caller treats that as "do not write".
function resolveTaskDir({ taskDir, projectDir, projectsRoot, homedir, workRoot = null }) {
  const raw = String(taskDir == null ? '' : taskDir).trim();
  if (!raw) return null;
  let abs;
  if (raw === '~' || raw.startsWith('~/')) {
    if (!homedir) return null;
    abs = fromWorkRoot(raw, path.join(homedir, raw.slice(1)), projectsRoot, workRoot);
  } else if (path.isAbsolute(raw)) {
    abs = fromWorkRoot(raw, raw, projectsRoot, workRoot);
  } else {
    if (!projectDir) return null;
    abs = path.join(projectDir, raw);
  }
  abs = stripFileTail(path.resolve(abs));
  if (!projectsRoot) return null;
  return fileParentDir(projectsRoot, confineUnder(projectsRoot, abs), workRoot);
}

function fromWorkRoot(raw, abs, projectsRoot, workRoot) {
  if (!workRoot || !projectsRoot || raw.split(path.sep).includes('..')) return abs;
  const segs = path.relative(workRoot, path.resolve(abs)).split(path.sep);
  return segs.length < 2 || segs[0] === '..' ? abs : path.join(projectsRoot, ...segs);
}

function fileParentDir(root, p, workRoot) {
  const segs = path.relative(path.resolve(root), p).split(path.sep);
  const i = segs.indexOf('tasks');
  if (i < 0 || segs.length - i < 3) return p;
  const seatSide = (n) => path.join(workRoot, ...segs.slice(0, n));
  try {
    if (workRoot && segs.some((_, n) => n > 0 && !fs.lstatSync(seatSide(n)).isDirectory())) return p;
    if (!fs.lstatSync(workRoot ? seatSide(segs.length) : p).isFile()) return p;
  } catch (_) {
    return p;
  }
  return path.dirname(p);
}

// A lead routinely writes the SPEC file as the task pointer
// (`…/tasks/wire-off/SPEC.md`), and pointers routinely carry a tail past the
// task name or a trailing slash. ensureDir on those either throws
// (the file exists) or mints a directory named `SPEC.md`, so a file-shaped last
// segment is dropped. Only when something remains under `tasks/`: a task dir
// legitimately named `foo.bar` at the top level is kept, because guessing wrong
// there would place the artifact outside the task's dir entirely.
//
// The extension list is CLOSED, not "any short alnum tail": a dir named
// `round.2` or `v2.beta` is a directory, and eating its last level writes the
// artifact one level up where nothing looks for it. Only what a lead actually
// names a spec with. Widen it by adding an extension, never by loosening it
// back to a charset.
const FILE_TAIL_RE = /\.(?:md|json|txt|log|patch|diff)$/i;
function stripFileTail(p) {
  const parts = p.split(path.sep);
  const i = parts.lastIndexOf('tasks');
  if (i < 0 || parts.length - i < 3) return p;
  if (!FILE_TAIL_RE.test(parts[parts.length - 1])) return p;
  return parts.slice(0, -1).join(path.sep);
}

// path-confine admits ONE segment; a task dir is `tasks/<name>[/…]`. Walking
// the relative path segment by segment gives exact subtree containment out of
// the existing primitive: a target outside the root produces leading `..`
// segments, and each one fails the direct-child test at the step that
// introduces it. An empty relative path is the root ITSELF, which is not a task
// dir — writing COST.json there would drop it into the projects root.
function confineUnder(root, target) {
  const base = path.resolve(root);
  const rel = path.relative(base, path.resolve(target));
  if (!rel) throw new Error(`invalid taskDir: ${base} is not a task dir`);
  let cur = base;
  for (const seg of rel.split(path.sep)) cur = confineOrThrow(cur, seg, 'taskDir segment');
  return cur;
}

function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

// Sum the per-session ledger across the seat's session history.
//
// `known` is reported rather than hidden for the same reason session-info.js
// reports it: wire-totals.json keeps only the newest 500 sessions, so an old
// seat's earliest spend is genuinely gone and a total that silently omitted it
// would read as authoritative. For a ticket seat — minted, used, closed — known
// should equal total, and a shortfall is the signal that the rollup is a floor.
//
// `live` overrides the file's row for `currentId`, for the reason session-info's
// sumAgentCost takes the same pair: wire-totals.json is written on a 1s debounce
// (wire-telemetry `_scheduleSave`), so at any moment reachable from an intent
// handler the file trails the in-process ledger by the turn that just ended. A
// rollup taken at a seat's LAST turn — which is what a review close is — would
// otherwise omit its most expensive turn every single time, and the shortfall
// would be invisible because `known` counts the id, not its freshness.
//
// `live` is a wire-totals ROW (`{cost, requests, inputTokens, …}`), not a
// WireTelemetry payload — those nest cost under `cost.usd` and tokens under
// `tokens.input`, and handing one straight in reads every field as absent and
// contributes a silent zero. The caller converts; this stays a projection of
// one shape.
function sumSessions(totals, sessionIds, { currentId = null, live = null } = {}) {
  const sessions = (totals && totals.sessions) || {};
  const out = {
    usd: 0, requests: 0, turns: 0, refusals: 0, unpricedRequests: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    known: 0, total: Array.isArray(sessionIds) ? sessionIds.length : 0,
    tokensKnown: 0,
  };
  for (const sid of (sessionIds || [])) {
    const v = (live && currentId && sid === currentId) ? live : sessions[sid];
    if (!v) continue;
    out.known++;
    // Counted separately from `known` because the token fields were added to
    // wire-totals.json by this ticket: every row written before it has a cost
    // but no tokens, num() coerces the absent field to 0, and the sum would
    // read as complete while being a floor. `tokensKnown < known` is the same
    // shortfall signal `known < total` already gives for cost.
    if (typeof v.inputTokens === 'number') out.tokensKnown++;
    out.usd += num(v.cost);
    out.requests += num(v.requests);
    out.turns += num(v.turns);
    out.refusals += num(v.refusals);
    out.unpricedRequests += num(v.unpricedRequests);
    out.inputTokens += num(v.inputTokens);
    out.outputTokens += num(v.outputTokens);
    out.cacheReadTokens += num(v.cacheReadTokens);
    out.cacheWriteTokens += num(v.cacheWriteTokens);
  }
  // round6 mirrors billing.js — summing round6 values keeps them exact.
  out.usd = Math.round(out.usd * 1e6) / 1e6;
  return out;
}

function perSession(totals, sessionIds, { currentId = null, live = null } = {}) {
  const sessions = (totals && totals.sessions) || {};
  const out = {};
  for (const sid of (sessionIds || [])) {
    const v = (live && currentId && sid === currentId) ? live : sessions[sid];
    if (!v) continue;
    out[sid] = {
      usd: round6(num(v.cost)),
      tokens: num(v.inputTokens) + num(v.outputTokens) + num(v.cacheReadTokens) + num(v.cacheWriteTokens),
      requests: num(v.requests),
      turns: num(v.turns),
      unpriced: num(v.unpricedRequests),
    };
  }
  return out;
}

// cache-read / all input the turn was billed for. Separately load-bearing:
// stable-prefix ordering predicts a HIGH fraction on round-2 packed reviews,
// and a low one falsifies it. null (never 0) when no input was
// billed at all — "no data" and "nothing was cached" are different claims.
function cachedFraction({ inputTokens, cacheReadTokens, cacheWriteTokens }) {
  const denom = num(inputTokens) + num(cacheReadTokens) + num(cacheWriteTokens);
  if (denom <= 0) return null;
  return Math.round((num(cacheReadTokens) / denom) * 1e6) / 1e6;
}

const COST_FILE = 'COST.json';
const COST_VERSION = 1;

// The per-ticket rollup written at close. Every argument is already-read data;
// this decides only the shape.
//
// `zeroCommit` is the zero-commit waste counter — a worktree minted for a
// ticket that closed with no commits. It is only meaningful when a tree was
// actually minted, so it is null (not false) for a ticket that never had one:
// counting an un-minted ticket as "not wasted" would dilute the rate the Phase
// 2a isolation decision is graded on.
// `seatResolved: false` says the seat that spent the money could not be found —
// a ticket assigned to a ROLE keeps `assignee: 'hand'`, and no persistence
// record is stored under a role name. The ledger for an unfindable seat is not
// zero, it is UNKNOWN, so every measured field goes null: `known === total === 0`
// otherwise reads as "complete, nothing spent", and a ticket that burned real
// money would be indistinguishable from a free one. That false zero is the
// class this whole artifact exists to prevent.
//
// `attribution` separates resolutions of unequal trust, so a consumer cannot
// average an exact number with an inferred or a polluted one:
//   'seat'          — a seat minted for this ticket. Exact.
//   'role-closer'   — a role ticket closed by a seat minted for it.
//   'seat-lifetime' — resolved, but the seat outlives the ticket: the sum is
//                     its whole life, an upper bound never added to the exact
//                     rows, and not 'unknown', which has no ledger at all.
//   'unknown'       — no seat; the ledger fields are null.
// Unset defaults to 'unknown', never 'seat': a caller that forgot the argument
// resolved nothing, so the failure under-claims rather than publishing a guess.
function costRecord({
  ticket, team, ledger, worktree = null, commits = null, commitsBase = null,
  orphans = null, seatResolved = true, attribution = null, now = Date.now(),
}) {
  const t = ticket || {};
  const openedAt = num(t.openedAt) || null;
  const closedAt = num(t.closedAt) || now;
  const minted = !!(worktree && worktree.path);
  const l = ledger || sumSessions(null, []);
  const measured = (v) => (seatResolved ? v : null);
  return {
    version: COST_VERSION,
    ticket: t.id || null,
    team: team || null,
    role: t.role || null,
    seat: t.assignee || null,
    wireLabel: t.wireLabel || null,
    state: t.state || null,
    openedAt,
    closedAt,
    wallMs: openedAt ? Math.max(0, closedAt - openedAt) : null,
    sessions: {
      ids: l.ids || [], known: l.known, total: l.total,
      tokensKnown: num(l.tokensKnown), seatResolved: !!seatResolved,
      attribution: attribution || 'unknown',
    },
    tokens: {
      input: measured(l.inputTokens),
      output: measured(l.outputTokens),
      cacheRead: measured(l.cacheReadTokens),
      cacheWrite: measured(l.cacheWriteTokens),
      cachedFraction: measured(cachedFraction(l)),
    },
    usd: measured(l.usd),
    requests: measured(l.requests),
    turns: measured(l.turns),
    refusals: measured(l.refusals),
    unpricedRequests: measured(l.unpricedRequests),
    waste: {
      worktreeMinted: minted,
      commits: minted ? commits : null,
      zeroCommit: minted && typeof commits === 'number' ? commits === 0 : null,
      // Which ref the count was taken against. A commit count is only readable
      // next to its base, and the base varies by what the record carried (a
      // mint-time SHA, else a merge-base) — recording it makes a wrong number
      // auditable instead of silently wrong.
      commitsBase: minted ? (commitsBase || null) : null,
      // Fixed slots, present whether or not the sweep ran, so the artifact's
      // schema does not vary by whether git answered. null is "not swept".
      orphanedCheckouts: orphans ? orphans.orphaned : null,
      unclaimedNonMain: orphans ? orphans.unclaimedNonMain : null,
      claimedByArchived: orphans ? orphans.claimedByArchived : null,
    },
  };
}

const REVIEW_COST_FILE = 'REVIEW-COST.jsonl';
const REVIEW_COST_VERSION = 1;

// One review round's spend, captured at review close.
//
// Separate from COST.json rather than a field on it, and the split is the whole
// mechanism: COST.json is written once per ticket at close from the ledger of a
// seat that still has a persistence record, while a reviewer's record is DELETED
// the moment the review ends (kill() on both arms of _handleReviewDone, and
// sweepReviewerGraveyard behind it). By the time the ticket closes there is no
// name left to look the reviewer's sessionIds up under, so the number has to be
// taken at the one instant both the label and the sessionId are still known.
//
// JSONL, one row per round, APPENDED — never a rewritten object. A rejected
// ticket is re-reviewed by a fresh seat under a fresh label, so rounds repeat
// and a whole-file rewrite would have each one clobber the last. Append also
// means a crash between rounds costs the rows not yet written, never the rows
// already there.
//
// `resolved: false` says the seat's ledger could not be read at all, and every
// measured field then goes null rather than zero — the same rule costRecord
// states at length and for the same reason: a review that burned real money must
// never be indistinguishable from a free one. This is the likelier arm here than
// it is for a hand, because a Codex reviewer or a seat whose wire never saw a
// main-line turn has no ledger row to find.
function reviewCostRecord({
  ticket, team, round, seat, wireLabel = null, verdict = null, mustFix = null,
  ledger = null, resolved = true, now = Date.now(),
  template = null, wallMs = null, model = null,
}) {
  const l = ledger || sumSessions(null, []);
  const measured = (v) => (resolved ? v : null);
  const n = Number(round);
  return {
    version: REVIEW_COST_VERSION,
    ticket: ticket || null,
    team: team || null,
    round: Number.isFinite(n) && n > 0 ? Math.floor(n) : null,
    seat: seat || null,
    wireLabel: wireLabel || null,
    verdict: verdict || null,
    // The count, not the prose: the reviewer-efficiency guardrail grades on
    // must-fix count per verdict, and the prose is already durable beside this
    // file in the verdict body. Copying it here would put the same text in two
    // places that drift.
    mustFix: typeof mustFix === 'number' ? mustFix : null,
    template: template || null,
    model: model || null,
    wallMs: (typeof wallMs === 'number' && Number.isFinite(wallMs) && wallMs >= 0)
      ? Math.round(wallMs) : null,
    closedAt: now,
    sessions: {
      ids: l.ids || [], known: l.known, total: l.total,
      tokensKnown: num(l.tokensKnown), resolved: !!resolved,
    },
    tokens: {
      input: measured(l.inputTokens),
      output: measured(l.outputTokens),
      cacheRead: measured(l.cacheReadTokens),
      cacheWrite: measured(l.cacheWriteTokens),
      cachedFraction: measured(cachedFraction(l)),
    },
    usd: measured(l.usd),
    requests: measured(l.requests),
    turns: measured(l.turns),
    refusals: measured(l.refusals),
    unpricedRequests: measured(l.unpricedRequests),
  };
}

// A ticket seat's branch, as _mintTicketSeat spells it: `<ticket-id>` or
// `<ticket-id>-<slug>`.
const TICKET_BRANCH_RE = /^t\d+(-[a-zA-Z0-9._-]+)?$/;

// Waste counter (b): checkouts left behind by the ticket machinery.
//
// SCOPED to the class it grades, and that scoping is the whole correctness
// question. A repo carries the operator's own long-lived trees and other
// tools' (`.claude/worktrees/…`), none of which Clodex minted and none of which
// any persistence record will ever claim — counting those reports a fleet of
// orphans against a clean tree and makes the counter unreadable. So `orphaned`
// counts only trees on a ticket-shaped branch that no live record claims, which
// is exactly the set `78d5a38` was meant to drive to zero.
//
// `unclaimedNonMain` is returned alongside as the unscoped number, so a
// mis-scoped filter cannot hide a real orphan behind a clean count.
//
// A record that ARCHIVED its seat still names the tree, which excluded the
// commonest real leak — record-outlives-seat — from both counters at once. So
// an archived record does not claim: its tree goes to `claimedByArchived`,
// which is the leak's own counter rather than a silence.
//
// `real` is injected (fs.realpathSync at the call site) because git prints
// canonical paths while a record carries the path as created — on macOS
// /tmp vs /private/tmp — and a raw string compare misses the match, reporting
// a live tree as an orphan. Absent, it degrades to path.resolve.
function orphanedCheckouts({ worktrees, records, real = null }) {
  const canon = typeof real === 'function' ? real : ((p) => path.resolve(p));
  const claimed = new Set();
  const archivedClaims = new Set();
  for (const r of (records || [])) {
    if (!r || !r.worktree || !r.worktree.path) continue;
    (r.archivedAt ? archivedClaims : claimed).add(canon(r.worktree.path));
  }
  const orphans = [];
  const unclaimed = [];
  const archived = [];
  for (const w of (worktrees || [])) {
    if (!w || !w.path || w.isMain) continue;
    const p = canon(w.path);
    if (claimed.has(p)) continue;
    if (archivedClaims.has(p)) { archived.push(w.path); continue; }
    unclaimed.push(w.path);
    const branch = String(w.branch || '').replace(/^refs\/heads\//, '');
    if (TICKET_BRANCH_RE.test(branch)) orphans.push(w.path);
  }
  return {
    orphaned: orphans.length,
    orphanedPaths: orphans,
    unclaimedNonMain: unclaimed.length,
    unclaimedPaths: unclaimed,
    claimedByArchived: archived.length,
    claimedByArchivedPaths: archived,
  };
}

const TEAM_LEDGER_FILE = 'cost.jsonl';

function round6(v) { return Math.round(num(v) * 1e6) / 1e6; }

function finite(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }

function totalTokens(t) {
  if (!t || typeof t !== 'object') return null;
  const parts = [t.input, t.output, t.cacheRead, t.cacheWrite];
  if (!parts.some((v) => finite(v) !== null)) return null;
  return parts.reduce((a, v) => a + num(v), 0);
}

function ticketLedgerRow(rec, now = Date.now()) {
  if (!rec || typeof rec !== 'object') return null;
  const s = rec.sessions || {};
  return {
    kind: 'ticket',
    ticket: rec.ticket || null,
    team: rec.team || null,
    role: rec.role || null,
    seat: rec.seat || null,
    attribution: s.attribution || 'unknown',
    sessions: num(s.known),
    tokens: totalTokens(rec.tokens),
    usd: finite(rec.usd),
    requests: finite(rec.requests),
    unpriced: num(rec.unpricedRequests),
    at: now,
  };
}

function reviewLedgerRow(rec, now = Date.now()) {
  if (!rec || typeof rec !== 'object') return null;
  const s = rec.sessions || {};
  return {
    kind: 'review',
    ticket: rec.ticket || null,
    team: rec.team || null,
    round: finite(rec.round),
    seat: rec.seat || null,
    verdict: rec.verdict || null,
    sessions: num(s.known),
    tokens: totalTokens(rec.tokens),
    usd: finite(rec.usd),
    requests: finite(rec.requests),
    unpriced: num(rec.unpricedRequests),
    at: now,
  };
}

function isLegacySeatCursor(cursor) {
  return !!(cursor && typeof cursor === 'object'
    && !(cursor.sessions && typeof cursor.sessions === 'object') && cursor.usd != null);
}

function seatCursorEntry(bySession, createdAt = null, now = Date.now()) {
  const sessions = {};
  for (const [sid, v] of Object.entries(bySession || {})) {
    sessions[sid] = { usd: round6(num(v.usd)), tokens: num(v.tokens), requests: num(v.requests), turns: num(v.turns), unpriced: num(v.unpriced) };
  }
  return { createdAt: createdAt == null ? null : createdAt, sessions, at: now };
}

function seatLedgerRow({ seat, team = null, role = null, sessionId = null, boundary = null, lifetime, cursor = null, createdAt = null, now = Date.now() }) {
  if (!seat || !lifetime || typeof lifetime !== 'object') return null;
  const bySession = (lifetime.bySession && typeof lifetime.bySession === 'object') ? lifetime.bySession : {};
  let usd = 0, tokens = 0, requests = 0, turns = 0, unpriced = 0, to = 0;
  for (const v of Object.values(bySession)) to += num(v.usd);
  to = round6(to);
  if (isLegacySeatCursor(cursor)) {
    to = round6(num(lifetime.usd));
    if (to < num(cursor.usd)) return null;
    usd = round6(to - num(cursor.usd));
    tokens = Math.max(0, num(lifetime.tokens) - num(cursor.tokens));
    requests = Math.max(0, num(lifetime.requests) - num(cursor.requests));
    turns = Math.max(0, num(lifetime.turns) - num(cursor.turns));
    unpriced = Math.max(0, num(lifetime.unpriced) - num(cursor.unpriced));
  } else {
    const fresh = !cursor || typeof cursor !== 'object'
      || (cursor.createdAt == null ? null : cursor.createdAt) !== (createdAt == null ? null : createdAt);
    const booked = (!fresh && cursor.sessions && typeof cursor.sessions === 'object') ? cursor.sessions : {};
    for (const [sid, v] of Object.entries(bySession)) {
      const b = booked[sid] || {};
      usd += Math.max(0, num(v.usd) - num(b.usd));
      tokens += Math.max(0, num(v.tokens) - num(b.tokens));
      requests += Math.max(0, num(v.requests) - num(b.requests));
      turns += Math.max(0, num(v.turns) - num(b.turns));
      unpriced += Math.max(0, num(v.unpriced) - num(b.unpriced));
    }
    usd = round6(usd);
  }
  if (!(usd > 0) && !(tokens > 0)) return null;
  return {
    kind: 'seat',
    seat,
    team: team || null,
    role: role || null,
    sessionId: sessionId || null,
    boundary: boundary || null,
    usd,
    tokens,
    requests,
    turns,
    unpriced,
    from: round6(to - usd),
    to,
    at: now,
  };
}

function parseTeamLedger(text) {
  const rows = [];
  let malformed = 0;
  for (const line of String(text == null ? '' : text).split('\n')) {
    if (!line.trim()) continue;
    let o = null;
    try { o = JSON.parse(line); } catch { malformed++; continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.kind !== 'string') { malformed++; continue; }
    rows.push(o);
  }
  return { rows, malformed };
}

function readTeamLedger(teamDir, { readFile = null } = {}) {
  if (typeof readFile !== 'function') throw new Error('readTeamLedger needs an injected readFile');
  if (!teamDir) return { rows: [], malformed: 0, error: 'no team directory' };
  let text;
  try {
    text = readFile(path.join(teamDir, TEAM_LEDGER_FILE), 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { rows: [], malformed: 0, error: null };
    return { rows: [], malformed: 0, error: (e && e.message) || 'unreadable' };
  }
  return { ...parseTeamLedger(text), error: null };
}

function rollupTeam(rows) {
  const usd = { tickets: 0, reviews: 0, standing: 0, total: 0 };
  const counts = { tickets: 0, reviews: 0, standing: 0, unattributed: 0, unpriced: 0 };
  const unpriced = { requests: 0, byTicket: new Map() };
  const byTicket = new Map();
  const byRole = new Map();
  let since = null;
  const bump = (role, amount) => {
    const key = role || '(no role)';
    byRole.set(key, round6((byRole.get(key) || 0) + amount));
  };
  const entryFor = (id) => {
    if (!id) return null;
    if (!byTicket.has(id)) byTicket.set(id, { hand: null, attribution: null, reviews: [], total: null });
    return byTicket.get(id);
  };
  const atOf = (r) => { const v = finite(r.at); return v === null ? -Infinity : v; };
  const newest = new Map();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || typeof r !== 'object' || r.kind !== 'ticket' || !r.ticket) continue;
    const prev = newest.get(r.ticket);
    if (!prev || atOf(r) >= atOf(prev)) newest.set(r.ticket, r);
  }
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || typeof r !== 'object') continue;
    const at = finite(r.at);
    if (at !== null && (since === null || at < since)) since = at;
    const amount = finite(r.usd);
    const floor = finite(r.unpriced) || 0;
    if (r.kind === 'ticket') {
      if (r.ticket && newest.get(r.ticket) !== r) continue;
      unpriced.requests += floor;
      counts.tickets++;
      const exact = amount !== null && r.attribution !== 'seat-lifetime';
      if (exact) { usd.tickets = round6(usd.tickets + amount); bump(r.role, amount); }
      else counts.unattributed++;
      const e = entryFor(r.ticket);
      if (e) {
        e.hand = exact ? amount : null;
        e.attribution = r.attribution || 'unknown';
        e.requests = finite(r.requests);
        unpriced.byTicket.set(r.ticket, (unpriced.byTicket.get(r.ticket) || 0) + floor);
        e.seat = r.seat || null;
      }
    } else if (r.kind === 'review') {
      counts.reviews++;
      unpriced.requests += floor;
      if (amount !== null) { usd.reviews = round6(usd.reviews + amount); bump('review', amount); }
      else counts.unpriced++;
      const e = entryFor(r.ticket);
      if (e) { e.reviews.push({ round: finite(r.round), usd: amount, verdict: r.verdict || null }); unpriced.byTicket.set(r.ticket, (unpriced.byTicket.get(r.ticket) || 0) + floor); }
    } else if (r.kind === 'seat') {
      counts.standing++;
      unpriced.requests += floor;
      if (amount !== null) { usd.standing = round6(usd.standing + amount); bump(r.role, amount); }
      else counts.unpriced++;
    }
  }
  usd.total = round6(usd.tickets + usd.reviews + usd.standing);
  for (const e of byTicket.values()) {
    const priced = e.reviews.filter((x) => x.usd !== null);
    if (e.hand === null && !priced.length) { e.total = null; continue; }
    e.total = round6(num(e.hand) + priced.reduce((a, x) => a + x.usd, 0));
  }
  return { usd, counts, byTicket, byRole, since, unpriced };
}

module.exports = {
  COST_FILE, COST_VERSION, MAX_LABEL, TICKET_BRANCH_RE,
  REVIEW_COST_FILE, REVIEW_COST_VERSION, TEAM_LEDGER_FILE,
  wireLabelFor, reviewWireLabelFor, ticketIdFromScope, resolveTaskDir,
  sumSessions, perSession, cachedFraction, costRecord, reviewCostRecord, orphanedCheckouts,
  ticketLedgerRow, reviewLedgerRow, seatLedgerRow, seatCursorEntry, isLegacySeatCursor,
  parseTeamLedger, readTeamLedger, rollupTeam,
};
