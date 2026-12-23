'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const {
  git, RED_LINES, RUN_COUNTER, SLOW_ONE, SLOW_TWO, runCount, mkRepo, commitOnBranch, mkLoop, traceLoopRows,
} = require('./helpers/ticket-loop-verify-fixture');

// ── CHECK 4: the suite runs, and its result decides the arm ────────────────
//
// The defect this whole check exists for is a runner that reports green because
// it never ran — a wrong cwd, a swallowed dependency, an exit code read from the
// wrong process. That is invisible from a green board, so the subjects below are
// written to fail when the check DEGRADES, not only when it breaks: several
// assert that the reviewer was NOT spawned, which is also true if the loop dies
// early, and each therefore pins the reason as well as the outcome.

test('a red suite rejects to the hand and spawns NO reviewer', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // The order claim, and the whole economic point of the ticket: a cold review
  // costs ~100k tokens, so a red branch must never reach one.
  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned for a red branch');
  assert.deepStrictEqual(f.esc(), [], 'a red suite is rework, not an escalation to the lead');

  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  assert.strictEqual(sent[0].target, 'team-hand', 'the rework goes to the hand, not the lead');
  // The failing NAMES, not just a count: "the suite failed" sends the hand back
  // to re-run it to find out what, which is the round trip this saves.
  assert.match(sent[0].body, /the thing that broke/, 'the failing test names ride the rejection');
  assert.match(sent[0].body, /the other thing/);
  assert.match(sent[0].body, /3\/5 passing, 2 failing/, 'and the counts do too');
  // The static `red` stub is red on BOTH runs, so a stable red now renders both
  // sets — the same names twice, which is the reading the sentence below them
  // tells the hand to make.
  assert.match(sent[0].body, /FAILING \(run 2\): .*the thing that broke/,
    'a re-measured red names the run that decided');
  assert.match(sent[0].body, /FAILING \(run 1\): .*the thing that broke/,
    'and the run that first went red, so the hand can compare the sets');
  assert.match(sent[0].body, /Same names both times means the failure is real/);
  // t353 r2: rework is a SECOND close, and the verb has to ride it for the same
  // reason it rides a first dispatch — otherwise that close falls back on the
  // seeded role prompt, which is a file that demonstrably drifts.
  assert.match(sent[0].body, /CLOSE WITH: \[agent:task done /,
    'the rework carries the close verb — a second close must not depend on the seeded prompt');
  // t353 r3: and on the POINTER, which is a separate argument the body cannot
  // vouch for. Appending the close line pushed this body past the spill threshold,
  // so the tag became the only text the seat reads before opening the file.
  // Indexed off the rejection's own row rather than asserting the array whole:
  // the loop delivers on other paths too, and a length pin here would go red on
  // unrelated traffic.
  assert.ok(sent[0].body.length > 500,
    `ENTER: the rejection must actually spill (body was ${sent[0].body.length} bytes), or the tag is cosmetic`);
  const rejIdx = f.gated.findIndex((g) => /rejected/.test(g.body));
  assert.strictEqual(f.tags[rejIdx], '[ticket t1 rejected] close with [agent:task done t1]',
    'the loop`s rework pointer names the ticket and the verb');

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'the ticket is reopened for rework');
  assert.ok(!('loopStep' in t), 'and the loop stops holding it');
  assert.strictEqual(t.closedAt, null, 'reopening clears the close stamp, exactly as _taskReject does');
});

function conflictOnMaster(repo) {
  commitOnBranch(repo.dir, 'tl-1', 'base.txt', 'the branch version\n');
  commitOnBranch(repo.dir, 'master', 'base.txt', 'the master version\n');
}

