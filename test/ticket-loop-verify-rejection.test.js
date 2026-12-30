'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const {
  git, SUITE_STUBS, mkRepo, commitOnBranch, mkLoop, keptFiles,
} = require('./helpers/ticket-loop-verify-fixture');

// ── t362: the lead can SEE a loop rejection, and can add to one ─────────────
//
// Two defects, one region. (a) the well-behaved rejection — suite red, hand
// alive, rework delivered — reached the lead through nothing at all: the only
// lead-facing signal on this path is the call site's escalation, which fires
// exactly when delivery FAILED. (b) a lead `task reject` racing that rejection
// bounced off a `state === 'done'` guard the loop had already invalidated, and
// its must-fixes went to a spill file nobody reads.
//
// The subjects below are written against the shape of the fix, not its text:
// each one names the arm it measures, because "a message reached the lead" is
// also true of an escalation, and the whole point of (a) is that a rejection
// must NOT read as one.

// The lead's rejection notice, isolated from the escalation channel: both go to
// the lead, and a filter that caught either would let one substitute for the
// other — exactly the confusion this ticket is about.
const rejNotice = (f) => f.gated.filter((g) => g.target === 'lead' && /REJECTED by the loop/.test(g.body));

test('t362: a DELIVERED rejection reaches the lead too, over the real verify path', async () => {
  // Driven through _runTicketLoop rather than by calling _rejectTicketFromLoop
  // directly: a notice the call site can no longer reach is worth nothing, and a
  // direct call cannot tell the difference.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const notice = rejNotice(f);
  assert.strictEqual(notice.length, 1, 'ENTER: exactly one rejection notice reached the lead');
  // The four fields the lead decides on without opening anything.
  assert.match(notice[0].body, /ticket t1/, 'which ticket');
  assert.match(notice[0].body, /team-hand/, 'which seat it went back to');
  assert.match(notice[0].body, /round 1/, 'how many rounds deep');
  assert.match(notice[0].body, /the test suite FAILS/, 'and one line of why');
  // The dump stays OUT. The hand has it and the record has it; posting it to the
  // lead on every rejection is the flooding the record/dm split exists to stop.
  assert.doesNotMatch(notice[0].body, /the thing that broke/,
    'the failing test names do NOT ride the lead notice — the hand has them');
  // Still rework, not an escalation. This is the claim the ticket turns on: the
  // lead learns about it WITHOUT the loop reporting that it stopped.
  assert.deepStrictEqual(f.esc(), [], 'a delivered rejection is still not an escalation');
  assert.strictEqual(f.created.length, 0, 'and no reviewer was spawned');
});

test('t362: the notice is NON-URGENT, because the reopen is already durable', () => {
  // Urgency is the difference between a lead that finishes its turn and one that
  // is interrupted; the reopen is on disk before this runs, so the next turn
  // loses nothing. Asserted on the argument, since a hold or a park is an
  // acceptable outcome here and neither is visible in the body.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const urgencies = [];
  const inner = f.m._gatedDeliver;
  f.m._gatedDeliver = (target, sender, body, urgent, tag, onWrite) => {
    urgencies.push({ target, urgent, body });
    return inner.call(f.m, target, sender, body, urgent, tag, onWrite);
  };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);

  f.m._rejectTicketFromLoop(f.team, 't1', 'the test suite FAILS on your branch — 3/5 passing');

  const toLead = urgencies.filter((u) => u.target === 'lead' && /REJECTED by the loop/.test(u.body));
  assert.strictEqual(toLead.length, 1, 'ENTER: the lead notice was the row measured');
  assert.strictEqual(toLead[0].urgent, false, 'the lead notice does not interrupt');
  const toSeat = urgencies.filter((u) => u.target === 'team-hand');
  assert.strictEqual(toSeat.length, 1, 'ENTER: the seat got its rework');
  assert.strictEqual(toSeat[0].urgent, true, 'the HAND is still woken — it is the one that must act');
});

test('t362: an UNDELIVERED rejection tells the lead once, as an escalation, not twice', async () => {
  // The pre-existing arm. With no seat the ticket stays done and the call site
  // escalates; adding a second channel here would report one event twice, by two
  // mechanisms, and a lead reading both has to work out they are the same thing.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.m.sessions.delete('team-hand');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the undeliverable rework escalated, as before');
  assert.match(esc[0].body, /no live seat/, 'naming why it could not be sent back');
  assert.deepStrictEqual(rejNotice(f), [],
    'and the delivered-path notice does NOT also fire — one event, one channel');
  // Wording-independent restatement of the same claim. The line above reduces on
  // the notice's own text, so a rename of that text would empty the filter and
  // pass this subject while measuring nothing; counting EVERY delivery to the
  // lead cannot go vacuous that way.
  const toLead = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(toLead.length, 1,
    `the lead hears about this ONCE — got ${toLead.length}: ${toLead.map((g) => g.body.slice(0, 40)).join(' | ')}`);
});

test('t362: a notice that THROWS cannot unwind the rejection', () => {
  // The WRAP only — a throwing notice leaves a landed rejection the lead has to
  // poll for, never a lost one. The ordering that wrap depends on is a separate
  // claim and is measured by the subject below, which this one cannot see: a
  // notice hoisted above the save is still wrapped and still passes here.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.m._gatedDeliver = (target) => {
    if (target === 'lead') throw new Error('lead delivery exploded');
    return { queued: true };
  };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);

  const r = f.m._rejectTicketFromLoop(f.team, 't1', 'the test suite FAILS on your branch');

  assert.strictEqual(r.ok, true, 'the rejection still succeeded — the notice is not part of its contract');
  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reopen is durable despite the throw');
  assert.strictEqual(t.reworkRound, 1, 'and the marker survived with it');
});

test('t362: a FAILED save notifies no one — the notice is downstream of the write', () => {
  // The ordering _notifyLeadOfLoopRejection's header calls the invariant, stated
  // as the thing hoisting it would break: a lead told "sent back for rework" about
  // a rejection that never reached disk is worse than silence, because the ticket
  // is still `done` and the lead now believes otherwise.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);

  // Broken between the load and the save, which is exactly where the seat lookup
  // runs. The store writes through fs-util's REAL fs, so the fixture's injected
  // fs cannot reach it; replacing the board directory with a regular FILE fails
  // the mkdir deterministically, where a chmod would not (root defeats it).
  const board = pathReal.dirname(f.tstore.ticketsPath(f.team.root));
  const inner = f.m._ticketAssigneeSeat.bind(f.m);
  let broke = false;
  f.m._ticketAssigneeSeat = (...args) => {
    const seat = inner(...args);
    if (!broke) {
      broke = true;
      fsReal.rmSync(board, { recursive: true, force: true });
      fsReal.writeFileSync(board, 'not a directory\n');
    }
    return seat;
  };

  const r = f.m._rejectTicketFromLoop(f.team, 't1', 'the test suite FAILS on your branch');

  assert.strictEqual(r.ok, false, 'ENTER: the save really threw — the rejection never landed');
  assert.deepStrictEqual(rejNotice(f), [],
    'the lead is NOT told about a rejection that is not on disk');
  // The whole delivery list, not just the notice filter: everything downstream of
  // the throw is unreachable, and a reduction on the notice text alone would go
  // vacuous under a rename of that text.
  assert.deepStrictEqual(f.gated, [], 'and nothing else was sent either — the seat included');
});

// ── t362 (b): the marker, and the reject that lands on rework ───────────────

