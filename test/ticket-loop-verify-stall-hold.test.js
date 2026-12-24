'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { ticketInFlight } = require('../tickets-store');
// The REAL parser for the t384 subjects below: these
// fixtures feed `ps` output verbatim off a live observation, and a hand-computed
// millisecond value here would agree with a wrong parser forever.
const { parseCpuTime } = require('../stall-evidence');
const {
  mkRepo, commitOnBranch, untilSpawned, mkLoop, strand,
} = require('./helpers/ticket-loop-verify-fixture');

// ── t384: the review step's stall alarm probes the reviewer seat ───────────
//
// The measured false alarm: on t377 the watchdog fired `stalled: the ticket loop
// is stuck at "review"` while clodex-reviewer-377-r1 was demonstrably working —
// 1.27MB of transcript, +135KB in the preceding 8 minutes, a Read call in
// flight. A 39KB diff simply takes longer than the window.
//
// These go through the REAL `_sweepTeamTickets` rather than calling the
// classifier, because the claim under test is that the sweep CONSULTS it. A
// pure-classifier test passes just as well against a sweep that never asks.
//
// Every subject below carries an ENTER assertion that the alarm WOULD have
// fired at that instant — a suppression test whose fixture never reached the
// stall condition passes trivially and asserts nothing at all (t377's journal
// records exactly that mistake being made here).

// A live reviewer seat for `ticketId`, with a transcript of `size` bytes.
// The record fields are the ones `_liveReviewSeatsFor` resolves on, which are the
// same ones review-done routes a verdict on.
function reviewerSeat(f, ticketId, size, name = 'team-reviewer-1-r1') {
  f.persistence.upsert({ name, ephemeral: true, reviewFor: 'lead', reviewTicket: ticketId });
  f.m.sessions.set(name, {
    name, type: 'claude', agentType: 'claude', cwd: f.team.root,
    pty: { pid: 4242 }, activityState: 'idle',
  });
  const dir = pathReal.join(f.home, 'run', name);
  fsReal.mkdirSync(dir, { recursive: true });
  const file = pathReal.join(dir, 'transcript.jsonl');
  fsReal.writeFileSync(file, 'x'.repeat(size));
  return {
    session: f.m.sessions.get(name),
    name,
    grow: (by) => fsReal.appendFileSync(file, 'y'.repeat(by)),
  };
}

// The sweep at `t`, with the reviewer's CPU reading whatever the caller says.
// The SAMPLER is stubbed rather than `childProcess`: what is under test is the
// classification, and a real `ps` would report this process's tree, which is a
// number nobody can make flat on demand — the fixture pid is not even in the
// process table, so an unstubbed sampler returns null and every verdict here
// collapses to `wedged` for the wrong reason.
//
// t399 moved the probe from the CLI pid to the pty's whole process TREE, so the
// stubbed name is `_samplePtyTreeCpuMs`. The number it returns still means the
// same thing to the classifier (accumulated ms), which is why every assertion
// below is unchanged across that move.
function sweepAt(f, t, cpuMs) {
  f.m._samplePtyTreeCpuMs = async () => cpuMs;
  return f.m._sweepTeamTickets(f.team, t);
}

const nudgesOf = (f) => f.gated.filter((g) => g.sender === 'ticket-watchdog');

// A ticket parked at `review`, quiet for an hour — i.e. well past the stall
// window, so the alarm is due on the very next sweep.
function heldAtReview(f, quietFor = 60 * 60 * 1000, at = Date.now()) {
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'review', lastActivityAt: at - quietFor, nudgedAt: null,
  }]);
}

test('t384: a reviewer whose transcript is GROWING suppresses the stall alarm', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_135_000);

  // Sweep 1 takes the baseline. No previous sample exists, so this one cannot
  // classify anything — and it must not alarm on that ignorance either.
  await sweepAt(f, t0, 50_000);
  assert.strictEqual(nudgesOf(f).length, 0, 'the baseline sweep does not alarm on a seat it has not measured yet');
  assert.ok(rv.session._reviewLiveSample, 'ENTER: the baseline really was taken');

  // The 03:08Z observation: +135KB across 8 minutes. CPU is held FLAT on
  // purpose — every other growth fixture let CPU rise too, and a CPU-only
  // implementation then survived the whole suite because the second signal was
  // covering for the first. Growth must suppress on its own.
  rv.grow(135_000);
  await sweepAt(f, t0 + (8 * 60 * 1000), 50_000);

  assert.strictEqual(nudgesOf(f).length, 0, 'a seat writing 135KB in 8 minutes is not stalled');
  // ENTER — the trap this file's t377 sibling fell into. Without it, a fixture
  // that never reached the alarm would pass this test with the probe deleted.
  const t = f.one();
  assert.strictEqual(t.loopStep, 'review', 'ENTER: the ticket is still held at review');
  assert.strictEqual(ticketInFlight(t), true, 'ENTER: and still in flight, so the sweep considered it');
  assert.strictEqual(t.nudgedAt || null, null,
    'ENTER: no alarm was stamped either — the suppression is real, not a missed pass');
});

test('t384: THE COMPOSING CASE — flat transcript with rising CPU must not alarm', async () => {
  // The mutant-killer. A probe keying on transcript GROWTH alone classifies this
  // as a wedge and fires, which is precisely the false alarm this ticket removes.
  // The numbers are the 03:11Z observation: the file did not move for minutes
  // while CPU went 0:52.00 -> 0:53.13.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_270_000);

  await sweepAt(f, t0, parseCpuTime('0:52.00'));
  const sizeAtBaseline = rv.session._reviewLiveSample.size;

  // Deliberately NOT grown: the seat is composing a long message.
  await sweepAt(f, t0 + 40_000, parseCpuTime('0:53.13'));
  // THREE sweeps, not two, and the third is what makes this a mutant-killer
  // again. Since the two-consecutive-wedged rule landed, a growth-only probe
  // reaches only ONE unconfirmed wedge in two sweeps, downgrades it to
  // `unknown`, and passes a two-sweep fixture green — the name would claim a
  // kill it no longer had. The confirmation step moved the boundary this
  // fixture was written against without failing it, the same way it did to the
  // two-seat subject below.
  await sweepAt(f, t0 + 80_000, parseCpuTime('0:54.31'));

  assert.strictEqual(rv.session._reviewLiveSample.size, sizeAtBaseline,
    'ENTER: the transcript really did not grow — this is the shape a growth-only probe calls wedged');
  assert.strictEqual(nudgesOf(f).length, 0, 'CPU is accruing, so the seat is composing, not wedged');
  assert.strictEqual(f.one().nudgedAt || null, null, 'ENTER: and nothing was stamped');
});

test('t384: both signals flat DOES alarm, and names the seat', async () => {
  // The alarm is not removed, only made honest. A reviewer that genuinely wedges
  // must still reach the lead — t377's whole point.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_270_000);

  await sweepAt(f, t0, 52_000);
  await sweepAt(f, t0 + (2 * 60 * 1000), 52_000);   // no growth, no CPU
  // ONE wedged classification is not enough since r2: Linux procps reports CPU
  // in whole seconds, so a composing turn can read as exactly 0 for a single
  // sample. The verdict must repeat before it alarms.
  assert.strictEqual(nudgesOf(f).length, 0,
    'ENTER: a single wedged sample is held, not fired — one bad sample must not alarm');
  await sweepAt(f, t0 + (4 * 60 * 1000), 52_000);

  const n = nudgesOf(f);
  assert.strictEqual(n.length, 1, 'a wedged reviewer is still reported, once the verdict repeats');
  assert.match(n[0].body, /loop is stuck at "review"/, 'the step wording survives');
  assert.match(n[0].body, new RegExp(rv.name), 'and now it names the seat to go look at');
  assert.match(n[0].body, /WEDGED/);
  assert.match(n[0].body, /no transcript growth and no CPU/, 'stating both signals, since one alone proves nothing');
});

