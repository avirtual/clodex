'use strict';
// Run: node --test test/review-verdict-ticket.test.js
//
// t308 §2 — a TICKET's review verdict lands on the ticket record; an ad-hoc
// review's still goes back to whoever asked.
//
// The seam is one field, `reviewTicket`, seeded on the reviewer seat's record by
// the CALLER of [agent:team-review] and read back by [agent:review-done]. Two
// properties carry the whole section, and they pull in opposite directions:
//
//   1. with it, the verdict is written to the ticket (a record survives both the
//      reviewer and the hand dying; a dm survives neither), and
//   2. WITHOUT it nothing changes — `reviewFor` still delivers to the asker.
//
// (2) is the one worth guarding. `reviewFor` was the obvious field to overload,
// and an implementation that repurposed it would satisfy every ticket-shaped
// test in this file while silently swallowing the verdict of every ad-hoc
// review a lead ever asks for. So the no-ticket path is asserted here as its own
// subject, not as a footnote.

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const osReal = require('node:os');

const { createSessionManager, ticketCloseLine, ticketTaskDirLine } = require('../session-manager');
const { ticketStep } = require('../ticket-step');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
// t353: the dispatch head carries the close verb. Imported, not copied — the
// pins in this file are ENTER/setup assertions about WHICH delivery happened,
// not about the verb's wording. The wording is pinned once in
// session-manager.test.js (a deliberate copy) and against the tickets-viewer
// duplicate in tickets-viewer-path-parity.test.js; a third hand-copy here would
// just be a third place to forget.
// t453: a RELATIVE task-dir pointer earns a resolved `TASK DIR:` line ahead of
// the close line, so the expected body depends on the shape of the pointer the
// ticket ended up carrying. Built from the SHIPPED helper, never a restatement
// of its prose — a copy here would drift from the real line silently, and these
// bodies are pinned byte-for-byte.
const specBody = (id, spec, taskDirLine = '') => `[ticket ${id}] ${taskDirLine}${ticketCloseLine(id)}${spec}`;
// The resolved line a relative pointer produces, for the callers that pass one
// in the spec text. The DIRECTORY comes from the manager's own resolver rather
// than being recomputed here: an earlier version restated `stripFileTail`'s
// closed extension list, which is a second implementation of the placement rule
// living in a fixture — it agreed by luck, and would have drifted silently the
// day that list was widened. Only the PROSE is built locally, from the shipped
// helper, which is the part these tests actually pin.
const ticketsMod = require('../tickets-store');
const clodexPaths = require('../clodex-paths');
// The resolver itself, for the one ENTER that must show a REFUSAL rather than an
// unplaceable pointer: _ticketDiffDest reports both arms as `{ok:false}`.
const teamCost = require('../team-cost');
const { extractMustFix, countMustFix, scanVerdict } = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');
const { parseWithRegistry } = require('../intent-registry');

// The shipped reviewer template — the DATA _handleTeamReview consumes. Copied
// from session-manager.test.js's fixture rather than imported for the same
// reason task-start.test.js rebuilds its own: these assertions are about the
// verdict route, and a shared fixture makes either file's edits break the other.
const SHIPPED_REVIEWER_TEMPLATE = {
  name: 'clodex-team-reviewer',
  systemPromptFile: 'clodex-team-reviewer',
  intents: [],
  tools: ['Read', 'Grep', 'Glob'],
  env: {
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    FORCE_PROMPT_CACHING_5M: '1',
    CLODEX_DISABLE_IPC_PROMPT: '1',
    CLODEX_SPAWNER_HINT: 'off',
    CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '60000',
  },
};

function mkVerdict(extra = {}) {
  // A real temp clodex HOME, so the board round-trips through the same store the
  // code writes: _landVerdictOnTicket's whole claim is that the verdict is on
  // DISK afterwards, and a Map-backed ticket store would prove only that an
  // object in memory was mutated.
  const home = mkTmpRoot('clodex-rv-');
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root: '/proj', lead: 'lead', watchdogMs: null,
    file: pathReal.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { instantiate: 'session', brief: 'the lead' },
      hand: { instantiate: 'session', brief: 'the hand' },
      reviewer: {
        instantiate: 'subagent', prompt: 'clodex-team-reviewer', brief: 'the reviewer',
        tools: ['Read', 'Grep', 'Glob'], type: null, template: null, standing: null, ephemeral: false,
      },
    },
  };
  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || null,
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    setStripLevel: () => {},
    setAutoCompact: () => {},
  };
  const injected = [];
  const gated = [];
  const broadcasts = [];
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    getTemplates: () => ({ list: () => [SHIPPED_REVIEWER_TEMPLATE] }),
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    fs: fsReal,
    path: pathReal,
    // Real `os` + `ensureDir`, because the verdict-body write resolves a task
    // dir through the same path _writeTicketDiff does: stubbing either turns a
    // genuine write into "the code called a function", which is the shape this
    // file's header warns about.
    os: tmpHomeOs(),
    ensureDir: require('../fs-util').ensureDir,
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    ticketsStore: tstore,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    resolveTeam: (cwd) => (cwd && cwd.startsWith('/proj') ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith('/proj') ? '/proj' : null),
    ...extra,
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const killed = [];
  const contextActions = [];
  // order proves the verdict is RECORDED before the seat is discarded — a
  // discard-first implementation loses the verdict of any write that then throws.
  const order = [];
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = (channel, msg) => broadcasts.push({ channel, msg });
  m._sendToSession = (name, channel, payload) => { contextActions.push({ name, channel, payload }); order.push('context-action'); };
  m._gatedDeliver = (target, sender, body) => { gated.push({ target, sender, body }); order.push('deliver'); return { queued: true }; };
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = () => {};
  m.create = async () => {};
  m.kill = async (name) => { killed.push(name); persistence.remove(name); order.push('discard'); };
  const seat = (name, cwd = '/proj') => {
    m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  return {
    m, team, home, tstore, persistence, injected, gated, broadcasts, killed, contextActions, order, seat,
    one: (id) => tstore.load(team.root).find((t) => t.id === id),
    notes: () => injected.join('\n'),
  };
}

// A ticket on the board, written through the real verbs so the record carries
// the shape the loop actually produces (assignee, role, state) rather than a
// hand-built object that may drift from it.
function openTicket(f, body = 'the spec') {
  f.seat('lead'); f.seat('team-hand');
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'add', who: 'hand', id: null, body });
  // t431: dispatch refuses a ticket with no `tasks/…` path in its spec. Stamped
  // on the RECORD rather than appended to the spec, because the assertion below
  // pins the delivered body byte-for-byte — widening the spec would break every
  // caller for a reason unrelated to verdict routing. A spec that already names
  // a path keeps it: several callers pass one and assert on where the verdict
  // file landed.
  //
  // t453: stamped ALREADY-RESOLVED, which is what keeps the byte-for-byte pin
  // above honest. The dispatch renders a `TASK DIR:` line for a RELATIVE pointer
  // (a seat would otherwise resolve it against its cwd and land in a stale
  // in-repo `tasks/`), so a relative stamp here injects that line into every body
  // these tests pin — for a reason that has nothing to do with verdict routing.
  // resolveTaskDir maps both spellings to the SAME directory, so the verdict-file
  // destinations asserted downstream are byte-identical either way.
  {
    const ts = f.tstore.load(f.team.root);
    const t0 = ts.find((t) => t.id === 't1');
    if (t0 && !t0.taskDir) {
      t0.taskDir = pathReal.join(clodexPaths.projectDirFor(f.home, f.team.root), 'tasks', 't1-fixture', 'SPEC.md');
      f.tstore.save(f.team.root, ts);
    }
  }
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'start', id: 't1', who: null, body: '' });
  const t = f.one('t1');
  assert.ok(t, 'ENTER: the ticket exists on the board');
  // `start` delivers the spec through the same _gatedDeliver every verdict-route
  // assertion below counts. Asserted, then cleared: the downstream subject is
  // whether the VERDICT reached the lead, and a setup delivery left in the array
  // makes `gated.length === 1` true for the wrong reason on the ticket path and
  // off-by-one on the fall-through path.
  // The stamp above is already-resolved, so it renders NO line; a spec that
  // carried its own relative pointer does render one. Read off the ticket rather
  // than off `body`, so the two cases cannot be told apart wrongly here.
  const rawTd = String(t.taskDir || '');
  const tdLine = (rawTd && !rawTd.startsWith('~') && !pathReal.isAbsolute(rawTd))
    ? ticketTaskDirLine(f.m._ticketDiffDest(f.team, t).dir, rawTd)
    : '';
  assert.deepStrictEqual(f.gated, [{ target: 'team-hand', sender: 'lead', body: specBody('t1', body, tdLine) }],
    'ENTER: start dispatched the spec exactly once');
  f.gated.length = 0;
  f.order.length = 0;
  return t;
}

// Spawn a reviewer the way a caller does, and hand back the seat it reserved.
// The name is READ from the record rather than assumed: the mint loop bumps on
// collision, and a hardcoded `team-reviewer-1` would make round 2's assertions
// silently address round 1's seat.
function spawnReviewer(f, scope, opts) {
  const before = new Set(f.persistence.list().map((e) => e.name));
  f.m._handleTeamReview(f.seat('lead'), scope, opts);
  const rec = f.persistence.list().find((e) => !before.has(e.name));
  assert.ok(rec, 'ENTER: the reviewer seat was reserved — otherwise there is no record to route by');
  f.seat(rec.name);
  return rec;
}

// ── the seed ───────────────────────────────────────────────────────────────

test('team-review with a ticketId seeds reviewTicket ALONGSIDE reviewFor, not instead of it', () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'review the diff', { ticketId: 't1' });

  // Whole-object, per CLAUDE.md: a field-by-field match reads around a seed that
  // dropped `reviewFor`, and losing reviewFor is exactly the regression §2's
  // constraint forbids — review-done's own guard would then reject the seat.
  assert.deepStrictEqual(rec, {
    name: rec.name, ephemeral: true, reviewFor: 'lead', reviewTicket: 't1', reviewRound: 1, reviewReworkRound: 0, reviewHead: null,
    wireLabel: rec.wireLabel,
    // t673: the template that spawned, for the review cost row's A/B grouping.
    reviewerTemplate: 'clodex-team-reviewer',
  });
  assert.strictEqual(rec.reviewFor, 'lead', 'reviewFor is the seat identity and the fallback route — it must survive');
});

test('team-review WITHOUT a ticketId writes no reviewTicket key at all', () => {
  const f = mkVerdict();
  const rec = spawnReviewer(f, 'review the boot-race fix');

  assert.ok(!('reviewTicket' in rec),
    'an ad-hoc review must not carry the key — an absent key is what makes review-done take the lead path');
  assert.strictEqual(rec.reviewFor, 'lead');
});

test('reviewTicket is NEVER derived from the scope text', () => {
  const f = mkVerdict();
  openTicket(f);
  // A lead asking, in prose, about a ticket. If the id were sniffed out of the
  // scope, this review's verdict would divert to t1 and the lead — who asked a
  // question, not opened a review round — would be told nothing at all.
  const rec = spawnReviewer(f, 'is the approach in t1 sound? do not touch the ticket');

  assert.ok(!('reviewTicket' in rec),
    'the route is the caller\'s explicit claim; a scope that merely NAMES a ticket is not one');
});

test('reviewTicket survives an in-place restart (engine preserveFields)', () => {
  // A source pin, like team-cost-wiring's wireLabel check: the field is seeded
  // once at the mint with nothing to regrow it, so a restart that drops it sends
  // the verdict to the lead while the ticket waits forever for a verdict that
  // already happened. There is no runnable seam here without spawning a PTY.
  const src = fsReal.readFileSync(pathReal.join(__dirname, '..', 'engine.js'), 'utf8');
  // Anchored on `reviewFor` rather than on a variable name: one site builds a
  // named `preserveFields` const and the other passes the array inline, so the
  // shared thing is the list CONTENTS. Anchoring on the sibling field also means
  // a third preserve site added later fails this count rather than sliding past.
  const lists = src.match(/\[[^\]]*'reviewFor'[^\]]*\]/g) || [];
  // ENTER: both call sites were found. A zero-length match would make the loop
  // below vacuously true — the exact shape CLAUDE.md warns about.
  //
  // TWO is engine.js-only BY CONSTRUCTION, not a claim about the codebase: this
  // reads one file, so a preserve site added in another module is outside what
  // the count can see. A third _preserveAcrossRestart call already exists
  // elsewhere and is deliberately not covered here (it does not carry reviewFor,
  // so it is not on this seam). Widening the scan to the whole tree is the
  // change to make if that stops being true — not bumping this number.
  assert.strictEqual(lists.length, 2, `expected 2 preserve lists, found ${lists.length}`);
  for (const l of lists) {
    assert.match(l, /'reviewTicket'/,
      'every preserveFields list must carry reviewTicket, or a restarted reviewer reverts to the lead route');
  }
});

// ── the verdict lands on the ticket ────────────────────────────────────────