test('a branch that conflicts with the trunk is rejected to the hand before the suite runs', async () => {
  const repo = mkRepo();
  conflictOnMaster(repo);
  const f = mkLoop({ repo, suite: 'flaky' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const events = traceLoopRows(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 0, 'the suite never ran');
  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned');
  assert.deepStrictEqual(f.esc(), [], 'a conflict is rework, not an escalation');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  assert.strictEqual(sent[0].target, 'team-hand');
  const masterSha = git(repo.dir, ['rev-parse', 'master']);
  assert.ok(sent[0].body.includes(`your branch does not merge cleanly into master at ${masterSha} — conflicting: base.txt`), sent[0].body);
  assert.match(sent[0].body, /No suite ran and no reviewer was spawned/);
  assert.deepStrictEqual(events.map((e) => (e === 'SPAWN' ? e : e.body)), [
    'ticket t1 verify: merge check against master',
    'ticket t1 verify: merge conflict — rejected',
    'ticket t1 rejected: merge conflict',
  ]);
  assert.deepStrictEqual((f.one().events || []).filter((e) => e.kind === 'reject').map((e) => e.cause), ['merge conflict']);
  const t = f.one();
  assert.strictEqual(t.state, 'open', 'the ticket is reopened for rework');
  assert.ok(!t.verifyHold, 'and no hold is stamped');
});

test('a merge check git cannot run holds the ticket as infra, with no suite and no reject', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({
    repo, suite: 'flaky',
    wrapGit: (gw) => ({ ...gw, mergeCheck: async () => ({ ok: false, error: 'fatal: merge-tree exploded' }) }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 0, 'the suite never ran');
  assert.strictEqual(f.created.length, 0);
  assert.strictEqual(f.gated.filter((g) => /rejected/.test(g.body)).length, 0, 'an infra error is not a conflict');
  const t = f.one();
  assert.strictEqual(t.state, 'done');
  assert.strictEqual(t.verifyHold && t.verifyHold.recovery, 'infra');
  assert.strictEqual(t.verifyHold.step, 'verify: merge-check');
  assert.match(t.verifyHold.evidence, /merge-tree exploded/);
});

test('a branch that merges cleanly over a moved trunk proceeds to the suite and the reviewer', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'master', 'other.txt', 'master moved\n');
  const f = mkLoop({ repo, suite: 'flaky' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'the suite ran');
  assert.strictEqual(f.created.length, 1, 'and the reviewer was spawned');
  assert.strictEqual(f.gated.filter((g) => /rejected/.test(g.body)).length, 0);
});

test('an UNOWNED slow gate reaches the reviewer, with the names on the ticket and in the scope', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'slowgate' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'the reviewer is spawned: nothing FAILED on this branch');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'and no rework round is spent on a test the diff never touched');
  const t = f.one();
  assert.deepStrictEqual(t.suiteSlow, [SLOW_ONE, SLOW_TWO],
    'the names are recorded on the ticket, so the fact survives the run that measured it');
  const prompt = f.created[0].systemPrompt;
  assert.match(prompt, /SLOW GATE \(not a failure, outside this diff\)/,
    'and reach the reviewer, or it hunts for a red assertion that does not exist');
  assert.ok(prompt.includes(SLOW_ONE), 'named, not merely alluded to');
  assert.ok(prompt.includes(SLOW_TWO));
  assert.strictEqual(t.suiteRemeasured, undefined,
    'a slow-only run is not re-measured, so no re-measure stamp is written');
});

test('an OWNED slow gate rejects, and the rejection says slow gate rather than FAILS', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'test/owned.test.js',
    `test('${SLOW_ONE}', () => {});\n`);
  const f = mkLoop({ repo, suite: 'slowgate' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer: the branch owes a fix first');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  assert.match(sent[0].body, /slow gate/, 'the rejection names the gate that tripped');
  assert.ok(sent[0].body.includes(SLOW_ONE), 'and the test, or the hand cannot find it');
  assert.ok(!/the test suite FAILS/.test(sent[0].body),
    'and NOT the red-suite wording — there is no failing assertion to hunt for');
  assert.match(sent[0].body, /slow-tests\.json/,
    'the fix it names is a seam or an allowlist entry, which is what the hand actually owes');
  assert.ok(!sent[0].body.includes(SLOW_TWO),
    'the unowned offender is not charged to this branch');
  assert.strictEqual(f.one().state, 'open', 'the ticket is reopened for rework');
});