test('t384: the probe runs ONLY at the review step — other steps are unqualified', async () => {
  // `verify` has no seat behind it. A probe consulted there returns null, and
  // reading null as a verdict would either silence the step or decorate its
  // alarm with a claim about a seat that does not exist.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', lastActivityAt: t0 - (60 * 60 * 1000), nudgedAt: null,
  }]);
  let sampled = 0;
  f.m._samplePtyTreeCpuMs = async () => { sampled += 1; return 52_000; };

  await f.m._sweepTeamTickets(f.team, t0);

  const n = nudgesOf(f);
  assert.strictEqual(n.length, 1, 'ENTER: the verify step still alarms exactly as before');
  assert.match(n[0].body, /loop is stuck at "verify"/);
  assert.strictEqual(sampled, 0, 'and no seat was probed, because none is behind this step');
  assert.ok(!/reviewer|WEDGED/.test(n[0].body), 'so the body claims nothing about one');
});

test('t399: a one-off tree-CPU DROP is absorbed by the confirm step', async () => {
  // Tree sums are NOT monotonic the way one pid's TIME is: a child that exits
  // between samples takes its accumulated CPU OUT of the total, so the delta
  // goes negative while the root accrues normally. `cpuAccrued` is a `>=` on
  // that delta, so the drop reads `wedged` — and the two-consecutive rule is
  // the only thing standing between that and an alarm about a healthy seat.
  // Asserted through the REAL sampler rather than a re-implemented downgrade,
  // because a copy of the confirm logic drifts and this is the property that
  // makes the phase-2 wake safe to write.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  reviewerSeat(f, 't1', 1_270_000);

  await sweepAt(f, t0, parseCpuTime('4:10.00'));                       // root + a busy child
  await sweepAt(f, t0 + (2 * 60 * 1000), parseCpuTime('0:15.00'));     // the child exited: the sum DROPS
  assert.strictEqual(nudgesOf(f).length, 0,
    'ENTER: the drop alone raised nothing — one non-monotonic step is not a wedge');
  // And the seat is not left latched: CPU accruing again clears it, so the drop
  // cannot combine with a later single bad sample to alarm.
  await sweepAt(f, t0 + (4 * 60 * 1000), parseCpuTime('0:45.00'));
  await sweepAt(f, t0 + (6 * 60 * 1000), parseCpuTime('0:45.00'));
  assert.strictEqual(nudgesOf(f).length, 0,
    'a drop followed by one flat sample is still only one confirmed wedge, which does not alarm');
});

test('t384: a review step with NO live reviewer alarms as before, mentioning no seat', async () => {
  // The seat retired, or never spawned. There is nothing to probe, and the
  // pre-t384 alarm is the right one — silence here would delete the alarm for
  // exactly the case t377 built the loop-held wording for.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);

  await sweepAt(f, t0, 52_000);

  const n = nudgesOf(f);
  assert.strictEqual(n.length, 1, 'ENTER: the alarm fires on the FIRST sweep, with no baseline needed');
  assert.match(n[0].body, /loop is stuck at "review"/);
  assert.ok(!/WEDGED|reviewer team-/.test(n[0].body), 'and invents no seat to blame');
});

test('t384: a reviewer that wedges AFTER a healthy stretch is still caught', async () => {
  // Suppression is per-sweep, not a latch. A `continue` that also stamped the
  // ticket, or a probe consulted once, would buy a wedged seat permanent silence
  // — the failure mode t377's orphan arm documents, arrived at from this side.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_000_000);

  await sweepAt(f, t0, 50_000);
  rv.grow(100_000);
  await sweepAt(f, t0 + (2 * 60 * 1000), 52_000);
  assert.strictEqual(nudgesOf(f).length, 0, 'ENTER: the healthy stretch really was suppressed');

  // Now it wedges: nothing written, no CPU. Two sweeps, because the verdict must
  // repeat before it alarms (r2 nit 4).
  await sweepAt(f, t0 + (4 * 60 * 1000), 52_000);
  await sweepAt(f, t0 + (6 * 60 * 1000), 52_000);
  assert.strictEqual(nudgesOf(f).length, 1, 'the sweeps after it catch it — suppression is not a latch');
});

test('t384 r2 MUST-FIX: another project\'s reviewer cannot suppress THIS board\'s alarm', async () => {
  // `nextTicketId` maxes over ONE board's list, so `t1` exists on every project
  // simultaneously — two boards sharing a ticket id is the NORMAL case, not an
  // edge. An unscoped walk of the sessions map lets project B's live reviewer
  // answer for project A's `t1` and suppress its alarm, and project A has no
  // seat at all: silent alarm deletion, which is the one outcome the spec
  // forbids. Every sibling resolver in session-manager.js is project-scoped for
  // this reason, and _sweepTeamTickets already documents the same per-BOARD /
  // per-PROJECT hazard for `watchdogMs`.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);

  // A live, HEALTHY reviewer for `t1` — belonging to a DIFFERENT project. Its
  // cwd is a separate git repo, so `_projectRootFor` resolves it elsewhere.
  const other = mkRepo();
  const name = 'other-reviewer-1-r1';
  f.persistence.upsert({ name, ephemeral: true, reviewFor: 'lead', reviewTicket: 't1' });
  f.m.sessions.set(name, {
    name, type: 'claude', agentType: 'claude', cwd: other.dir,
    pty: { pid: 5150 }, activityState: 'idle',
  });
  const dir = pathReal.join(f.home, 'run', name);
  fsReal.mkdirSync(dir, { recursive: true });
  fsReal.writeFileSync(pathReal.join(dir, 'transcript.jsonl'), 'x'.repeat(500_000));

  // ENTER: the foreign seat is live, carries THIS ticket's id, and is exactly
  // the shape that would suppress — so the assertion below is about scoping,
  // not about a seat that failed to qualify for some other reason.
  assert.ok(f.m.sessions.get(name) && !f.m.sessions.get(name)._dead, 'ENTER: the other project\'s reviewer is live');
  assert.strictEqual(f.persistence.get(name).reviewTicket, 't1', 'ENTER: and it claims the same ticket id');
  const otherRoot = f.m._projectRootFor(f.m.sessions.get(name));
  assert.ok(otherRoot, 'ENTER: the foreign seat resolves to a project root at all');
  assert.notStrictEqual(otherRoot, f.team.root, 'ENTER: but it belongs to another project');
  assert.deepStrictEqual(f.m._liveReviewSeatsFor(f.team, 't1'), [],
    'the resolver refuses it — this board has no reviewer seat');

  await sweepAt(f, t0, 52_000);

  const n = nudgesOf(f);
  assert.strictEqual(n.length, 1, 'the seatless board still alarms — no foreign seat can silence it');
  assert.match(n[0].body, /loop is stuck at "review"/);
  assert.ok(!new RegExp(name).test(n[0].body), 'and the alarm names no seat, because this board has none');
});

test('t384 r2: with two seats on one ticket, ANY live one suppresses', async () => {
  // `keepHold` leaves a round-1 seat alive still carrying `reviewTicket` while
  // round 2 runs, so two records legitimately share one id. A first-match probe
  // reads whichever the map yields first and can call a working round-2 seat
  // wedged because a stranded round-1 seat is flat. Where the resolver is
  // ambiguous this fails toward "alive": the ticket exists to remove false
  // alarms, not to add a new way of producing them.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);

  const stranded = reviewerSeat(f, 't1', 200_000, 'team-reviewer-1-r1');
  const working = reviewerSeat(f, 't1', 900_000, 'team-reviewer-1-r2');
  assert.strictEqual(f.m._liveReviewSeatsFor(f.team, 't1').length, 2,
    'ENTER: both seats really do claim this ticket');

  // THREE sweeps, and the count is load-bearing: a wedge must be seen TWICE
  // before it alarms, so with only two sweeps the stranded seat is still at
  // `unknown` and a first-match implementation would suppress for the WRONG
  // reason — passing this test while carrying the defect. Only a CONFIRMED
  // stranded wedge discriminates the two.
  await sweepAt(f, t0, 52_000);
  working.grow(120_000);
  await sweepAt(f, t0 + (2 * 60 * 1000), 52_000);
  working.grow(120_000);
  await sweepAt(f, t0 + (4 * 60 * 1000), 52_000);

  assert.strictEqual(stranded.session._reviewWedgedOnce, true,
    'ENTER: the stranded seat really is at a CONFIRMED wedge — it would alarm on its own');
  assert.ok(stranded.session._reviewLiveSample, 'ENTER: and it really was sampled, not skipped');
  // What this proves, precisely: a CONFIRMED wedge on one seat does not alarm
  // while a sibling exists that is not wedged. The sibling suppresses on
  // `unknown`, not on `moving` — the early return on the stranded seat's
  // `unknown` in sweeps 1 and 2 meant the working seat was never sampled, so
  // sweep 3 is its first. That is weaker than the comment above describes, and
  // deliberately left alone: growing the working seat earlier would re-open the
  // fixture that just caught mutant J, and a first-match probe still fails here
  // either way because it never reaches the sibling at all.
  assert.strictEqual(nudgesOf(f).length, 0,
    'a confirmed wedge is not reported while a sibling seat is anything but wedged');
});

