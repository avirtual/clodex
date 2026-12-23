'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');
const ticketsMod = require('../tickets-store');
const { ticketInFlight } = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');
// The REAL parser, used to execute the recovery an escalation prescribes rather
// than to pattern-match it: a copy of the grammar in this file would agree with
// itself after a rename and let the advice go stale silently.
const { parseWithRegistry } = require('../intent-registry');
const {
  git, mkRepo, commitOnBranch, untilSpawned, mkLoop,
} = require('./helpers/ticket-loop-verify-fixture');

// ── the red paths ──────────────────────────────────────────────────────────

test('zero commits on the branch escalates and spawns nothing', async () => {
  const repo = mkRepo();   // tl-1 exists but carries no commit beyond base
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation — one channel, one message');
  assert.strictEqual(esc[0].target, 'lead');
  assert.match(esc[0].body, /commits-on-branch/, 'the escalation names the failing check');
  assert.match(esc[0].body, /0 commits beyond/, 'the escalation carries the actual evidence');
  const escIdx = f.gated.findIndex((g) => /ESCALATED/.test(g.body));
  assert.strictEqual(f.urgents[escIdx], true,
    'an escalation waits on a human-paced lead: parked until the lead`s next turn is hours, so it must be urgent');
  assert.strictEqual(f.created.length, 0, 'no reviewer may be spawned on a red check');
  assert.strictEqual(f.persistence.list().filter((e) => e.reviewTicket).length, 0);
});

test('a base that is no longer an ancestor escalates, naming that check', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  // An orphan commit: a real sha, reachable from nothing on tl-1 — exactly the
  // post-rebase state where the base the spec was written against is gone.
  const orphan = execFileSync('git', ['-C', repo.dir, 'commit-tree', `${repo.baseSha}^{tree}`, '-m', 'orphan'], { encoding: 'utf8' }).trim();
  const t = f.one();
  f.tstore.save(f.team.root, [{ ...t, state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand', worktree: { ...t.worktree, baseSha: orphan } }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /base-is-ancestor/, 'the escalation names the ancestry check, not the commit check');
  assert.match(esc[0].body, /NOT an ancestor/);
  assert.match(esc[0].body, /the branch was rebased or reset/);
  assert.match(esc[0].body, /the trunk moved while the ticket started, so the recorded base is wrong, and merging the trunk into the branch and closing again clears it/);
  assert.strictEqual(f.one().verifyHold.recovery, 'hand');
  assert.strictEqual(f.created.length, 0);
});

test('check 2 asks whether the BASE is contained in the branch, not the reverse', async () => {
  // The argument-order pin. With isMerged's arguments swapped, this fixture —
  // a healthy branch one commit ahead — reports "already merged into its base"
  // and the loop would escalate a perfectly good tree. Only truth values differ
  // between the two calls, so nothing but a real repo catches it.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const gw = require('../git-worktree');
  const right = await gw.isMerged(repo.dir, repo.baseSha, 'tl-1');
  const wrong = await gw.isMerged(repo.dir, 'tl-1', repo.baseSha);
  assert.strictEqual(right.merged, true, 'the base IS an ancestor of the branch — the question the loop must ask');
  assert.strictEqual(wrong.merged, false, 'the swapped question answers differently on the same healthy tree');
});

test('an empty diff escalates rather than reaching a reviewer with nothing to read', async () => {
  const repo = mkRepo();
  // A commit that changes no content: rev-list counts it, git diff is empty.
  // This is the case check 1 cannot see and check 3 exists for.
  const cur = git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repo.dir, ['checkout', '-q', 'tl-1']);
  git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'empty']);
  git(repo.dir, ['checkout', '-q', cur]);
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /verify: diff/);
  assert.match(esc[0].body, /is empty despite 1 commit/, 'the evidence names the contradiction it found');
  assert.strictEqual(f.created.length, 0);
});