test('review-done on a ticket review writes the verdict to the RECORD and tells the lead a SUMMARY', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'review the diff', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    'VERDICT: REWORK\n\nMUST-FIX\n- the guard is inverted\n- the sweep drops the row\n\nNITS\n- naming');

  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'REWORK');
  assert.strictEqual(t.mustFix, '- the guard is inverted\n- the sweep drops the row');
  assert.strictEqual(t.reviewRound, 1);
  assert.ok(typeof t.reviewedAt === 'number' && t.reviewedAt > 0, 'reviewedAt is stamped');

  // t326: the record is still the store, but the lead is now TOLD. The previous
  // behaviour asserted this array was empty; a lead whose only channel is
  // polling the ticket JSON is the defect that replaced.
  const toLead = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(toLead.length, 1,
    't906: still exactly one copy for the LEAD, though no longer the only delivery — filtered rather than counted, so "the lead gets one brief" stays the claim it was');
  assert.deepStrictEqual(f.gated.map((g) => g.target).sort(), ['lead', 'team-hand'],
    'and the rework itself went to the seat holding the branch');
});

test('the verdict is written BEFORE the seat is discarded', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT');

  assert.deepStrictEqual(f.killed, [rec.name], 'the reviewer still retires on the ticket path');
  assert.deepStrictEqual(f.contextActions.map((c) => c.payload.disposition), ['discard'],
    'and still discards rather than archiving');
  assert.strictEqual(f.one('t1').verdict, 'ACCEPT',
    'the record holds the verdict after the seat is gone — that is the whole reason it goes to the record');
});

test('reviewRound counts on the TICKET, so it survives the reviewer seat dying', async () => {
  const f = mkVerdict();
  openTicket(f);

  const r1 = spawnReviewer(f, 'round one', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(r1.name), 'VERDICT: REWORK\nMUST-FIX: fix the guard');
  assert.strictEqual(f.one('t1').reviewRound, 1);

  // The seat is gone (kill removed its record). A round counted off the seat's
  // name index would restart at 1 here, and §5's auto-reject/escalate split —
  // r1 rejects, r2 escalates — would never reach round 2.
  const r2 = spawnReviewer(f, 'round two', { ticketId: 't1' });
  assert.notStrictEqual(r2.name, r1.name, 'ENTER: a genuinely new seat, not the recycled record');
  await f.m._handleReviewDone(f.m.sessions.get(r2.name), 'VERDICT: REWORK\nMUST-FIX: still inverted');

  const t = f.one('t1');
  assert.strictEqual(t.reviewRound, 2);
  assert.strictEqual(t.mustFix, 'still inverted', 'the newest round\'s must-fix replaces the previous one');
});

test('an ACCEPT whose MUST-FIX section is a placeholder carries no rework body', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none\n\nNITS\n- a name');

  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'ACCEPT');
  assert.strictEqual(t.mustFix, null,
    'an empty rework body handed to the loop would dispatch a rework round with nothing in it');
});

// ── the constraint: the ad-hoc path is unchanged ───────────────────────────

test('an ad-hoc review still delivers its verdict to the lead who asked', async () => {
  const f = mkVerdict();
  const rec = spawnReviewer(f, 'review the boot-race fix');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\nlooks right');

  assert.strictEqual(f.gated.length, 1, 'the lead is told');
  assert.strictEqual(f.gated[0].target, 'lead');
  assert.match(f.gated[0].body, /VERDICT: ACCEPT/);
  assert.deepStrictEqual(f.killed, [rec.name], 'and the seat retires exactly as before');
});

test('an ad-hoc verdict is not written to any ticket, even when its text names one', async () => {
  const f = mkVerdict();
  const before = openTicket(f);
  const rec = spawnReviewer(f, 'is the t1 approach sound?');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: REWORK\nMUST-FIX: t1 needs a rethink');

  const t = f.one('t1');
  assert.ok(!('verdict' in t), 'no verdict key was written to the ticket');
  assert.ok(!('reviewRound' in t), 'and no round was burned on it');
  assert.strictEqual(t.lastActivityAt, before.lastActivityAt,
    'the ticket was not touched at all — its stall clock is unmoved');
  assert.strictEqual(f.gated.length, 1, 'the asker got the verdict instead');
});

// ── fall-through: a verdict is never lost ──────────────────────────────────

test('a ticket that cannot be resolved falls through to the lead', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't999' });
  // ENTER: the seat really is on the TICKET route. Without this the test passes
  // against a tree where reviewTicket does not exist at all — the reviewer would
  // reach the lead because there is no other path, not because it fell back.
  assert.strictEqual(rec.reviewTicket, 't999');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\nall good');

  assert.strictEqual(f.gated.length, 1,
    'a verdict is a cold review\'s entire output — a misrouted one costs less than a lost one');
  assert.strictEqual(f.gated[0].target, 'lead');
  assert.match(f.gated[0].body, /VERDICT: ACCEPT/);
  assert.deepStrictEqual(f.killed, [rec.name]);
});

test('a verdict that does not parse falls through to the lead, and stamps nothing', async () => {
  const f = mkVerdict();
  const before = openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  // ENTER: on the ticket route, and the ticket RESOLVES — so the only thing left
  // to send this verdict to the lead is the parse failing. Without it the test
  // passes on a tree that has no ticket route to fall back from.
  assert.strictEqual(rec.reviewTicket, 't1');
  assert.ok(f.one('t1'), 'and the ticket it names is on the board');

  // A reviewer answering off-grammar. Guessing a verdict here would stamp the
  // ticket with a decision nobody made; the recoverable branch is a human.
  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'I think it is mostly fine but the naming is odd');

  const t = f.one('t1');
  assert.ok(!('verdict' in t), 'no verdict was invented');
  assert.strictEqual(t.reviewRound, undefined, 'and no round was burned');
  assert.strictEqual(t.lastActivityAt, before.lastActivityAt);
  assert.strictEqual(f.gated.length, 1, 'the lead reads it instead');
  assert.match(f.gated[0].body, /mostly fine/);
});

for (const [label, body, quoted] of [
  ['conditional ACCEPT', 'VERDICT: ACCEPT once the nit at a.js:1 is fixed\nMUST-FIX: (none)\nNITS: a.js:1 rename', 'line 1: "VERDICT: ACCEPT once the nit at a.js:1 is fixed"'],
  ['ACCEPT with a MUST-FIX list under a markdown heading', 'VERDICT: ACCEPT\n\n## MUST-FIX\n- a.js:1 the guard is inverted\n', 'line 3: "## MUST-FIX"'],
]) {
  test(`a ${label} lands nothing: the lead is told which line stopped it and the verb that gets out`, async () => {
    const f = mkVerdict();
    openTicket(f);
    const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
    assert.strictEqual(rec.reviewTicket, 't1');

    await f.m._handleReviewDone(f.m.sessions.get(rec.name), body);

    const t = f.one('t1');
    assert.ok(!('verdict' in t), 'no ACCEPT was stamped');
    assert.strictEqual(t.reviewRound, undefined);
    assert.strictEqual(f.gated.length, 1, 'the lead reads it instead');
    assert.strictEqual(f.gated[0].target, 'lead');
    assert.ok(f.gated[0].body.includes(quoted), `quotes the stopping line: ${f.gated[0].body.slice(0, 300)}`);
    assert.match(f.gated[0].body, /\[agent:task reject t1\]/);
    assert.ok(f.gated[0].body.endsWith(body.trim()), 'the full verdict follows');
    assert.ok(f.killed.includes(rec.name), 'the reviewer is retired');
  });
}

test('review-done still refuses a seat that is not an ephemeral reviewer', async () => {
  const f = mkVerdict();
  openTicket(f);
  // The reviewFor gate is UNCHANGED by t308 — it is the seat-identity check, and
  // a reviewTicket-only record must not become a second way past it.
  f.persistence.upsert({ name: 'impostor', ephemeral: true, reviewTicket: 't1' });
  f.seat('impostor');

  await f.m._handleReviewDone(f.m.sessions.get('impostor'), 'VERDICT: ACCEPT');

  assert.match(f.notes(), /only for an ephemeral reviewer seat/);
  assert.ok(!('verdict' in f.one('t1')), 'and it wrote nothing to the ticket it named');
});

// ── extractMustFix ─────────────────────────────────────────────────────────
// The rework body is the half a rework round is built from, so a parse that
// truncates it dispatches a round missing its blocking items.

test('extractMustFix: a section runs to the next HEADER, not to the next mention', () => {
  // "NITS" appears INSIDE a must-fix item. A substring scan for the word cuts
  // here and drops the second item — the failure this parse exists to avoid.
  assert.strictEqual(
    extractMustFix('VERDICT: REWORK\n\nMUST-FIX\n- this NITS-looking one is blocking\n- and this one\n\nNITS\n- naming'),
    '- this NITS-looking one is blocking\n- and this one');
});

test('extractMustFix: the header line carries the first item when written inline', () => {
  assert.strictEqual(extractMustFix('VERDICT: REWORK\nMUST-FIX: the guard is inverted'),
    'the guard is inverted');
  // ...and an inline item does not suppress the lines under it.
  assert.strictEqual(extractMustFix('MUST-FIX: the guard is inverted\n- and the sweep drops the row'),
    'the guard is inverted\n- and the sweep drops the row');
});

test('extractMustFix: header spellings and decoration a reviewer actually writes', () => {
  for (const h of ['MUST-FIX', 'MUST FIX', 'MUSTFIX', 'must-fix', '**MUST-FIX**', '- MUST-FIX', '> MUST-FIX']) {
    assert.strictEqual(extractMustFix(`${h}\n- the item\n\nCHECKED\n- a thing`), '- the item',
      `header spelling "${h}" must be recognized`);
  }
});

test('extractMustFix: a placeholder body is null, not an empty rework', () => {
  for (const body of ['none', 'None.', 'n/a', 'N/A', '-', '—']) {
    assert.strictEqual(extractMustFix(`VERDICT: ACCEPT\nMUST-FIX: ${body}`), null,
      `"${body}" is a reviewer saying there is nothing, not an item`);
  }
  assert.strictEqual(extractMustFix('VERDICT: ACCEPT\nNITS\n- naming'), null, 'no section at all is null');
  assert.strictEqual(extractMustFix(''), null);
  assert.strictEqual(extractMustFix(null), null);
});

test('extractMustFix: CHECKED and VERDICT both close the section', () => {
  assert.strictEqual(extractMustFix('MUST-FIX\n- the item\nCHECKED\n- not an item'), '- the item');
  assert.strictEqual(extractMustFix('MUST-FIX\n- the item\nVERDICT: REWORK'), '- the item');
});

test('a `Must-fix:` bullet under CHECKED stops an ACCEPT whose MUST-FIX is (none)', () => {
  const scanned = scanVerdict('VERDICT: ACCEPT\nMUST-FIX: (none)\nCHECKED\n- Must-fix: none of the earlier ones is still open');
  assert.strictEqual(scanned.verdict, null);
  assert.strictEqual(scanned.stopped && scanned.stopped.why, 'a MUST-FIX section under the ACCEPT holds an item');
});

test('the same verdict without that bullet is ACCEPT with no must-fixes', () => {
  const verdict = 'VERDICT: ACCEPT\nMUST-FIX: (none)\nCHECKED\n- the earlier ones are closed';
  assert.deepStrictEqual(
    [scanVerdict(verdict).verdict, scanVerdict(verdict).stopped || null, countMustFix(extractMustFix(verdict))],
    ['ACCEPT', null, 0],
  );
});

// The header test above covers the section word MID-LINE ("this NITS-looking one
// is blocking"), which the substring scan it replaced already handled. The case
// that actually breaks is the word as the item's FIRST TOKEN: bullet decoration
// is identical on a header and an item, so `- NITS are blocking` read as a
// header. When such an item came first the whole extraction returned null, and a
// null must-fix dispatches a rework round that tells the hand nothing.
test('extractMustFix: an item whose FIRST TOKEN is a section word does not close the section', () => {
  assert.strictEqual(
    extractMustFix('VERDICT: REWORK\n\nMUST-FIX\n- NITS are being treated as blocking here\n- and the guard is inverted\n\nNITS\n- naming'),
    '- NITS are being treated as blocking here\n- and the guard is inverted',
    'a bulleted item starting with NITS is an ITEM — the header form is `NITS` alone or `NITS:`');

  // The sharpest shape: that item is the ONLY one. Under the first-token bug the
  // section closed before collecting anything and the result was null, so the
  // rework round carried no body at all.
  assert.strictEqual(
    extractMustFix('VERDICT: REWORK\n\nMUST-FIX\n- CHECKED the sweep, it drops the row'),
    '- CHECKED the sweep, it drops the row',
    'a single item starting with a section word must not extract to null');

  // Unbulleted, and with the section-word items at both ends.
  assert.strictEqual(
    extractMustFix('MUST-FIX\nVERDICT parsing accepts a quoted line\nthe guard is inverted\nNITS mentioned as blocking\n\nCHECKED\n- a thing'),
    'VERDICT parsing accepts a quoted line\nthe guard is inverted\nNITS mentioned as blocking');
});