test('t362: BOTH rejection transitions stamp the marker, identically', () => {
  // The two transitions are deliberately identical (see _rejectTicketFromLoop's
  // header). A marker written in only one of them would make "was this reopened
  // by a rejection?" depend on WHO rejected, which is the asymmetry the pair
  // exists to prevent — and the loop's rejection is the one that made the lead's
  // reject bounce in the first place.
  const viaLoop = mkLoop({ repo: mkRepo() });
  viaLoop.tstore.save(viaLoop.team.root, [{ ...viaLoop.one(), state: 'done', loopStep: 'verify' }]);
  viaLoop.m._rejectTicketFromLoop(viaLoop.team, 't1', 'suite red');

  const viaLead = mkLoop({ repo: mkRepo() });
  viaLead.tstore.save(viaLead.team.root, [{ ...viaLead.one(), state: 'done', loopStep: 'review' }]);
  viaLead.m._handleTask(viaLead.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'fix the bound' });

  assert.strictEqual(viaLoop.one().state, 'open', 'ENTER: the loop really reopened it');
  assert.strictEqual(viaLead.one().state, 'open', 'ENTER: the lead really reopened it');
  assert.strictEqual(viaLoop.one().reworkRound, 1, 'the loop stamps the marker');
  assert.strictEqual(viaLead.one().reworkRound, 1, 'and the lead stamps the same one');

  // "Identically" is a claim about the EXPRESSION, and comparing each side to
  // literal 1 cannot see it: a lead transition rewritten to `reworkRound = 1` — a
  // flag — agrees with the counting loop on the first round and disagrees on
  // every one after. The lead's second round is where the two shapes separate,
  // so the subject only measures its own name from here down.
  viaLead.tstore.save(viaLead.team.root, [{ ...viaLead.one(), state: 'done', loopStep: 'review' }]);
  viaLead.m._handleTask(viaLead.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'and the other bound' });

  assert.strictEqual(viaLead.one().state, 'open', 'ENTER: the second lead rejection reopened it too');
  assert.strictEqual(viaLead.one().reworkRound, 2,
    'the lead COUNTS, exactly as the loop does — a flag written here would still read 1');
});

test('t362: a ticket that never closed carries NO marker, so reject still bounces', () => {
  // The distinction the whole fix rests on. `open` is two different tickets, and
  // widening the guard to accept the state would collapse them — reject would
  // then mean "undo the close" or "replace the spec" depending on where it lands,
  // which is what _taskRespec's header argues against and still holds.
  const repo = mkRepo();
  const f = mkLoop({ repo });   // minted open, never done

  assert.ok(!('reworkRound' in f.one()), 'ENTER: a minted ticket carries no marker');
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'the must-fixes' });

  assert.ok(f.injected.some((x) => /reject reopens a DONE ticket; t1 is open/.test(x)),
    'the bounce is unchanged for a ticket that never closed');
  // Nothing left the box as rework. Asserted on the DELIVERY LIST WHOLE rather
  // than on a text filter: a filter that matches nothing is also true of a
  // delivery that happened under different wording.
  assert.deepStrictEqual(f.gated, [],
    'no rework was delivered at all — the ticket was never reopened');
});

test('t362: a lead reject RACING the loop lands as a follow-up, not a bounce', () => {
  // The race the ticket describes: the loop reopened it a moment ago, the lead
  // read the red verify and fired its own must-fixes. Before the marker existed
  // this bounced with "already handled" and spilled the reason to a file nobody
  // reads.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);
  f.m._rejectTicketFromLoop(f.team, 't1', 'the test suite FAILS on your branch');
  assert.strictEqual(f.one().reworkRound, 1, 'ENTER: the loop reopened it and marked it');
  f.gated.length = 0; f.tags.length = 0; f.injected.length = 0;

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'also fix the bound' });

  const sent = f.gated.filter((g) => g.target === 'team-hand');
  assert.strictEqual(sent.length, 1, 'ENTER: the must-fixes were delivered to the live seat');
  assert.match(sent[0].body, /also fix the bound/, 'carrying the reason verbatim');
  assert.match(sent[0].body, /CLOSE WITH: \[agent:task done /,
    'and the close verb, since the seat still has to close');
  assert.ok(f.injected.some((x) => /delivered to team-hand as a follow-up/.test(x)),
    'the reply says follow-up, not reopen — the lead must not read this as a fresh round');
  assert.ok(!f.injected.some((x) => /reject reopens a DONE ticket/.test(x)),
    'and it is NOT the bounce');

  const t = f.one();
  assert.strictEqual(t.reworkRound, 1, 'a follow-up is not a new rework round — nothing implies a fresh review');
  assert.strictEqual(t.state, 'open', 'the ticket was already open and stays there');
  assert.ok(!('loopStep' in t), 'and the loop still does not hold it');
});

test('t362: a follow-up with no live seat FAILS LOUDLY, and keeps the reason', () => {
  // Same reasoning as the loop's own pre-write seat check: rework nobody receives
  // must never reply success. The reason is spilled so the lead can recover it,
  // which is the one thing the old bounce did right.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);
  f.m._rejectTicketFromLoop(f.team, 't1', 'the test suite FAILS on your branch');
  assert.strictEqual(f.one().reworkRound, 1, 'ENTER: it is rejection-reopened');
  f.m.sessions.delete('team-hand');
  f.gated.length = 0; f.injected.length = 0;

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'also fix the bound' });

  assert.ok(f.injected.some((x) => /^\[agent:task\] error:/.test(x) && /no live seat/.test(x)),
    'an undeliverable follow-up is an error, never a success reply');
  assert.deepStrictEqual(f.gated, [], 'and nothing was delivered');
  assert.ok(f.injected.some((x) => /spill-stub/.test(x)),
    'the must-fixes are spilled so the lead can recover them');
});

test('t362: a follow-up on a SELF-HELD ticket says the lead holds it, not that nobody does', () => {
  // Where this arises is a SOLO board: `_soloContext` sets `lead = session.name`,
  // so the one seat there is its own lead and every self-held ticket resolves to
  // `seat === team.lead`. The old single arm answered "no live seat holds the
  // ticket" — false exactly where it is most confusing, since the seat reading it
  // IS the holder. Reproduced here by holding the ticket at the lead role, which
  // is the same resolution the solo board reaches.
  const repo = mkRepo();
  const f = mkLoop({ repo, ticketOver: { assignee: 'lead', role: 'lead' } });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'open', reworkRound: 1 }]);
  assert.strictEqual(f.m._ticketAssigneeSeat(f.team, f.one()), f.team.lead,
    'ENTER: the ticket really resolves to the lead itself');

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'also fix the bound' });

  const errs = f.injected.filter((x) => /^\[agent:task\] error:/.test(x));
  assert.strictEqual(errs.length, 1, 'ENTER: it is still an error — a follow-up to yourself is not delivered');
  assert.match(errs[0], /is holding it/, 'and it names the holder rather than denying there is one');
  assert.doesNotMatch(errs[0], /no live seat/,
    'the false claim is gone: a seat that resolved is not "no live seat"');
  assert.ok(f.injected.some((x) => /spill-stub/.test(x)), 'the payload is still spilled, as before');
  assert.deepStrictEqual(f.gated, [], 'and nothing was delivered');
});

test('rb-tt-bugs R33: a loop reject of a lead-held ticket names the lead, not "no live seat"', () => {
  const repo = mkRepo();
  const f = mkLoop({ repo, ticketOver: { assignee: 'lead', role: 'lead' } });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'lead' }]);
  assert.strictEqual(f.m._ticketAssigneeSeat(f.team, f.one()), f.team.lead,
    'ENTER: the ticket really resolves to the lead itself');

  const r = f.m._rejectTicketFromLoop(f.team, 't1', 'suite red');

  assert.strictEqual(r.ok, false, 'ENTER: the reject still refuses');
  assert.match(r.error, /^lead is holding t1 itself — the must-fixes are yours to act on$/);
  assert.doesNotMatch(r.error, /no live seat/);
  assert.strictEqual(f.one().state, 'done', 'the ticket stays done for the lead to act on');

  const owed = f.m._verdictBriefLines('t1', { verdict: 'REWORK', mustFix: '' }, r)
    .find((l) => /The rework was NOT dispatched/.test(l));
  assert.ok(owed, 'ENTER: the summary renders the not-dispatched line for the lead-held error');
  assert.ok(!owed.includes('[agent:task reject'), `a lead-held summary suggests no reject that would bounce: ${owed}`);
  assert.match(owed, /the must-fixes are yours to act on\.$/);
});