test('t384 r2: a too-short gap does not reset the baseline — the coupling is latency, not silence', async () => {
  // MIN_GAP_MS (30s) must stay below the watchdog's sweep interval (60s), and
  // nothing enforces that across the two files. If a sweep interval below 30s
  // were configured and each sample overwrote the baseline, no pair could ever
  // span the minimum: every probe answers `unknown`, the caller defers on
  // `unknown`, and the review alarm is gone permanently with no error and no log
  // line — this ticket's own failure mode, one layer up.
  //
  // Keeping the older baseline makes the gap GROW until it qualifies, so the
  // constraint enforces itself instead of resting on a comment.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_000_000);

  await sweepAt(f, t0, 50_000);
  const baseline = rv.session._reviewLiveSample;
  assert.ok(baseline, 'ENTER: a baseline was taken');

  // Three sweeps 10s apart — every gap below MIN_GAP_MS.
  await sweepAt(f, t0 + 10_000, 50_000);
  await sweepAt(f, t0 + 20_000, 50_000);
  assert.strictEqual(rv.session._reviewLiveSample.at, baseline.at,
    'the baseline is KEPT, so the measurable gap keeps growing');

  // 40s past the baseline: now the pair spans MIN_GAP_MS and classifies. Flat
  // transcript, flat CPU — a wedge, held once, then confirmed.
  await sweepAt(f, t0 + 40_000, 50_000);
  await sweepAt(f, t0 + 80_000, 50_000);
  assert.strictEqual(nudgesOf(f).length, 1,
    'a readable verdict is eventually reached — deferred, never deleted');
});

test('t384 r3: the idle-alive clause reports the MEASURED flat stretch, not the ticket age', async () => {
  // Two different durations, and the clause names the seat's. `flatFor` only
  // reaches stallMs after the ticket has been quiet for at least twice that, so
  // passing the ticket age says "2h" about a seat measured flat for 40m — a
  // confidently-wrong number in an alarm, which is what stall-evidence.js's
  // header refuses.
  //
  // Pinned HERE and not in the unit test: the formatter is handed a
  // self-consistent pair and cannot tell they came from different clocks. The
  // mismatch only exists at the call site.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_000_000);

  await sweepAt(f, t0, 50_000);
  // 40m later: CPU well past the rate threshold, transcript never grown. That is
  // idle-alive — burning CPU for longer than the whole stall window with nothing
  // written — and it is the only verdict whose clause carries a duration.
  await sweepAt(f, t0 + (40 * 60 * 1000), 60_000);

  const n = nudgesOf(f);
  assert.strictEqual(n.length, 1, 'ENTER: the alarm fired, so there is a clause to inspect');
  assert.match(n[0].body, /is running \(CPU is accruing\)/, 'ENTER: and it is the idle-alive clause');
  assert.match(n[0].body, /no progress for 2h/, 'the TICKET has been quiet for 100m');
  assert.match(n[0].body, /written nothing for 40m/, 'but the SEAT was measured flat for 40m');
  assert.ok(!/written nothing for 2h/.test(n[0].body),
    'the seat clause must not borrow the ticket clock — that is the confidently-wrong field');
});

test('t384 r3: a too-short gap does not CLEAR a wedge confirmation either', async () => {
  // The same trap as the subject above, one layer over, and introduced by the
  // fix for it: `_reviewWedgedOnce` is new state, and new defensive state needs
  // the defence the old state just got. Clearing the flag on `unknown` means an
  // all-short-gap cadence alternates wedged/unknown forever — the flag is reset
  // before it can ever be read a second time, so the confirmation never
  // completes and the alarm is gone permanently. Silent alarm deletion, which is
  // the one outcome this ticket forbids.
  //
  // Every sweep here is 10s apart, all below MIN_GAP_MS.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const t0 = Date.now();
  heldAtReview(f, 60 * 60 * 1000, t0);
  const rv = reviewerSeat(f, 't1', 1_000_000);

  await sweepAt(f, t0, 50_000);
  await sweepAt(f, t0 + 10_000, 50_000);
  await sweepAt(f, t0 + 20_000, 50_000);
  // 30s past the kept baseline: the first pair that spans MIN_GAP_MS. Flat on
  // both signals, so this is a wedge — held, not fired.
  await sweepAt(f, t0 + 30_000, 50_000);
  assert.strictEqual(rv.session._reviewWedgedOnce, true,
    'ENTER: a wedge really was seen and recorded — the fixture reached the state it names');
  assert.strictEqual(nudgesOf(f).length, 0, 'ENTER: and one wedge alone does not alarm');

  // The short-gap sweep that used to wipe it. `unknown` means "could not read",
  // which is neither a confirmation nor a refutation.
  await sweepAt(f, t0 + 40_000, 50_000);
  assert.strictEqual(rv.session._reviewWedgedOnce, true,
    'an unreadable sample must not clear a wedge that was already measured');

  await sweepAt(f, t0 + 50_000, 50_000);
  await sweepAt(f, t0 + 60_000, 50_000);   // 30s past the new baseline: wedged, confirmed
  assert.strictEqual(nudgesOf(f).length, 1,
    'the confirmation survives the short gaps, so the alarm still eventually fires');
});

// ── t345: a verify escalation is a HOLD, not an exit ───────────────────────
//
// Every verify arm funnelled through `fail()` and, on SUCCESSFUL delivery,
// deleted `loopStep`. That left `state=done` with nothing in flight: `task done`
// bounced ("is done, not open"), the stall sweep skipped it forever, and the only
// verb that moved it was `task reject` — which increments `reworkRound` and
// records a rejection that did not happen.
//
// The asymmetry was inside ONE function: the suite-RED arm calls
// `_rejectTicketFromLoop` and reaches the hand, while `commits-on-branch` called
// `fail()` and stranded. Both are "the hand must do something more".
//
// These subjects assert the RE-ENTRY, not merely the state field. A ticket that
// transitions correctly but never spawns a review is the same defect wearing a
// different label, so every recovery subject below asserts `created.length`.

test('t345: a DELIVERED verify escalation keeps the ticket in flight', async () => {
  const repo = mkRepo();   // zero commits on tl-1 — CHECK 1 fails
  const f = mkLoop({ repo });

  await strand(f);

  assert.strictEqual(f.esc().length, 1, 'ENTER: the verify arm escalated, and it was DELIVERED');
  const t = f.one();
  assert.strictEqual(t.state, 'done', 'the ticket is not reopened — no rejection happened');
  // The assertion that must fail before the fix: the delivered arm used to
  // `_setLoopStep(..., null)` here, and the ticket fell out of flight.
  assert.strictEqual(t.loopStep, 'verify', 'the hold stays at the step that failed');
  assert.strictEqual(ticketInFlight(t), true,
    'in-flight is the property that matters: it is what the sweep and the re-entry both read');
});