// Nine measured firings, each one computing a diff (78625 bytes at the worst)
// against a destination that was already unresolvable when the step began. The
// check moved AHEAD of the diff, so the wasted git pass is not merely reported
// — it never runs.
test('an unresolvable task dir escalates BEFORE the diff is computed, not after', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let diffCalls = 0;
  const f = mkLoop({
    repo,
    // The ~86% case: a spec naming no artifact dir anywhere, so no taskDir.
    ticketOver: { spec: 'a title with no artifact path\n\nbody prose', taskDir: undefined },
    wrapGit: (gw) => ({ ...gw, diffText: (...a) => { diffCalls += 1; return gw.diffText(...a); } }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  assert.strictEqual(f.one().taskDir, undefined, 'ENTER: the ticket really carries no task dir');

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation');
  // THE assertion of this test. A pass-through wrapper is the only way to see
  // it: the escalation body reads almost the same either way, and every other
  // observable (no reviewer, no diff file, one escalation) was ALREADY true
  // when the loop computed 78kB and threw it away.
  assert.strictEqual(diffCalls, 0, 'no diff is computed for a ticket with nowhere to put one');
  assert.strictEqual(f.diffFile().length, 0, 'and nothing is written');
  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned');
  assert.match(esc[0].body, /verify: task-dir/, 'the escalation names its own check, not the diff check');
  // The CAUSE and the FIX, not just the symptom: every one of the nine firings
  // read as a loop bug because the message named only "no resolvable task dir".
  assert.match(esc[0].body, /names no `tasks\/…` path/, 'the evidence names the cause');
  // The recovery must be one that EXISTS. Asserted as a real verb plus the two
  // absences, because the first draft of this message prescribed `task edit`
  // (no such verb in parseTask) and "re-run task done" (refused — the ticket is
  // already done), and this pin locked that dead end in instead of catching it.
  // NOT `reject`. This pin asserted it until t406, and it contradicted the MF2
  // subject below — which asserts this same arm must say "Re-closing alone will
  // NOT help … Correct the spec", i.e. do NOT reject. Two subjects in one file
  // prescribing opposite routes, green only because the evidence string still
  // carried a stale `reject` the arm had already stopped recommending. What the
  // message must name is a verb that EXISTS and terminates; which verb is the
  // arm's call, and it is pinned there.
  assert.match(esc[0].body, /\[agent:task done t1\]/, 'the recovery names the verb the spec arm actually prescribes');
  assert.doesNotMatch(esc[0].body, /task edit/, 'there is no `edit` verb in the task grammar');
  assert.doesNotMatch(esc[0].body, /re-run `?task done/, 'and `done` is refused on an already-done ticket');
  // The advice is EXECUTED, not pattern-matched. Two earlier versions of this
  // pin failed the same way at different depths: the first asserted a literal
  // (`task edit`) the parser refuses, the second compared the verb against a
  // hand-copied list of the grammar — which is not a binding to it, so renaming
  // the verb in parseTask left both the copy and the assertion agreeing while
  // the escalation prescribed something the parser would reject. The only thing
  // that cannot drift is running the real parser over the real message.
  const lit = /\[agent:task[^\]]*\]/.exec(esc[0].body);
  assert.ok(lit, 'ENTER: the message must suggest a task intent at all');
  const parsed = parseWithRegistry(`${lit[0]} the spec names no artifact dir`);
  assert.ok(parsed && parsed.type === 'task', 'the suggested intent must actually parse');
  assert.strictEqual(parsed.sub, 'done', 'and it is the verb the spec arm prescribes — re-close, after editing the spec in place');
  assert.strictEqual(parsed.id, 't1', 'carrying the ticket the escalation is about');
  assert.ok(intentEnabled('task'), 'ENTER: the task intent is enabled, so the advice is executable');

  // END-TO-END: the parsed intent is DRIVEN, so this pins that the recovery
  // WORKS rather than that the string looks right. The ticket is still `done`
  // here — _escalateTicket clears loopStep only — and the arm's route is to
  // correct the spec IN PLACE (editable in any state) and then re-close, which
  // re-runs the checks from where they stopped. That coupling between the
  // advised verb and the state the ticket is actually in is invisible to any
  // string check, and it is the whole reason this block drives the intent.
  assert.strictEqual(f.one().state, 'done', 'ENTER: escalation leaves the ticket done and held');
  const held = f.one().verifyHold;
  assert.ok(held && held.recovery === 'spec', 'ENTER: held under the SPEC class, which is the arm rendered above');
  // The spec is corrected first — the step the arm names and the only one that
  // changes the input the failing check re-reads. Without it the re-close is the
  // non-terminating loop the arm exists to warn against.
  f.tstore.save(f.team.root, [{ ...f.one(), spec: 'tasks/fixed — a title\n\nbody', taskDir: 'tasks/fixed' }]);
  f.m._handleTask(f.m.sessions.get('lead'), { ...parsed, body: 'the spec now names its artifact dir' });
  assert.strictEqual(f.one().taskDir, 'tasks/fixed', 'the corrected spec is what the re-close reads');
});

// The OTHER arm of the same check, and a regression the hoist introduced: a
// taskDir that escapes confinement makes resolveTaskDir THROW. Before the hoist
// that case escalated through _writeTicketDiff carrying the real reason; a
// pre-check reading only `.ok` reports the spec-formatting sentence instead,
// which is false for this arm, and drops the confinement error entirely.
test('a REFUSED task dir escalates with the confinement error, not the missing-path advice', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let diffCalls = 0;
  const f = mkLoop({
    repo,
    // Reachable, not theoretical: extractTaskDir's charset admits `.` and `/`.
    ticketOver: { taskDir: 'tasks/../../../../etc' },
    wrapGit: (gw) => ({ ...gw, diffText: (...a) => { diffCalls += 1; return gw.diffText(...a); } }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  assert.strictEqual(f.one().taskDir, 'tasks/../../../../etc', 'ENTER: the ticket carries an escaping path');

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation');
  assert.strictEqual(diffCalls, 0, 'this arm is caught before the diff too');
  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned');
  assert.match(esc[0].body, /refused/, 'the confinement error rides the evidence');
  assert.match(esc[0].body, /tasks\/\.\.\/\.\.\/\.\.\/\.\.\/etc/, 'and names the offending path');
  // THE regression assertion: the missing-path story is false here, because the
  // spec named a path — it was refused, not absent.
  assert.doesNotMatch(esc[0].body, /names no `tasks\/…` path/,
    'a refused path must not be reported as an absent one');
  assert.doesNotMatch(esc[0].body, /task reject/,
    'and re-filing the spec is not the recovery for a path that escapes confinement');
});

// The other half of the same fix: with the path on line 3 the loop now runs
// clean. Without the extractTaskDir widening this is the ticket shape that
// escalated ~86% of the time.
test('a spec naming its task dir on a LATER line reaches the reviewer', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const spec = 't1 — the title\n\ntasks/loop-fixture — the artifact dir\n';
  const f = mkLoop({ repo, ticketOver: { spec, taskDir: ticketsMod.extractTaskDir(spec) } });
  assert.strictEqual(f.one().taskDir, 'tasks/loop-fixture',
    'ENTER: extractTaskDir must have found the line-3 path, or this measures the line-1 case');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'nothing escalates');
  assert.strictEqual(f.created.length, 1, 'the reviewer is spawned');
  assert.strictEqual(f.diffFile().length, 1, 'and its diff was written');
});

test('escalation tears nothing down, and HOLDS the ticket for the recovery', async () => {
  // t345 overturned the second half of this subject. It used to assert the hold
  // was RELEASED — `!('loopStep' in t)` — which is precisely the stranding: the
  // ticket fell out of flight, the sweep stopped seeing it, and `task done`
  // bounced. The tear-nothing-down half is unchanged and still the point.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');

  const t = f.one();
  // The tree, the branch and the seat are what the lead looks at first.
  assert.deepStrictEqual(t.worktree, { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: repo.baseSha },
    'the worktree record is untouched by an escalation');
  assert.ok(f.m.sessions.has('team-hand'), 'the hand seat survives an escalation');
  assert.strictEqual(t.state, 'done', 'the escalation does not reopen or cancel the ticket');
  assert.strictEqual(t.loopStep, 'verify', 'the hold stays: a human owes this ticket an action');
  assert.match(f.esc()[0].body, /Nothing was torn down/);
});

test('an escalation the lead never RECEIVED keeps the hold, so the watchdog re-surfaces it', async () => {
  // The fixture's default stub returns {queued:true} unconditionally, which pins
  // that escalate was CALLED, not that the lead was REACHED. _gatedDeliver really
  // returns {error} when the lead has no live session. Clearing the hold before
  // reading that is how a ticket nobody is ever told about is produced: no
  // reviewer was spawned, the sweep can no longer see it, and the only trace is
  // a log line.
  const repo = mkRepo();
  const f = mkLoop({ repo });   // zero commits -> check 1 fails -> escalation
  f.m._gatedDeliver = (target, sender, body) => { f.gated.push({ target, sender, body }); return { error: 'no such agent "lead"' }; };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');

  assert.strictEqual(f.one().loopStep, 'verify', 'an undelivered escalation must NOT release the hold');
  // And the hold is what keeps it visible: the sweep must still nudge it.
  f.gated.length = 0;
  f.m._gatedDeliver = (target, sender, body, urgent, tag, onWrite) => {
    f.gated.push({ target, sender, body });
    if (typeof onWrite === 'function') onWrite();
    return { queued: true };
  };
  const old = Date.now() - (60 * 60 * 1000);
  const t = f.one();
  f.tstore.save(f.team.root, [{ ...t, lastActivityAt: old, nudgedAt: null }]);
  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'the ticket is still in flight and still nudgeable');
});

test('a HELD delivery that never parked also keeps the hold', async () => {
  // The second reachable failure: shouldHoldDm holds and the target cannot park
  // (a codex lead, or one _dead mid-restart), so _gatedDeliver returns {held}
  // with no parkId — nobody was reached.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.m._gatedDeliver = (target, sender, body) => { f.gated.push({ target, sender, body }); return { held: 'busy' }; };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');

  assert.strictEqual(f.one().loopStep, 'verify', 'a held-but-unparked escalation reached nobody');
});

test('a PARKED verify-arm escalation keeps the hold and is stamped', async () => {
  // What changed with t345 is what "reached" DOES on a verify arm — it
  // no longer releases the hold, so the observable is the stamp rather than the
  // absence of `loopStep`. Asserting the release here would re-pin the stranding.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.m._gatedDeliver = (target, sender, body) => { f.gated.push({ target, sender, body }); return { parked: 'park-1' }; };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');

  const t = f.one();
  assert.strictEqual(t.loopStep, 'verify', 'the hold stays — the recovery runs from here');
  assert.ok(t.verifyHold, 'and the board carries the escalation the park will deliver');
});

test('closing a ticket that was already nudged starts a fresh stall episode', async () => {
  // The MF2 interleaving: seat goes quiet, watchdog stamps nudgedAt, the lead
  // closes for the dead hand (a path _taskDone explicitly supports), verify then
  // dies. Nothing outside the loop can clear nudgedAt after `done`
  // (_touchTicketActivity skips anything not open), so without a clear at the
  // stamp site the sweep sees an in-flight ticket it refuses to nudge, forever.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), lastActivityAt: old, nudgedAt: Date.now() }]);
  assert.ok(f.one().nudgedAt, 'ENTER: the ticket enters already nudged');

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'closing for the dead hand' });

  assert.strictEqual(f.one().nudgedAt, null, 'opening an in-flight phase spends a fresh nudge');

  // And prove the consequence, not just the field: a stalled sweep still fires.
  const t = f.one();
  f.tstore.save(f.team.root, [{ ...t, loopStep: 'verify', lastActivityAt: old, nudgedAt: null }]);
  f.gated.length = 0;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'a dead verify step is still surfaced');
});

test('t1273: add, start, done, verdict, accept each append one event, in order', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, []);
  f.m.destroy = async () => ({ ok: true, worktreeRemoved: true });
  f.m.archive = async () => {};

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'add', id: null, who: 'team-hand', body: 'chain spec — tasks/loop-fixture' });
  const id = f.tstore.load(f.team.root)[0].id;
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'start', id, who: null, body: '' });
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id, who: null, body: 'r' });
  f.tstore.save(f.team.root, [{ ...f.one(id), loopStep: 'review' }]);
  f.m._landVerdictOnTicket(f.seat('rev', repo.dir), id, '- **VERDICT**: ACCEPT\n- **MUST-FIX**: none');
  await f.m._taskAccept(f.seat('lead'), f.team, { type: 'task', sub: 'accept', id, who: null, body: '' }, () => {});

  const events = f.one(id).events;
  assert.deepStrictEqual(events.map(({ at, ...rest }) => rest), [
    { kind: 'add', by: 'lead' },
    { kind: 'start', by: 'lead', to: 'team-hand' },
    { kind: 'done', by: 'team-hand', round: 1 },
    { kind: 'verdict', by: 'rev', verdict: 'ACCEPT', round: 1 },
    { kind: 'accept', by: 'lead', closedOut: true },
  ]);
  const ats = events.map((e) => e.at);
  for (let i = 0; i < ats.length; i += 1) {
    assert.ok(Number.isFinite(ats[i]), `event ${i} at is finite`);
    if (i > 0) assert.ok(ats[i] >= ats[i - 1], `event ${i} at does not go backwards`);
  }
});

test('accept clears the hold, so a late verdict cannot land on torn-down work', async () => {
  // The MF3 interleaving: the lead accepts before the verdict returns, which
  // retires the seat, removes the worktree and deletes the branch. A surviving
  // loopStep would let the late verdict through, stamping a REWORK with a bumped
  // reviewRound onto merged-and-deleted work while telling the lead nothing.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'review' }]);
  f.m.destroy = async () => ({ ok: true, worktreeRemoved: true });
  f.m.archive = async () => {};

  await f.m._taskAccept(f.seat('lead'), f.team, { type: 'task', sub: 'accept', id: 't1', body: '' }, () => {});

  const t = f.one();
  assert.ok(t.acceptedAt, 'ENTER: the ticket really was accepted');
  assert.ok(!('loopStep' in t), 'accept ends the loop hold');

  // The consequence: the late verdict now falls through to the lead instead.
  const landed = f.m._landVerdictOnTicket(f.seat('rev', repo.dir), 't1', '- **VERDICT**: REWORK\n- **MUST-FIX**: too late');
  assert.strictEqual(landed, null, 'a verdict cannot be placed on an accepted ticket');
  assert.ok(!('verdict' in f.one()), 'and nothing was stamped onto it');
});

test('reject clears the hold too', () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'review' }]);

  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: 'fix the bound' });

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the ticket really was reopened');
  assert.ok(!('loopStep' in t), 'a reopened ticket is tracked on the ordinary path, not as loop-held');
});

test('an unbriefed reviewer escalates rather than reviewing nothing', async () => {
  // The spawn SUCCEEDS but warns the seat booted without its role prompt, so it
  // does not know the verdict grammar or that it must emit one. That arrives on
  // the success reply, which the error branch never sees.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noReviewerPrompt: true });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'the lead is told the review will not happen');
  assert.match(esc[0].body, /boots UNBRIEFED/);
});

// ── a team with NO reviewer role (t421) ────────────────────────────────────
//
// t421 lets an operator REMOVE the `reviewer` role, and this is the property
// that makes a reviewer-less team coherent rather than broken: the loop must
// escalate to the lead at the review step, not hang holding the ticket. The code
// path already existed (the spawn handler replies `error: … has no "reviewer"
// role to spawn`, and onReply turns an `error:` reply into an escalation) — but
// nothing asserted it, so nothing stopped a future edit from turning that reply
// into a throw, a silence, or a log line. Removal is only safe to OFFER while
// these hold.

test('a team with NO reviewer role escalates at the review step instead of hanging', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noReviewerRole: true });
  assert.ok(!f.team.roles.reviewer,
    'ENTER: the fixture team genuinely has no reviewer role — with one present this measures the ordinary green path and asserts nothing about absence');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'I did the work. Suite green at 4999.', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  // Same setImmediate drain as the green path, and for the same reason: the
  // spawn refusal is raised inside _handleTeamReview's setImmediate, so an early
  // assertion would see zero escalations and pass by being early.
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation reaches the lead');
  assert.strictEqual(esc[0].target, 'lead', 'and it goes to the lead, who is now the reviewer');
  assert.match(esc[0].body, /stopped at: review: spawn/, 'the escalation names the review step');
  assert.match(esc[0].body, /has no "reviewer" role to spawn/,
    'and carries the actual reason, so the lead is not left guessing why no review happened');
  assert.strictEqual(f.created.length, 0, 'no seat is spawned');
  assert.strictEqual(f.persistence.list().filter((e) => e.reviewTicket).length, 0,
    'and none is reserved — nothing is left holding a review that cannot happen');
});

test('the reviewer-less escalation RELEASES the hold — no seat can ever answer it', async () => {
  // The counterpart of the UNBRIEFED arm below, which keeps the hold BECAUSE a
  // seat spawned and may still emit a verdict. Here nothing spawned, so holding
  // the ticket in-flight would leave the stall watchdog nudging the lead forever
  // about a review that is never coming. This is the assertion that distinguishes
  // "escalates" from "escalates AND stops".
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noReviewerRole: true });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: the reviewer-less arm escalated');
  const t = f.one();
  // The key is DELETED, not nulled (_setLoopStep's `else delete`), so match on
  // absence rather than on null — an assertion against null here would fail on
  // correct behaviour.
  assert.ok(!('loopStep' in t), 'the hold is released');
  assert.strictEqual(ticketInFlight(t), false, 'the ticket is no longer in flight');
  assert.strictEqual(t.state, 'done', 'and it stays done — the work is not reopened by the missing reviewer');
});