test('t362: a follow-up that does NOT reach the seat leaves the stall stamps alone', () => {
  // The stamps say "this seat was handed work just now", and the watchdog reads
  // them to decide whether an episode is still stalling. Writing them before the
  // delivery attempt buys a failed follow-up a full silent window: the ticket
  // looks freshly touched and the nudge that should fire is deferred over a
  // message nobody received.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const stamped = Date.now() - 90 * 60 * 1000;
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'open', reworkRound: 1, lastActivityAt: stamped, nudgedAt: stamped,
  }]);
  f.m._gatedDeliver = () => ({ error: 'no such agent "team-hand"' });

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'also fix the bound' });

  assert.ok(f.injected.some((x) => /^\[agent:task\] error:/.test(x) && /did NOT reach team-hand/.test(x)),
    'ENTER: the delivery really failed and was reported as a failure');
  const t = f.one();
  assert.strictEqual(t.nudgedAt, stamped,
    'the stall episode is NOT reset — the seat was never told, so nothing about it changed');
  assert.strictEqual(t.lastActivityAt, stamped, 'and the activity stamp is untouched for the same reason');
});

test('t362: a DELIVERED follow-up does stamp, so the watchdog does not nudge a seat just handed work', () => {
  // The other half of the pair above: moving the stamps below the delivery must
  // not drop them. A seat that genuinely received must-fixes this second is not
  // stalling, and a stale stamp here would nudge it immediately.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const stamped = Date.now() - 90 * 60 * 1000;
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'open', reworkRound: 1, lastActivityAt: stamped, nudgedAt: stamped,
  }]);

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'also fix the bound' });

  const sent = f.gated.filter((g) => g.target === 'team-hand');
  assert.strictEqual(sent.length, 1, 'ENTER: the follow-up really was delivered');
  const t = f.one();
  assert.strictEqual(t.nudgedAt, null, 'the stall episode is cleared on the delivered arm');
  assert.ok(t.lastActivityAt > stamped, 'and the activity stamp moved forward with it');
});

test('t362: a SECOND loop rejection counts the round up, so the lead sees the depth', () => {
  // The counter is why the marker is not a boolean: "the hand is quietly on round
  // 3" is the state the lead is watching for, and a flag cleared on each close
  // would report round 1 forever.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);
  f.m._rejectTicketFromLoop(f.team, 't1', 'suite red');
  // The seat closes again, and the loop rejects again.
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify' }]);
  assert.strictEqual(f.one().reworkRound, 1, 'ENTER: the marker SURVIVED the close — it is not reset per round');
  f.gated.length = 0;
  f.m._rejectTicketFromLoop(f.team, 't1', 'suite still red');

  assert.strictEqual(f.one().reworkRound, 2, 'the second rejection counts up');
  const notice = rejNotice(f);
  assert.strictEqual(notice.length, 1, 'ENTER: the second rejection notified the lead too');
  assert.match(notice[0].body, /round 2/, 'and the lead is told which round it is');
});

// ── t370: the loop's red run preserves its output ──────────────────────────
//
// scripts/test-digest.sh's `save_failing_output` gives the lead's exec grant a
// preserved dump of a failing run. The loop never reaches that script — it
// spawns the BRANCH's scripts/run-tests.js — so its own red run preserved
// nothing, and the loop's rejection is the one failure report that reaches ONLY
// the hand. The evidence nobody else can see was the evidence being dropped.
//
// A shared `~/.clodex/test-failures/last.txt` is deliberately NOT what the loop
// writes: it has one writer today and the loop would be an unattended second,
// so two tickets failing close together would hand a hand another ticket's
// failure. These subjects pin the per-ticket, per-round path instead.

// Everything the writer could have left behind, published or not — the `.tmp`
// the write-then-rename goes through included. keptFiles() answers "what
// would a reader find", which is the wrong question for a subject about litter:
// a scratch file that survives is invisible to it by construction.
function keptDebris(home) {
  const hits = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fsReal.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = pathReal.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/^suite-failure-/.test(e.name)) hits.push(full);
    }
  };
  walk(pathReal.join(home, 'projects'));
  return hits;
}

// The name with its timestamp discriminator cut off, so a subject about ROUNDS
// asserts about rounds and not about the clock. The stamp itself is pinned by
// the subject that is about it. A name that does NOT carry one throws here
// rather than reducing to something that quietly compares equal.
function keptStems(f, home) {
  return keptFiles(f, home)
    .map((p) => {
      const m = /^(suite-failure-t\d+-r\d+)-\d{4}-/.exec(pathReal.basename(p));
      assert.ok(m, `every preserved file carries a stamp after its round: ${pathReal.basename(p)}`);
      return m[1];
    })
    .sort();
}

test('t370: a red loop run PRESERVES its full output, and the rejection names the file', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  assert.deepStrictEqual(keptFiles(f, f.home), [],
    'ENTER: nothing is preserved before the run — the assertions below must be about THIS run');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reviewRound: 1, reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'exactly one preserved file is written');
  // The round is in the name for the reason the diff's is: round 1's evidence is
  // what a round 2 failure gets compared against, and it is unrecoverable once
  // the branch moves on.
  assert.match(pathReal.basename(kept[0]), /^suite-failure-t1-r2-\d{4}-\d\d-\d\d.*\.txt$/,
    'the ticket, the round and the stamp are all in the name');

  const body = fsReal.readFileSync(kept[0], 'utf8');
  // The DIAGNOSTICS, not merely the names. The names were already in the
  // rejection message, so a file containing only those would satisfy a
  // non-empty check while preserving nothing the hand did not already have —
  // which is exactly the state this ticket found.
  assert.match(body, /AssertionError \[ERR_ASSERTION\]/, 'the assertion text is preserved');
  assert.match(body, /\+ actual - expected/, 'the diff is preserved');
  assert.match(body, /at TestContext\.<anonymous>/, 'the stack is preserved');
  // The header, so a stale or foreign dump is detectable on sight rather than
  // silently misread as this run's.
  assert.match(body, /# tree:/, 'the header names the tree that ran');
  assert.match(body, /1\/2 passing, 1 failing/, 'and the counts it produced');

  // The hand is TOLD the path. Without this the file exists and the one party
  // who can act on it has to know the convention to find it.
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  assert.ok(sent[0].body.includes(kept[0]),
    `the rejection names the preserved file by absolute path (body: ${sent[0].body.slice(0, 400)})`);
});

test('t370: a SECOND red round writes its own file, so round 1 evidence survives', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reviewRound: 1, reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.one().reworkRound, 1, 'ENTER: round 1 rejected and counted');

  // The hand closes again and the loop rejects again.
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r2', reviewRound: 2, reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.one().reworkRound, 2, 'ENTER: round 2 rejected too');

  assert.deepStrictEqual(keptStems(f, f.home), ['suite-failure-t1-r2', 'suite-failure-t1-r3'],
    'each round keeps its own file — round 2 must not overwrite round 1');
});