test('t345: the escalation is STAMPED on the record, not only DMed', async () => {
  // The _stampMergeError precedent: the DM is the arm that can fail, so the board
  // must carry what the message may not. Stamped BEFORE the delivery for that
  // reason — a stamp written after a throw in the DM is a stamp never written.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);

  const t = f.one();
  assert.ok(t.verifyHold, 'ENTER: the hold is recorded');
  assert.strictEqual(t.verifyHold.step, 'verify: commits-on-branch', 'it names the check that failed');
  assert.match(t.verifyHold.evidence, /0 commits beyond/, 'and carries the evidence, so the board does not lie');
  assert.ok(t.verifyHold.at > 0, 'and when');
  assert.deepStrictEqual(t.events.filter((e) => e.kind === 'verify-hold').map(({ at, ...rest }) => rest),
    [{ kind: 'verify-hold', by: 'ticket-loop', step: 'verify: commits-on-branch' }], 'one verify-hold event naming the step, no evidence');
});

test('t345: task done RE-ENTERS the loop on a held ticket and REACHES A REVIEWER', async () => {
  // THE SUBJECT. Not "the state changed" — the whole point is that the review
  // actually happens. A recovery that transitions correctly and spawns nothing is
  // the same defect with a new label.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  assert.strictEqual(f.created.length, 0, 'ENTER: nothing was spawned on the red check');

  // The hand fixes exactly what the escalation named, and closes again.
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'committed it this time' });
  await untilSpawned(f);

  assert.strictEqual(f.created.length, 1, 'the re-entry reached an actual reviewer spawn');
  const t = f.one();
  assert.strictEqual(t.loopStep, 'review', 'and the ticket advanced past verify');
  assert.strictEqual(t.state, 'done', 'it was never reopened — no fake rejection');
  assert.strictEqual(Number(t.reworkRound) || 0, 0, 'and no rework round was invented');
  assert.ok(!('verifyHold' in t), 'the hold is cleared once the loop moves past it');
  assert.deepStrictEqual(t.events.filter((e) => e.kind === 'done'), [], 'a re-entry close is not a new close, so it records no done event');
});

test('t345: the re-entry replaces the report, so the reviewer reads the CURRENT one', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'ROUND TWO REPORT' });
  await untilSpawned(f);

  assert.strictEqual(f.one().report, 'ROUND TWO REPORT', 'the record carries the report that describes the tree being reviewed');
});

test('t345: a re-entry that STILL fails re-escalates and re-holds, not strands', async () => {
  // The second round must not be worse than the first: the hand may fix the wrong
  // thing, and a hold that survives only one round is the same stranding delayed.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  // Nothing committed — the same check fails again.
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'I think it is fine now' });
  for (let i = 0; i < 40 && f.esc().length < 2; i++) await new Promise((r) => setTimeout(r, 25));

  assert.strictEqual(f.esc().length, 2, 'ENTER: the second attempt escalated too');
  const t = f.one();
  assert.strictEqual(t.loopStep, 'verify', 'and the hold is still there for a third attempt');
  assert.ok(t.verifyHold, 'still stamped');
});

test('t345: the hold is CLEARED when a later run goes green — the finally, not the fail arm', async () => {
  // Aimed at the `finally` specifically, which is why it strands FIRST. Asserting
  // "a clean run carries no stamp" on a ticket that never failed a check is
  // nearly vacuous: there is nothing to clear, so it passes against code with no
  // clear at all. The stamp has to EXIST before the green run for this to be a
  // test of the clearing.
  //
  // A stamp surviving a green run is not cosmetic: the sweep reads it, so the
  // ticket would alarm "escalated, waiting for someone to act" while its review
  // is out — an alarm about a check that has already passed.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  assert.ok(f.one().verifyHold, 'ENTER: the stamp is on the record before the green run');

  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.tstore.save(f.team.root, [{ ...f.one(), loopStep: 'verify' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: this run went green and reached a reviewer');
  assert.ok(!('verifyHold' in f.one()), 'the stamp is gone — nobody owes this ticket a check any more');
});

test('t345: a reject on a held ticket still works, and clears the hold', async () => {
  // The lead's escape hatch is not removed — a genuine "this needs rework" is
  // still a rejection. It must not leave the stamp behind: a reopened ticket
  // carrying a verify hold would re-alarm about a check that is no longer pending.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'do it differently' });

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reject reopened it');
  assert.ok(!('verifyHold' in t), 'and took the hold with it');
});

test('t345: an accept on a held ticket clears the hold too', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  // Awaited DIRECTLY, not driven through `_handleTask`: accept is the one task
  // verb that is async, and the sync handler fires it unawaited. Reading the
  // record straight after the handler returns reads it BEFORE the accept has
  // written — a fixture that asserts on a state the code has not reached yet.
  await f.m._taskAccept(f.seat('lead'), f.team, { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, () => {});

  const t = f.one();
  assert.ok(!('verifyHold' in t), 'an accepted ticket owes nobody a verify');
  assert.ok(!('loopStep' in t) || t.loopStep == null, 'and is not held');
});

test('t345: the sweep re-alarms a held ticket, SAYING it is an escalation', async () => {
  // It must not read as a stall: they have different recoveries, and the sweep
  // already documents that an unmarked repeat invites the lead to re-answer what
  // it already answered.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), lastActivityAt: old, nudgedAt: null }]);
  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'ENTER: the held ticket was re-surfaced at all');
  assert.match(nudges[0].body, /escalated/i, 'the alarm says an escalation is outstanding');
  assert.match(nudges[0].body, /commits-on-branch/, 'and names the check, off the stamp');
  assert.ok(!/loop is stuck at/.test(nudges[0].body),
    'and does NOT read as a dead step — the loop is not stuck, a human owes it an action');
});

test('t345: an ORDINARY closed ticket stays silent — the hold did not widen the sweep', async () => {
  // The discriminator the whole design turns on. A fix that re-alarms on every
  // done ticket satisfies every subject above and destroys the board.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [
    { ...f.one(), id: 'held', state: 'done', loopStep: 'verify', verifyHold: { step: 'verify: commits-on-branch', at: old, evidence: 'e' }, lastActivityAt: old, nudgedAt: null },
    { ...f.one(), id: 'finished', state: 'done', lastActivityAt: old, nudgedAt: null },
  ]);

  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'exactly one — the finished ticket is not swept');
  assert.match(nudges[0].body, /\[ticket held\]/, 'ENTER: and it is the held one');
});

test('t345: respec still refuses a held ticket, but routes to the RE-CLOSE, not a reject', async () => {
  // `respec` is gated to `open` and stays that way — it is not an exit from this
  // defect. But its standing advice ("reject it first") is exactly the false
  // rejection this ticket removes, so on a held ticket it must name the real route.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  f.injected.length = 0;
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'respec', id: 't1', who: null, body: 'a corrected spec' });

  const said = f.injected.join('\n');
  assert.match(said, /is done/, 'ENTER: it still refused — respec did not become an exit');
  assert.ok(!/reject it first/.test(said), 'and does not prescribe a rejection that did not happen');
  assert.match(said, /verify: commits-on-branch/, 'it names what the ticket is actually waiting on');
});

test('t345: team-review still refuses while a check is RUNNING — the blind window is untouched', async () => {
  // The anti-widening half of the pair below. The guard exists because a ticket
  // at `verify` looks unreviewed for a whole suite run, and a bare team-review in
  // that window spawns a second, unattached reviewer. Narrowing it to skip HELD
  // tickets must not open that window for running ones.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  f.m._handleTeamReview(f.seat('lead'), 'have a look at the branch');

  const said = f.injected.join('\n');
  assert.match(said, /in the loop's verify step/, 'a running check still refuses a second reviewer');
  assert.strictEqual(f.created.length, 0, 'ENTER: and nothing was spawned');
});

test('t345: team-review is NOT refused for a HELD ticket — the escape hatch stays open', async () => {
  // The guard tells the lead to wait for the loop's own reviewer. On a held
  // ticket that reviewer is never coming: the loop ran a check, it failed, and it
  // stopped. Refusing here would close the documented escape hatch in exactly the
  // broken state it exists for, and the advice would be false as well.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  // Held at the TASK-DIR check, so the branch itself is reviewable — the case
  // where a lead plausibly wants a review anyway. Built through the real loop.
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', taskDir: null, report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.ok(f.one().verifyHold, 'ENTER: the ticket really is held');
  f.injected.length = 0;

  f.m._handleTeamReview(f.seat('lead'), 'have a look at the branch');

  const said = f.injected.join('\n');
  assert.ok(!/in the loop's verify step/.test(said),
    'the lead is not told to wait for a reviewer the loop has already given up on');
});

// ── t345 r2: the RE-VERIFY window ──────────────────────────────────────────
//
// `_taskDone`'s re-entry reaches `_runTicketLoop` with `verifyHold` STILL
// STAMPED — nothing clears it between the gate and the call, and the loop's own
// clear is the `finally`, which runs at the END. So for the whole re-run (a full
// suite: minutes, and up to 35 by the caps) the ticket is `loopStep: 'verify'`
// AND `verifyHold` set. Two readers key off exactly that pair, and both read it
// as "stopped, waiting for a human" when it means "running again".
//
// A stub gate is used rather than a slow suite: the window is defined by the
// loop being INSIDE the call, and a real suite would make the test as long as
// the window it is testing.

// Hold the loop open inside the suite check, so the re-verify window can be
// observed from outside. Returns a release fn.
function holdInSuite(f) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket) => { await gate; return real(team, ticket); };
  return release;
}