test('a STANDING ticket on a reviewer-less team never reaches the review step at all', async () => {
  // The loop is gated on `ticket.worktree.branch`, so a standing-dispatch ticket
  // terminates at `done` and never asks for a reviewer. Removing the role must
  // not change that — a standing team that suddenly started escalating every
  // closed ticket to its lead would be the loud failure of this ticket.
  const repo = mkRepo();
  const f = mkLoop({ repo, noReviewerRole: true, ticketOver: { worktree: null } });
  assert.strictEqual(f.one().worktree, null, 'ENTER: the ticket really is standing-dispatch, with no worktree block');

  // Driven through `done`, NOT by calling _runTicketLoop directly: the loop
  // returns at its first line for any ticket whose loopStep is not `verify`, so
  // a direct call would satisfy every assertion below without ever consulting
  // `loopEligible` — the gate this test exists to pin. The stamp happens inside
  // _taskDone, so that is the door the test has to come through.
  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'r' });
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.state, 'done', 'ENTER: the close actually landed — every assertion below is true of a ticket nothing closed');
  assert.deepStrictEqual(f.esc(), [], 'nothing escalates — done is simply terminal here');
  assert.strictEqual(f.created.length, 0, 'and no reviewer is sought');
  assert.ok(!('loopStep' in t), 'the ticket was never stamped into the loop');
});