test('t370: two tickets failing together do not overwrite each other', async () => {
  // The reason this is not the digest's single shared last.txt. The loop is
  // unattended and fires on ticket close, so two tickets closing minutes apart
  // would leave one hand reading the other ticket's failure — confidently wrong,
  // which is worse than an absent file because it gets acted on.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  git(repo.dir, ['branch', 'tl-2', 'tl-1']);
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  const t1 = f.one();
  const wt2 = pathReal.join(repo.dir, 'wt2');
  fsReal.cpSync(t1.worktree.path, wt2, { recursive: true });
  f.tstore.save(f.team.root, [
    { ...t1, state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' },
    { ...t1, id: 't2', worktree: { ...t1.worktree, path: wt2, branch: 'tl-2' }, taskDir: 'tasks/loop-fixture-two', state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' },
  ]);

  await f.m._runTicketLoop(f.team, 't1');
  await f.m._runTicketLoop(f.team, 't2');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(keptStems(f, f.home), ['suite-failure-t1-r1', 'suite-failure-t2-r1'],
    'each ticket keeps its own evidence');
  // And each file holds ITS OWN ticket's run, not the last one to finish.
  for (const p of keptFiles(f, f.home)) {
    const id = /suite-failure-(t\d+)-/.exec(pathReal.basename(p))[1];
    assert.match(fsReal.readFileSync(p, 'utf8'), new RegExp(`for ${id}\\.`),
      `${pathReal.basename(p)} names the ticket whose run it holds`);
  }
});

test('t370: a GREEN run preserves nothing and carries no captured output', async () => {
  // The output is carried on the red arm only: a green run's is noise nobody
  // reads, and holding a 64KB string on every passing ticket to never use it is
  // a cost with no reader.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.one().loopStep, 'review', 'ENTER: the green run really reached review');
  assert.deepStrictEqual(keptFiles(f, f.home), [], 'a green run preserves nothing');

  // The second clause of the name, measured DIRECTLY. Asserting only that no
  // file landed cannot see the guard at all: the green arm never calls
  // _writeTicketSuiteFailure, so making `out.output = text` unconditional leaves
  // this subject green while the 64KB string is carried on every passing ticket.
  // A test that cannot reach the state its name describes is the defect class
  // this repo is most careful about, so the claim is pinned where it lives.
  const green = await f.m._runTicketSuite(f.team, f.one());
  assert.strictEqual(green.green, true, 'ENTER: the direct run really is the green arm');
  assert.strictEqual(green.output, '', 'a green run carries no captured output');
});

test('t370: a write failure still rejects, and SAYS why there is no file', async () => {
  // A rejection with no evidence is still a correct rejection — but silently
  // dropping the reason recreates this ticket's own bug one level down: the hand
  // hunts for a file that was never written and is told nothing.
  //
  // The failure is INJECTED because the obvious route to it does not exist: an
  // unresolvable taskDir escalates at CHECK 3, which is hoisted ahead of the
  // suite, so it never reaches this arm. What does reach it is a write that
  // fails after CHECK 3 passed — the task dir removed during a suite run that
  // takes minutes. Stubbing the writer is the honest way to pin the MESSAGE
  // arm without pretending the unreachable path is reachable.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m._writeTicketSuiteFailure = () => ({ ok: false, path: null, error: 'ENOENT: the task dir went away' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: the rejection still reaches the hand');
  assert.match(sent[0].body, /could not be preserved/,
    'it says there is nothing to read, rather than pointing at a missing file');
  assert.match(sent[0].body, /the task dir went away/, 'and carries the underlying reason');
  assert.match(sent[0].body, /probe alpha/, 'the failing names still ride it');
});

test('t370: an EMPTY capture is refused rather than written as a confidently empty file', async () => {
  // t363's own raw-fallback arm exists for this: a present file that says
  // nothing reads as "the runner produced no output", which is a claim about the
  // run rather than about the preservation. Refusing puts the reason in the
  // rejection instead, where it is true.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), { output: '   \n  ', summary: '0/1', cwd: repo.dir });
  assert.strictEqual(r.ok, false, 'an empty capture is not written');
  assert.strictEqual(r.path, null, 'and no path is claimed for it');
  assert.match(r.error, /no captured output/, 'the reason names the empty capture');
  assert.deepStrictEqual(keptFiles(f, f.home), [], 'nothing landed on disk');
});

test('t370 r2: an UNDELIVERABLE rejection still names the preserved file to the lead', async () => {
  // The sharper version of the original bug: not "the output was thrown away"
  // but "the output was kept and nobody was told". The write precedes the reject
  // attempt, so on this arm the file EXISTS while the hand never received
  // anything — the lead is the only remaining reader, which makes the path in
  // the escalation the whole channel rather than a convenience.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m.sessions.delete('team-hand');   // no seat to receive the rework
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: the file really was written on the undeliverable path');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated to the lead rather than rejecting');
  assert.ok(esc[0].body.includes(kept[0]),
    `the escalation names the preserved file (body: ${esc[0].body.slice(0, 500)})`);
});

test('t370 r2: the header records the COMMIT, so two rounds are distinguishable', async () => {
  // `# head:` carrying only the branch name makes r1 and r2 differ by timestamp
  // alone — yet the branch MOVED between them, and that movement is the entire
  // content of a round. Without the sha the artifact is a thing you trust rather
  // than read.
  const repo = mkRepo();
  const sha1 = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'round one\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  // A REAL git worktree with tl-1 checked out, unlike the plain directory the
  // other subjects use. It has to be real here and nowhere else: this is the one
  // claim about what the TREE THAT RAN says about itself, and a plain directory
  // inside the repo resolves to the repo root, reporting `master` — which would
  // make this subject measure the fixture rather than the header.
  const realWt = pathReal.join(repo.dir, 'realwt');
  git(repo.dir, ['worktree', 'add', '-q', realWt, 'tl-1']);
  fsReal.mkdirSync(pathReal.join(realWt, 'scripts'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(realWt, 'scripts', 'run-tests.js'), SUITE_STUBS.redWithDiff);
  assert.strictEqual(git(realWt, ['rev-parse', '--abbrev-ref', 'HEAD']), 'tl-1',
    'ENTER: the worktree really has the ticket branch checked out');
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    worktree: { ...f.one().worktree, path: realWt },
  }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // The branch MOVES, committed IN THE WORKTREE — which is both what a hand
  // actually does for round 2 and the only way that works here: the branch is
  // checked out by the worktree, so a root-side `git checkout tl-1` is refused.
  fsReal.writeFileSync(pathReal.join(realWt, 'work.txt'), 'round two\n');
  git(realWt, ['add', 'work.txt']);
  git(realWt, ['commit', '-q', '-m', 'the round 2 fix']);
  const sha2 = git(realWt, ['rev-parse', 'HEAD']);
  assert.notStrictEqual(sha1, sha2, 'ENTER: the branch really moved between rounds');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r2', reviewRound: 1, reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // Keyed by ROUND, which is what this subject is about — the stamp after it
  // varies by construction and indexing on the whole basename would miss both
  // files and leave every assertion below reading undefined.
  const byRound = {};
  for (const p of keptFiles(f, f.home)) {
    const m = /-(r\d+)-\d{4}-/.exec(pathReal.basename(p));
    assert.ok(m, `ENTER: the name carries a round and a stamp: ${pathReal.basename(p)}`);
    byRound[m[1]] = fsReal.readFileSync(p, 'utf8');
  }
  const r1 = byRound.r1;
  const r2 = byRound.r2;
  assert.ok(r1 && r2, 'ENTER: both rounds preserved a file');
  // Each names the commit its own run measured — the assertion is that they
  // DIFFER, which a branch-name-only header cannot satisfy.
  assert.match(r1, new RegExp(`# head:.*${sha1.slice(0, 12)}`), 'round 1 records the commit it measured');
  assert.match(r2, new RegExp(`# head:.*${sha2.slice(0, 12)}`), 'round 2 records ITS commit');
  const headLine = (t) => /# head:.*/.exec(t)[0];
  assert.notStrictEqual(headLine(r1), headLine(r2),
    'the two headers are distinguishable, which is the whole point');
});

test('t518: the header names HEAD when the run STARTED, not when the dump is written', async () => {
  // The defect this replaces: `# head:` was read inside the writer, one whole
  // suite after the run began, so a commit landing mid-run was reported as the
  // commit that was measured. Observed on t517 with 21 seconds between the two —
  // and the harm is not the mislabel, it is that a hand reading "my fix is
  // committed and the suite still reds at MY sha" concludes the fix was wrong
  // and edits correct work.
  //
  // THE MID-RUN COMMIT IS THE SUBJECT. A run with no concurrent commit reports
  // the same sha either way and would pass against the defect, so the fixture's
  // whole job is to move the branch WHILE the suite is in flight. The stub
  // runner does it itself rather than a timer racing it: the stub is spawned
  // after the capture and its commit is therefore ordered after it by
  // construction, which a sleep can only approximate.
  const repo = mkRepo();
  const shaAtStart = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work the run measures\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });

  // A REAL worktree, for t370 r2's reason: a plain directory inside the repo
  // resolves to the repo root and would report `master`, making this measure the
  // fixture instead of the header.
  const realWt = pathReal.join(repo.dir, 'realwt');
  git(repo.dir, ['worktree', 'add', '-q', realWt, 'tl-1']);
  fsReal.mkdirSync(pathReal.join(realWt, 'scripts'), { recursive: true });
  // The red stub, plus a commit IN THE WORKTREE before it reports. Committed
  // through git in the tree that is checked out on the branch, which is both
  // what a hand actually does and the only thing that works here — a root-side
  // checkout of tl-1 is refused while the worktree holds it.
  const midRunCommit = 'require("child_process").execFileSync("git", ["commit", "-q", "-m", "landed UNDER the run"], { cwd: __dirname + "/.." });\n';
  fsReal.writeFileSync(pathReal.join(realWt, 'scripts', 'run-tests.js'),
    'require("fs").writeFileSync(__dirname + "/../mid.txt", "landed mid-run\\n");\n'
    + 'require("child_process").execFileSync("git", ["add", "mid.txt"], { cwd: __dirname + "/.." });\n'
    + midRunCommit
    + SUITE_STUBS.redWithDiff);
  assert.strictEqual(git(realWt, ['rev-parse', 'HEAD']), shaAtStart,
    'ENTER: the worktree starts the run at the sha the run must report');

  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    worktree: { ...f.one().worktree, path: realWt },
  }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const shaAfter = git(realWt, ['rev-parse', 'HEAD']);
  assert.notStrictEqual(shaAfter, shaAtStart,
    'ENTER: the branch really moved DURING the run — without this the two shas are '
    + 'the same and the subject passes against the defect it exists to catch');

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: a dump was preserved to read the header off');
  const head = /# head: .*/.exec(fsReal.readFileSync(kept[0], 'utf8'))[0];
  assert.match(head, new RegExp(shaAtStart.slice(0, 12)),
    `the header names HEAD as it was when the run started (got: ${JSON.stringify(head)})`);
  assert.ok(!new RegExp(shaAfter.slice(0, 12)).test(head),
    `and NOT the commit that landed under it (got: ${JSON.stringify(head)})`);
});