test('extractMustFix: the real header forms still close the section', () => {
  // The guard above must not have retired the header match itself. Each of these
  // is a header a reviewer writes, and each must still end the must-fix body.
  for (const h of ['NITS', 'NITS:', '**NITS**', '- NITS', '> NITS', 'NITS —', 'CHECKED', 'CHECKED:', 'VERDICT: ACCEPT']) {
    assert.strictEqual(extractMustFix(`MUST-FIX\n- the item\n${h}\n- not an item`), '- the item',
      `"${h}" is a HEADER and must close the section`);
  }
});

// The first attempt at the test above required a SEPARATOR after the keyword,
// and that rule cannot decide this: `- CHECKED: I could not verify this` (an
// item) and `MUST-FIX: the ordering is wrong` (a header carrying its only item
// inline) are the same shape by it. Every item below extracted to null.
//
// What discriminates comes from the producer — resources/library/prompts/system/
// clodex-team-reviewer.md's "Verdict format" — where headers are bold and items
// are bulleted-and-plain. Each case here is a real item shape whose first token
// is a section word AND which carries the punctuation a separator rule reads as
// a header. The second item is what makes a truncation visible: a rule that
// closes the section at the first line still returns something for the inline
// forms, so asserting only "not null" would pass over the bug.
test('extractMustFix: a bulleted item is an item however it is punctuated', () => {
  const items = [
    '- NITS-level in isolation, but blocking here: the lock',
    '- NITS, but blocking: the lock',
    '- CHECKED: I could not verify this one, so it blocks',
    '- VERDICT-adjacent wording bug',
    '- NITS/CHECKED overlap here',
    '- CHECKED. This path has no coverage',
    '1. NITS: this one is numbered, not bulleted',
    '* CHECKED — an asterisk bullet is a bullet',
  ];
  for (const item of items) {
    assert.strictEqual(
      extractMustFix(`**MUST-FIX**\n${item}\n- second blocking item\n\n**NITS**\n- cosmetic`),
      `${item}\n- second blocking item`,
      `"${item}" is an ITEM — a rework round built from this must carry BOTH items`);
  }
});

// The producer's own format section writes its headers bulleted AND bold
// (`- **MUST-FIX**: ...`), so "bulleted" cannot disqualify a header on its own —
// which is exactly why the rule is bold-first rather than bullet-first.
test('extractMustFix: a bulleted BOLD header is still a header', () => {
  assert.strictEqual(
    extractMustFix('- **MUST-FIX**: the ordering is wrong\n- and the sweep drops the row\n\n- **NITS**: naming'),
    'the ordering is wrong\n- and the sweep drops the row',
    'the producer emits `- **MUST-FIX**: ...`; both halves must parse as one header');

  assert.strictEqual(
    extractMustFix('- **MUST-FIX**\n- the item\n\n- **CHECKED**\n- a thing'),
    '- the item',
    'a bulleted bold header standing alone opens and the next one closes');

  // Bold that never CLOSES is emphasis running into a sentence, not a header —
  // the shape an item takes when a reviewer starts stressing a word and does not
  // stop. Reading it as a header closes the section on a blocking item.
  assert.strictEqual(
    extractMustFix('**MUST-FIX**\n- the item\n- **NITS are being treated as blocking here\n\n**NITS**\n- cosmetic'),
    '- the item\n- **NITS are being treated as blocking here',
    'an unterminated `**` is emphasis; the closed `**NITS**` below it is the header');
});

// The accepted cost of "bold wins": a reviewer who bolds a keyword INSIDE an
// item (`- **NITS** are being treated as blocking`) has written the header shape
// and the section closes there. Pinned rather than left unstated — it is the one
// case the rule gets wrong, it is rare (the producer bolds keywords only as
// headers), and the failure is a truncated list, so if it is ever seen in a real
// verdict this is the test to change.
test('extractMustFix: a bolded keyword mid-item closes the section (known cost)', () => {
  assert.strictEqual(
    extractMustFix('**MUST-FIX**\n- the item\n- **NITS** are being treated as blocking here'),
    '- the item',
    'bold wins over bullet, so an emphasized keyword inside an item reads as a header');
});

// ── the verdict match is line-anchored ─────────────────────────────────────

test('a QUOTED previous verdict does not win over the reviewer`s own', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  // §3 feeds round 1's verdict into round 2's scope, so the previous verdict
  // arrives quoted INSIDE the new body. An unanchored match takes the first
  // mention anywhere in the text — which is the old round's, and it would land
  // an ACCEPT on a ticket the reviewer just sent back.
  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    'Round 1 said:\n> VERDICT: ACCEPT\n> looks right\n\nI disagree.\n\nVERDICT: REWORK\nMUST-FIX: the guard is inverted');

  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'REWORK',
    'the reviewer`s OWN verdict decides — reading the quoted one accepts work that was just rejected');
  assert.strictEqual(t.mustFix, 'the guard is inverted');
});

test('a quoted previous verdict does not supply the must-fix list', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    '> MUST-FIX:\n> - old\n\nVERDICT: REWORK\nMUST-FIX:\n- new');
  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'REWORK');
  assert.strictEqual(t.mustFix, '- new');
});

const FENCED_ECHO_VERDICT = [
  "The hand's report claimed:",
  '```',
  'VERDICT: ACCEPT',
  'MUST-FIX: none',
  '```',
  'That claim is wrong.',
  '',
  'VERDICT: REWORK',
  'MUST-FIX:',
  '- the guard is inverted in foo.js',
  '- missing test',
].join('\n');

const INDENTED_ECHO_VERDICT = [
  "The hand's report claimed:",
  '',
  '    VERDICT: ACCEPT',
  '    MUST-FIX: none',
  '',
  'That claim is wrong.',
  '',
  'VERDICT: REWORK',
  'MUST-FIX:',
  '- the guard is inverted in foo.js',
  '- missing test',
].join('\n');

for (const [label, body] of [['fenced', FENCED_ECHO_VERDICT], ['indented', INDENTED_ECHO_VERDICT]]) {
  test(`a ${label} echo of an earlier ACCEPT does not decide the verdict or supply the must-fix list (#45 F1)`, async () => {
    const f = mkVerdict();
    openTicket(f);
    const queued = [];
    f.m._queueAutoMerge = (...args) => { queued.push(args); };
    const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
    await f.m._handleReviewDone(f.m.sessions.get(rec.name), body);
    const t = f.one('t1');
    assert.strictEqual(t.verdict, 'REWORK');
    assert.strictEqual(t.mustFix, '- the guard is inverted in foo.js\n- missing test');
    assert.strictEqual(countMustFix(t.mustFix), 2);
    assert.deepStrictEqual(queued, [], 'no auto-merge is queued for a REWORK');
  });
}

test('a body with ACCEPT and REWORK both unquoted lands nothing and goes to the lead (#45 F1)', async () => {
  const f = mkVerdict();
  const before = openTicket(f);
  const queued = [];
  f.m._queueAutoMerge = (...args) => { queued.push(args); };
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    'VERDICT: ACCEPT\nMUST-FIX: none\n\non second thought\n\nVERDICT: REWORK\nMUST-FIX:\n- the guard is inverted');
  const t = f.one('t1');
  assert.ok(!('verdict' in t), 'no verdict was landed');
  assert.strictEqual(t.reviewRound, undefined);
  assert.strictEqual(t.lastActivityAt, before.lastActivityAt);
  assert.deepStrictEqual(queued, []);
  assert.strictEqual(f.gated.length, 1, 'the lead reads the raw body instead');
  assert.strictEqual(f.gated[0].target, 'lead');
  assert.match(f.gated[0].body, /on second thought/);
  assert.deepStrictEqual(f.killed, [rec.name]);
});

test('scanVerdict: fence, quote and indent lines are skipped; distinct values and MUST-FIX headers are reported with line numbers', () => {
  assert.deepStrictEqual(scanVerdict(FENCED_ECHO_VERDICT), {
    verdict: 'REWORK', verdicts: [{ value: 'REWORK', line: 8 }], mustFixHeaders: [9], ambiguous: false, stopped: null,
  });
  assert.deepStrictEqual(scanVerdict('~~~\nVERDICT: ACCEPT\n```\nVERDICT: ACCEPT\n~~~\n> VERDICT: REWORK\n\tVERDICT: REWORK\nVERDICT: ACCEPT'), {
    verdict: 'ACCEPT', verdicts: [{ value: 'ACCEPT', line: 8 }], mustFixHeaders: [], ambiguous: false, stopped: null,
  });
  assert.deepStrictEqual(scanVerdict('VERDICT: ACCEPT\nMUST-FIX: none\nMUST-FIX:\n- a'), {
    verdict: 'ACCEPT', verdicts: [{ value: 'ACCEPT', line: 1 }], mustFixHeaders: [2, 3], ambiguous: true, stopped: null,
  });
  assert.strictEqual(scanVerdict('VERDICT: ACCEPT\nVERDICT: REWORK').verdict, null);
  assert.strictEqual(scanVerdict('VERDICT: ACCEPT\nVERDICT: REWORK').ambiguous, true);
  assert.strictEqual(scanVerdict('```\nVERDICT: ACCEPT\n```').verdict, null);
});

test('extractMustFix: the LAST unfenced MUST-FIX section is the one taken', () => {
  assert.strictEqual(extractMustFix('MUST-FIX: none\n\nVERDICT: REWORK\nMUST-FIX:\n- a\n- b'), '- a\n- b');
  assert.strictEqual(extractMustFix('VERDICT: REWORK\nMUST-FIX:\n- a\n```\nMUST-FIX: none\n```'), '- a\n```\nMUST-FIX: none\n```');
});

test('ordinary verdict decoration is still accepted, so the anchor did not narrow the grammar', async () => {
  for (const line of ['VERDICT: ACCEPT', '  VERDICT: ACCEPT', '**VERDICT**: ACCEPT', '- VERDICT: ACCEPT', 'VERDICT — ACCEPT', 'verdict: accept']) {
    const f = mkVerdict();
    openTicket(f);
    const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
    await f.m._handleReviewDone(f.m.sessions.get(rec.name), `some preamble\n\n${line}\n\nMUST-FIX: none`);
    assert.strictEqual(f.one('t1').verdict, 'ACCEPT', `"${line}" must still parse — a verdict that stops parsing falls through to the lead silently`);
  }
});

// ── a closed ticket takes no verdict ───────────────────────────────────────

test('a verdict for a ticket that is no longer open falls through to the lead', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  // ENTER: the seat is on the TICKET route and the ticket RESOLVES, so the only
  // thing that can send this to the lead is the state check. Without both, this
  // passes on a tree with no ticket route at all.
  assert.strictEqual(rec.reviewTicket, 't1');
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'cancel', id: 't1', body: 'never mind' });
  assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: the ticket really left the open state');
  const before = f.one('t1');
  assert.deepStrictEqual(before.events.filter((e) => e.kind === 'cancel'),
    [{ at: before.closedAt, kind: 'cancel', by: 'lead', reason: 'never mind' }]);
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\nlooks right');

  const t = f.one('t1');
  assert.ok(!('verdict' in t), 'a closed ticket is not stamped — the loop step is over and nobody would act on it');
  assert.ok(!('reviewRound' in t), 'and no round is burned');
  assert.deepStrictEqual(t.events, before.events, 'and no verdict event is recorded');
  assert.strictEqual(t.lastActivityAt, before.lastActivityAt, 'its clock is untouched');
  assert.strictEqual(t.closedAt, before.closedAt, 'and it stays closed');
  assert.strictEqual(f.gated.length, 1,
    'the verdict still reaches the lead — the review was real work, and the lead is who can act on a closed ticket');
  assert.strictEqual(f.gated[0].target, 'lead');
  assert.match(f.gated[0].body, /VERDICT: ACCEPT/);
});

// ── t326: the lead is told the verdict landed ──────────────────────────────
//
// The ticket route's original shape returned before ever delivering, so the
// lead's only channel was polling the ticket JSON. These pin the notification
// AND its boundaries: it must carry the fields the lead acts on, and it must
// NOT carry the body (one measured verdict was 15839 bytes — inbox flooding is
// what the record/dm split exists to prevent).

test('the lead notification carries ticket id, verdict, round and must-fix COUNT', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'review the diff', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    'VERDICT: REWORK\n\nMUST-FIX\n- the guard is inverted\n- the sweep drops the row\n\nNITS\n- naming');

  // ENTER: the row under test survived — without this, every assertion below
  // reads off `undefined` and a route that delivered nothing would pass them.
  const notes = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(notes.length, 1, 'ENTER: exactly one delivery to the lead, and it is the notification');
  const note = notes[0];

  assert.match(note.body, /\bt1\b/, 'names the ticket — the lead runs several rounds at once');
  assert.match(note.body, /REWORK/, 'states which way it went');
  assert.match(note.body, /round 1/, 'states the round');
  assert.match(note.body, /2 must-fixes/, 'states HOW MANY must-fixes, so REWORK is actionable without opening the record');
  // The pointer must name a route that RUNS. Matching the string proves only
  // that text is present — t330 shipped advice for `task edit`, a verb that
  // does not exist, with a test asserting exactly that string. So every
  // `[agent:...]` the notification suggests is fed to the REAL parser here.
  const suggested = note.body.match(/\[agent:[^\]]+\]/g) || [];
  assert.ok(suggested.length > 0, 'ENTER: the notification suggests at least one route');
  for (const intent of suggested) {
    assert.ok(parseWithRegistry(intent) !== null,
      `the notification tells the lead to run ${intent}, so it must parse — an unrecognized verb is a dead end at 3am`);
  }
});