function mergeMasterInto(dir, branch) {
  const cur = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(dir, ['checkout', '-q', branch]);
  git(dir, ['merge', '-q', '--no-edit', 'master']);
  git(dir, ['checkout', '-q', cur]);
}

function mkMasterBroughtTest() {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'master', 'test/master-brought.test.js', `test('${SLOW_ONE}', () => {});\n`);
  mergeMasterInto(repo.dir, 'tl-1');
  return repo;
}

test('slow gate: a test file master brought in after the ticket\'s base is NOT owned by the branch', async () => {
  const repo = mkMasterBroughtTest();
  const f = mkLoop({ repo });
  const gw = require('../git-worktree');
  const there = await gw.fileAt(repo.dir, 'tl-1', 'test/master-brought.test.js');
  assert.ok(there.ok && there.text.includes(SLOW_ONE), 'ENTER: the merged file is on the branch');
  const d = await gw.diffNames(repo.dir, repo.baseSha, 'tl-1', ['test/']);
  assert.deepStrictEqual(d.names, ['test/master-brought.test.js'], 'ENTER: the recorded-base range does see it');
  assert.deepStrictEqual(await f.m._slowTestsOwned(f.team, f.one(), [SLOW_ONE]), []);
});

test('slow gate: a test the branch itself added after the merge IS still owned', async () => {
  const repo = mkMasterBroughtTest();
  commitOnBranch(repo.dir, 'tl-1', 'test/own.test.js', `test('${SLOW_TWO}', () => {});\n`);
  const f = mkLoop({ repo });
  assert.deepStrictEqual(await f.m._slowTestsOwned(f.team, f.one(), [SLOW_ONE, SLOW_TWO]), [SLOW_TWO]);
});

test('slow gate: a slow test the branch adds under cli/test/ IS owned', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'cli/test/own.test.js', `test('${SLOW_TWO}', () => {});\n`);
  const f = mkLoop({ repo });
  const gw = require('../git-worktree');
  const d = await gw.diffNames(repo.dir, repo.baseSha, 'tl-1');
  assert.ok(d.ok && d.names.includes('cli/test/own.test.js'), 'ENTER: the branch diff carries the cli/test file');
  assert.deepStrictEqual(await f.m._slowTestsOwned(f.team, f.one(), [SLOW_TWO]), [SLOW_TWO]);
});

test('slow gate: no merge-base falls back to the recorded baseSha', async () => {
  const repo = mkMasterBroughtTest();
  const f = mkLoop({ repo, wrapGit: (gw) => ({ ...gw, mergeBase: async () => ({ ok: false, sha: null, error: 'stub' }) }) });
  assert.deepStrictEqual(await f.m._slowTestsOwned(f.team, f.one(), [SLOW_ONE]), [SLOW_ONE]);
});

test('a stale allowlist entry is a real defect, not a slow gate to wave through', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'stalelist' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0,
    'no reviewer: an entry naming a test that no longer runs is the hand`s to delete');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it rejected rather than passing the branch through');
  assert.match(sent[0].body, /stale allowlist entry/, 'and says what is stale');
  assert.strictEqual(f.one().suiteSlow, undefined,
    'nothing is recorded as an excused slow test');
});

test('a red run 1 whose re-measure comes back slow-only is still classified by ownership', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'test/owned.test.js', `test('${SLOW_ONE}', () => {});\n`);
  const f = mkLoop({ repo, suite: 'flakyslow' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'ENTER: run 1 was red, so it WAS re-measured and run 2 decided');
  assert.strictEqual(f.created.length, 0,
    'the ownership check runs on the FINAL measurement, or an owned slow test is waved through verify '
    + 'and caught only post-merge, where it reverts master');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  assert.match(sent[0].body, /slow gate/, 'and it is the slow-gate wording, run 2 having failed nothing');
  assert.ok(sent[0].body.includes(SLOW_ONE));
});

test('a ✖ name outside the SLOW lines is not slow-only, even with zero failures', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'slowplus' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'a fault nobody read must not reach a reviewer');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it took the red arm');
  assert.match(sent[0].body, /the test suite FAILS/, 'and the red-suite wording, not the slow-gate one');
  assert.ok(sent[0].body.includes('something else entirely'),
    'naming the test the SLOW lines never accounted for');
});