test('t345 r2: during a RE-VERIFY the team-review guard must still refuse — the blind window is real again', async () => {
  // The loop IS going to spawn a reviewer here, which is exactly the state the
  // guard protects. The r1 narrowing (`!t.verifyHold`) skips it, so a bare
  // team-review is no longer refused and spawns a second, unattached reviewer
  // whose verdict lands nowhere — the precise failure the unnarrowed guard
  // prevented, reintroduced on the recovery path.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const release = holdInSuite(f);
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' });
  // Let the re-entry reach the held suite check.
  for (let i = 0; i < 40 && f.one().loopStep !== 'verify'; i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 50));

  const t = f.one();
  assert.strictEqual(t.loopStep, 'verify', 'ENTER: the loop is inside the re-verify');
  f.injected.length = 0;
  f.m._handleTeamReview(f.seat('lead'), 'have a look at the branch');
  const said = f.injected.join('\n');

  release();
  for (let i = 0; i < 80 && f.created.length === 0; i++) await new Promise((r) => setTimeout(r, 25));

  assert.match(said, /in the loop's verify step/,
    'a RUNNING re-verify is the blind window: the loop will spawn its own reviewer, so a bare one must be refused');
  assert.strictEqual(f.created.length, 1, 'ENTER: and the loop did go on to spawn exactly one reviewer of its own');
});

test('t345 r2: a re-verify that OVERRUNS alarms as a stuck step, not as "waiting for someone to act"', async () => {
  // Someone HAS acted and the loop is running, so the held wording would be false.
  // Reachable because TICKET_SUITE_TIMEOUT_MS outlasts TICKET_STALL_MS.
  //
  // THE AGE BELOW IS PLANTED, AND THAT IS THE POINT OF THIS SUBJECT — it forces
  // the sweep past its window to inspect the WORDING of an alarm that has been
  // decided on. Read as a claim about the ordinary path it would be a trap, and
  // was one: while `lastActivityAt` was left at the first close, EVERY re-entry
  // alarmed immediately and this subject asserted the body of the alarm that
  // should never have fired. That the ordinary path raises NOTHING is a separate
  // claim, pinned by `t345 r5 MF1` with a real age and no planting. Keep both:
  // this one owns "if it does alarm, it says the right thing".
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const release = holdInSuite(f);
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' });
  for (let i = 0; i < 40 && f.one().loopStep !== 'verify'; i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 50));

  // Simulating a suite that has been running longer than the stall window.
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), lastActivityAt: old, nudgedAt: null }]);
  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');

  release();
  for (let i = 0; i < 80 && f.created.length === 0; i++) await new Promise((r) => setTimeout(r, 25));

  // It may legitimately alarm — a re-verify CAN wedge, and silencing that would
  // rebuild the hole this ticket closed. What it must not do is say the loop
  // stopped and is waiting on a human, which sends the lead to act on a running
  // loop and to re-close a ticket that is already being checked.
  assert.strictEqual(nudges.length, 1, 'ENTER: the ticket is in flight and did alarm, so the text below was reached');
  assert.ok(!/waiting for someone to act/.test(nudges[0].body),
    'nobody is being waited on: the hand already acted and the loop is running');
  assert.match(nudges[0].body, /stuck at "verify"/,
    'a re-verify that overruns is a STUCK STEP, which is the alarm that already exists for it');
});

test('t345 r2: the re-entry reply still NAMES the check, though the stamp is already gone', async () => {
  // The clear moved ABOVE the reply, so the field it read is deleted by the time
  // the reply is built. Caught while moving it — unpinned, the seat would be told
  // `re-verifying (was held at "undefined")`, naming nothing, on the one line that
  // confirms the recovery took.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.injected.length = 0;
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' });

  const said = f.injected.join('\n');
  assert.match(said, /re-verifying/, 'ENTER: the re-entry was taken, not a bounce');
  assert.match(said, /was held at "verify: commits-on-branch"/, 'and it names the check that had held it');
  assert.ok(!/undefined/.test(said), 'never "undefined" — that is the clear having run before the read');
});

// ── t345 r4: the recovery must REACH the actor who performs it ─────────────
//
// Reviewer round 1. The state machine was right and the recovery it created was
// never delivered: `_escalateTicket` reaches `team.lead` alone with a body naming
// the step, the evidence and no route, so the only verb the reader had been
// taught for a `done` ticket was `reject` — the false rejection this ticket
// removes. All three must-fixes are one class: a CONSUMER of `verifyHold`
// disagreeing with its producer in a state the field can hold.
//
// The fix is one field. `fail()` knows which arm it is, so it stamps the
// RECOVERY CLASS, and the four readers — escalation body, hand notice, sweep
// alarm, `task done` bounce, `respec` route — all render it through
// HOLD_RECOVERY. These subjects assert they AGREE, which is the property; each
// having its own correct sentence is how they drifted in the first place.

test('t345 r4 MF1: the HAND is told, not only the lead, and told what to do', async () => {
  const repo = mkRepo();   // zero commits: a class (a) hold, the hand's to fix
  const f = mkLoop({ repo });

  await strand(f);

  const toHand = f.gated.filter((g) => g.target === 'team-hand');
  assert.strictEqual(toHand.length, 1, 'ENTER: the seat that owns the branch was told exactly once');
  assert.match(toHand[0].body, /HELD/, 'and told it is HELD, not rejected');
  assert.match(toHand[0].body, /0 commits beyond/, 'with the evidence it has to act on');
  assert.match(toHand[0].body, /close the ticket again/, 'and the route');
  // UNCONDITIONAL, and it was an implication (`!/rework round/ || …`) until t466.
  // That form was safe only while the fact reached the seat from TWO sources:
  // `_notifyHandOfHold` hand-wrote its own copy, which kept "rework round" in the
  // body and forced the right branch. t466 removed the copy, so the code under
  // test now owns the antecedent and can falsify it — reword the arm and the
  // implication passes green while a held seat is never told it was not a
  // rejection. That is the t345 regression returning through its own guard.
  //
  // The two assertions cover what the other cannot: the first fails if the ARM is
  // reworded, the second if the LOCAL sentence is deleted. `/HELD/` above is
  // satisfied by the header tag alone and covers neither.
  //
  // Yes, the first hardcodes the arm's wording into a test — this ticket's own
  // class, one step out. Accepted: `holdRecoveryText` is deliberately unexported
  // (t465 §6, settled), so a test cannot single-source against it. Do NOT "fix"
  // the coupling by weakening this to a looser match: a guard that goes red on a
  // reword is strictly better than one that goes silent on it.
  assert.match(toHand[0].body, /no rework round (is|was) counted/,
    'and it must not read as a rejection — no rework round happened');
  assert.match(toHand[0].body, /NOT rejected/,
    'and told so explicitly — the arm states the positive, this is the negative');
  // The lead is still told: this ADDS a reader, it does not move the escalation.
  assert.strictEqual(f.esc().length, 1, 'the lead still gets its escalation');
});