test('the notification is a SUMMARY — the multi-KB verdict body is not in it', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  // A body in the measured size class (the round-2 t317 verdict was 15839
  // bytes). Fall-through would put all of it in the lead's inbox.
  const bulk = 'x'.repeat(15839);
  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    `VERDICT: ACCEPT\n\nREPORT\n${bulk}\n\nMUST-FIX: none`);

  assert.strictEqual(f.gated.length, 1, 'ENTER: the notification was sent');
  const note = f.gated[0];
  assert.ok(!note.body.includes(bulk),
    'the body must NOT be forwarded — that is the flooding the record/dm split prevents');
  assert.ok(note.body.length < 600,
    `a summary stays small; got ${note.body.length} bytes`);
  assert.match(note.body, /no must-fixes/, 'an ACCEPT still says there is nothing to fix');
});

test('the verdict is on the RECORD even when notifying the lead throws', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  // The record write is the source of truth: a notification failure must never
  // cost the verdict. Never the reverse.
  f.m._gatedDeliver = () => { throw new Error('lead is gone'); };

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none');

  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'ACCEPT', 'the verdict survived the failed notification');
  assert.strictEqual(t.reviewRound, 1, 'and so did the round');
  assert.deepStrictEqual(f.killed, [rec.name], 'and the reviewer seat still retired — no stranded seat');
});

test('the record is written BEFORE the lead is notified', async () => {
  const f = mkVerdict();
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  // Ordering is the invariant the constraint names: observe what the store held
  // at the instant the notification fired, not merely the end state.
  let verdictAtNotify;
  const realGated = f.m._gatedDeliver;
  f.m._gatedDeliver = (...a) => { verdictAtNotify = (f.one('t1') || {}).verdict; return realGated(...a); };

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none');

  assert.strictEqual(verdictAtNotify, 'ACCEPT',
    'the verdict was already durable on the record when the lead was told — a notify-first order can announce a verdict a failed save then loses');
});

test('an ad-hoc review is unchanged — it still gets the FULL verdict, not a summary', async () => {
  const f = mkVerdict();
  const rec = spawnReviewer(f, 'review the boot-race fix');
  assert.ok(!('reviewTicket' in rec), 'ENTER: this is the ad-hoc route');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\nthe race is closed by the latch');

  assert.strictEqual(f.gated.length, 1, 'ENTER: one delivery on the ad-hoc path');
  assert.match(f.gated[0].body, /the race is closed by the latch/,
    'an ad-hoc asker still reads the whole verdict — there is no record for it to land on');
});

// ── t332 r1 MF1: the full verdict body has a DURABLE home ───────────────────
//
// A spill is swept by age (MSG_MAX_AGE = 30 min), so a pointer at one is dead
// by morning — which is precisely the unattended overnight case this ticket
// exists to serve. The body goes in the ticket's task dir, beside the diff.

test('the full verdict body is written into the ticket task dir, and the pointer is that real path', async () => {
  const f = mkVerdict();
  // A spec carrying a task dir, the way the loop's dispatch does — so the
  // artifact lands where t330 made resolution reliable.
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  const bulk = 'x'.repeat(15839);
  const full = `VERDICT: REWORK\n\n${bulk}\n\nMUST-FIX\n- the guard is inverted`;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), full);

  const notes = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(notes.length, 1, 'ENTER: the notification was sent');
  const note = notes[0];
  // The cited path is READ BACK, not merely matched: a pointer that names a
  // file nobody wrote is the same dead end as an invented verb.
  const m = note.body.match(/(\S*review-t1-r1\.verdict\.md)/);
  assert.ok(m, `the notification must cite the verdict file; got: ${note.body}`);
  assert.ok(fsReal.existsSync(m[1]), `the cited path must EXIST — got ${m[1]}`);
  assert.strictEqual(fsReal.readFileSync(m[1], 'utf8'), full,
    'and it must hold the whole verdict, which is the thing the summary deliberately omits');
  assert.ok(!note.body.includes(bulk), 'the notification itself still carries no body');
});

test('the verdict file is round-stamped, so round 2 does not overwrite round 1', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const r1 = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(r1.name), 'VERDICT: REWORK\n\nMUST-FIX\n- first round');
  assert.strictEqual(f.one('t1').reviewRound, 1, 'ENTER: round 1 landed');

  const r2 = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(r2.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none\n\nsecond round');

  assert.strictEqual(f.one('t1').reviewRound, 2, 'ENTER: round 2 landed');
  const paths = f.gated.filter((g) => g.target === 'lead')
    .map((g) => (g.body.match(/\S*review-t1-r\d\.verdict\.md/) || [null])[0]).filter(Boolean);
  assert.strictEqual(paths.length, 2,
    "ENTER: both rounds cited a verdict file — the LEAD's copies only, since round 1 is a REWORK whose path also went to the hand, and counting both readers would pass on one round told twice");
  assert.notStrictEqual(paths[0], paths[1], 'the rounds must not share a filename');
  assert.match(fsReal.readFileSync(paths[0], 'utf8'), /first round/, "round 1's body survived round 2");
  assert.match(fsReal.readFileSync(paths[1], 'utf8'), /second round/);
});

test('a verdict body that cannot be written still notifies, and still leaves the verdict on the record', async () => {
  const f = mkVerdict();
  // No task dir → nothing to resolve. The notification must degrade to an honest
  // "could NOT be saved" rather than citing a path that is not there.
  //
  // Stripped AFTER dispatch, not filed without one: since t431 the dispatch verbs
  // refuse a task-dir-less ticket outright, so this state is no longer reachable
  // through `start`. It remains reachable on the board — every ticket dispatched
  // before that gate existed is in it, which is exactly why the verify-time
  // backstop stayed — so the case this test covers is still live.
  openTicket(f, 'a spec with no task dir at all');
  {
    const ts = f.tstore.load(f.team.root);
    const t0 = ts.find((t) => t.id === 't1');
    delete t0.taskDir;
    f.tstore.save(f.team.root, ts);
    assert.strictEqual(f.one('t1').taskDir, undefined, 'ENTER: the ticket really has no task dir, or this measures the ordinary path');
  }
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none');

  assert.strictEqual(f.one('t1').verdict, 'ACCEPT', 'the record is still the source of truth');
  assert.strictEqual(f.gated.length, 1, 'ENTER: the lead is still told');
  assert.match(f.gated[0].body, /could NOT be saved/,
    'and is told the body is missing — a cited path that does not exist is worse than none');
});

// ── t332 r1 MF2: a placeholder must-fix is ZERO must-fixes ──────────────────