// ── a red verify run is measured twice before it costs a rework round ──────
//
// Measured on t696: the hand closed 8050/8050 green, the loop's verify run of
// the SAME commit came back 8048/8050 with two wall-clock-bounded tests in
// files the branch never touched, and the hand re-ran the identical commit to
// green and resubmitted it unchanged. One rework round bought no code change.
// The trade these subjects pin: a red that reproduces costs one extra suite; a
// red that does not saves the round.

test('a suite that reds once and is green on the re-run reaches the reviewer', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flaky' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  // ENTER: the second run really happened. Without it every assertion below is
  // about a loop that reported one run twice, and the green arm would be a
  // green FIRST run — a fixture measuring nothing this ticket changed.
  assert.strictEqual(runCount(repo), 2, 'ENTER: the suite ran twice, so the green below is the re-run');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'a green re-run costs the hand no rework round');
  assert.strictEqual(f.created.length, 1, 'and the ticket proceeds to review as if the first run had been green');
  assert.deepStrictEqual(f.esc(), [], 'a re-measured flake is not the lead`s problem either');

  const t = f.one();
  assert.strictEqual(t.loopStep, 'review', 'the loop advanced');
  assert.ok(t.suiteRemeasured, 'the record says the suite was re-measured');
  assert.strictEqual(t.suiteRemeasured.first, '3/5 passing, 2 failing (exit 1)',
    'and names the FIRST run — the one that did not decide');
  assert.match(t.suiteRemeasured.firstFailing, /the thing that broke/,
    'with its failing names, so a reader can tell a flake from a regression');
  // The ORDERING seam, invisible from either side alone: the stamp is written
  // by the verify step and read back off the record by the review spawn, so a
  // stamp written after `_setLoopStep('review')` would leave a correct record
  // and a scope that never mentions it. The reviewer is the one consumer that
  // acts on the fact — told nothing, it files a must-fix about a branch whose
  // suite it believes went red, which is the round this ticket saves.
  assert.match(f.created[0].systemPrompt, /SUITE RE-MEASURED: the first run was 3\/5 passing, 2 failing/,
    'and the reviewer is told, in the scope it is actually spawned with');
});

test('a green verify leaves "suite running" then "suite green" traffic rows before the reviewer spawn', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const events = traceLoopRows(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: the reviewer was spawned');
  const shape = events.map((e) => (e === 'SPAWN' ? e : e.body.replace(/\(.*\)/, '(…)')));
  assert.deepStrictEqual(shape, [
    'ticket t1 verify: merge check against master',
    'ticket t1 verify: suite running on tl-1',
    'ticket t1 verify: suite green (…) — spawning reviewer',
    'SPAWN',
  ]);
  for (const e of events.filter((x) => x !== 'SPAWN')) {
    assert.strictEqual(e.type, 'task');
    assert.strictEqual(e.to, f.team.lead);
  }
});

test('a red-then-green verify puts the "re-measuring" row between running and green', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flaky' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const events = traceLoopRows(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'ENTER: the suite ran twice');
  const bodies = events.map((e) => (e === 'SPAWN' ? e : e.body));
  assert.strictEqual(bodies.length, 5, `five events: ${JSON.stringify(bodies)}`);
  assert.strictEqual(bodies[0], 'ticket t1 verify: merge check against master');
  assert.ok(bodies[1].startsWith('ticket t1 verify: suite running on tl-1'), bodies[1]);
  assert.strictEqual(bodies[2], 'ticket t1 verify: suite red (3/5 passing, 2 failing (exit 1)) — re-measuring');
  assert.ok(bodies[3].startsWith('ticket t1 verify: suite green ('), bodies[3]);
  assert.ok(bodies[3].endsWith(') — spawning reviewer'), bodies[3]);
  assert.strictEqual(bodies[4], 'SPAWN');
});