test('t549: a run whose HEAD MOVED underneath it says so, on its own line', async () => {
  // The residual gap t518 left open and deliberately did not close: the capture
  // precedes the spawn, the suite mutex is taken inside the CHILD, so a queued
  // run names HEAD as it was up to the lock wait before the tree it measured.
  // That sha is a real commit that was not the one measured — not merely
  // imprecise — and the reader had nothing telling them which case they were in.
  //
  // Same mid-run-commit fixture as the t518 subject above, for its reason: a run
  // with no concurrent commit reports one sha either way and would pass against
  // the unfixed code.
  const repo = mkRepo();
  const shaAtStart = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work the run measures\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });

  const realWt = pathReal.join(repo.dir, 'realwt');
  git(repo.dir, ['worktree', 'add', '-q', realWt, 'tl-1']);
  fsReal.mkdirSync(pathReal.join(realWt, 'scripts'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(realWt, 'scripts', 'run-tests.js'),
    'require("fs").writeFileSync(__dirname + "/../mid.txt", "landed mid-run\\n");\n'
    + 'require("child_process").execFileSync("git", ["add", "mid.txt"], { cwd: __dirname + "/.." });\n'
    + 'require("child_process").execFileSync("git", ["commit", "-q", "-m", "landed UNDER the run"], { cwd: __dirname + "/.." });\n'
    + SUITE_STUBS.redWithDiff);

  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    worktree: { ...f.one().worktree, path: realWt },
  }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const shaAfter = git(realWt, ['rev-parse', 'HEAD']);
  assert.notStrictEqual(shaAfter, shaAtStart,
    'ENTER: the branch really moved DURING the run — with one sha this subject '
    + 'passes against the code it exists to catch');

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: a dump was preserved to read the header off');
  const dump = fsReal.readFileSync(kept[0], 'utf8');
  const movedLine = /^# moved: .*$/m.exec(dump);
  assert.ok(movedLine, `the moved run is announced (header: ${JSON.stringify(dump.slice(0, 400))})`);
  // BOTH shas, and the sentence says which END each came from: a line carrying
  // only the new one tells a reader their tree changed without telling them
  // what the header's sha was.
  assert.match(movedLine[0], new RegExp(shaAfter.slice(0, 12)), 'it names where HEAD is now');
  assert.match(movedLine[0], new RegExp(shaAtStart.slice(0, 12)), 'and the sha HEAD carried when the run was queued');
  // NEITHER sha may be claimed as the measured one. Both reads are outside the
  // child that takes the suite mutex, so the line that fires exactly when the
  // lock wait bit is the line that must not assert either sha ran.
  //
  // PROXIMITY, not a token shape. The first version of this guard was
  // `/\bmeasured \w*[0-9a-f]{7}/`, which pins one exact adjacency: `\w*` cannot
  // cross a space, so `measured at <sha>`, `measured, <sha>` and `measured the
  // tree at <sha>` all re-introduce the over-claim with the pin still green —
  // while the assertion MESSAGE went on claiming the broad invariant, which is
  // the coverage claim a later reader trusts when deciding a reword is safe.
  // Distance in WORDS between a measurement claim and either real sha is the
  // property, so a reword has to put the two genuinely far apart to pass.
  //
  // The shipped line has 17 words between its last sha and its single
  // `measured`, so the threshold is not tuned to let it through by a hair.
  const words = movedLine[0].split(/\s+/);
  const near = (a, b) => {
    const at = (pred) => words.map((w, i) => (pred(w) ? i : -1)).filter((i) => i >= 0);
    const claims = at((w) => /measur/i.test(w));
    const shas = at((w) => w.includes(a) || w.includes(b));
    // Only `shas` is an ENTER. A line with no measurement word cannot over-claim
    // what was measured, so it satisfies this invariant outright — reddening on
    // it would accuse an author who SIMPLIFIED the sentence of breaking the pin,
    // and the obvious repair is to put the measurement word back, pushing the
    // prose toward the shape this subject exists to prevent.
    if (!claims.length) return Infinity;
    assert.ok(shas.length,
      'ENTER: the line really carries a sha — without one the distance below is '
      + 'measured against nothing and the pin passes vacuously');
    return Math.min(...claims.flatMap((c) => shas.map((h) => Math.abs(c - h))));
  };
  assert.ok(near(shaAtStart.slice(0, 12), shaAfter.slice(0, 12)) > 4,
    'no sha on this line may sit next to a claim that something was measured — neither '
    + `read can see when the suite started (got: ${JSON.stringify(movedLine[0])})`);
  // The t518 guarantee is unchanged by the addition, asserted here as well as in
  // that subject: the new sha must not leak into the field naming what ran.
  // Anchored: the preserved BODY is appended below the header and a failing
  // test's own output can contain anything, including a line shaped like this
  // one. An unanchored match could read the body and assert about the wrong text.
  const head = /^# head: .*$/m.exec(dump)[0];
  assert.ok(!new RegExp(shaAfter.slice(0, 12)).test(head),
    `# head: still carries only the queue-time sha, not the post-run one (got: ${JSON.stringify(head)})`);
});