test('t345 r4 MF1: the tag carries the close verb, mirroring the reject path', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);

  const i = f.gated.findIndex((g) => g.target === 'team-hand');
  assert.ok(i >= 0, 'ENTER: the hand was delivered to');
  assert.match(f.tags[i], /close with \[agent:task done t1\]/,
    'the tag names the verb, exactly as _rejectTicketFromLoop does — a spilled body is read by its tag alone');
});

test('t345 r4 MF1: the ESCALATION body carries the route too', async () => {
  // The lead is the one holding a `done` ticket whose only taught verb is
  // `reject`. Before this, the route existed only in the sweep body 30 minutes
  // later — so the recovery was undiscoverable at the moment it became available.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);

  assert.match(f.esc()[0].body, /RECOVERY:/, 'ENTER: the escalation names a route at all');
  assert.match(f.esc()[0].body, /close the ticket again/, 'and it is the re-close, for a hand-fixable check');
});

test('t345 r4 MF1: an INFRA hold does not send the hand to re-commit', async () => {
  // Only class (a) reaches the seat. An infra failure is not something a commit
  // fixes, and telling the hand to fix it invites the wrong action — worse than
  // the silence it replaces.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'crash' });   // the suite could not RUN
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: it escalated, and as an infra hold');
  assert.strictEqual(f.one().verifyHold.recovery, 'infra', 'ENTER: classified infra, not hand');
  assert.deepStrictEqual(f.gated.filter((g) => g.target === 'team-hand'), [],
    'the hand is not asked to fix a runner that would not start');
  assert.match(f.esc()[0].body, /could not RUN/, 'and the lead is told what kind of failure it is');
});

test('t345 r4 MF2: the task-dir arm gets a TERMINATING recovery, not "close it again"', async () => {
  // THE SHARPEST of the three. Re-closing re-reads the same `ticket.taskDir`,
  // fails identically, re-stamps and alarms again — forever. The old single
  // sentence prescribed exactly that, and contradicted, two lines below, the
  // evidence it had just quoted.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, ticketOver: { spec: 'a title with no artifact path\n\nbody', taskDir: undefined } });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.verifyHold.recovery, 'spec', 'ENTER: classified as a SPEC hold');
  assert.match(f.esc()[0].body, /Re-closing alone will NOT help/,
    'the route must not be the one that cannot terminate');
  assert.match(f.esc()[0].body, /Correct the spec/, 'it names what actually has to change');
  // And the sweep must say the SAME thing, not its own sentence.
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), lastActivityAt: old, nudgedAt: null }]);
  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'ENTER: the held ticket alarmed');
  assert.match(nudges[0].body, /Re-closing alone will NOT help/,
    'the alarm renders the same field — one renderer, so it cannot contradict the escalation');
});

test('t406: the task-dir EVIDENCE names the defect and leaves the route to the arm', async () => {
  // The other half of the same message. MF2 fixed the RECOVERY arm; the evidence
  // above it kept prescribing "reject … then re-file", so one escalation carried
  // both "reject it" and "do NOT reject, edit in place and close again" two lines
  // apart. A lead following the evidence counts a rework round against a hand
  // that did not write the spec — the misattribution the arm exists to remove.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, ticketOver: { spec: 'a title with no artifact path\n\nbody', taskDir: undefined } });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const body = f.esc()[0].body;
  assert.match(body, /names no `tasks\/…` path/, 'ENTER: this is the task-dir arm, or the assertions below are about another message');
  assert.match(body, /Re-closing alone will NOT help/, 'ENTER: the spec arm rendered, so there IS a route to contradict');
  // The route is the arm's, and the arm says the opposite of rejecting.
  assert.doesNotMatch(body, /\[agent:task reject t1\]/,
    'the evidence must not prescribe a reject the recovery arm two lines below tells the lead not to do');
  assert.doesNotMatch(body, /re-file/,
    'nor "re-file", which names no verb and reads as "the reject body becomes the new spec" — it does not');
});

test('t345 r4 MF2: respec KEEPS its reject-first route for a spec hold', async () => {
  // The r1 change hid the correct advice behind `!verifyHold`, on precisely the
  // ticket where respec IS the fix. The gate is the CLASS, not the presence.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, ticketOver: { spec: 'a title with no artifact path\n\nbody', taskDir: undefined } });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.one().verifyHold.recovery, 'spec', 'ENTER: a spec hold');
  f.injected.length = 0;

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'respec', id: 't1', who: null, body: 'a corrected spec' });

  const said = f.injected.join('\n');
  assert.match(said, /reject it first/, 'for a SPEC hold, reject-then-respec is the route and must be named');
});

test('t345 r4 MF2: respec does NOT prescribe a rejection for a hand hold', async () => {
  // The r1 property, preserved: on a hand-fixable hold a rejection is the false
  // rejection this ticket removes.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  f.injected.length = 0;
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'respec', id: 't1', who: null, body: 'a corrected spec' });

  const said = f.injected.join('\n');
  assert.match(said, /is done/, 'ENTER: respec still refuses — it did not become an exit');
  assert.ok(!/reject it first/.test(said), 'and does not prescribe a rejection that did not happen');
});

test('t345 r4 MF3: a REVIEW-step throw is not stamped, so its recovery is not refused', async () => {
  // `fail()` is also the catch-all's exit, where `atStep` may be 'review'. A hold
  // stamped there leaves `loopStep:'review'` + `verifyHold`, which the re-entry
  // gate refuses while the sweep says to close the ticket again — an alarm whose
  // named recovery the handler bounces.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m._spawnTicketReview = () => { throw new Error('spawn exploded'); };

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(f.esc().length, 1, 'ENTER: the catch-all escalated');
  assert.match(f.esc()[0].body, /stopped at: review/, 'ENTER: and it is the REVIEW-step throw');
  assert.ok(!('verifyHold' in t), 'no verify hold is stamped for a step that is not a verify step');
  assert.strictEqual(t.loopStep, 'review', 'the hold stays at review, which is where the loop died');
});

test('t345 r4 MF3: the review-step throw KEEPS the hold — pinning the keepHold widening', async () => {
  // Called out as a behaviour change from released code with no subject of its
  // own: `keepHold: true` now reaches the review catch-all. It is the right
  // behaviour — a reviewer seat may still be live and land a verdict — but it was
  // unpinned, so nothing would have caught a revert.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m._spawnTicketReview = () => { throw new Error('spawn exploded'); };

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.loopStep, 'review', 'ENTER: the hold was kept');
  assert.strictEqual(ticketInFlight(t), true,
    'in-flight is what lets a live reviewer still land its verdict, and what keeps the sweep watching');
});

test('t345 r4 MF3: a review-step hold alarms as a STUCK STEP, not as an escalation', async () => {
  // The other half: with no stamp the sweep must fall through to the pre-existing
  // "stuck at review" body, which is accurate there — the loop really did die.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'review', lastActivityAt: old, nudgedAt: null }]);

  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'ENTER: it alarmed');
  assert.match(nudges[0].body, /stuck at "review"/, 'the accurate body for a dead review step');
  assert.ok(!/RECOVERY:/.test(nudges[0].body), 'and it does not prescribe a re-close the handler would refuse');
});

test('t345 r4 nit1: the alarm names a close verb that _taskDone ACCEPTS', async () => {
  // `[agent:task done <id>]` with no report is refused at `:4382` ("done needs a
  // report"), so a lead copying the alarm verbatim got a bounce. Asserted by
  // EXECUTING the prescribed verb through the real handler, not by matching text.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), lastActivityAt: old, nudgedAt: null }]);
  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const body = f.gated.filter((g) => g.sender === 'ticket-watchdog')[0].body;

  assert.match(body, /\[agent:task done t1\] <your report>/,
    'ENTER: the alarm prescribes the verb WITH a report placeholder');
  // And the real parser+handler accept what it prescribes.
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.injected.length = 0;
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'the report' });
  const said = f.injected.join('\n');
  assert.ok(!/needs a report/.test(said), 'the prescribed shape is not refused by the handler');
  assert.match(said, /re-verifying/, 'it is accepted as the re-entry');
});