test('a round-1 re-measure stamp does not ride into round 2', async () => {
  // The stamp is a claim about THE RUN THAT JUST HAPPENED, so it must be cleared
  // at the top of every verify rather than only written. Nothing else clears it:
  // `_taskReject` deletes `loopStep` and `verifyHold` and not this, and the
  // `task done` re-entry and the verifyHold recovery both re-enter CHECK 5 on a
  // record that still carries it. Left in place, a round-2 verify that goes
  // green on its FIRST run tells its reviewer the suite was re-measured and
  // names failures from a commit that no longer exists — and the merge notice
  // repeats it. A stale claim about a measurement is worse than no claim,
  // because the reviewer is told to discount tests it can no longer check.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.tstore.save(f.team.root, [{
    ...f.one(),
    state: 'done',
    loopStep: 'verify',
    report: 'r',
    reportedBy: 'team-hand',
    suiteRemeasured: { first: '3/5 passing, 2 failing (exit 1)', firstFailing: 'the thing that broke', at: 1 },
  }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: the green round-2 run reached a reviewer, so there is a scope to check');
  assert.ok(!('suiteRemeasured' in f.one()),
    'the stale stamp is gone — this run measured once and went green');
  assert.ok(!/SUITE RE-MEASURED/.test(f.created[0].systemPrompt),
    'and the round-2 reviewer is told nothing about a re-measure that did not happen this round');
});

function tracePhases(f) {
  const seen = [];
  const at = (where) => {
    const vp = f.one().verifyPhase;
    seen.push(vp ? `${where}:${vp.phase}${vp.run ? `/${vp.run}` : ''}:${typeof vp.since}` : `${where}:none`);
  };
  const suite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => { at('suite'); return suite(...args); };
  const spawn = f.m._spawnTicketReview.bind(f.m);
  f.m._spawnTicketReview = (...args) => { at('spawn'); return spawn(...args); };
  return seen;
}

test('t1355: _stampVerifyPhase on a green verify stamps suite run 1, then reviewer, and the phase is gone once the reviewer spawned and the verdict landed', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    verifyPhase: { phase: 'reviewer', since: 1 } }]);
  const seen = tracePhases(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: the green run reached a reviewer');
  assert.deepStrictEqual(seen, ['suite:suite/1:number', 'spawn:reviewer:number']);
  assert.ok(!('verifyPhase' in f.one()), 'a spawned reviewer ends the spawn phase');
  f.tstore.save(f.team.root, [{ ...f.one(), verifyPhase: { phase: 'reviewer', since: 1 } }]);
  const landed = f.m._landVerdictOnTicket(f.seat('rev', repo.dir), 't1', '- **VERDICT**: ACCEPT\n- **MUST-FIX**: none');
  assert.ok(landed, 'ENTER: the verdict landed');
  assert.ok(!('verifyPhase' in f.one()), 'the verdict clears the phase');
});

test('t1355: a red-then-green verify stamps suite run 1, suite run 2, then reviewer', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flaky' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const seen = tracePhases(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'ENTER: the suite ran twice');
  assert.deepStrictEqual(seen, ['suite:suite/1:number', 'suite:suite/2:number', 'spawn:reviewer:number']);
});

test('t1355: a branch red twice is rejected with no verify phase left on the record', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flakyred' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const seen = tracePhases(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(seen, ['suite:suite/1:number', 'suite:suite/2:number'], 'ENTER: both runs were stamped');
  assert.strictEqual(f.one().state, 'open', 'ENTER: the loop rejected the ticket');
  assert.ok(!('verifyPhase' in f.one()), 'the reject clears the phase');
});

test('a re-measure that is red too rejects, carrying BOTH runs` failing names', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flakyred' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'ENTER: both runs happened, so the two name sets below are two measurements');
  assert.strictEqual(f.created.length, 0, 'a branch red twice reaches no reviewer');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: exactly one rejection was delivered');
  // The two sets are what makes the hand`s next move decidable: identical names
  // are a real failure to fix, different names are a starved box to report. A
  // rejection carrying only the deciding run cannot express that difference.
  assert.match(sent[0].body, /FAILING \(run 2\): .*a timing bound nobody touched/);
  assert.match(sent[0].body, /FAILING \(run 2\): .*a lock left by a dead process/);
  assert.match(sent[0].body, /FAILING \(run 1\): .*the thing that broke/);
  assert.match(sent[0].body, /FAILING \(run 1\): .*the other thing/);
  assert.match(sent[0].body, /different names means the box was starved/);
  assert.ok(!('suiteRemeasured' in f.one()),
    'and no green stamp is written — the re-measure did not clear the branch');
});