test('a throw AFTER the record advanced escalates as "review", not as "verify"', async () => {
  // The catch-all reports which half of the loop stopped, and the lead's first
  // act is to go look at it. Reporting a literal `verify` after the record
  // already says `review` sends them to the wrong half — and the record is the
  // thing they would check the claim against, so the two disagree.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  f.m._spawnTicketReview = () => { throw new Error('spawn exploded'); };

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the catch-all escalated exactly once');
  assert.match(esc[0].body, /spawn exploded/, 'ENTER: it is the throw, not another arm');
  assert.match(esc[0].body, /stopped at: review/,
    'the step reported must be the step the record is actually at');
  assert.ok(!/stopped at: verify/.test(esc[0].body),
    'reporting verify here contradicts the record and sends the lead to the wrong half');
});

test('the UNBRIEFED escalation KEEPS the hold, because the seat can still answer', async () => {
  // The other escalation arms release the hold once the lead has been told, and
  // that is right for them: nothing is left running. This arm is different — the
  // seat spawned and carries reviewTicket. Releasing here makes the ticket
  // not-in-flight, so a verdict that seat later emits fails
  // _landVerdictOnTicket's guard and is never recorded: no verdict, no mustFix,
  // reviewRound stuck at 0, and a later round 2 announcing itself as round 1.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noReviewerPrompt: true });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: the UNBRIEFED arm is the one that fired');
  const t = f.one();
  assert.strictEqual(t.loopStep, 'review', 'the hold stays, at the step the reviewer is at');
  assert.strictEqual(ticketInFlight(t), true,
    'in-flight is the property that actually matters: it is what lets a verdict land');
});