test('t345 r4 nit3: a huge evidence string is TRUNCATED on the record, not on the DM', async () => {
  // `tickets.json` holds every ticket on the board and is rewritten on every
  // ticket write; a runner error is unbounded. The precedent this stamp follows
  // keeps the step only. The lead still gets the full text in the escalation.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const huge = 'x'.repeat(5000);
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);
  f.m._stampVerifyHold(f.team, 't1', { step: 'verify: suite', at: Date.now(), evidence: huge, recovery: 'infra' });

  const stored = f.one().verifyHold.evidence;
  assert.ok(stored.length < 500, `the record keeps a bounded string, got ${stored.length}`);
  assert.match(stored, /^x+…$/, 'and marks that it was cut');
});

test('t345 r4 nit2: a re-close does not move the ticket\'s recorded close time', async () => {
  // `_writeTicketCost` and the board both read closedAt/closedBy. A re-entry is
  // the same close being re-verified, so moving them forward would report a close
  // that happened after work the hand did before it.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  // Driven through the REAL handler, not `strand()`: that helper writes the
  // `done` record directly, so no close ever ran and `closedAt` was never
  // stamped — the ENTER guard below caught exactly that, which is what it is for.
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'nothing committed yet' });
  for (let i = 0; i < 40 && !f.one().verifyHold; i++) await new Promise((r) => setTimeout(r, 25));
  const first = f.one();
  assert.ok(first.closedAt, 'ENTER: the first close stamped a time');
  assert.ok(first.verifyHold, 'ENTER: and the ticket is held, so the next close is a RE-entry');
  await new Promise((r) => setTimeout(r, 25));

  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed' });
  await untilSpawned(f);

  assert.strictEqual(f.one().closedAt, first.closedAt, 'the close time is the FIRST close, not the re-close');
  assert.strictEqual(f.one().closedBy, first.closedBy, 'and so is the closer');
});

test('t345 r4: a LEGACY hold with no recovery class still renders a route everywhere', async () => {
  // The state the field can hold that no arm produces any more: a ticket stamped
  // by the r1/r2 code, sitting on a real board across the upgrade that adds the
  // class. `recovery` is `undefined` there, and every reader renders it —
  // `holdRecoveryText` falls back rather than printing "undefined" or throwing.
  //
  // This is the class of state the reviewer found three of, so it is asserted for
  // ALL FOUR readers rather than the one that happened to be convenient.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{
    ...f.one(),
    state: 'done',
    loopStep: 'verify',
    // No `recovery` key at all — exactly what the previous version wrote.
    verifyHold: { step: 'verify: commits-on-branch', at: old, evidence: '0 commits beyond base' },
    lastActivityAt: old,
    nudgedAt: null,
  }]);

  // READER 1: the sweep alarm.
  await f.m._sweepTeamTickets(f.team, Date.now());
  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'ENTER: the legacy-held ticket alarmed');
  assert.match(nudges[0].body, /RECOVERY:/, 'the alarm still names a route');
  assert.ok(!/undefined/.test(nudges[0].body), 'and never prints undefined');

  // READER 2: the respec route.
  f.injected.length = 0;
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'respec', id: 't1', who: null, body: 'x' });
  assert.ok(!/undefined/.test(f.injected.join('\n')), 'respec renders it too');

  // READER 3: the re-entry, which must still work on a legacy stamp.
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed' });
  await untilSpawned(f);
  assert.strictEqual(f.created.length, 1, 'a legacy hold is still re-enterable, and reaches a reviewer');

  // READER 4: the bounce, on a ticket that is held but NOT re-closable.
  const f2 = mkLoop({ repo: mkRepo() });
  f2.tstore.save(f2.team.root, [{
    ...f2.one(), state: 'done', loopStep: 'review',
    verifyHold: { step: 'verify: task-dir', at: old, evidence: 'e' },
  }]);
  f2.injected.length = 0;
  f2.m._handleTask(f2.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'r' });
  const bounced = f2.injected.join('\n');
  assert.match(bounced, /is held at/, 'ENTER: it bounced as held');
  assert.ok(!/undefined/.test(bounced), 'and the bounce names a route rather than undefined');
});

// ── t345 r5: a gate on one write, and the fields written beside it ─────────
//
// Review round 2. Both defects are r4's OWN changes reintroducing the class r4
// was fixing — but one level out: the readers that broke are not readers of
// `verifyHold` (which was swept exhaustively) but of `closedAt` and of the
// `recovery` ARGUMENT, two things the r4 gates newly repurposed.
//
// The rule, worth stating where the next reader of this file will find it: a
// gate added to one write must be checked against every field written NEAR it.
// MF1 is a line that used to be fresh because of a line that got guarded; MF2 is
// an argument that used to be inert because of a branch that got added.

test('t345 r5 MF1: a re-entry re-times the stall clock, so the recovered ticket does NOT alarm', async () => {
  // THE HONEST FORM of the subject this replaces. The r2 alarm-wording subject
  // PLANTS `lastActivityAt: old` by hand to force an alarm — so it asserts the
  // body of exactly the alarm that should never have fired, and could never have
  // caught this. Here the age is REAL: it comes from a first close that genuinely
  // happened long ago, and the re-close runs through the real handler.
  //
  // A `spec` or `infra` hold routinely waits longer than the stall window, so
  // this is the ordinary path, not a corner: the hand acts, and 60 seconds later
  // the lead is told the loop has made "no progress for 2h".
  const repo = mkRepo();
  const f = mkLoop({ repo });

  const loops = [];
  const runLoop = f.m._runTicketLoop;
  f.m._runTicketLoop = function (...args) { const run = runLoop.apply(this, args); loops.push(run); return run; };

  // A real first close, which stamps `closedAt` for real.
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'nothing committed yet' });
  await loops[0];
  await new Promise((r) => setImmediate(r));
  assert.ok(f.one().verifyHold, 'ENTER: the ticket is held');

  // Age that close past the stall window — the ticket sat waiting for a human,
  // which is what a held ticket DOES.
  const twoHoursAgo = Date.now() - (2 * 60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), closedAt: twoHoursAgo, lastActivityAt: twoHoursAgo, nudgedAt: null }]);

  // The hand acts. Hold the loop inside the suite so the sweep observes a
  // genuinely-running re-verify rather than a finished one.
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const release = holdInSuite(f);
  const inSuite = new Promise((resolve) => {
    const held = f.m._runTicketSuite;
    f.m._runTicketSuite = (...args) => { resolve(); return held(...args); };
  });
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'committed it' });
  await Promise.race([inSuite, loops[1]]);
  assert.strictEqual(f.one().loopStep, 'verify', 'ENTER: the re-verify is running');
  assert.ok(!('verifyHold' in f.one()), 'ENTER: and the hold was cleared by the re-entry');

  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');

  release();
  await loops[1];
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(nudges.map((n) => n.body), [],
    'a loop that started seconds ago must raise NOTHING — the re-entry is a new stall episode and has to re-time `last`, not only clear `nudgedAt`');
  assert.strictEqual(f.created.length, 1, 'ENTER: and the re-verify really did go on to reach a reviewer');
});

test('t345 r5 MF2: a REVIEW-step throw prescribes NO recovery in the escalation body', async () => {
  // MF3's failure mode relocated from the sweep into the escalation. The stamp is
  // correctly skipped, but the escalation still carried `recovery: 'infra'` — so
  // the lead was told to `task done` a ticket that is `done` + `loopStep:'review'`
  // with no stamp, where `reentry` is false and the handler bounces with no held
  // clause and no alternative. Straight back to `reject`.
  //
  // The r4 subject asserted `!/RECOVERY:/` on the SWEEP body, so the escalation
  // body was unpinned — the gap this closes.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m._spawnTicketReview = () => { throw new Error('spawn exploded'); };

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const body = f.esc()[0].body;
  assert.match(body, /stopped at: review/, 'ENTER: it is the review-step throw');
  assert.ok(!/RECOVERY:/.test(body),
    'no route may be prescribed here: the ticket has no verifyHold, so the re-entry gate refuses the verb this would name');
  assert.ok(!/could not RUN/.test(body),
    'and the infra sentence is factually wrong here — verify passed and the diff was written');
});