test('countMustFix: a wrapped or worded placeholder is zero, not one', () => {
  // extractMustFix's own placeholder test is anchored bare, so `(none)` — the
  // shape a live record carried — survives it as a string. Announcing
  // "ACCEPT … 1 must-fix" is the false premise this ticket exists to end.
  const cases = [
    [null, 0], ['', 0], ['none', 0], ['(none)', 0], ['[none]', 0], ['None.', 0],
    ['  (None)  ', 0], ['n/a', 0], ['nothing', 0], ['—', 0], ['---', 0],
    ['the guard is inverted', 1],
    ['- a\n- b', 2],
    ['1. a\n2. b', 2],
    ['* only one', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

test('an ACCEPT whose must-fix section is "(none)" is announced with NO must-fixes', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: (none)');

  const t = f.one('t1');
  // ENTER: the parenthesised placeholder really did survive onto the record —
  // if extractMustFix ever strips it, this test stops measuring the bug.
  assert.strictEqual(t.mustFix, '(none)', 'ENTER: the record carries the wrapped placeholder');
  assert.strictEqual(f.gated.length, 1, 'ENTER: the notification was sent');
  assert.match(f.gated[0].body, /no must-fixes/,
    'an ACCEPT must not be announced as carrying a must-fix — that is the false premise that cost a cancelled ticket');
  assert.ok(!/1 must-fix/.test(f.gated[0].body), 'and certainly not "1 must-fix"');
});

// ── t367: a placeholder that OPENS the section survives trailing prose ──────

// Bytes lifted from the live verdict that blocked a real merge
// (review-t354-r2.verdict.md): `- **MUST-FIX**: (none)` followed by indented
// paragraphs explaining why each round-1 item was genuinely closed, plus a
// bulleted "new-defect hunt". None of that prose is a section header, so
// extractMustFix appends all of it to the same body — the shape the whole-blob
// placeholder test could not see.
const T367_LIVE_VERDICT = [
  '- **VERDICT**: ACCEPT — both round-1 MUST-FIXes are genuinely closed.',
  '',
  '- **MUST-FIX**: (none)',
  '',
  '  Why the two items are genuinely fixed, traced rather than taken on the report\'s word:',
  '',
  '  - **MF1 (`cli/test/attach.test.js:451`)** — the keystroke now rides `sawTokenedResize(seen)`.',
  '  - **MF2 (`cli/test/attach.test.js:461`)** — `await until(() => state.inputStatuses.length > 0)`.',
  '',
  '  New-defect hunt (the things that would have made this a REWORK):',
  '',
  '  - **No new hang.** Every gate is `until(...)`, which resolves `false` at its deadline.',
  '  - **The gates still fail against broken product code.**',
  '  - **The gap test\'s two-half gate is correct.**',
  '',
  '- **NITS**:',
  '  - the reconnect test still detaches on a bare `setTimeout`.',
].join('\n');

test('countMustFix: a placeholder that OPENS the section is zero however much prose follows', () => {
  const body = extractMustFix(T367_LIVE_VERDICT);

  // ENTER: the prose really did land in the body — that is the whole mechanism.
  // If extractMustFix ever stops appending it, this test silently stops
  // measuring the bug and every assertion below passes vacuously.
  assert.match(String(body), /^\(none\)/, 'ENTER: the body opens with the placeholder');
  assert.ok(/^\s*- \*\*MF1/m.test(String(body)), 'ENTER: the explanatory bullets are in the body');
  assert.ok(String(body).split('\n').length > 5, 'ENTER: the body is the multi-line blob, not a bare placeholder');

  // Against the unfixed countMustFix this is 5 — MF1, MF2, and the three
  // new-defect-hunt bullets — and the full live file it was lifted from
  // produced 6. A clean ACCEPT, refused as a contradiction.
  assert.strictEqual(countMustFix(body), 0,
    'a section opening with (none) declares no must-fixes, whatever explains it');
});

test('countMustFix: the placeholder is the whole first line, never a prefix of it', () => {
  const cases = [
    // The bug: placeholder first, prose after. Unfixed these counted 2 and 1.
    ['(none)\n\n  Why the items are closed:\n\n  - **MF1** — traced.\n  - **MF2** — traced.', 0],
    ['none\nthe previous round is genuinely closed', 0],
    // Bare placeholder still zero — guarded so the fix cannot regress it.
    ['(none)', 0],
    ['none', 0],
    // A real list still counts. This is what proves the placeholder was not
    // widened into something that swallows every body.
    ['- the guard is inverted\n- the sweep drops the row', 2],
    ['1. the guard is inverted\n2. the sweep drops the row', 2],
    // A placeholder WORD leading a real sentence is not a placeholder LINE.
    ['none blocking, but fix the inverted guard', 1],
    ['nothing here is safe to merge', 1],
    // The inline single-item shape extractMustFix's own comment documents.
    ['the guard is inverted', 1],
    // A blank line before the placeholder must not hide it.
    ['\n\n(none)\n\n  - explanatory bullet', 0],
    // Prose FIRST, placeholder later, is not a placeholder section.
    ['- the guard is inverted\n\n(none)', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// t367 r2 MF1: the first-line rule must NOT inherit the dash arms. A body whose
// whole content is `---` is no-must-fixes (the base already read it that way),
// but a body OPENING with `---` is a markdown rule above a real list. Counting
// those as zero would silence the gate over genuine must-fixes — the very
// failure this counter exists to prevent, reintroduced by its own fix.
test('countMustFix: a leading markdown RULE does not swallow the list under it', () => {
  const cases = [
    // Red against r1: each of these counted 0 with the dash arms inherited.
    ['---\n- the guard is inverted\n- the sweep drops the row', 2],
    ['-\n- the guard is inverted', 1],
    ['—\n- the guard is inverted', 1],
    ['***\n- the guard is inverted', 1],
    ['---\nthe guard is inverted', 1],
    // The whole-blob dash form keeps meaning none, exactly as on master.
    ['---', 0], ['-', 0], ['—', 0], ['  ---  ', 0],
    // And a dash rule under a WORD placeholder is still none — the word form
    // is what the multi-line branch matches on.
    ['(none)\n\n---\n\n  explanatory prose', 0],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// ── t372: markdown emphasis around the placeholder ──────────────────────────

// Bytes lifted from the live verdict that refused a real ACCEPT tonight
// (review-t370-r1.verdict.md): the reviewer wrote the placeholder in italics.
// `extractMustFix` yields exactly `*(none)*` from this, and the unfixed
// countMustFix reads that as one must-fix — the third spelling to break the
// gate, after t332's `(none)` and t367's `(none)` + trailing prose.
const T372_LIVE_VERDICT = [
  '- **VERDICT**: ACCEPT — the change does what it claims, the new tests measure the real thing.',
  '',
  '- **MUST-FIX**: *(none)*',
  '',
  '- **NITS**:',
  '  1. `session-manager.js:7395` — the escalation to the lead does not name `kept.path`.',
  '  2. `session-manager.js:7940` — the header records only the branch name.',
].join('\n');

test('countMustFix: an emphasised placeholder is zero, whatever wraps it', () => {
  const body = extractMustFix(T372_LIVE_VERDICT);

  // ENTER: the italics really did survive onto the body. If extractMustFix ever
  // strips emphasis itself, this test stops measuring the bug it was written for
  // and the assertion below passes over a string that was never the hard case.
  assert.strictEqual(String(body), '*(none)*',
    'ENTER: the body is the emphasised placeholder, exactly as the live record carried it');

  // Against the unfixed counter this is 1, and the auto-merge refused an ACCEPT
  // that listed nothing.
  assert.strictEqual(countMustFix(body), 0,
    'an emphasised placeholder declares no must-fixes — the gate must not refuse an ACCEPT over italics');
});

// t374 nit 4: the coverage above is unit-level on countMustFix plus
// extractMustFix on the fixture — nothing carried an emphasised verdict through
// _handleReviewDone the way t332 does for bare `(none)`. Both countMustFix call
// sites (the lead notification and the auto-merge gate) read the same function,
// so the risk is low, but "low" is not "pinned": this is the test that fails if
// the notification path ever stops routing through the normalizing counter.
test('an ACCEPT whose must-fix section is emphasised is announced with NO must-fixes', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: *(none)*');

  const t = f.one('t1');
  // ENTER: the italics survived onto the record. If extractMustFix ever strips
  // emphasis itself, this stops exercising the wiring it was written for and
  // degenerates into t332's test with extra steps.
  assert.strictEqual(t.mustFix, '*(none)*', 'ENTER: the record carries the emphasised placeholder');
  assert.strictEqual(f.gated.length, 1, 'ENTER: the notification was sent');
  assert.match(f.gated[0].body, /no must-fixes/,
    'an ACCEPT must not be announced as carrying a must-fix over italics');
  assert.ok(!/1 must-fix/.test(f.gated[0].body), 'and certainly not "1 must-fix"');
});

// The point of the fix is that emphasis is NORMALIZED rather than enumerated:
// `*` and `_` are not added to the placeholder character classes, so an
// open-ended family of spellings collapses onto the cases t367 already
// reasoned about instead of a fourth arm a fifth spelling slips past.
test('countMustFix: emphasis is stripped before the placeholder test, not enumerated', () => {
  const cases = [
    // Red against master: each of these counted 1.
    ['*(none)*', 0], ['_(none)_', 0], ['**(none)**', 0], ['*none*', 0],
    ['`none`', 0], ['__none__', 0], ['***(none)***', 0], ['**_(none)_**', 0],
    ['*n/a*', 0], ['**nothing**', 0], ['`(none)`', 0], ['*None.*', 0],
    // Red against master: counted 2, the bullets under an emphasised placeholder.
    ['*(none)*\n\n  - **MF1** — traced.\n  - **MF2** — traced.', 0],
    // The multi-line branch still selects the WORD form, so an emphasised dash
    // rule over a real list stays a rule over a real list.
    ['*(none)*\n\n---\n\n  explanatory prose', 0],
    // t374 nit 3: the mirror of the row above, and the shape t367 r2's must-fix
    // was actually about. Correct today by construction — the multi-line branch
    // selects the WORD form, which has no dash arm — but it is what breaks if
    // someone later hoists stripEmphasis above the `nonEmpty.length > 1` branch
    // selection, turning an emphasised RULE over a real list into zero.
    ['*---*\n- a\n- b', 2],
    ['**---**\n- the guard is inverted', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// The anti-widening arm. These pass against master too — that is their job, not
// a weakness: they are what proves the normalization did not quieten the gate
// over genuine must-fixes, and they only earn their keep on the fixed code.
test('countMustFix: stripping emphasis must not turn real must-fixes into a placeholder', () => {
  const cases = [
    // A LEADING run with no closing partner is not a wrapper. `**MF1**: …`
    // opens with `**` and must stay one must-fix.
    ['**MF1**: the guard is inverted', 1],
    ['*MF1*: the guard is inverted', 1],
    ['`countMustFix` is inverted', 1],
    ['**none** of the guards survive the sweep', 1],
    ['*none blocking*, but fix the inverted guard', 1],
    // Unbalanced runs: the leading run must reappear identically at the end.
    ['**(none)*', 1], ['*(none)**', 1], ['*(none)_', 1], ['`(none)*', 1],
    // Bare emphasis runs are not placeholders — there is no `none` under them.
    ['*', 1], ['**', 1], ['***', 1], ['`', 1], ['_', 1], ['``', 1],
    // A real bulleted list is untouched, including the `*` marker form, which
    // is the shape most at risk from a careless strip.
    ['* the guard is inverted\n* the sweep drops the row', 2],
    ['*(none)* is what he should have written\n- but the guard is inverted', 1],
    // A `*` BULLET whose item happens to read `(none)` is a list item, not a
    // wrapper: the space after the marker is what tells them apart.
    ['* (none) *', 1],
    ['* none', 1],
    // Emphasis around a REAL item stays a real item.
    ['**the guard is inverted**', 1],
    ['*the sweep drops the row*', 1],
    // Prose first, emphasised placeholder later, is still not a placeholder.
    ['- the guard is inverted\n\n*(none)*', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// ── t374 nit 2: the line-boundary decision, made explicit ───────────────────

// The TRAILING edge tolerates whitespace and periods outside the closing run:
// `**(none)**.` is a spelling a reviewer plausibly writes, and refusing it is
// the same whack-a-mole the normalization exists to end, one layer out.
//
// The LEADING edge does NOT: `> *(none)*` stays one must-fix, by design. That
// asymmetry is the whole content of this test — both halves are pinned, so a
// later change that "finishes the job" by tolerating leading decoration has to
// delete an assertion that says not to rather than silently widen the gate.
test('countMustFix: trailing punctuation outside the run is tolerated, leading decoration is not', () => {
  const cases = [
    // Red against t372: each counted 1, because the closing run was anchored
    // hard to end-of-line and the period pushed it off.
    ['**(none)**.', 0], ['*(none)*.', 0], ['*none*.', 0], ['`(none)`.', 0],
    ['**nothing**.', 0], ['***(none)***.', 0], ['**_(none)_**.', 0],
    ['*(none)* ', 0], ['*(none)*  .', 0], ['*(none)*..', 0],
    // The multi-line shapes too — the placeholder still OPENS the section.
    ['*(none)*.\n\n  - **MF1** — traced.\n  - **MF2** — traced.', 0],

    // Not a widening. The strip hands `MF1` to the placeholder test, and `MF1`
    // is not a placeholder word, so an emphasised REAL item with a trailing
    // period is still one must-fix.
    ['*MF1*.', 1], ['**MF1**.', 1],
    ['**the guard is inverted**.', 1],
    ['*none blocking*, but fix the inverted guard', 1],
    // Only whitespace and periods are tolerated. An emphasis char outside the
    // closing run still means the run is UNBALANCED, which is what keeps a
    // half-wrapped line from becoming a placeholder.
    ['**(none)*', 1], ['*(none)**', 1], ['*(none)*_', 1], ['*(none)*`', 1],
    ['*(none)*!', 1], ['*(none)*?', 1], ['*(none)*;', 0], ['*(none)*,', 0],

    // The LEADING edge, anchored by design. A blockquote or list marker before
    // the wrapper is line decoration, not emphasis, and stripEmphasis does not
    // own it. These are the rows to change if that call is ever revisited.
    ['> *(none)*', 1],
    ['> **(none)**.', 1],
    ['  > *(none)*', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// ── t374 nit 1: the emphasis run is BOUNDED ─────────────────────────────────

// `countMustFix` runs on the main process's verdict path, so a line that makes
// EMPHASIS_WRAP_RE backtrack stalls the whole app — no worker, no timeout.
//
// The subject is a long emphasis run followed by a long body that cannot close
// it. Against the unbounded `[*_`]+` the engine tries every group-1 length, and
// for each one rescans every group-2 end position and does a k-char backreference
// compare: measured at 3057ms on the machine this was written on, versus 0.8ms
// bounded. A pure run of the same length is only quadratic (40k stars = 363ms),
// which is why the body half of the subject is load-bearing and must not be
// "simplified" away.
//
// The budget is deliberately far above the fixed cost (sub-millisecond) and far
// below the unfixed one, so it fails on the regression rather than on a slow CI
// box. It is a wall-clock assertion, which makes it the one test here that could
// flake; that is the honest trade for pinning a stall that has no other symptom.
test('countMustFix: a pathological emphasis run does not stall the verdict path', () => {
  const evil = `${'*'.repeat(5000)}${'x'.repeat(50000)}`;

  // ENTER: the subject really is the hard shape — a long run, then a long body
  // that never closes it. If either half is trimmed, the backtracking this test
  // exists to catch stops happening and the timing assertion passes vacuously.
  assert.ok(/^\*{5000}x/.test(evil), 'ENTER: the subject opens with the long emphasis run');
  assert.strictEqual(evil.length, 55000, 'ENTER: the non-closing body is still attached');

  const t0 = Date.now();
  const n = countMustFix(evil);
  const ms = Date.now() - t0;

  assert.strictEqual(n, 1, 'the line is one unmarked must-fix, not a placeholder');
  assert.ok(ms < 500, `the bounded run must not backtrack: took ${ms}ms (unbounded: ~3000ms)`);
});

// The bound costs no spelling: stripEmphasis's LOOP unwraps a pass at a time, so
// a run longer than the bound is eaten by successive passes. This is what makes
// `{1,6}` safe to keep — without it, someone reading only the perf test would
// reasonably "fix" a long-run miss by restoring `+` and re-arming the stall.
test('countMustFix: bounding the run loses no spelling — the unwrap loop handles the rest', () => {
  const cases = [
    ['*******(none)*******', 0],
    [`${'*'.repeat(12)}(none)${'*'.repeat(12)}`, 0],
    [`${'_'.repeat(9)}none${'_'.repeat(9)}`, 0],
    [`${'*'.repeat(20)}(none)${'*'.repeat(20)}.`, 0],
    // And still balanced-only at any length: a long run that does not reappear
    // identically is not a wrapper.
    [`${'*'.repeat(12)}(none)${'*'.repeat(11)}`, 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// ── t451: sub-bullets under a must-fix are one finding, not one each ───────

// Bytes in the shape of t450's r1 verdict: ONE must-fix whose reasoning traces
// the mutant through five indented sub-bullets. The lead's notification read
// "6 must-fixes" and he went looking for five findings that did not exist.
const T450_NESTED_VERDICT = [
  '- **MF1** — the delta assertion is measured against an unstabilized baseline.',
  '  - the fixture reads `lead.buffer` before the seat has flushed;',
  '  - the mutant survives because the read races the flush;',
  '  - the sibling test has the same shape one file over;',
  '  - a stabilized read is available and already used elsewhere;',
  '  - so the fix is to move the read, not to widen the assertion.',
].join('\n');

test('countMustFix: an item with nested sub-bullets is ONE must-fix (t451)', () => {
  // ENTER: the sub-bullets really are in the blob and really are indented past
  // the item. Without this the assertion below would also pass over a fixture
  // that had lost its nesting to a stray re-indent — measuring nothing.
  const lines = T450_NESTED_VERDICT.split('\n');
  assert.strictEqual(lines.length, 6, 'ENTER: one item plus five sub-bullets');
  assert.ok(/^- /.test(lines[0]), 'ENTER: the item sits at column 0');
  assert.ok(lines.slice(1).every((l) => /^ +- /.test(l)),
    'ENTER: every remaining line is a MARKED bullet indented past it — unmarked prose would not exercise the counter at all');

  // Against the fixed-column counter this was exactly 6: the old `^[ \t]*`
  // matched any indentation, so each sub-bullet was a top-level item.
  assert.strictEqual(countMustFix(T450_NESTED_VERDICT), 1,
    'a must-fix that shows its work is one must-fix, not one per line of work');
});

test('countMustFix: two top-level items still count as TWO, nesting or not (t451)', () => {
  // The anti-widening half. A fix that counted "the first marker only", or that
  // collapsed any list to 1, would satisfy the test above and silently disarm
  // the ACCEPT-contradiction gate over every multi-item REWORK.
  const cases = [
    ['- one\n- two', 2],
    ['- one\n  - sub of one\n- two\n  - sub of two', 2],
    ['- one\n  - sub\n    - deeper sub\n- two', 2],
    ['1. one\n   - sub\n2. two', 2],
    // Three top-level with nesting between them.
    ['- one\n  - sub\n- two\n  - sub\n- three', 3],
    // Mixed markers at the same column are still separate items.
    ['- one\n* two\n+ three', 3],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

test('countMustFix: an ALL-INDENTED list counts its items, never one or zero (t451)', () => {
  // The direction that matters. Counting at a fixed column 0 would match no
  // marker in any of these, fall through to the bare-block floor, and announce
  // "1 must-fix" over three — an understated REWORK, and one step from the zero
  // that disarms the gate. Undercounting hides work; overcounting only annoys.
  const cases = [
    ['  - one\n  - two\n  - three', 3],
    ['    - one\n    - two', 2],
    ['\t- one\n\t- two', 2],
    // Indented items WITH their own nesting: still counted at the shallowest
    // depth present, not at zero.
    ['  - one\n    - sub\n  - two', 2],
    // A tab-indented item and a two-space-indented one are NOT siblings: the
    // tab is a wider indent (CommonMark tab stop), so the spaces are the top.
    ['  - one\n\t- deeper\n  - two', 2],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

test('countMustFix: the t451 fix did not disturb the placeholder or floor rules (t451)', () => {
  // The rules this ticket was fenced off from. Re-asserted here because the
  // item loop is what runs AFTER them, and a change to the loop that returned
  // early or reordered the placeholder test would break them from below.
  const cases = [
    ['(none)\n\n  - **MF1** — traced.\n  - **MF2** — traced.', 0],
    ['*(none)*\n\n  - **MF1** — traced.\n  - **MF2** — traced.', 0],
    ['the guard is inverted', 1],
    ['', 0],
    ['---\n- the guard is inverted\n- the sweep drops the row', 2],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

// ── t451 r1 MF2: the count must be pinned through the COMPOSITION ──────────
// Every unit test above hands `countMustFix` a hand-written blob. Production
// runs `countMustFix(extractMustFix(text))`, and the two pre-existing composing
// tests are placeholder cases that return 0 before the item loop is ever
// reached — so a defect in how the two functions FIT was invisible to the whole
// file. It shipped one: `extractMustFix` used to end `.trim()`, which de-indents
// the FIRST item only, and a relative-depth count then read that mutilated line
// as the top level and demoted its true siblings to sub-bullets. Measured over
// the live verdict corpus at the time, that collapsed 28 of ~151 files to
// "1 must-fix" — the corpus grows with every review, so the ratio is the durable
// half of that claim, not the denominator.
//
// These fixtures carry the corpus's real line prefixes verbatim — the `  1. `
// top level and t450's five `     - ` sub-bullets, indentation and markers
// byte-for-byte from the two named files. Only the long prose inside each item
// is elided, which no part of the counter reads.
const CORPUS_T445_THREE_ITEMS = [
  '- **VERDICT**: REWORK',
  '',
  '- **MUST-FIX**:',
  '  1. **The tracked browser bundle was never rebuilt — the fix ships to nobody.**',
  '  2. **A workspace switch silently disarms the whole gate.**',
  '  3. **The `claimed` exemption is broader than the argument that justifies it**',
  '',
  '- **NITS**:',
  '  - `renderer/index.html:1092` still has `href="#"`.',
].join('\n');

const CORPUS_T450_ONE_NESTED_ITEM = [
  '- **VERDICT**: REWORK',
  '',
  '- **MUST-FIX**:',
  '  1. `test/ticket-replay.test.js:2108` — `const beforeLead` is a moving baseline.',
  '     - `:2110` `deepStrictEqual(s._specOwed || [], [])` — passes;',
  '     - `:2113` `settled(app,\'lead\',/ESCALATED/)` — does not assert;',
  '     - `:2114` `leadSaw.length > beforeLead.length` — the only real gate;',
  '     - `:2116` `assert.match(leadSaw, /t1/)` — matched against the WHOLE buffer;',
  '     - `:2117` `app.seen(\'team-hand\') === beforeSeat` — passes;',
  '     So in the mid-unit interleaving the escalation test goes vacuously green.',
  '',
  '- **NITS**:',
  '  1. `test/ticket-replay.test.js:1672` — same shape as the MUST-FIX.',
].join('\n');

test('countMustFix over extractMustFix: three sibling items count as THREE (t451)', () => {
  const body = extractMustFix(CORPUS_T445_THREE_ITEMS);

  // ENTER: the composition really produced the multi-line blob, and — the part
  // the shipped defect turned on — the FIRST item still carries its own
  // indentation. A `.trim()`ing extractMustFix reaches here with item 1 at
  // column 0 and its siblings at 2, which is what made the count 1.
  assert.ok(String(body).split('\n').length > 1, 'ENTER: the extracted body is multi-line');
  assert.match(String(body), /^ {2}1\. /, 'ENTER: item 1 kept its indentation — a bare .trim() would strip it and re-arm the collapse');
  assert.ok(/^ {2}3\. /m.test(String(body)), 'ENTER: the third sibling is in the body at the same depth');

  assert.strictEqual(countMustFix(body), 3,
    'three siblings at one depth are three must-fixes — this is the count the .trim() collapsed to 1');
});

test('countMustFix over extractMustFix: one item with five sub-bullets counts as ONE (t451)', () => {
  const body = extractMustFix(CORPUS_T450_ONE_NESTED_ITEM);

  // ENTER: the sub-bullets survived extraction and are indented past the item.
  // Flatten them and this fixture stops measuring nesting at all.
  assert.ok(String(body).split('\n').length > 5, 'ENTER: the extracted body is the multi-line blob');
  assert.match(String(body), /^ {2}1\. /, 'ENTER: the single item kept its indentation');
  assert.strictEqual((String(body).match(/^ {5}- /gm) || []).length, 5,
    'ENTER: all five sub-bullets are in the body, deeper than the item');

  // The live incident: this notified as "6 must-fixes" and sent the lead
  // hunting five findings that did not exist.
  assert.strictEqual(countMustFix(body), 1,
    'a must-fix that shows its trace is one must-fix, not one per line of trace');
});

// ── t404: the delivering line survives markdown emphasis ───────────────────
// The incident this file's §2 machinery exists for was defeated one layer
// EARLIER than any assertion above reaches: a reviewer wrote a correct REWORK
// verdict and emitted `**[agent:review-done]**`. The intent never parsed, so
// _handleReviewDone was never called at all and the ticket sat at `review`
// until a watchdog called the seat wedged. Every test above starts by calling
// that handler directly, which is precisely the step the bug skipped — so the
// proof has to start from TURN TEXT and run the real scan.

function verdictTurn(f, rec, text) {
  // The real _extractIntents + the real parseIntent, then the real dispatch.
  // Nothing about this path is stubbed between the agent's bytes and the
  // ticket record; a stubbed parse here would assert the fix into existence.
  const intents = f.m._extractIntents(text);
  return { intents, dispatch: () => Promise.all(intents.map((i) => f.m._handleIntent(rec.name, i))) };
}

test('a BOLDED review-done reaches the ticket loop and lands its verdict (t404)', async () => {
  const f = mkVerdict({
    parseIntent: require('../intent-scanner').parseIntent,
    looksLikeIntent: require('../intent-scanner').looksLikeIntent,
    execBodyCap: 64 * 1024,
  });
  openTicket(f);
  const rec = spawnReviewer(f, 'review the diff', { ticketId: 't1' });

  const turn = [
    'Here is my verdict.',
    '',
    '**[agent:review-done]**',
    'VERDICT: REWORK',
    '',
    'MUST-FIX',
    '- the guard is inverted',
    '[agent:end]',
  ].join('\n');

  const { intents, dispatch } = verdictTurn(f, rec, turn);

  // ENTER, and the whole point of the ticket: the emphasised line PARSED. Left
  // to the record assertions alone, a scan that dropped it would fail below
  // with "verdict is null", which reads like a routing bug and sends the next
  // reader to _landVerdictOnTicket instead of the scanner.
  assert.deepStrictEqual(intents.map((i) => i.type), ['review-done'],
    'the bolded line must parse as review-done — this is the step the incident skipped');

  await dispatch();

  const t = f.one('t1');
  assert.strictEqual(t.verdict, 'REWORK', 'the verdict reached the RECORD, not just the parser');
  assert.strictEqual(t.mustFix, '- the guard is inverted');
  assert.strictEqual(t.reviewRound, 1);
  assert.deepStrictEqual(f.killed, [rec.name], 'and the seat still retires');
});

test('an unclosed review-done lands no verdict and keeps the seat, which is told to re-emit (t1459)', async () => {
  const f = mkVerdict({
    parseIntent: require('../intent-scanner').parseIntent,
    looksLikeIntent: require('../intent-scanner').looksLikeIntent,
    execBodyCap: 64 * 1024,
  });
  openTicket(f);
  const rec = spawnReviewer(f, 'review the diff', { ticketId: 't1' });
  f.injected.length = 0;
  const { intents, dispatch } = verdictTurn(f, rec, '[agent:review-done] - **VERDICT**: REWORK\nMUST-FIX\n- x');
  assert.deepStrictEqual(intents.map((i) => [i.type, i.bodyOpen]), [['review-done', true]]);
  await dispatch();
  const t = f.one('t1');
  assert.ok(!t.verdict, 'no verdict landed on the ticket');
  assert.deepStrictEqual(f.killed, [], 'the reviewer seat is still alive');
  assert.match(f.notes(), /\[agent:review-done\] was not closed — it was NOT applied/);
  assert.match(f.notes(), /close it with \[agent:end\]/);
});

test('the verdict body rides the bolded line exactly as it rides a bare one (t404)', async () => {
  // Same turn text, wrapper removed. Asserting EQUALITY of the two outcomes is
  // what makes this a tolerance rather than a second code path: a fix that
  // parsed the bold form but truncated its greedy body at the trailing `**`
  // would satisfy the test above and lose the must-fix list here.
  const run = async (line) => {
    const f = mkVerdict({
      parseIntent: require('../intent-scanner').parseIntent,
      looksLikeIntent: require('../intent-scanner').looksLikeIntent,
      execBodyCap: 64 * 1024,
    });
    openTicket(f);
    const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
    const turn = `${line}\nVERDICT: REWORK\n\nMUST-FIX\n- one\n- two\n[agent:end]`;
    const intents = f.m._extractIntents(turn);
    assert.strictEqual(intents.length, 1, `ENTER: ${line} produced exactly one intent`);
    await f.m._handleIntent(rec.name, intents[0]);
    const t = f.one('t1');
    return { verdict: t.verdict, mustFix: t.mustFix, round: t.reviewRound };
  };

  const bare = await run('[agent:review-done]');
  const bold = await run('**[agent:review-done]**');

  assert.deepStrictEqual(bare, { verdict: 'REWORK', mustFix: '- one\n- two', round: 1 },
    'ENTER: the bare form still carries its whole body — the baseline must be the real one');
  assert.deepStrictEqual(bold, bare, 'the emphasised form must be indistinguishable downstream');
});

test('a bolded review-done inside a FENCE stays quoted (t404)', async () => {
  // The fence is the documented way to write an intent one does not want
  // fired. The unwrap runs per line inside the scan, so a fence check that ran
  // after it would start firing the examples in every doc that shows one.
  const f = mkVerdict({
    parseIntent: require('../intent-scanner').parseIntent,
    looksLikeIntent: require('../intent-scanner').looksLikeIntent,
    execBodyCap: 64 * 1024,
  });
  openTicket(f);
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  const intents = f.m._extractIntents('Close it like this:\n\n```\n**[agent:review-done]**\nVERDICT: ACCEPT\n```\n');
  assert.deepStrictEqual(intents, [], 'nothing in a fence fires, emphasised or not');

  assert.strictEqual(f.one('t1').verdict, undefined, 'and no verdict was written');
  assert.deepStrictEqual(f.killed, [], 'the reviewer seat is untouched');
  assert.ok(f.m.sessions.get(rec.name), 'ENTER: the seat was live throughout — an absent seat would make the above vacuous');
});

// ── t453 r2 MUST-FIX: the two renderers of a task dir must AGREE ────────────
//
// The hand's dispatch resolved the pointer while the reviewer's scope passed
// `t.taskDir` verbatim — and the reviewer's cwd is team.root, the repo the stale
// `tasks/` decoy lives in. So the half that shipped first fixed the hand and
// left the reviewer walking into exactly the tree the ticket exists to route
// around. These pin the invariant (same dir, same rule, same condition) rather
// than the call site, because a patched call site can diverge again.

test('the reviewer scope names the RESOLVED task dir, never the raw relative pointer', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const t = f.one('t1');
  // ENTER: the pointer must really be RELATIVE. Resolved, this test passes
  // against the unfixed code — the raw and resolved strings would be equal — and
  // pins nothing at all.
  assert.strictEqual(t.taskDir, 'tasks/verdict-routing',
    'ENTER: the ticket must carry a RELATIVE pointer, or there is nothing to resolve');

  let scope = null;
  f.m._handleTeamReview = (_s, body) => { scope = body; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/d.diff');

  assert.ok(scope, 'ENTER: the scope must have been built and handed to the review spawn');
  const want = f.m._ticketDiffDest(f.team, t).dir;
  assert.ok(scope.includes(`TASK DIR: ${want}`),
    `the scope must name the resolved artifact dir; got: ${scope.slice(0, 400)}`);
  // The decoy is the hazard: the reviewer's cwd is a checkout of this same repo
  // (t776: the ticket's worktree, or team.root when there is none), so a raw
  // relative pointer resolves against a stale `tasks/` either way. Asserting the
  // wrong answer is absent as well as the right one present — two different claims.
  assert.ok(!scope.includes(pathReal.join(f.team.root, 'tasks', 'verdict-routing')),
    'and never the repo-relative resolution, which is the stale tree the reviewer would otherwise read');
  assert.ok(!/TASK DIR: tasks\//.test(scope),
    'nor the raw pointer, which is what the reviewer resolved against its own cwd');
});

// A reviewer that cannot READ the task dir cannot read the spec or the diff it
// was spawned for, and without permission bypass the CLI stops it on a directory
// prompt with no operator awake to answer. The dir is computed by the loop, so
// only the loop can pass it; a reviewer template must never be able to.
test('the ticket review spawn hands _handleTeamReview the task dir as addDirs', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');

  let opts = null;
  f.m._handleTeamReview = (_s, _body, o) => { opts = o; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/round/d.diff');

  assert.ok(opts, 'ENTER: the review spawn must have been handed an options object');
  assert.deepStrictEqual(opts.addDirs, ['/tmp/round'],
    'the diff\'s own directory — where the spec and review-<id>-r<n>.diff both live');
});

test('the reviewer scope carries the SAME rule clause the hand is given, from the same renderer', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const t = f.one('t1');
  let scope = null;
  f.m._handleTeamReview = (_s, body) => { scope = body; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/d.diff');
  assert.ok(scope, 'ENTER: the scope must have been built');

  // Not "the scope contains some rule prose" — the two renderings must be the
  // SAME bytes. A second wording is the divergence in new clothes: it is what
  // lets one side later say something the other does not.
  const render = f.m._ticketTaskDirRender(f.team, t);
  assert.ok(render.rule, 'ENTER: a relative pointer must produce a rule clause to compare');
  assert.ok(scope.includes(render.rule),
    'the scope states the rule in the renderer\'s own words');
  assert.ok(render.line.includes(render.rule),
    'and the hand\'s dispatch line states it in those same words — one renderer, one wording');
});

// The other half of "one wording": the two seats are not the same seat. The
// reviewer is read-only by construction (REVIEWER_TOOL_CAP is Read/Grep/Glob and
// its scope says so in words), so an instruction to CREATE the directory is one
// it cannot follow — while the fact the imperative rides on, that an absent dir
// proves nothing, is exactly what a reviewer needs. Split by AUDIENCE, never by
// wording: the fix that gave the two renderers different clause text is the
// divergence t453 closed.
test('the CREATE instruction reaches the hand only — the read-only reviewer gets the fact without it', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const t = f.one('t1');
  let scope = null;
  f.m._handleTeamReview = (_s, body) => { scope = body; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/d.diff');
  assert.ok(scope, 'ENTER: the scope must have been built');
  const render = f.m._ticketTaskDirRender(f.team, t);
  // ENTER: both renderings must be non-empty, or "the scope lacks the
  // imperative" is true of a scope that renders no task dir at all.
  assert.ok(render.rule && render.line, 'ENTER: a relative pointer must render both a rule and a line');
  assert.ok(scope.includes(render.rule), 'ENTER: the scope must carry the rule clause under test');

  assert.match(render.line, /So create it/,
    'the dispatch tells the seat that CAN write the artifact to create the directory');
  // Scoped to the TASK DIR: line rather than the whole scope: the property is
  // about THIS line's wording, and a whole-scope match breaks on unrelated future
  // prose that happens to contain the words.
  const taskDirLine = scope.slice(scope.indexOf('TASK DIR:')).split('\n\n')[0];
  assert.ok(taskDirLine.startsWith('TASK DIR:'),
    'ENTER: the TASK DIR line must be present, or indexOf returns -1 and this slices from the end');
  assert.ok(!/create it/i.test(taskDirLine),
    'the reviewer scope carries no instruction to create anything — it has no write tool and its scope forbids editing');
  // ...and the same absence across the WHOLE scope, as the exact clause literal
  // rather than a regex. The line-scoped check above cannot see the imperative
  // reappearing in another section (a later SPEC or REPORT block), and an
  // exact-string absence cannot false-fail on unrelated prose the way
  // /create it/i over the whole scope would. Read off the renderer, never
  // copied: a hardcoded literal that drifts from `taskDirCreateClause` turns
  // this into an absence of a string nothing emits, which passes forever.
  const createClause = render.line.slice(render.line.indexOf(render.rule) + render.rule.length).replace(/\n$/, '');
  assert.match(createClause, /create it/i,
    'ENTER: the derived clause must BE the imperative, or the absence below is vacuous');
  assert.ok(!scope.includes(createClause),
    'and it appears nowhere else in the scope either — no section may hand the read-only seat the imperative');
  // The half that must survive the split, in BOTH: it is the t451 failure step,
  // and a reviewer reads absence the same way a hand does.
  assert.match(render.rule, /absence is not evidence/,
    'the FACT is what the shared clause states');
  assert.match(scope, /absence is not evidence/, 'and the reviewer is told it too');
});

// The gate travels with the PROSE, not with the call sites. `ticketTaskDirLine`
// is exported (session-manager re-exports it, and suites pin delivered bodies
// through it), so a future caller handing it an already-absolute pointer must
// not get a line asserting that path "is relative to the PROJECT'S ARTIFACT
// DIR". Called directly rather than through a dispatch, because the production
// caller passes the raw string only on the relative arm — which is exactly the
// discipline that would stop travelling with the helper.
test('the exported TASK DIR line gates its clause on the pointer being RELATIVE, not merely present', () => {
  const dir = '/home/u/.clodex/projects/p-1234abcd/tasks/thing';
  const relative = ticketTaskDirLine(dir, 'tasks/thing/SPEC.md');
  // ENTER: the relative arm must actually render the prose, or the absences
  // below are true of a helper that renders no clause for any input at all.
  assert.match(relative, /relative to the PROJECT'S ARTIFACT DIR/,
    'ENTER: a relative pointer still earns the clause');

  for (const raw of ['/abs/tasks/thing/SPEC.md', '~/tasks/thing/SPEC.md']) {
    const line = ticketTaskDirLine(dir, raw);
    assert.strictEqual(line, `TASK DIR: ${dir}\n`,
      `an already-placed pointer (${raw}) names the dir and explains nothing`);
  }
});

// The condition must match too. A `~`/absolute pointer means the same to an
// agent as it does here, so neither side explains it — if the scope started
// carrying a clause the dispatch withholds, the two have diverged again in
// content even while agreeing on the directory.
test('an already-absolute pointer gets the resolved dir in the scope but NO rule clause', async () => {
  const f = mkVerdict();
  openTicket(f);
  const t = f.one('t1');
  // ENTER: openTicket stamps an already-resolved pointer, and it must be one the
  // confinement ACCEPTS — a refused one drops the rendering for an unrelated
  // reason and the absence below would prove nothing.
  assert.ok(pathReal.isAbsolute(String(t.taskDir)), 'ENTER: the pointer must be absolute');
  assert.strictEqual(f.m._ticketDiffDest(f.team, t).ok, true,
    'ENTER: the pointer must resolve, or the absence below is about the refusal arm');

  let scope = null;
  f.m._handleTeamReview = (_s, body) => { scope = body; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/d.diff');
  assert.ok(scope, 'ENTER: the scope must have been built');

  assert.ok(scope.includes(`TASK DIR: ${f.m._ticketDiffDest(f.team, t).dir}`),
    'the scope still names the dir — it always does, unlike the dispatch line');
  assert.ok(!scope.includes('relative to the PROJECT'),
    'but carries no rule clause, exactly as the dispatch carries no line for this shape');
});

// dest.ok is effectively guaranteed at this call site (the diff was just written
// into that directory), but a display line must never be able to kill a spawn.
test('a task dir the confinement REFUSES drops the scope line and still spawns the review', async () => {
  const f = mkVerdict();
  openTicket(f);
  {
    const ts = f.tstore.load(f.team.root);
    ts.find((x) => x.id === 't1').taskDir = 'tasks/../../../../../../etc/pwn';
    f.tstore.save(f.team.root, ts);
  }
  const t = f.one('t1');
  // ENTER: this must be the arm that THROWS, not one that merely returns null —
  // a pointer that resolved to nothing would drop the line for an unrelated
  // reason and make the absences below vacuous. _ticketDiffDest reports both
  // arms the same way (it catches and returns `{ok:false}`), so the throw is
  // asserted where it actually happens, against the resolver itself.
  // Read OFF THE RECORD, never restated as a literal: a hardcoded string asserts
  // a throw the ticket under test may not produce, so the fixture could be
  // changed to a resolvable pointer without this ENTER noticing.
  assert.strictEqual(t.taskDir, 'tasks/../../../../../../etc/pwn',
    'ENTER: the ticket must carry the escaping pointer');
  assert.throws(() => teamCost.resolveTaskDir({
    taskDir: t.taskDir,
    projectDir: clodexPaths.projectDirFor(f.home, f.team.root),
    projectsRoot: pathReal.join(f.home, 'projects'),
    homedir: osReal.homedir(),
  }), 'ENTER: the confinement must REFUSE this pointer, not merely fail to place it');
  assert.strictEqual(f.m._ticketDiffDest(f.team, t).ok, false,
    'ENTER: and the caller must see that refusal as an unusable destination');

  let scope = null;
  f.m._handleTeamReview = (_s, body) => { scope = body; };
  f.m._spawnTicketReview(f.team, 't1', '/tmp/d.diff');

  assert.ok(scope, 'the review is still spawned — a rendering line must not be able to strand it');
  assert.ok(!/TASK DIR: /.test(scope), 'and names no task dir at all rather than a refused one');
  // Scoped to the RENDERED prefix, exactly as the dispatch twin in
  // session-manager.test.js is. The whole-scope form was `!includes('etc/pwn')
  // || includes('SPEC')`, whose right disjunct is unconditionally true for any
  // ticket carrying a spec — so it passed even against a scope that rendered the
  // escaping pointer itself. The spec arrives verbatim below the slice and may
  // legitimately carry the string.
  assert.ok(scope.includes('SPEC — what this ticket'),
    'ENTER: the spec section must be present, or indexOf returns -1 and the slice is the whole scope minus one character');
  const rendered = scope.slice(0, scope.indexOf('SPEC — what this ticket'));
  assert.ok(!rendered.includes('etc'),
    'nothing Clodex RENDERED mentions the escaping target — only the lead\'s own text does');
});

const reworkVerdict = (items) => `VERDICT: REWORK\n\nMUST-FIX\n${items}\n\nNITS\n- naming`;
const leadNote = (f) => {
  const notes = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(notes.length, 1, `ENTER: exactly one lead delivery; got ${notes.length}`);
  return notes[0].body;
};
const handNote = (f) => {
  const notes = f.gated.filter((g) => g.target === 'team-hand');
  assert.strictEqual(notes.length, 1, `ENTER: exactly one hand delivery; got ${notes.length}`);
  return notes[0].body;
};

test('t906: a REWORK with a live seat is dispatched to that seat, not to the lead', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    reworkVerdict('- the guard is inverted\n- the sweep drops the row'));

  const hand = handNote(f);
  assert.match(hand, /\[ticket t1 rejected\]/, 'it arrives as a rejection, the shape the seat already handles');
  assert.match(hand, /the guard is inverted/, 'carrying the must-fix items inline');
  assert.match(hand, /the sweep drops the row/, 'all of them, uncapped — the hand has to act on every one');
  assert.match(hand, /\S*review-t1-r1\.verdict\.md/, 'and the path to the reasoning it must not re-derive');

  const t = f.one('t1');
  assert.strictEqual(t.state, 'open',
    "the ticket is reopened — the transition is _rejectTicketFromLoop's, whole, and a second rejecter skipping any of it is the defect this arm exists to prevent");
  assert.strictEqual(t.reworkRound, 1, 'the rework round is counted');
  assert.strictEqual(t.verdict, 'REWORK', 'and the verdict still landed on the record');
  assert.ok(!('loopStep' in t), 'the loop step is cleared');
  assert.deepStrictEqual((t.reworkReasons || []).map((r) => r.by), ['ticket-loop'],
    'the reason is filed under the loop, exactly as the suite-red reject files it');
  assert.match(t.reworkReasons[0].reason, /the review came back REWORK/);

  const rejects = f.broadcasts.filter((b) => b.msg && b.msg.type === 'task' && /rejected/.test(b.msg.body || ''));
  assert.strictEqual(rejects.length, 1, 'ENTER: the rejection was broadcast, or the cause below reads off nothing');
  assert.ok(!/suite red/.test(rejects[0].msg.body),
    `the suite is GREEN by construction on this path — a broadcast blaming it sends whoever is debugging to the branch instead of to the verdict. Got: ${rejects[0].msg.body}`);
  assert.match(rejects[0].msg.body, /review REWORK/, 'it names the cause that actually fired');
});

test('t906: a SECOND REWORK round dispatches again and the brief names the round it opened', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');

  const r1 = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(r1.name), reworkVerdict('- first round'));
  assert.match(leadNote(f), /rework round 1/, 'ENTER: round 1 dispatched and was briefed as round 1');
  f.gated.length = 0;

  const ts = f.tstore.load(f.team.root);
  const i = ts.findIndex((t) => t.id === 't1');
  ts[i] = { ...ts[i], state: 'done', loopStep: 'review' };
  f.tstore.save(f.team.root, ts);
  const r2 = spawnReviewer(f, 'scope', { ticketId: 't1' });
  await f.m._handleReviewDone(f.m.sessions.get(r2.name), reworkVerdict('- still inverted'));

  assert.strictEqual(f.one('t1').reworkRound, 2, 'the second rejection counts up');
  assert.match(leadNote(f), /rework round 2/,
    'and the brief reports the round it OPENED — read post-bump, so a pre-bump read would say 1 twice');
});

test('t906: the lead gets a BRIEF carrying the must-fix TITLES, so the verdict need not be opened', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  const bulk = 'x'.repeat(15839);

  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    `VERDICT: REWORK\n\n${bulk}\n\nMUST-FIX\n- the guard is inverted\n- the sweep drops the row`);

  const body = leadNote(f);
  assert.match(body, /2 must-fixes/, 'the count is still there');
  assert.match(body, /^- the guard is inverted$/m,
    'and so is the first TITLE — the acceptance criterion of the whole change, since a count cannot be judged and a lead handed one opens the file anyway');
  assert.match(body, /^- the sweep drops the row$/m, 'and the second');
  assert.match(body, /Sent straight to team-hand for rework \(rework round 1\)/,
    'the brief names WHICH seat received it — otherwise the lead has to look');
  assert.match(body, /NO action is owed from you/, 'and says so explicitly, which is the point of the brief');
  assert.ok(!body.includes(bulk), 'and it is still not the body');

  assert.match(body, /\[agent:task respec t1\]/,
    'the stop channel is a SENTENCE, not a new verb: respec already delivers to a dispatched assignee and keeps its tree');
  const suggested = body.match(/\[agent:[^\]]+\]/g) || [];
  assert.ok(suggested.length > 0, 'ENTER: the brief suggests at least one route');
  for (const intent of suggested) {
    assert.ok(parseWithRegistry(intent) !== null,
      `the brief tells the lead to run ${intent}, so it must parse — an unrecognized verb is a dead end at 3am`);
  }
});

test('t906: the brief caps both the number of titles and their length, and says how many it dropped', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  const long = 'z'.repeat(400);
  const items = ['one', 'two', 'three', 'four', 'five', 'six', long].map((s) => `- ${s}`).join('\n');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict(items));

  const body = leadNote(f);
  const listed = body.split('\n').filter((l) => /^- (?:one|two|three|four|five|six|z)/.test(l));
  assert.strictEqual(listed.length, 5, 'at most five titles reach the lead');
  assert.match(body, /^\+2 more, in the verdict file below\.$/m,
    'and the two it dropped are STATED — a list read as complete is worse than no list');
  assert.ok(!body.includes(long),
    'a 400-byte title is not passed through whole — a reviewer writes free text, and without a per-line bound one pathological item puts the whole verdict back into the context this protects');
  assert.ok(body.length < 1200, `the whole brief stays small; got ${body.length} bytes`);

  const hand = handNote(f);
  assert.ok(hand.includes(long),
    "the seat gets every item in full — the hand's copy is deliberately NOT capped, because it is the one that has to act on each");
});

test('t906: with NO live seat the lead gets the path AND is told the rework is OWED', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  f.m.sessions.delete('team-hand');

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict('- the guard is inverted'));

  assert.deepStrictEqual(f.gated.filter((g) => g.target === 'team-hand'), [],
    'ENTER: nothing was sent to a seat that is not there — _rejectTicketFromLoop resolves the seat BEFORE it writes, so with none the ticket stays as it was and the lead is the only reader');
  const body = leadNote(f);
  assert.match(body, /rework was NOT dispatched/, 'the lead is told the dispatch did not happen');
  assert.match(body, /OWED/, 'and that it is owed — silence here is the original defect wearing a different hat');
  assert.match(body, /\[agent:task reject t1\]/, 'with the route that sends it back by hand');
  assert.match(body, /\S*review-t1-r1\.verdict\.md/,
    'and the full verdict path, because on this arm the lead is the only remaining reader');
  assert.match(body, /^- the guard is inverted$/m, 'the titles are still there — they are what the lead re-emits');

  assert.strictEqual(f.one('t1').reworkRound, undefined,
    'and nothing was counted: a rework nobody received must never read as delivered');
});

test('a rework that no hand could take is dated on the board as stopped, and a rework that was sent never is', async () => {
  for (const sent of [false, true]) {
    const f = mkVerdict();
    openTicket(f, 'tasks/verdict-routing — fix the route');
    const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
    if (!sent) f.m.sessions.delete('team-hand');
    const stopsFrom = f.one('t1').events.length;
    const seen = [];
    const off = f.tstore.onSave((root, rows) => seen.push(ticketStep(rows.find((t) => t.id === 't1'), null, null, Date.now())));

    await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict('- the guard is inverted'));
    off();

    const row = f.one('t1');
    assert.strictEqual(row.verdict, 'REWORK', 'ENTER: the verdict landed');
    assert.ok(seen.length >= 2, `ENTER: every save of the row was read, got ${seen.length}`);
    const stops = row.events.slice(stopsFrom).filter((e) => e.kind === 'escalated');
    if (sent) {
      assert.strictEqual(row.state, 'open', 'ENTER: the rework went out');
      assert.deepStrictEqual([stops, seen.filter((s) => s.code === 'stopped')], [[], []]);
      assert.strictEqual(ticketStep(row, null, null, Date.now()).text, 'rework, round 1');
    } else {
      assert.deepStrictEqual(stops.map((e) => [e.by, e.step]), [['ticket-loop', 'rework not sent']]);
      assert.deepStrictEqual(ticketStep(row, null, null, stops[0].at + 240000), { code: 'stopped', text: 'stopped: needs the lead (rework not sent) (4m)', since: stops[0].at });
    }
  }
});

test('a rework that reopened the ticket but reached no seat leaves it open and stopped', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => ({ ...t, state: 'done', loopStep: 'review', closedAt: Date.now() })));
  const deliver = f.m._gatedDeliver;
  const tried = [];
  f.m._gatedDeliver = function (target, ...rest) {
    if (target !== 'team-hand') return deliver.call(this, target, ...rest);
    tried.push(target);
    return { error: 'gone' };
  };
  const stopsFrom = f.one('t1').events.length;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict('- the guard is inverted'));

  const row = f.one('t1');
  assert.deepStrictEqual(tried, ['team-hand'], 'ENTER: the rework was tried and failed');
  assert.deepStrictEqual([row.state, row.reworkRound, row.loopStep], ['open', 1, undefined]);
  const stops = row.events.slice(stopsFrom).filter((e) => e.kind === 'escalated');
  assert.deepStrictEqual(stops.map((e) => [e.by, e.step]), [['ticket-loop', 'rework not sent']]);
  assert.deepStrictEqual(ticketStep(row, null, null, stops[0].at + 240000), { code: 'stopped', text: 'stopped: needs the lead (rework not sent) (4m)', since: stops[0].at });
});

test('a rework that was not sent: retry names task reject, and reject reopens the done ticket', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => ({ ...t, state: 'done', loopStep: 'review', closedAt: Date.now() })));
  f.m.sessions.delete('team-hand');
  await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict('- the guard is inverted'));
  f.m.sessions.delete(rec.name);
  assert.strictEqual(f.one('t1').state, 'done', 'ENTER: the ticket is still done');
  const replies = [];
  f.m._injectText = (_s, text) => { replies.push(text); };
  const before = f.injected.length;

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'retry', id: 't1', who: null, body: '' });
  const said = [...replies, ...f.injected.slice(before).map((i) => JSON.stringify(i))].join('\n');
  assert.match(said, /The REWORK verdict is on the ticket but no hand has it: \[agent:task reject t1\] <must-fixes> sends it to the ticket's hand, or to a fresh one on the same branch and tree when that hand is gone\. If the reply names no seat, \[agent:task assign t1 <who>\] delivers it\./);

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'the guard is inverted' });
  assert.deepStrictEqual([f.one('t1').state, f.one('t1').reworkRound], ['open', 1]);
});

test('t906: an ACCEPT is untouched — the brief lines are REWORK-only', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: ACCEPT\n\nMUST-FIX: none\n\nlooks right');

  assert.deepStrictEqual(f.gated.map((g) => g.target), ['lead'],
    'the ACCEPT path sends exactly one message, to the lead, as it always did');
  const body = leadNote(f);
  const path = (body.match(/\S*review-t1-r1\.verdict\.md/) || [null])[0];
  assert.ok(path, 'ENTER: the ACCEPT brief still cites its verdict file');
  assert.strictEqual(body, [
    '[ticket t1 ACCEPT] review round 1, no must-fixes.',
    'Landed on the ticket record; the board shows it via [agent:task list all].',
    `Full verdict (44 bytes): ${path}`,
  ].join('\n'),
  '"ACCEPT is out of scope" is the claim, and one extra line here is a change to the merge path\'s only lead signal');
  assert.strictEqual(f.one('t1').reworkRound, undefined, 'and nothing was rejected');
});

test('t906: mustFixTitles returns one title per counted must-fix, marker stripped', () => {
  const { mustFixTitles } = require('../tickets-store');
  const cases = [
    '- the guard is inverted\n- the sweep drops the row',
    '1. first\n2) second\n3. third',
    '- parent\n  - child\n  - child two\n- sibling',
    '  - all indented\n  - both of them',
    'bare prose with no marker at all',
    '---\n- after a rule\n- and another',
  ];
  for (const mf of cases) {
    assert.strictEqual(mustFixTitles(mf).length, countMustFix(mf),
      `count/title parity, the invariant the brief rests on — a brief saying "3 must-fixes" and listing two is one the lead must open the verdict to reconcile. Case:\n${mf}`);
  }
  assert.deepStrictEqual(mustFixTitles('- the guard is inverted\n- the sweep drops the row'),
    ['the guard is inverted', 'the sweep drops the row'], 'the bullet marker is not part of the title');
  assert.deepStrictEqual(mustFixTitles('1. first\n2) second'), ['first', 'second'], 'nor is an ordered marker');
  assert.deepStrictEqual(mustFixTitles('- parent\n  - child\n- sibling'), ['parent', 'sibling'],
    'sub-bullets are not titles, exactly as they are not counted');
  assert.deepStrictEqual(mustFixTitles('bare prose'), ['bare prose'],
    'the floor-of-one arm yields the line itself, so the count still has a title');
  assert.deepStrictEqual(mustFixTitles(null), [], 'absent is no titles');
  assert.deepStrictEqual(mustFixTitles('(none)'), [], 'and so is a placeholder — not a title reading "(none)"');
});

test('t906: a THROWING verdict-body write costs neither the dispatch nor the brief', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });
  f.m._writeVerdictBody = () => { throw new Error('the disk went away'); };

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), reworkVerdict('- the guard is inverted'));

  assert.deepStrictEqual(f.killed, [rec.name],
    'the reviewer still retires — hoisted out of the notification, this write sits in the window bookReview closes, and an escape here skips the kill, the cost row, the dispatch AND the brief');
  const hand = handNote(f);
  assert.match(hand, /the guard is inverted/, 'the rework still reached the seat');
  assert.match(hand, /could NOT be saved \(the verdict body write threw: the disk went away\)/,
    'and says why there is no file to read, rather than citing one that was never written');
  const body = leadNote(f);
  assert.match(body, /Sent straight to team-hand/, 'the brief still says the rework was dispatched');
  assert.match(body, /could NOT be saved/, 'and is honest that the verdict body is gone');
  assert.strictEqual(f.one('t1').reworkRound, 1, 'and the rejection landed');
});

test('a one-line ACCEPT verdict whose MUST-FIX reads "(none)" is announced with no must-fixes', async () => {
  const f = mkVerdict();
  openTicket(f, 'tasks/verdict-routing — fix the route');
  const rec = spawnReviewer(f, 'scope', { ticketId: 't1' });

  await f.m._handleReviewDone(f.m.sessions.get(rec.name),
    '**VERDICT**: ACCEPT — **MUST-FIX**: (none) — **NITS**: (1) the helper is duplicated in two files');

  assert.strictEqual(f.gated.length, 1, 'ENTER: the notification was sent');
  assert.match(f.gated[0].body, /\[ticket t1 ACCEPT\] review round 1, no must-fixes\./);
  assert.ok(!/1 must-fix/.test(f.gated[0].body), 'and not "1 must-fix"');
});