test('t1905: a red suite whose rework is refused stamps a hand hold the lead can re-enter', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.m._rejectTicketFromLoop = () => ({ ok: false, error: 'no live seat holds hand to send the rework to' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.state, 'done');
  assert.strictEqual(t.loopStep, 'verify');
  assert.strictEqual(t.verifyHold && t.verifyHold.recovery, 'hand');
  assert.strictEqual(t.verifyHold.step, 'verify: suite');
  assert.match(t.verifyHold.evidence, /no live seat holds hand/);

  const replies = [];
  await f.m._taskDone(f.seat('lead'), f.team, { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed the branch' }, (x) => replies.push(x));
  assert.strictEqual(replies.length > 0, true, 'ENTER: the close answered');
  assert.doesNotMatch(replies.join('\n'), /checks have not reported/);
  assert.doesNotMatch(replies.join('\n'), /^error:/m);
  assert.strictEqual(f.one().rounds[0].report, 'fixed the branch');
});

test('t1905: a red suite whose rework is delivered writes no hold and leaves the ticket open', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  const real = f.m._rejectTicketFromLoop;
  const results = [];
  f.m._rejectTicketFromLoop = (...args) => { const r = real.apply(f.m, args); results.push(r); return r; };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(results.length, 1, 'ENTER: the loop reached the reject');
  assert.strictEqual(results[0].ok, true);
  const t = f.one();
  assert.strictEqual(t.state, 'open');
  assert.strictEqual('verifyHold' in t, false);
});

test('t1905: a red suite reopened but undelivered writes no hold on the open ticket', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  const inner = f.m._gatedDeliver;
  f.m._gatedDeliver = (target, ...rest) => (target === 'team-hand' ? { error: 'pty write failed' } : inner.call(f.m, target, ...rest));
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reject reopened the ticket');
  assert.strictEqual(f.esc().length, 1, 'ENTER: the undelivered rework escalated');
  assert.match(f.esc()[0].body, /the ticket was reopened but the rework message did not reach team-hand/);
  assert.strictEqual('verifyHold' in t, false);
});