test('t345 r5 MF2: a VERIFY-step throw still DOES carry its recovery', async () => {
  // The other side of the same gate: the catch-all is shared, and narrowing it to
  // silence the review case must not silence the verify case, which is a genuine
  // infra hold with a genuine route.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  // Throw INSIDE verify, before the record advances to `review`.
  f.m._runTicketSuite = () => { throw new Error('suite exploded'); };
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const body = f.esc()[0].body;
  assert.match(body, /stopped at: verify/, 'ENTER: the throw is at a verify step');
  assert.match(body, /RECOVERY:/, 'a verify-step throw IS a hold, and keeps its route');
  assert.strictEqual(f.one().verifyHold.recovery, 'infra', 'and is stamped infra');
});

test('t345 r5 nit2: a refused reject with no seat stamps a hand hold and tells no seat it was HELD', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m.sessions.delete('team-hand');

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: the lead was told, which is the whole recovery here');
  assert.match(f.esc()[0].body, /rework could not be sent back/, 'ENTER: and it is THIS arm');
  const t = f.one();
  assert.strictEqual(t.state, 'done', 'the refused reject left the ticket closed');
  assert.strictEqual(t.verifyHold && t.verifyHold.recovery, 'hand', 'so it is held for a re-entry');
  assert.deepStrictEqual(f.gated.filter((g) => /HELD/.test(g.body)), [],
    'and no seat is told the ticket was not rejected when it was');
});

// ── t465: two readers whose wording disagreed with the state ───────────────
//
// Both folded in from t345's round-3 review, and both the same class as the
// recovery text one field over: a consumer of the loop's state describing it in
// words that contradict what the state actually is.

test('t465 nit1: a RE-ENTRY broadcasts "re-verifying", not a second "done"', async () => {
  // The `reply` on this path already says `re-verifying (was held at …)`. The
  // ipc-message broadcast said `done` — so every consumer of that channel saw a
  // second close for a ticket that was never re-closed in the lifecycle sense,
  // while the seat that fired it was correctly told otherwise.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const release = holdInSuite(f);
  f.broadcasts.length = 0;
  f.gated.length = 0;
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' });
  const toLead = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(toLead.length, 1, 'ENTER: the re-entry DMed the lead once');
  assert.ok(toLead[0].body.startsWith('[ticket t1 re-verifying] fixed it'),
    `the lead DM says re-verifying, not a second done: ${toLead[0].body}`);
  // MEASURED, and it is the STAMP that carries the guarantee, not `loopStep`:
  // `strand()` already leaves `loopStep: 'verify'` and the escalation arm keeps
  // it there, so asserting the step fails only if `strand` breaks. Probed either
  // side of the call: `verifyHold` is present BEFORE it and gone after. The
  // original spin loop never iterated; this asserts what it pretended to await,
  // and goes red if the clearing ever moves behind an await.
  assert.ok(!('verifyHold' in f.one()),
    'ENTER: the re-entry cleared the stamp synchronously — there is nothing to await');

  const tasks = f.broadcasts.filter((b) => b.msg && b.msg.type === 'task');
  // ENTER: the re-entry really was taken. Without this the assertions below are
  // all true of an empty list — the false-green shape this suite keeps hitting.
  assert.strictEqual(tasks.length, 1, 'ENTER: exactly one task broadcast came off the re-entry');
  assert.strictEqual(tasks[0].msg.body, 'ticket t1 re-verifying',
    'the broadcast agrees with the reply: nothing closed here, the checks are re-running');
  assert.ok(!/done/.test(tasks[0].msg.body),
    'and it must not read as a close — the ticket was already done before this fired');

  release();
  for (let i = 0; i < 80 && f.created.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
});

test('t465 nit1: an ORDINARY close still broadcasts "done"', async () => {
  // The other half, and the one that catches a fix applied too widely: the
  // re-entry wording must not leak onto the first close, which IS a close.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.broadcasts.length = 0;

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'did it' });

  const tasks = f.broadcasts.filter((b) => b.msg && b.msg.type === 'task');
  assert.strictEqual(tasks.length, 1, 'ENTER: the close broadcast fired');
  assert.strictEqual(tasks[0].msg.body, 'ticket t1 done', 'a real close still reads as one');
});

test('t465 nit2: a second `done` during a re-verify says the checks have not reported', async () => {
  // The stamp is cleared when the re-verify starts, so this bounce had no held
  // clause and no explanation — a bare "is done, not open". REFUSING is correct
  // and stays correct: two loops on one branch is what the gate prevents. Only
  // the wording is the defect, and a refusal that explains nothing is
  // historically what sends the reader back to `reject`.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const release = holdInSuite(f);
  // ENTER: without this the subject passes having never taken the re-entry — if
  // the stamp stops being written, `reentry` is false, the handler bounces down
  // the `state !== 'open'` path, and every assertion below still holds. Measured:
  // removing the stamp at `team-tickets.js:5496` left this subject GREEN while
  // its twin and eight others went red.
  assert.ok(f.one().verifyHold, 'ENTER: the ticket is HELD before the re-entry');
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' });
  // MEASURED, and it is the STAMP that carries the guarantee, not `loopStep`:
  // `strand()` already leaves `loopStep: 'verify'` and the escalation arm keeps
  // it there, so asserting the step fails only if `strand` breaks. Probed either
  // side of the call: `verifyHold` is present BEFORE it and gone after. The
  // original spin loop never iterated; this asserts what it pretended to await,
  // and goes red if the clearing ever moves behind an await.
  assert.ok(!('verifyHold' in f.one()),
    'ENTER: the re-entry cleared the stamp synchronously — there is nothing to await');
  await new Promise((r) => setTimeout(r, 50));

  const t = f.one();
  // ENTER: the state under test is the one with NO stamp and a running check.
  // Planting it would pass against code that never reaches it.
  assert.strictEqual(t.state, 'done', 'ENTER: still done');
  assert.strictEqual(t.loopStep, 'verify', 'ENTER: still at verify');
  assert.ok(!('verifyHold' in t), 'ENTER: and the stamp is GONE — the checks are running, not held');

  f.injected.length = 0;
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'again' });
  const said = f.injected.join('\n');

  assert.match(said, /is done, not open/, 'ENTER: it still refuses, which is the correct behaviour');
  assert.match(said, /checks have not reported yet/, 'and now it says WHY, instead of leaving the reader to guess');
  // HEDGED deliberately. This state does not prove a check is RUNNING — a
  // process that died mid-re-verify leaves the same shape — so a sentence
  // asserting one would send that seat to wait for a result never coming.
  assert.ok(!/running right now/.test(said),
    'it must not assert a live check it cannot observe');
  assert.match(said, /stall alarm/, 'so it names the alarm that does cover the dead-process case');
  assert.ok(!/held at/.test(said), 'it must not claim a hold that is not there — nothing is waiting on a human');
  assert.ok(!/undefined/.test(said), 'never "undefined" from reading the cleared stamp');

  release();
  for (let i = 0; i < 80 && f.created.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
});

test('t465 nit2: a HELD ticket still gets its recovery, not the not-yet-reported wording', async () => {
  // The discriminator. Both states are done-at-verify; only the stamp separates
  // them, and telling a held reader to "wait for the result" would strand it
  // waiting on a loop that has already stopped.
  const repo = mkRepo();
  const f = mkLoop({ repo });

  await strand(f);
  // Re-entry is gated on the stamp's PRESENCE, so a held ticket re-runs rather
  // than bouncing. Reaching the bounce needs the legacy shape the clause is
  // written for: a stamp at a step the re-entry gate does not accept.
  f.tstore.save(f.team.root, [{ ...f.one(), loopStep: 'review' }]);
  f.injected.length = 0;

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'again' });
  const said = f.injected.join('\n');

  assert.match(said, /is done, not open/, 'ENTER: this is the bounce');
  assert.match(said, /held at "verify: commits-on-branch"/, 'ENTER: and the held clause was reached');
  assert.ok(!/checks have not reported yet/.test(said),
    'a HELD ticket has reported — the loop stopped and someone owes it an action');
  assert.match(said, /close the ticket again/, 'so it carries the recovery, which is what the stamp is for');
});