test('t549: an UNMOVED run carries no moved line at all, rather than one saying "no"', async () => {
  // A line printed on every run is skipped by the reader it exists to alert, and
  // this fires on the rare contended run. Also the direct pin on the comparison:
  // the two reads return equal-but-DISTINCT objects, so an object-identity check
  // would emit this on every run in the suite and the subject above would still
  // pass.
  const repo = mkRepo();
  const shaAtStart = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });

  const realWt = pathReal.join(repo.dir, 'realwt');
  git(repo.dir, ['worktree', 'add', '-q', realWt, 'tl-1']);
  fsReal.mkdirSync(pathReal.join(realWt, 'scripts'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(realWt, 'scripts', 'run-tests.js'), SUITE_STUBS.redWithDiff);

  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    worktree: { ...f.one().worktree, path: realWt },
  }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(git(realWt, ['rev-parse', 'HEAD']), shaAtStart,
    'ENTER: HEAD really did NOT move — otherwise this asserts the absence for the wrong reason');
  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: a dump was preserved to read the header off');
  const dump = fsReal.readFileSync(kept[0], 'utf8');
  assert.ok(!/^# moved:/m.test(dump),
    `an unmoved run says nothing about movement (header: ${JSON.stringify(dump.slice(0, 400))})`);
  // ENTER for the absence above: the dump really does carry the surrounding
  // header, so this is not asserting emptiness over a file that never got one.
  assert.match(dump, new RegExp(`^# head: +tl-1 ${shaAtStart.slice(0, 12)}$`, 'm'),
    'ENTER: the header itself is present and exact on this run');
});

test('t549: the dump carries # start:, so # when: has something to be a span against', async () => {
  // The JS header was tree/head/when/count: a reader who suspected the head was
  // stale had nothing to measure the staleness against. The sh digest carries
  // `# start:` for exactly this reason. The span does NOT say whether HEAD moved
  // — the `# moved:` line above answers that — it says how long the tree had in
  // which to move.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });

  const realWt = pathReal.join(repo.dir, 'realwt');
  git(repo.dir, ['worktree', 'add', '-q', realWt, 'tl-1']);
  fsReal.mkdirSync(pathReal.join(realWt, 'scripts'), { recursive: true });
  // THE STUB SLEEPS, and that is what makes this subject discriminate — the same
  // shape test/test-digest-head-stamp.test.js's `# start:` subject uses, and for
  // the reason its comment names: a bare `start <= when` is satisfied by two
  // stamps at the same instant, so it stays green against a `# start:` minted at
  // WRITE time, which is precisely the shape the writer's comment claims to rule
  // out. The assertion is on the GAP, so only an instant carried from before the
  // run can satisfy it. Sync sleep rather than a timer: the stub must hold the
  // RUN open, not yield inside it.
  fsReal.writeFileSync(pathReal.join(realWt, 'scripts', 'run-tests.js'),
    'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);\n'
    + SUITE_STUBS.redWithDiff);

  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    worktree: { ...f.one().worktree, path: realWt },
  }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: a dump was preserved to read the header off');
  const dump = fsReal.readFileSync(kept[0], 'utf8');
  const start = /^# start: (\S+)$/m.exec(dump);
  assert.ok(start, `the dump carries a start instant (header: ${JSON.stringify(dump.slice(0, 400))})`);
  const when = /^# when: {2}(\S+)$/m.exec(dump);
  assert.ok(when, 'ENTER: the when line it is a span against is present too');
  assert.ok(Number.isFinite(Date.parse(start[1])), `# start: parses as a time (got: ${start[1]})`);
  // >=1000ms, not merely ordered. The stub demonstrably held the run open ~1.5s,
  // and both stamps have millisecond resolution, so a value minted beside
  // `# when:` cannot reach this gap — it would read a few ms.
  const gap = Date.parse(when[1]) - Date.parse(start[1]);
  assert.ok(gap >= 1000,
    `# start: must precede the write by the run's duration, not merely not follow it `
    + `(start ${start[1]}, when ${when[1]}, gap ${gap}ms)`);
  // Line ORDER as the sh digest prints it. Asserted on THIS run, which is
  // uncontended — a `# moved:` line legitimately sits between `# head:` and
  // `# start:` when HEAD moved, so this is not a general header invariant.
  assert.match(dump, /^# head: .*\n# start: .*\n# when: /m,
    'and on an unmoved run it sits directly between # head: and # when:');
});

test('t370 r3: an UNDELIVERABLE rejection says WHY there is no file, not just when there is one', async () => {
  // The mirror of the round-1 fix. Naming the file when it exists and going
  // silent when it does not leaves the lead — the only reader on this arm —
  // unable to tell "preservation failed" from "nobody thought to look".
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m.sessions.delete('team-hand');   // nothing to deliver the rework to
  f.m._writeTicketSuiteFailure = async () => ({ ok: false, path: null, error: 'ENOSPC: no space left on device' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated to the lead rather than rejecting');
  assert.match(esc[0].body, /could not be preserved/, 'the lead is told the evidence is missing');
  assert.match(esc[0].body, /ENOSPC/, 'and why, so absence is distinguishable from nobody looking');
});

test('t370 r3: a preservation that THROWS cannot eat the rejection', async () => {
  // Structural, not incidental. A sync throw is not catchable by `.catch()`, so
  // an unwrapped call turns a RED suite into an ESCALATION and the hand never
  // receives the rework the whole loop exists to send. The guarantee has to hold
  // regardless of which git module is injected.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m._writeTicketSuiteFailure = () => { throw new TypeError('gitWorktree.currentBranch is not a function'); };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'the hand STILL gets its rework — the throw did not become an escalation');
  assert.strictEqual(sent[0].target, 'team-hand');
  assert.deepStrictEqual(f.esc(), [], 'and the lead is not escalated to instead');
  assert.match(sent[0].body, /could not be preserved/, 'the rejection says the evidence is missing');
  assert.match(sent[0].body, /is not a function/, 'and carries the throw as the reason');
  assert.match(sent[0].body, /probe alpha/, 'the failing names still ride it');
  assert.strictEqual(f.one().state, 'open', 'the ticket is reopened for rework, as a red suite must');
});

test('t370 r3: an accept landing during the PRESERVATION write cannot reopen the ticket', async () => {
  // The await added for the header's git read sits between the freshness
  // re-check and the reject's mutation. Milliseconds, but it is the window the
  // surrounding comment warns about: reopening an ACCEPTED ticket would bump its
  // rework round and put a finished ticket back on the board.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  // The accept lands INSIDE the write, which is exactly where the gap is.
  const realWrite = f.m._writeTicketSuiteFailure.bind(f.m);
  f.m._writeTicketSuiteFailure = async (team, ticket, suite) => {
    const r = await realWrite(team, ticket, suite);
    const t = f.one();
    delete t.loopStep;                       // what `task accept` does
    f.tstore.save(f.team.root, [{ ...t, state: 'done' }]);
    return r;
  };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.state, 'done', 'the accepted ticket stays done — it is NOT reopened');
  assert.ok(!('reworkRound' in t), 'and no rework round is stamped onto finished work');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'no rejection is delivered for a ticket that is no longer at verify');
});