test('t1905: a reject that throws after the reopen writes no hold on the open ticket', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  const real = f.m._rejectTicketFromLoop;
  const results = [];
  f.m._rejectTicketFromLoop = (...args) => { const r = real.apply(f.m, args); results.push(r); return r; };
  f.m._reconcileTickets = () => { throw new Error('reconcile blew up'); };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(results.length, 1, 'ENTER: the loop reached the reject');
  assert.strictEqual(results[0].error, 'reconcile blew up', 'ENTER: it returned through the catch');
  const t = f.one();
  assert.strictEqual(t.state, 'open');
  assert.strictEqual('verifyHold' in t, false);
  assert.deepStrictEqual(f.gated.filter((g) => /HELD/.test(g.body)), []);
});

test('a verify escalation with no live seat behind it is HELD, not finished', async () => {
  // OVERTURNED BY t345, and this subject's original reasoning is the defect
  // stated as an intention: "nothing can ever land a verdict on that ticket, so
  // holding it would leave the sweep nudging about a loop that has stopped."
  // The premise was right and the conclusion inverted — a verify failure is
  // something a HUMAN can fix, so the ticket is not finished; it is waiting. The
  // sweep nudging about it is the desired behaviour, not the cost.
  //
  // The reviewer-less arm above still releases, and that distinction survives:
  // there, nobody can ever act. Here the hand commits and closes again.
  const repo = mkRepo();
  const f = mkLoop({ repo });   // no commit on the branch: CHECK 1 fails
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.esc().length, 1, 'ENTER: the verify arm escalated');
  const t = f.one();
  assert.strictEqual(t.loopStep, 'verify', 'a delivered verify escalation keeps the hold');
  assert.strictEqual(ticketInFlight(t), true, 'the ticket is waiting on a human, which is in flight');
});