test('a re-measure that could not RUN still rejects on the first run`s red', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flakyunran' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(runCount(repo), 2, 'ENTER: the re-measure was attempted');
  // The first run MEASURED the branch and found it red. A second run that could
  // not start says nothing about that, so escalating here would throw away real
  // evidence and hand the lead a ticket whose suite genuinely fails.
  assert.deepStrictEqual(f.esc(), [], 'a re-measure that could not run does not escalate a measured red');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: the first run`s red still rejects');
  assert.match(sent[0].body, /FAILING: .*the thing that broke/,
    'with the first run`s names, unchanged — there is no second set to compare against');
  assert.ok(!/FAILING \(run 2\)/.test(sent[0].body),
    'and no run-2 line, which would claim a measurement that never happened');
  assert.match(sent[0].body, /A re-measure was attempted and could not run: .*no "TOTALS: <n> pass, <n> fail, <n> tests" line/,
    'the hand is told the re-measure was tried, so a single set is not read as a loop that skipped it');
  assert.strictEqual(f.created.length, 0, 'no reviewer');
});

test('an accept landing during the SECOND run cannot resurrect the ticket', async () => {
  // The twin of the accept-during-the-suite subject, on the window this
  // ticket ADDS: the re-measure is a second multi-minute await, and the freshness
  // snapshot taken before the first run is by then two suites old. Without a
  // re-load after run 2 the loop would re-write the hold onto an accepted ticket
  // whose worktree and branch are already gone.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'flaky' });
  const wt = pathReal.join(repo.dir, 'wt');
  const marker = pathReal.join(repo.dir, 'running.marker');
  const go = pathReal.join(repo.dir, 'go.marker');
  // Run 1 reds immediately; run 2 blocks until the test has landed the accept,
  // so the mutation is strictly inside the SECOND await and not the first.
  fsReal.writeFileSync(pathReal.join(wt, 'scripts', 'run-tests.js'),
    `${RUN_COUNTER}`
    + `if (n === 1) {\n${RED_LINES}process.exit(1);\n}\n`
    + `fs.writeFileSync(${JSON.stringify(marker)}, "1");\n`
    + `while (!fs.existsSync(${JSON.stringify(go)})) {\n`
    + '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);\n'
    + '}\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  const loop = f.m._runTicketLoop(f.team, 't1');
  for (let i = 0; i < 800 && !fsReal.existsSync(marker); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(fsReal.existsSync(marker),
    'ENTER: the SECOND suite child is running, so the mutation below lands inside the re-measure');
  assert.strictEqual(runCount(repo), 2, 'ENTER: and it is the second run, not the first');
  const t = f.one();
  delete t.loopStep;
  t.state = 'accepted';
  f.tstore.save(f.team.root, [t]);
  fsReal.writeFileSync(go, '1');
  await loop;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned for a ticket the loop no longer holds');
  assert.ok(!('loopStep' in f.one()), 'and the hold is NOT re-written onto it');
  assert.strictEqual(f.one().state, 'accepted', 'the accept stands, untouched by the returning loop');
  assert.deepStrictEqual(f.esc(), [], 'this is a normal race, not something to wake the lead over');
});

test('a suite that exits 0 with failures counted is NOT green', async () => {
  // The escape shape. An error thrown on an async continuation that outlives its
  // test is counted PASS by the reporter while node's exit code stays honest —
  // and the reverse (exit 0, fail > 0) is what a miscounted run looks like.
  // Trusting either signal alone admits one of them, so green is the conjunction.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'escaped' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'a run reporting a failure reaches no reviewer, whatever it exited');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it was rejected as rework');
  assert.match(sent[0].body, /4\/5 passing, 1 failing/);
});