test('t370 r3: a resolvable branch with an UNRESOLVABLE commit says so, rather than claiming one', async () => {
  // currentBranch returns ok:true with head:null when `rev-parse HEAD` fails, so
  // the naive interpolation writes `# head:  tl-1 ` — a header that claims a
  // commit and carries none, which is worse than admitting the gap because the
  // sha is the half a reader cannot reconstruct.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({
    repo,
    suite: 'redWithDiff',
    wrapGit: (gw) => ({ ...gw, currentBranch: async () => ({ ok: true, branch: 'tl-1', head: null }) }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const kept = keptFiles(f, f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: the file was still written — a vaguer header beats no dump');
  const head = /# head: .*/.exec(fsReal.readFileSync(kept[0], 'utf8'))[0];
  assert.match(head, /tl-1/, 'the branch it could resolve is still recorded');
  assert.match(head, /commit unresolved/, 'and the missing sha is stated, not left as a trailing space');
  assert.ok(!/# head: {2}tl-1 *$/.test(head), `the header must not claim a commit it does not have (got: ${JSON.stringify(head)})`);
});

// ── t373: the preservation's own failures reach a reader ────────────────────

test('t373: a preservation that THROWS is LOGGED, not only swallowed into the rejection', async () => {
  // The swallow is the guarantee (pinned above) — but a swallow with no log
  // makes a SYSTEMIC break invisible. The throw's text goes only into the
  // rejection body, which reaches the hand; the lead's copy runs through
  // _notifyLeadOfLoopRejection, which forwards `reason.split('\n')[0]` — the
  // suite summary line, never the evidence line. So without this a bad injected
  // gitWorktree or a rename is absent from the record entirely and discoverable
  // only by a hand that happens to read one rejection.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m._writeTicketSuiteFailure = () => { throw new TypeError('gitWorktree.currentBranch is not a function'); };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // ENTER: the rejection still went out, so this measures the LOG the swallow
  // was missing rather than a throw that ate the rework.
  assert.strictEqual(f.gated.filter((g) => /rejected/.test(g.body)).length, 1,
    'ENTER: the hand still got its rework — the swallow is unchanged');
  const errs = f.logs.filter((l) => l.level === 'error');
  assert.strictEqual(errs.length, 1, `exactly one error is logged (got: ${JSON.stringify(f.logs)})`);
  assert.match(errs[0].msg, /t1/, 'it names the ticket');
  assert.match(errs[0].msg, /is not a function/, 'and carries the throw, which is the half the lead never sees');
});

test('t373: the lead DM really does drop the evidence line, which is why the log is the channel', async () => {
  // The premise of the subject above, measured rather than asserted in prose. If
  // _notifyLeadOfLoopRejection ever started forwarding the whole reason, the log
  // would be a duplicate — so the claim that it is the ONLY lead-facing record
  // has to be pinned where it can break.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'redWithDiff' });
  f.m._writeTicketSuiteFailure = () => { throw new TypeError('gitWorktree.currentBranch is not a function'); };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const toLead = f.gated.filter((g) => g.target === 'lead' && /REJECTED/.test(g.body));
  assert.strictEqual(toLead.length, 1, 'ENTER: the lead really was notified of the rejection');
  assert.ok(!/is not a function/.test(toLead[0].body),
    `the lead's DM carries only the summary line, so the failure is not in it: ${toLead[0].body}`);
});

// ── t375: the published path is written by RENAME, never in place ──────────
//
// t373 closed the truncated-dump hole by CLEANING UP after a failed write: the
// partial file was unlinked, and when the unlink itself failed the path was
// named with a warning. The rename closes the same hole by construction — the
// bytes go to a scratch name and only a completed file is ever moved onto the
// published one — which removes the unremovable-partial state, and with it the
// subject that pinned the warning. That subject is gone from this file
// deliberately: it described a branch that no longer exists.

test('t375: a write that dies mid-file leaves NOTHING at the published path', async () => {
  // ENOSPC and a kill mid-write both leave writeFileSync having produced a
  // PARTIAL file at whatever path it was given. A dump that stops mid-stack
  // reads as complete, so a hand told "could not be preserved" can still find
  // one in its task dir and diagnose off it — worse than no file, because it is
  // acted on. The bytes are written FOR REAL and then the throw raised: a stub
  // that merely threw would leave nothing on disk and pass for the wrong reason.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let wroteTo = null;
  const f = mkLoop({
    repo,
    suite: 'redWithDiff',
    wrapFs: (fs) => ({
      ...fs,
      writeFileSync: (p, data, ...rest) => {
        if (!/suite-failure-/.test(String(p))) return fs.writeFileSync(p, data, ...rest);
        wroteTo = String(p);
        fs.writeFileSync(p, String(data).slice(0, 40), ...rest);   // the partial file
        const e = new Error('ENOSPC: no space left on device, write');
        e.code = 'ENOSPC';
        throw e;
      },
    }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.ok(wroteTo, 'ENTER: the write really was attempted and really did leave bytes behind');
  assert.match(wroteTo, /\.tmp$/,
    `the partial bytes went to a scratch name, never to the published path (wrote to ${wroteTo})`);
  assert.deepStrictEqual(keptFiles(f, f.home), [],
    'so a reader walking for preserved dumps finds none');
  assert.deepStrictEqual(keptDebris(f.home), [],
    'and the scratch file was cleaned up too, rather than left as litter');

  // The rejection still goes out and still says why there is nothing — the
  // guarantee this must not disturb.
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'the hand still gets its rework');
  assert.match(sent[0].body, /could not be preserved/, 'and is told the evidence is missing');
  assert.match(sent[0].body, /ENOSPC/, 'with the reason');
});

test('t375: a failed write claims NO path, so no caller can name a file that is not there', async () => {
  // The direct half of the subject above: the caller's `kept.path` is what a
  // message would print, and naming a path nothing was published to points the
  // reader at a ghost. Measured on the return value, because the undeliverable
  // arm reads exactly this field.
  const repo = mkRepo();
  const f = mkLoop({
    repo,
    wrapFs: (fs) => ({
      ...fs,
      writeFileSync: (p, data, ...rest) => {
        if (!/suite-failure-/.test(String(p))) return fs.writeFileSync(p, data, ...rest);
        fs.writeFileSync(p, String(data).slice(0, 40), ...rest);
        throw new Error('ENOSPC: no space left on device, write');
      },
    }),
  });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), {
    output: 'X.\n✖ probe alpha (1ms)\nTOTALS: 1 pass, 1 fail, 2 tests\n', summary: '1/2', cwd: repo.dir,
  });
  assert.strictEqual(r.ok, false, 'ENTER: the write really failed');
  assert.strictEqual(r.path, null, 'no path is claimed when nothing was published');
  assert.match(r.error, /ENOSPC/, 'the underlying reason still rides the result');
  assert.deepStrictEqual(keptDebris(f.home), [], 'and nothing of the attempt is left on disk');
});

test('t375: a scratch file that CANNOT be removed is still never named to a reader', async () => {
  // The state t373 had to warn about, now harmless — which is the whole value of
  // the rename and has to be pinned rather than asserted in prose. The leftover
  // is at a `.tmp` name no caller was given and no reader walks to, so `ok:false`
  // still means "nothing to read" with no warning for a call site to carry.
  const repo = mkRepo();
  let leftAt = null;
  const f = mkLoop({
    repo,
    wrapFs: (fs) => ({
      ...fs,
      writeFileSync: (p, data, ...rest) => {
        if (!/suite-failure-/.test(String(p))) return fs.writeFileSync(p, data, ...rest);
        leftAt = String(p);
        fs.writeFileSync(p, String(data).slice(0, 40), ...rest);
        throw new Error('ENOSPC: no space left on device, write');
      },
      unlinkSync: (p) => {
        if (!/suite-failure-/.test(String(p))) return fs.unlinkSync(p);
        const e = new Error('EPERM: operation not permitted, unlink');
        e.code = 'EPERM';
        throw e;
      },
    }),
  });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), {
    output: 'X.\n✖ probe alpha (1ms)\nTOTALS: 1 pass, 1 fail, 2 tests\n', summary: '1/2', cwd: repo.dir,
  });
  assert.ok(leftAt && fsReal.existsSync(leftAt), 'ENTER: the partial bytes really are still on disk');
  assert.match(leftAt, /\.tmp$/, 'ENTER: and they are at the scratch name, which is why this is safe');
  assert.strictEqual(r.ok, false, 'still a failure');
  assert.strictEqual(r.path, null, 'no path is named, because nothing readable exists');
  assert.deepStrictEqual(keptFiles(f, f.home), [],
    'and the leftover is invisible to a reader walking for preserved dumps');
});

test('t375: a RENAME that fails publishes nothing and reports the reason', async () => {
  // The failure mode the rename ADDS, so it cannot be the one thing left
  // unpinned: the write succeeded and the publish did not. Nothing may appear at
  // the published path, and the caller must hear why rather than a stale
  // "no captured output".
  const repo = mkRepo();
  const f = mkLoop({
    repo,
    wrapFs: (fs) => ({
      ...fs,
      renameSync: (a, b) => {
        if (!/suite-failure-/.test(String(a))) return fs.renameSync(a, b);
        const e = new Error('EXDEV: cross-device link not permitted, rename');
        e.code = 'EXDEV';
        throw e;
      },
    }),
  });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), {
    output: 'X.\n✖ probe alpha (1ms)\nTOTALS: 1 pass, 1 fail, 2 tests\n', summary: '1/2', cwd: repo.dir,
  });
  assert.strictEqual(r.ok, false, 'a run whose dump never got published is not a success');
  assert.strictEqual(r.path, null, 'nothing is named');
  assert.match(r.error, /EXDEV/, 'the rename failure is the reason reported, not a guess');
  assert.deepStrictEqual(keptDebris(f.home), [], 'and the scratch file is cleaned up');
});