test('the nudge for a loop-held ticket names the STEP, not the finished hand', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'review', lastActivityAt: old, nudgedAt: null }]);

  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  assert.strictEqual(nudges.length, 1, 'ENTER: the in-flight ticket was nudged');
  // "hand quiet 45m" points at the wrong actor: the hand already reported.
  assert.match(nudges[0].body, /loop is stuck at "review"/);
  assert.ok(!/team-hand quiet/.test(nudges[0].body), 'the finished seat must not be blamed');
});

test('a spawn refusal becomes an escalation, never silence', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  // No reviewer role: _handleTeamReview refuses with an `error:` reply. Diverted
  // by onReply, that reply must resurface as an escalation — a swallowed refusal
  // leaves a ticket marked under review with no reviewer in existence.
  delete f.team.roles.reviewer;
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'the refusal reaches the lead exactly once');
  assert.match(esc[0].body, /review: spawn/);
  assert.match(esc[0].body, /no "reviewer" role/, 'the escalation carries the refusal verbatim as evidence');
  assert.strictEqual(f.created.length, 0);
});

test("the loop's spawn reply does not print in the lead's terminal", async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // Escalation is the only path to the lead; a "spawned team-reviewer-1" notice
  // injected into the lead is the second path the design forbids.
  const spawnNotices = f.injected.filter((s) => /team-review/.test(s));
  assert.deepStrictEqual(spawnNotices, [], 'no team-review reply may be injected into the lead');
});

test('a dead lead escalates instead of throwing into the void', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, noLeadSession: true });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /no live session to spawn a reviewer from/);
});

test('the loop refuses to re-drive a ticket it no longer holds', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  // No loopStep: another path (a verdict, a cancel) owns it now. Re-driving
  // would put a second reviewer on one ticket.
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer for a ticket the loop does not hold');
  assert.deepStrictEqual(f.esc(), [], 'and no escalation either — this is not an error, it is a hand-off');
});

// ── §A: the report is persisted, not only delivered ────────────────────────

test('task done persists the report AND delivers it to the lead', () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  const REPORT = 'did the thing; suite green at 4999; guessed the bound';

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: REPORT });

  const t = f.one();
  assert.strictEqual(t.report, REPORT, 'the full report is on the record, verbatim');
  assert.strictEqual(t.reportedBy, 'team-hand', 'and the seat that closed it');
  // BOTH, not either: the delivery is what reaches the lead now, the record is
  // what survives the message and feeds the review scope.
  const delivered = f.gated.filter((g) => g.target === 'lead' && g.body.includes(REPORT));
  assert.strictEqual(delivered.length, 1, 'the lead delivery is unchanged');
});

test('task done stamps loopStep in the same write that closes the ticket', () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'r' });

  const t = f.one();
  assert.strictEqual(t.state, 'done');
  // Same write: a process that died between the close and a later stamp would
  // leave a done ticket nothing ever nudges.
  assert.ok(t.loopStep, 'a worktree ticket is held by the loop the moment it closes');
});

test('task done actually DRIVES the loop, not merely marks it', async () => {
  // The wiring pin. Every other loop test calls _runTicketLoop directly, so all
  // of them stay green if `task done` never fires it — the ticket would sit at
  // loopStep 'verify' forever, waiting on a step nothing runs, and only the
  // watchdog would ever notice.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'did it; suite green at 4999' });
  // The loop is fired unawaited from a sync handler, so let its git calls settle.
  await untilSpawned(f);

  assert.strictEqual(f.created.length, 1, 'closing the ticket reached an actual reviewer spawn');
  assert.strictEqual(f.one().loopStep, 'review', 'and the ticket advanced past verify');
});

test('a ticket with no worktree closes exactly as before — no loop, no loopStep', () => {
  const repo = mkRepo();
  const f = mkLoop({ repo, ticketOver: { worktree: null } });

  f.m._handleTask(f.seat('team-hand'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'r' });

  const t = f.one();
  assert.strictEqual(t.state, 'done');
  assert.ok(!('loopStep' in t), 'done stays terminal for a shared-checkout ticket');
  assert.deepStrictEqual(f.esc(), [], 'and nothing escalates about it');
});

// ── §E: the watchdog hole ──────────────────────────────────────────────────

test('a done ticket the loop still holds is swept; a finished one is not', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [
    { ...f.one(), id: 'held', state: 'done', loopStep: 'review', lastActivityAt: old, nudgedAt: null },
    { ...f.one(), id: 'finished', state: 'done', lastActivityAt: old, nudgedAt: null },
  ]);

  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  // ENTER: the interesting row survived the reduction. A sweep that produced no
  // nudges at all would satisfy "finished was not nudged" vacuously.
  assert.strictEqual(nudges.length, 1, 'exactly the in-flight ticket is nudged');
  assert.match(nudges[0].body, /\[ticket held\]/, 'and it is the held one, not the finished one');
});

test('an in-flight done ticket still gets ONE nudge per episode, not one per sweep', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  const old = Date.now() - (60 * 60 * 1000);
  f.tstore.save(f.team.root, [{ ...f.one(), id: 'held', state: 'done', loopStep: 'review', lastActivityAt: old, nudgedAt: null }]);

  await f.m._sweepTeamTickets(f.team, Date.now());
  await f.m._sweepTeamTickets(f.team, Date.now());
  await f.m._sweepTeamTickets(f.team, Date.now());

  const nudges = f.gated.filter((g) => g.sender === 'ticket-watchdog');
  // The onWrite stamp guard has to accept this shape too. If it still tested
  // `state === 'open'` the stamp would be discarded and the ticket would nudge
  // on every single sweep — the episode rule inverted on exactly the tickets
  // the sweep was extended to cover.
  assert.strictEqual(nudges.length, 1, 'the stamp was recorded, so later sweeps stay quiet');
  const held = f.tstore.load(f.team.root).find((t) => t.id === 'held');
  assert.ok(held.nudgedAt, 'nudgedAt is on disk');
  assert.deepStrictEqual(held.events, [{ at: held.nudgedAt, kind: 'nudge', by: 'ticket-loop' }],
    'one nudge event, stamped with the sweep instant the nudge was judged at');
});

// ── the verdict still lands ────────────────────────────────────────────────

test('a verdict lands on a done ticket the loop holds, and releases the hold', () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'review' }]);

  const landed = f.m._landVerdictOnTicket(f.seat('rev', repo.dir), 't1', '- **VERDICT**: ACCEPT\n- **MUST-FIX**: none');

  assert.ok(landed, 'the verdict must land — otherwise every loop verdict falls through to the lead');
  assert.strictEqual(landed.verdict, 'ACCEPT');
  const t = f.one();
  assert.strictEqual(t.verdict, 'ACCEPT');
  assert.ok(!('loopStep' in t), 'the verdict is the hand-off: the loop stops holding the ticket');
});

test('a verdict on a done ticket with NO loop hold still falls through to the lead', () => {
  const repo = mkRepo();
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done' }]);

  const landed = f.m._landVerdictOnTicket(f.seat('rev', repo.dir), 't1', '- **VERDICT**: ACCEPT');

  // The exemption is scoped to a hold the loop actually has. An ad-hoc review of
  // a long-closed ticket must not revive its review fields.
  assert.strictEqual(landed, null, 'a finished ticket takes no verdict');
  assert.ok(!('verdict' in f.one()), 'and nothing was written to it');
});