test('t373: a write that produced NOTHING reports its own reason, not the cleanup\'s', async () => {
  // The write can throw BEFORE producing anything (a refused open), and the
  // cleanup then finds no scratch file. That ENOENT must not displace the reason
  // the caller actually needs — the open failure is what a reader can act on.
  const repo = mkRepo();
  const f = mkLoop({
    repo,
    wrapFs: (fs) => ({
      ...fs,
      writeFileSync: (p, data, ...rest) => {
        if (!/suite-failure-/.test(String(p))) return fs.writeFileSync(p, data, ...rest);
        const e = new Error('EACCES: permission denied, open');   // nothing written
        e.code = 'EACCES';
        throw e;
      },
    }),
  });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), {
    output: 'X.\nTOTALS: 1 pass, 1 fail, 2 tests\n', summary: '1/2', cwd: repo.dir,
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.path, null, 'nothing was created, so nothing is named');
  assert.match(r.error, /EACCES/, 'the real reason is what the caller reports');
});

// ── t375: an UNRAN run carries its capture out too ─────────────────────────
//
// t370 scoped `output` to the red arm because that was the only consumer then.
// The post-merge run gave the unran arms a consumer: a crash or a timeout there
// REVERTS master exactly as a red suite does, so its output is unreproducible
// for the same reason, and `suite.error` — the only thing carried today — is a
// 300-char last line standing in for a 64KB capture. These pin the carry at the
// source; ticket-auto-merge-steps.test.js pins what the post-merge arm does with it.

test('t375: a run that produced no TOTALS carries its capture, not just a last line', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo, suite: 'crash' });

  const r = await f.m._runTicketSuite(f.team, f.one());

  assert.strictEqual(r.ran, false, 'ENTER: this really is the never-ran arm, not a red suite');
  assert.match(r.error, /no "TOTALS: <n> pass, <n> fail, <n> tests" line/, 'ENTER: and it is the missing-summary path specifically');
  assert.match(r.error, /last stdout line: \(no stdout\)/,
    'the error quotes the stdout side only — this fixture wrote its one line to stderr');
  assert.match(r.output, /SyntaxError: Unexpected end of input/,
    'the captured text comes out whole, for a caller that can preserve it');
});

test('t1247: a runner TIMEOUT on stderr names the hung file in the escalation', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'hungfile' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: the no-TOTALS run escalated');
  assert.match(f.esc()[0].body, /no "TOTALS: <n> pass, <n> fail, <n> tests" line/, 'ENTER: via the missing-summary path');
  assert.match(f.esc()[0].body, /run-tests: TIMEOUT after 20m in test\/wedged\.test\.js/,
    'the hung file named on stderr reaches the escalation, not only the preserved output');
  assert.doesNotMatch(f.esc()[0].body, /last stdout line: \.\./, 'the stderr TIMEOUT line is preferred over the last stdout line');
});

test('t375: a TIMED-OUT run carries its capture too', async () => {
  // The other arm the post-merge revert makes unreproducible, and the one where
  // the loss is worst: a killed run's stdout is everything that had been printed
  // before the wedge, which is the only evidence of WHERE it wedged.
  const repo = mkRepo();
  const f = mkLoop({ repo, suite: 'hang', suiteTimeoutMs: 3000 });
  const kid = pathReal.join(repo.dir, 'kid.marker');
  process.env.T317_KID = kid;
  try {
    const r = await f.m._runTicketSuite(f.team, f.one());
    assert.strictEqual(r.ran, false, 'ENTER: a killed run never ran');
    assert.match(r.error, /did not finish within 3000ms/, 'ENTER: killed by the timeout, not some other fault');
    assert.match(r.output, /TOTALS: 5 pass, 0 fail, 5 tests/,
      'what the wedged run had already printed is carried out');
  } finally {
    delete process.env.T317_KID;
  }
});

test('t375: a GREEN run still carries nothing — the carry did not widen to every run', async () => {
  // The anti-widening guard for the two above. `output` on a green run is a 64KB
  // string held on every passing ticket for a reader that does not exist, and
  // the obvious way to implement the carry (hoisting it above the green check)
  // does exactly that while every subject above stays green.
  const repo = mkRepo();
  const f = mkLoop({ repo, suite: 'green' });

  const r = await f.m._runTicketSuite(f.team, f.one());

  assert.strictEqual(r.green, true, 'ENTER: the green arm really was reached');
  assert.strictEqual(r.output, '', 'a green run carries no captured output');
});

test('t375: a run that printed NOTHING carries nothing, and the writer refuses it', async () => {
  // The boundary the carry must not cross: preserving MORE must not mean writing
  // a file for a run with nothing in it. A present file that says nothing reads
  // as "the runner produced no output" — a claim about the run rather than about
  // the preservation, and the confidently-empty artifact this writer refuses.
  const repo = mkRepo();
  const f = mkLoop({ repo, suite: 'silent' });

  const r = await f.m._runTicketSuite(f.team, f.one());
  assert.strictEqual(r.ran, false, 'ENTER: no summary, so it never ran');
  assert.strictEqual(r.output.trim(), '', 'ENTER: the run really printed nothing to carry');

  const kept = await f.m._writeTicketSuiteFailure(f.team, f.one(), r);
  assert.strictEqual(kept.ok, false, 'the writer refuses it');
  assert.strictEqual(kept.path, null, 'and names no file');
  assert.match(kept.error, /no captured output/, 'saying that is why, rather than inventing a reason');
  assert.deepStrictEqual(keptDebris(f.home), [], 'nothing of it reaches disk, not even a scratch file');
});

test('t375: a SUCCESSFUL write leaves the dump and no scratch file beside it', async () => {
  // The success path's half of the rename. Every failure subject above walks for
  // debris; none of them would notice a `.tmp` surviving a write that WORKED,
  // because they never reach it — and a scratch file accumulating once per red
  // run is litter in the same dir a hand reads its evidence from.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const r = await f.m._writeTicketSuiteFailure(f.team, f.one(), {
    output: 'X.\n✖ probe alpha (1ms)\nTOTALS: 1 pass, 1 fail, 2 tests\n', summary: '1/2', cwd: repo.dir,
  });
  assert.strictEqual(r.ok, true, 'ENTER: the write really succeeded');
  assert.deepStrictEqual(keptDebris(f.home), [r.path],
    'the published dump is the ONLY suite-failure file on disk');
  assert.match(fsReal.readFileSync(r.path, 'utf8'), /probe alpha/,
    'and it is whole, not the scratch copy under another name');
});
