'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, plantLock, clearLock, captureRetries, WAITING,
  spyQueue, bootLoop, stepRetry,
} = require('./lib/ticket-auto-merge-fixture');

// ── serialization: one merge at a time, and never under a running suite ────

test('a second ACCEPT cannot merge while the first ACCEPT is still running its suite', async () => {
  // THE subject of round 2. Every other test in this file awaits a single call
  // against a millisecond stub, so all of them stay green while two concurrent
  // merges corrupt each other — which is exactly what happened.
  //
  // The window is a real suite (minutes), not a scheduler tick: A merges, blocks
  // in its suite, and B's gates all pass because A's merge left the tree clean
  // and on master. B's merge then rewrites the files under A's running child, so
  // A's result describes A+B and A's revert either conflicts or leaves B merged
  // and never verified.
  //
  // Measured by having the stub runner record master's HEAD AT RUN TIME: that is
  // the tree the suite actually saw, and comparing it to the sha the run was
  // supposed to verify is the corruption, stated directly.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'a.txt', 'work a\n');
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-2', 'b.txt', 'work b\n');
  const f = mkMerge({ repo });

  // Two tickets, two branches, one root checkout.
  const t1 = f.one('t1');
  f.tstore.save(f.team.root, [t1, {
    ...t1, id: 't2', taskDir: 'tasks/merge-fixture-2',
    spec: 'the second ticket — tasks/merge-fixture-2',
    worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha },
    rounds: [{ round: 1, headSha: git(repo.dir, ['rev-parse', 'tl-2']) }],
  }]);

  // A slow suite that reports what master looked like WHILE it ran. The head is
  // read at ENTRY, before the block: that is the tree this run would actually
  // have measured.
  const sawDuringRun = [];
  let release = null;
  let announceEntry = null;
  const held = new Promise((r) => { release = r; });
  // Deterministic, NOT a sleep: a fixed wait for t1's merge is a race against
  // real git, and it lost about half the time — reporting a serialization bug
  // that was not there.
  const firstSuiteEntered = new Promise((r) => { announceEntry = r; });
  let first = true;
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    const mine = first; first = false;
    sawDuringRun.push({ ticket: ticket.id, head: git(repo.dir, ['rev-parse', 'master']) });
    if (mine) { announceEntry(); await held; }
    return real(team, ticket, runIn);
  };

  // Fired the way _handleReviewDone fires them: NOT awaited.
  const p1 = f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  const p2 = f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);

  // t1 has now merged and is inside its suite. Give t2 real time to race past it
  // — this sleep can only produce a FALSE PASS if it is too short, never a false
  // failure, because the state it guards is already established.
  await firstSuiteEntered;
  await new Promise((r) => setTimeout(r, 100));
  const headDuringFirstSuite = git(repo.dir, ['rev-parse', 'master']);
  const logDuringFirstSuite = f.masterLog();
  assert.match(logDuringFirstSuite, /Merge t1:/, 'ENTER: t1 really did merge and really is mid-suite, or this measures nothing');
  assert.ok(!/Merge t2:/.test(logDuringFirstSuite),
    'the second merge must NOT land while the first ticket is still verifying its own');

  release();
  await Promise.all([p1, p2]);

  // Both landed in the end — serialized, not dropped.
  assert.deepStrictEqual(f.esc(), [], 'neither merge failed');
  assert.strictEqual(f.landed().length, 2, 'and both were announced');
  const finalLog = f.masterLog();
  assert.match(finalLog, /Merge t1:/);
  assert.match(finalLog, /Merge t2:/);

  // The claim the whole subject exists for: each suite measured the tree its own
  // merge produced, not a tree some other merge had moved underneath it.
  assert.strictEqual(sawDuringRun.length, 2, 'ENTER: both suites ran');
  assert.strictEqual(sawDuringRun[0].head, headDuringFirstSuite,
    'the first suite verified the tree its own merge produced');
  assert.notStrictEqual(sawDuringRun[1].head, sawDuringRun[0].head,
    'and the second ran on a later tree — its own merge, after the first finished');
});

test('two ACCEPTs arriving as review-done are serialized too, not merely when queued directly', async () => {
  // The wiring half of the serialization claim, and it is not redundant: the
  // subject above calls _queueAutoMerge itself, so it stays green against a
  // _handleReviewDone that went back to firing _autoMergeTicket unawaited —
  // which is precisely the shape round 1 shipped. Measured through the real
  // intent path instead.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'a.txt', 'work a\n');
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-2', 'b.txt', 'work b\n');
  const f = mkMerge({ repo });
  const t1 = f.one('t1');
  f.tstore.save(f.team.root, [t1, {
    ...t1, id: 't2', taskDir: 'tasks/merge-fixture-2',
    spec: 'the second ticket — tasks/merge-fixture-2',
    worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha },
    rounds: [{ round: 1, headSha: git(repo.dir, ['rev-parse', 'tl-2']) }],
  }]);

  let release = null;
  let announceEntry = null;
  const held = new Promise((r) => { release = r; });
  const firstSuiteEntered = new Promise((r) => { announceEntry = r; });
  let first = true;
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    const mine = first; first = false;
    if (mine) { announceEntry(); await held; }
    return real(team, ticket, runIn);
  };

  // Two reviewers, two verdicts, delivered the way the reviewer seats deliver
  // them — synchronously, one after the other, neither awaited.
  const r1 = f.reviewer('team-reviewer-1', 't1');
  const r2 = f.reviewer('team-reviewer-2', 't2');
  f.m._handleReviewDone(r1, ACCEPT);
  f.m._handleReviewDone(r2, ACCEPT);

  await firstSuiteEntered;
  await new Promise((r) => setTimeout(r, 100));
  const mid = f.masterLog();
  assert.match(mid, /Merge t1:/, 'ENTER: the first verdict really did drive a merge');
  assert.ok(!/Merge t2:/.test(mid),
    'the second verdict must not merge while the first is still verifying its own');

  release();
  // Drain the chain the intent handler built; there is no promise to await here,
  // which is the whole reason the chain has to live on the manager.
  await f.m._mergeChain;
  assert.match(f.masterLog(), /Merge t2:/, 'and the second lands once the first is done');
  assert.deepStrictEqual(f.esc(), [], 'neither escalated');
});

test('a merge that has to wait for the chain says so in the log', async () => {
  // The chain is process-wide, so a merge wedged on one team stalls every other
  // team's merge for as long as a suite can take — the lock wait alone is 20
  // minutes. Without this line the lead debugging that silence finds nothing at
  // the only place they would look.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'a.txt', 'work a\n');
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-2', 'b.txt', 'work b\n');
  const f = mkMerge({ repo });
  const t1 = f.one('t1');
  f.tstore.save(f.team.root, [t1, {
    ...t1, id: 't2', taskDir: 'tasks/merge-fixture-2',
    spec: 'the second ticket — tasks/merge-fixture-2',
    worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha },
    rounds: [{ round: 1, headSha: git(repo.dir, ['rev-parse', 'tl-2']) }],
  }]);

  const p1 = f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  // Read BEFORE awaiting: the line is written at queue time, which is the only
  // moment the wait is knowable — a promise cannot be asked whether it settled.
  const queued = f.logs.filter((l) => /QUEUED/.test(l.msg));
  const p2 = f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  const queuedAfter = f.logs.filter((l) => /QUEUED/.test(l.msg));

  assert.deepStrictEqual(queued, [], 'ENTER: the FIRST merge waits for nothing and must not claim to');
  assert.strictEqual(queuedAfter.length, 1, 'the second one logs that it is waiting');
  assert.match(queuedAfter[0].msg, /t2/, 'and names the ticket that is stuck');
  assert.match(queuedAfter[0].msg, /behind 1 other merge/, 'and how many are ahead of it');

  await Promise.all([p1, p2]);
  assert.deepStrictEqual(f.esc(), [], 'both merges still landed');
  // The counter must come back to zero on the way out, or every later merge
  // reports a phantom queue for the life of the process.
  assert.strictEqual(f.m._mergePending, 0, 'the in-flight count is not leaked');
});

// Captures the retry seam instead of arming a real timer. NO REAL SECONDS: the
// delay between attempts is 30s and the cap is 40 of them, so a subject that
// waited would be twenty minutes of suite time to prove a branch that is pure
// arithmetic. What the fixture must not do is stub _autoMergeTicket or
// _suiteLockHolder — the deferral being tested lives inside the first and reads
// the second, so replacing either would step over the code under test.
function skipFsync(t) {
  const real = fsReal.fsyncSync;
  fsReal.fsyncSync = () => {};
  t.after(() => { fsReal.fsyncSync = real; });
}

function replayPreGateReads() {
  const real = require('../git-worktree');
  const seen = new Map();
  let live = false;
  const memo = (name, keyOf) => async (...args) => {
    if (live) return real[name](...args);
    const key = `${name}:${keyOf(args)}`;
    if (!seen.has(key)) seen.set(key, await real[name](...args));
    return seen.get(key);
  };
  const argsKey = (args) => JSON.stringify(args);
  return {
    gitOver: {
      mergeTargetFor: memo('mergeTargetFor', ([team]) => `${team.root}|${team.trunk || ''}`),
      isMerged: memo('isMerged', argsKey),
      revParse: memo('revParse', argsKey),
      isDirty: memo('isDirty', argsKey),
      currentBranch: memo('currentBranch', argsKey),
    },
    goLive: () => { live = true; seen.clear(); },
  };
}

test('a merge WAITS rather than dying when a LIVE pid holds the root suite lock', async () => {
  // The lead's exec grant runs `clodex-run-tests` in the root checkout and holds
  // this lock for minutes. A merge landing mid-run rewrites the files under the
  // running child, and the lead gets a spurious red with nothing naming the
  // cause — suite-lock contention already produced one false rejection here.
  //
  // t440: the refusal used to be TERMINAL, which made a permanent failure out of
  // an inherently transient condition — the lock is box-wide, so any hand
  // verifying its own worktree takes the ROOT's lock for the length of a run.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  const before = f.masterHead();
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'a held lock is not an escalation on the first try');
  assert.strictEqual(f.masterHead(), before, 'ENTER: nothing was merged on this pass');
  assert.strictEqual(r.scheduled.length, 1, 'a retry was armed instead');
  assert.strictEqual(r.scheduled[0].ms, 30000,
    'and it waits long enough to be a different sample of the lock');
  // The board must NOT show a merge error while the loop is merely waiting its
  // turn: `mergeError` is read as "this ticket needs a human".
  assert.ok(!('mergeError' in f.one()), 'a waiting merge is not stamped as a failure');

  // The whole point: the lock clears and the retry lands the merge.
  clearLock(repo);
  assert.strictEqual(await r.drain(), 1, 'one retry was enough');

  assert.deepStrictEqual(f.esc(), [], 'the retry merged, so nothing escalated');
  assert.match(f.masterLog(), /Merge t1:/, 'and the branch really did land on master');
  assert.strictEqual(f.landed().length, 1, 'announced exactly once');
  assert.ok(!('mergeWaiting' in f.one()), 'and the waiting stamp is gone once it landed');
});

// ── the deferred merge's trace on the board ────────────────────────────────
// A deferred merge holds its whole retry state in ONE unref'd setTimeout.
// loopStep is already deleted by the time a merge runs, so
// ticketInFlight is false and the stall sweep never revisits the ticket — a
// crash or an [agent:reboot] while it waits would drop the merge with nothing on
// the record and no DM, which is strictly worse than the terminal refusal this
// ticket replaced. `mergeWaiting` is that record, and it is a SEPARATE field
// from mergeError on purpose: mergeError reads as "needs a human", and a merge
// that is going to happen by itself must not send the lead looking.

test('t1234: a merge left WAITING on a suite is requeued once at boot, with a fresh attempt 0', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: WAITING, bootTeams: true });
  f.m._mergeRetryNow = () => 5_000_000;
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.strictEqual(calls.length, 1, 'the dropped retry timer is replaced by exactly one requeue');
  assert.strictEqual(calls[0].ticketId, 't1');
  assert.deepStrictEqual(calls[0].retry, { attempt: 0, since: 5_000_000 }, 'the wait cap restarts at boot');
  assert.deepStrictEqual(calls[0].landedOn, { verdict: 'ACCEPT', mustFix: null, mustFixHeader: false, reviewRound: 1, reworkRound: 0 });
  assert.match(calls[0].verdictText, /VERDICT: ACCEPT/);
  assert.strictEqual(f.logs.filter((l) => /boot: requeued the auto-merge for t1/.test(l.msg)).length, 1, 'one log line per requeued ticket');
});

test('t1234: a WAITING ticket whose branch already reached the trunk is not requeued at boot', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'landed', 'tl-1']);
  const f = mkMerge({ repo, ticketOver: WAITING, bootTeams: true });
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.ok(f.logs.some((l) => /t1 is stamped merge waiting .* not requeued/.test(l.msg)), 'ENTER: the boot scan reached the ticket');
  assert.deepStrictEqual(calls, [], 'a merged branch has nothing left to merge');
  assert.ok(!('mergeWaiting' in f.one()), 'and the stale waiting stamp is cleared');
});

test('t2006: an ACCEPT landing stamps the row merge waiting (queued) before the merge starts', () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const started = [];
  f.m._autoMergeTicket = (team, ticketId) => { started.push(ticketId); return new Promise(() => {}); };

  f.m._handleReviewDone(f.reviewer(), ACCEPT);

  assert.strictEqual(f.one().verdict, 'ACCEPT', 'ENTER: the verdict landed');
  assert.deepStrictEqual(started, [], 'the merge has not started yet');
  assert.strictEqual(f.one().mergeWaiting, 'queued');
});

test('t2006: a merge that moved the trunk stamps merging and its sha until the post-merge suite resolves', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  let release = null;
  let entered = null;
  const held = new Promise((r) => { release = r; });
  const inSuite = new Promise((r) => { entered = r; });
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => { entered(); await held; return real(...args); };

  const run = f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  await inSuite;
  const mid = f.one();
  release();
  await run;

  assert.strictEqual(mid.mergeWaiting, 'merging');
  assert.strictEqual(mid.mergeWaitingSha, f.masterHead(), 'the stamped sha is the merge commit on master');
  assert.match(f.masterLog(), /Merge t1:/, 'ENTER: the merge landed');
  assert.ok(!('mergeWaiting' in f.one()) && !('mergeWaitingSha' in f.one()), 'both are cleared once the suite resolved');
});

test('t2006: a queued merge whose branch is not on the trunk is requeued at boot', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { ...WAITING, mergeWaiting: 'queued' }, bootTeams: true });
  f.m._mergeRetryNow = () => 5_000_000;
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].ticketId, 't1');
  assert.deepStrictEqual(calls[0].retry, { attempt: 0, since: 5_000_000 });
  assert.deepStrictEqual(f.esc(), []);
});

test('t2006: a merge stamped merging at boot is escalated as unverified, never requeued or forgotten', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1: crashed mid-suite', 'tl-1']);
  const sha = git(repo.dir, ['rev-parse', 'master']);
  const f = mkMerge({ repo, ticketOver: { ...WAITING, mergeWaiting: 'merging', mergeWaitingSha: sha }, bootTeams: true });
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.deepStrictEqual(calls, [], 'an unverified merge is not merged again');
  assert.strictEqual(f.one().mergeError, 'unexpected');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.ok(esc[0].body.includes(`git -C ${f.team.root} revert -m 1 ${sha}`), esc[0].body);
  assert.match(esc[0].body, /no result of its post-merge suite is on record, so that merge is UNVERIFIED/);
  assert.ok(!('mergeWaiting' in f.one()) && !('mergeWaitingSha' in f.one()), 'the mergeError carries the trace now');
});

test('staging: a stage-1 merge stamped merging at boot, root on master, advises the revert in the staging checkout', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const stagingTree = pathReal.join(repo.dir, '.clodex-wt', 'staging-stage-1');
  git(repo.dir, ['worktree', 'add', '-q', stagingTree, 'stage-1']);
  git(stagingTree, ['merge', '-q', '--no-ff', '-m', 'Merge t1: crashed mid-suite', 'tl-1']);
  const sha = git(repo.dir, ['rev-parse', 'stage-1']);
  const f = mkMerge({ repo, ticketOver: { ...WAITING, staging: 'stage-1', mergeWaiting: 'merging', mergeWaitingSha: sha }, bootTeams: true });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.deepStrictEqual(calls, []);
  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.ok(esc[0].body.includes(`Run the suite in ${stagingTree}; if it is red, \`git -C ${stagingTree} revert -m 1 ${sha}\` undoes the merge`), esc[0].body);
  assert.strictEqual(git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'master');
});

test('t2006: a queued merge whose branch is already on the trunk at boot is escalated the same way', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'landed', 'tl-1']);
  const tip = git(repo.dir, ['rev-parse', 'tl-1']);
  const f = mkMerge({ repo, ticketOver: { ...WAITING, mergeWaiting: 'queued' }, bootTeams: true });
  const calls = spyQueue(f);

  await bootLoop(f);

  assert.deepStrictEqual(calls, []);
  assert.strictEqual(f.one().mergeError, 'unexpected');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.ok(esc[0].body.includes(`revert -m 1 ${tip}`), esc[0].body);
  assert.ok(!('mergeWaiting' in f.one()));
});

function bootWithoutLead(f) {
  f.m.sessions.delete('lead');
  let t = 1_000_000;
  f.m._mergeRetryNow = () => t;
  const polls = [];
  f.m._scheduleMergeRetry = (fn, ms) => { polls.push(ms); t += ms; setImmediate(fn); return null; };
  return { polls, now: () => t };
}

test('t1238: the boot requeue waits for the lead seat before it queues a merge', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: WAITING, bootTeams: true });
  const calls = spyQueue(f);
  const clock = bootWithoutLead(f);
  let seen = 0;
  const realSchedule = f.m._scheduleMergeRetry;
  f.m._scheduleMergeRetry = (fn, ms) => {
    seen += 1;
    assert.strictEqual(calls.length, 0, 'nothing is queued while the lead seat is missing');
    if (seen === 3) f.seat('lead');
    return realSchedule(fn, ms);
  };

  await bootLoop(f);

  assert.strictEqual(seen, 3, 'it polled until the lead seat came back, and no longer');
  assert.strictEqual(calls.length, 1, 'then requeued the merge');
  assert.deepStrictEqual(calls[0].retry, { attempt: 0, since: clock.now() }, 'the wait cap starts after the wait');
  assert.ok(f.logs.some((l) => /boot: requeue of waiting merges waited 6s for lead seat\(s\) lead/.test(l.msg)),
    `one line says it waited. Logs:\n${f.logs.map((l) => l.msg).join('\n')}`);
});

test('t1238: with no lead seat ever restored the boot requeue still queues the merge after five minutes', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: WAITING, bootTeams: true });
  const calls = spyQueue(f);
  const clock = bootWithoutLead(f);

  await bootLoop(f);

  assert.strictEqual(clock.polls.length, 150, 'it polled every 2s for the five-minute bound');
  assert.strictEqual(calls.length, 1, 'and requeued regardless, so a headless host still merges');
  assert.ok(f.logs.some((l) => /waited 300s and lead seat\(s\) lead are still not live — requeuing anyway/.test(l.msg)));
});

test('t1238: a merge escalation that finds no lead seat is stamped, and the stall sweep re-sends it verbatim once the lead is reachable', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { loopStep: undefined } });
  fsReal.writeFileSync(pathReal.join(repo.dir, 'base.txt'), 'someone was editing\n');
  const realDeliver = f.m._gatedDeliver;
  const dropped = [];
  f.m._gatedDeliver = (target, sender, body) => { dropped.push(body); return { error: 'no such agent "lead"' }; };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(dropped.length, 1, 'ENTER: the clean-tree escalation fired into no seat');
  const u = f.one().escalationUndelivered;
  assert.strictEqual(u && u.step, 'merge: clean-tree', 'the undelivered escalation is on the board');
  assert.strictEqual(u.body, dropped[0], 'with the body it could not deliver');
  assert.ok(f.logs.some((l) => /stamped escalationUndelivered so the stall sweep re-surfaces/.test(l.msg)));
  assert.ok(!f.logs.some((l) => /t1 escalation .* loopStep kept/.test(l.msg)), 'not the loopStep line, which is false for a merge');

  await f.m._sweepTeamTickets(f.team, Date.now());
  assert.ok(f.one().escalationUndelivered, 'a sweep that still cannot reach the lead keeps the stamp');

  f.m._gatedDeliver = realDeliver;
  await f.m._sweepTeamTickets(f.team, Date.now());
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'the sweep delivered the escalation');
  assert.strictEqual(esc[0].target, 'lead');
  assert.ok(esc[0].body.startsWith(dropped[0]), 'the original body, EVIDENCE and ALREADY TRIED included');
  assert.match(esc[0].body, /did not reach lead when it fired/);
  assert.ok(!('escalationUndelivered' in f.one()), 'and cleared the stamp');

  await f.m._sweepTeamTickets(f.team, Date.now());
  assert.strictEqual(f.esc().length, 1, 'once');
});

test('t1238: a re-surfaced revert-blocked escalation keeps the revert command and claims nothing about the trunk', async () => {
  const repo = mkRepo();
  const f = mkMerge({ repo, ticketOver: { loopStep: undefined } });
  const realDeliver = f.m._gatedDeliver;
  f.m._gatedDeliver = () => ({ error: 'no such agent "lead"' });
  f.m._stampMergeError(f.team, 't1', 'revert-blocked');
  f.m._escalateTicket(f.team, 't1', 'merge: revert-blocked', 'master carries the red merge; undo with: git revert -m 1 abc1234', 'nothing');
  f.m._gatedDeliver = realDeliver;

  await f.m._sweepTeamTickets(f.team, Date.now());

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the sweep re-surfaced it');
  assert.match(esc[0].body, /git revert -m 1 abc1234/);
  assert.ok(!/Nothing was merged/.test(esc[0].body), 'the trunk may be carrying the merge');
});

test('t1238: a cleared mergeError or a closed-out row drops the undelivered escalation', async () => {
  const repo = mkRepo();
  const f = mkMerge({ repo, ticketOver: { loopStep: undefined } });
  const realDeliver = f.m._gatedDeliver;
  f.m._gatedDeliver = () => ({ error: 'no such agent "lead"' });
  f.m._stampMergeError(f.team, 't1', 'conflict');
  f.m._escalateTicket(f.team, 't1', 'merge: conflict', 'CONFLICT', 'nothing');
  assert.ok(f.one().escalationUndelivered, 'ENTER: stamped');
  f.m._stampMergeError(f.team, 't1', null);
  assert.ok(!('escalationUndelivered' in f.one()), 'the green path clears it with the mergeError');

  f.m._stampMergeError(f.team, 't1', 'conflict');
  f.m._escalateTicket(f.team, 't1', 'merge: conflict', 'CONFLICT', 'nothing');
  const rows = f.tstore.load(f.team.root);
  rows[0].closedOut = true;
  f.tstore.save(f.team.root, rows);
  f.m._gatedDeliver = realDeliver;
  await f.m._sweepTeamTickets(f.team, Date.now());
  assert.deepStrictEqual(f.esc(), [], 'a closed-out row is not re-surfaced');
});

test('t1238: a reject landing between the top gate and the defer arm leaves no WAITING stamp', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let f;
  const realGit = require('../git-worktree');
  const gitOver = {
    currentBranch: async (...a) => {
      const replies = [];
      f.m._taskReject(f.m.sessions.get('lead'), f.team, { id: 't1', body: 'the CHANGELOG line is false' }, (msg) => replies.push(msg));
      assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject landed inside the await window');
      const rows = f.tstore.load(f.team.root);
      Object.assign(rows[0], { state: 'done', closedAt: Date.now() });
      delete rows[0].loopStep;
      f.tstore.save(f.team.root, rows);
      return realGit.currentBranch(...a);
    },
  };
  f = mkMerge({ repo, ticketOver: { loopStep: undefined }, gitOver });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT);

  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the pass reached the defer arm');
  assert.ok(!('mergeWaiting' in f.one()), 'a row back from a reject does not advertise the stale ACCEPT merge');
});

test('t1234: a pending merge holds a lead reboot, the held line names the ticket, and the restart fires once it lands', async () => {
  const { createIdleWaiter } = require('../restart-waiter');
  const repo = mkRepo();
  const f = mkMerge({ repo });
  let release;
  f.m._autoMergeTicket = () => new Promise((res) => { release = res; });
  f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);

  let t = 0;
  let pending = null;
  const events = [];
  const held = [];
  const waiter = createIdleWaiter({
    getSessions: () => [{ name: 'lead', agentType: 'claude', activityState: 'idle' }],
    now: () => t,
    setTimer: (fn) => { pending = fn; return 1; },
    clearTimer: () => { pending = null; },
    restart: () => events.push('restart'),
    notify: () => events.push('notify'),
    lastInputAt: () => -1_000_000,
    inFlightRuns: () => f.m.inFlightRestartHolds(),
    log: { info: (_t, m) => held.push(m), warn: () => {}, debug: () => {} },
  });
  const advance = (ms) => { const end = t + ms; while (pending && t + 2000 <= end) { t += 2000; const fn = pending; pending = null; fn(); } t = end; };

  waiter.arm();
  advance(5 * 60_000);
  assert.deepStrictEqual(events, [], 'an idle box with a merge in flight does not restart');
  assert.strictEqual(held.length, 1);
  assert.match(held[0], /ticket t1 auto-merge/, 'the held line names the ticket');

  await new Promise((r) => setImmediate(r));
  release();
  await f.m._mergeChain;
  assert.deepStrictEqual(f.m.inFlightMerges(), [], 'ENTER: the chain drained');
  advance(12_000);
  assert.deepStrictEqual(events, ['restart'], 'the merge landed, so the usual quiet window fires the restart');
});

test('a deferred merge leaves a WAITING trace on the board, distinct from an error', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);
  assert.ok(!('mergeWaiting' in f.one()), 'ENTER: the record starts with no stamp');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(r.scheduled.length, 1, 'ENTER: this pass really did defer');
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight',
    'the wait survives the process, so a crash mid-wait leaves evidence rather than silence');
  assert.ok(!('mergeError' in f.one()),
    'and it is NOT the needs-a-human field — a merge that will happen by itself must not read as one that will not');
});

test('a retry that hits a DIFFERENT terminal arm does not leave the WAITING stamp behind', async () => {
  // THE INVARIANT, and the whole risk of the field. A retry re-enters
  // _autoMergeTicket from the top and can reach a terminal arm that is not
  // suite-in-flight at all — here the root checkout has moved off master between
  // the defer and the retry. Clearing only on the green path would leave this
  // ticket stamped as waiting forever, and a ticket that looks eternally pending
  // is its own bug — the exact kind the field was added to prevent.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight', 'ENTER: the stamp really is on the board');

  // The lock clears, but the tree has moved on: the retry now fails at on-master.
  clearLock(repo);
  git(repo.dir, ['checkout', '-q', '-b', 'somewhere-else']);
  assert.strictEqual(await r.drain(), 1, 'the retry ran');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it really did take a different arm');
  assert.match(esc[0].body, /merge: on-master/, 'ENTER: specifically the on-master arm, not suite-in-flight');
  assert.ok(!('mergeWaiting' in f.one()),
    'the waiting stamp must be GONE — otherwise the board shows a ticket pending on a merge that already failed');
  assert.strictEqual(f.one().mergeError, 'on-master', 'and the real failure is stamped in its place');
});

test('an exhausted retry clears the WAITING stamp as it escalates', async (t) => {
  skipFsync(t);
  // The other arm reachable only through a defer: exhaustion. It stamps
  // mergeError, and the waiting stamp must not survive alongside it — a ticket
  // reading as both waiting and failed describes two different states of the
  // world at once.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const reads = replayPreGateReads();
  const f = mkMerge({ repo, gitOver: reads.gitOver });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight', 'ENTER: it deferred and stamped');
  await r.drain();

  assert.strictEqual(f.esc().length, 1, 'ENTER: the retries really were exhausted');
  assert.ok(!('mergeWaiting' in f.one()), 'the waiting stamp is cleared on the way out');
  assert.strictEqual(f.one().mergeError, 'suite-in-flight', 'and the failure is stamped instead');
});

test('a ticket reopened during the wait leaves no WAITING stamp behind either', async () => {
  // The SILENT exits are the ones a per-arm clear forgets, because they return
  // without saying anything: a `task reject`/`cancel` landing in the wait
  // reopens the ticket, and the retry then returns early at the state check.
  // Nothing escalates and nothing merges — and nothing must be left claiming a
  // merge is pending on a ticket that is open again.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight', 'ENTER: it deferred and stamped');

  // Reopened in the gap, exactly as a reject would.
  const rec = f.tstore.load(f.team.root);
  rec.find((t) => t.id === 't1').state = 'open';
  f.tstore.save(f.team.root, rec);
  clearLock(repo);
  assert.strictEqual(await r.drain(), 1, 'the retry ran and returned early');

  assert.deepStrictEqual(f.esc(), [], 'ENTER: a reopened ticket is silent, not an escalation');
  assert.ok(!/Merge t1:/.test(f.masterLog()), 'ENTER: and nothing was merged');
  assert.ok(!('mergeWaiting' in f.one()),
    'the stamp is cleared even on the silent path — a finally, not a rule applied per arm');
});

// ── t538: the lead accepting during the wait ENDS the merge ────────────────
// The defer window is wide and the board advertises it
// (`(merge waiting: suite-in-flight)`), so a lead landing the branch by hand and
// accepting inside it is an ordinary move, not a race someone has to contrive.
// `state` cannot see that accept — `finish()` leaves it at `done` — and accept
// never clears `ticket.worktree`, so the retry re-entered with a branch name
// whose ref the accept had just deleted, took the `base-is-ancestor` fail arm,
// and put `!! MERGE FAILED` back on the row the accept had cleared, with an
// escalation DM about a ticket that was finished.

// Drives the REAL `_taskAccept` against a REAL git teardown rather than writing
// `closedOut` by hand: the defect is the interaction between two writers, and a
// hand-set field pins this test against its own belief about which one accept
// sets — the difference between `closedOut` and `acceptedAt` being the entire
// decision under test.
test('t538: an accept that closed the ticket out abandons a merge still waiting on the lock', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the merge really deferred and armed a retry');
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight', 'ENTER: and stamped itself as waiting');

  // What the escalation and the board's waiting mark both invite: the lead lands
  // it by hand. This is what makes the accept below take the MERGED arm.
  git(repo.dir, ['merge', '--no-ff', '-q', '-m', 'Merge tl-1 by hand', 'tl-1']);
  const afterHandMerge = f.masterHead();

  const replies = [];
  await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
    { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /branch tl-1 deleted/,
    'ENTER: the accept took the merged arm and really deleted the ref the retry still names');
  assert.strictEqual(f.one().closedOut, true, 'ENTER: and it closed the ticket out');
  assert.strictEqual(f.one().state, 'done',
    'ENTER: while leaving state at done — which is why the existing gate cannot see this accept');
  assert.ok(f.one().worktree && f.one().worktree.branch === 'tl-1',
    'ENTER: and the ticket still records the branch, so the retry has something to fail on');

  clearLock(repo);
  assert.strictEqual(await r.drain(), 1, 'the retry ran');

  assert.ok(!('mergeError' in f.one()),
    'and it left no MERGE FAILED on a ticket the lead had already accepted and closed out');
  assert.deepStrictEqual(f.esc(), [],
    'nor an escalation DM about a finished ticket');
  assert.strictEqual(f.masterHead(), afterHandMerge,
    'and master is exactly where the lead left it');
  // The `finally` clears on this path because `deferred` is false here: the
  // early return is above the defer arm, so nothing re-sets the flag and the
  // waiting claim must not outlive the merge it described.
  assert.ok(!('mergeWaiting' in f.one()),
    'and nothing is left claiming a merge is still pending');

  // The BOARD, which is where the stale mark was actually costing the lead
  // something — a row read as current is the premise the whole board-mark family
  // rests on.
  f.injected.length = 0;
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'list', who: null, id: null, body: '' });
  const board = f.injected[f.injected.length - 1];
  assert.match(board, /recently closed:/, 'ENTER: the row reached the block the lead reads it in');
  assert.match(board, /t1 \[done\].*closed/, 'ENTER: and t1 is the row in it');
  assert.doesNotMatch(board, /MERGE FAILED/, 'the accepted ticket does not shout at the lead');
  assert.doesNotMatch(board, /merge waiting/, 'and does not claim a merge is still coming');
});

// ── t544: the accept itself must clear the WAITING stamp ───────────────────
// The subject above drains the retry before it looks, so it passes on a tree
// where only `_autoMergeTicket`'s finally ever clears the field — the clear it
// observes can be the retry's. What it cannot see is the window BETWEEN the
// accept returning and the retry waking: 30s per attempt, with the whole retry
// state in one unref'd timer closure. A crash or an
// [agent:reboot] in there freezes the stamp on the row for good.
//
// So this asserts with the retry ARMED AND UNFIRED. That is the only state in
// which the accept's own clear is the thing being measured.
test('t544: a closing accept clears the WAITING stamp before the retry ever wakes', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight', 'ENTER: it deferred and stamped');
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: and armed the retry that would otherwise clear it');

  git(repo.dir, ['merge', '--no-ff', '-q', '-m', 'Merge tl-1 by hand', 'tl-1']);
  const replies = [];
  await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
    { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, (msg) => replies.push(msg));
  // WHICH closing arm, off the reply rather than off `closedOut` alone: three
  // arms set that flag, and the two this fixture excludes today it excludes only
  // by construction — a branch IS recorded, and no `mergeError` is stamped, so
  // neither the no-branch arm nor t536's veto is reachable. Both of those are
  // properties of the fixture, not of the code, and a later change that routed
  // it down one of them would leave every assertion below still passing over a
  // path this subject was never written about. `merged into master` is the
  // merged arm; `branch tl-1 deleted` additionally excludes its dirty downgrade,
  // which closes out while skipping the teardown.
  assert.strictEqual(f.one().closedOut, true, 'ENTER: the accept took a closing arm');
  assert.match(replies.join('\n'), /merged into master/,
    'ENTER: and specifically the MERGED arm, not the other two that close out');
  assert.match(replies.join('\n'), /branch tl-1 deleted/,
    'ENTER: with the ordinary teardown, not the dirty downgrade that keeps the branch');

  // The retry is deliberately NOT drained: this is the state a crash freezes.
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the retry is still armed and has not run');

  assert.ok(!('mergeWaiting' in f.one()),
    'the accept cleared the stamp itself, rather than leaving it for a retry that may never wake');

  // The stored row is what all three boards render off, so the record being
  // clean is the whole fix; this checks the one a lead actually reads.
  f.injected.length = 0;
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'list', who: null, id: null, body: '' });
  const board = f.injected[f.injected.length - 1];
  assert.match(board, /t1 \[done\].*closed/, 'ENTER: the accepted row reached the board');
  assert.doesNotMatch(board, /merge waiting/,
    'and it does not advertise a merge that the accept has already ended');
});

// ── t551: the accept can also land INSIDE a pass that then defers ──────────
// The residual t544 left. The subject above starts its accept after
// `_autoMergeTicket` has already returned, so the accept's clear is the last
// write and nothing can put the field back. This one starts it while a pass is
// still running, past the top `closedOut` gate: that gate is followed by three
// awaited git calls — `isMerged`, `isDirty`, `currentBranch` — and a pass
// suspended at any of them reaches the defer arm afterwards and stamps
// `mergeWaiting` back onto a row the accept has just closed out. (Closed out is
// what the accept does to THIS row: it is the first pass, so no stamp exists yet
// and the accept's own `delete ticket.mergeWaiting` is a no-op here. The variant
// where the accept lands inside a RETRY pass, over a stamp an earlier pass really
// wrote, is the same window and is not separately constructed.)
//
// The pre-merge re-read cannot cover it, and not for a positional reason: the
// defer arm RETURNS, so control never reaches that read at all.
//
// Same self-healing as t544's window and the same residue: the next retry wake
// meets the top gate and the finally clears the field, so what survives is a
// crash or an [agent:reboot] inside it.
//
// Interleaved at `currentBranch` through the REAL `_taskAccept`, for the reason
// the two verdict→merge-gap subjects give: `closedOut` is written by the
// accept's merged arm, and hand-writing the field would pin this against a
// belief about which arm writes it rather than against the arm.
test('t551: an accept landing inside a pass that goes on to DEFER is not overwritten by the defer stamp', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let f = null;
  let accepted = null;
  // Set BEFORE the inner work for the reason t542's subject gives: nothing on
  // today's accept path calls currentBranch, but a future one that did would
  // re-enter a guard keyed on the RESULT and recurse instead of failing.
  let entered = false;
  const realCurrentBranch = require('../git-worktree').currentBranch;
  const gitOver = {
    currentBranch: async (root) => {
      const out = await realCurrentBranch(root);
      if (entered) return out;
      entered = true;
      // What makes the accept take a CLOSING arm: the lead lands the branch by
      // hand, which is exactly what the waiting mark and the defer invite.
      git(repo.dir, ['merge', '--no-ff', '-q', '-m', 'Merge tl-1 by hand', 'tl-1']);
      const replies = [];
      await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
        { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, (msg) => replies.push(msg));
      accepted = replies.join('\n');
      return out;
    },
  };
  f = mkMerge({ repo, gitOver });
  const r = captureRetries(f);
  // Planted BEFORE the run and never cleared: the lock is what routes this pass
  // to the defer arm rather than to the merge, and it must still be held when
  // the pass reaches the arm — which is after the accept above has run.
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  // Read AFTER the run rather than thrown from inside the stub: the call site
  // wraps `currentBranch` in `.catch(e => ({ ok: false, error }))`, so an
  // AssertionError raised in there is swallowed into an `on-master` gate failure
  // and reports the wrong line. Same hazard as the two subjects above.
  assert.match(String(accepted), /branch tl-1 deleted/,
    'ENTER: the accept really landed mid-pass and took the merged arm, which closes out');
  assert.strictEqual(f.one().closedOut, true, 'ENTER: so the ticket really is closed out');
  assert.strictEqual(f.one().state, 'done',
    'ENTER: while leaving state at done — which is why a state-only re-read could not see this accept');
  // THE ARM UNDER TEST. Without this the subject would pass over a pass that
  // escalated at `on-master` or died anywhere else after the accept, and the
  // absence assertion below is true of all of those.
  assert.strictEqual(r.scheduled.length, 1,
    'ENTER: and the pass went on to reach the DEFER arm — it armed a retry');
  assert.deepStrictEqual(f.esc(), [],
    'ENTER: by deferring, not by escalating — a fail() arm would clear the stamp via the finally for its own reason');

  assert.ok(!('mergeWaiting' in f.one()),
    'the defer arm re-read the ticket and did not stamp a merge as waiting on a row the accept had just closed out');

  // The retry is left armed on purpose, and that is the choice this subject
  // records: the guard skips the stamp, not the scheduling. The woken retry
  // meets the top gate and logs the merge ABANDONED, which is where that
  // decision is made.
  assert.strictEqual(await r.drain(), 1, 'the retry still runs, rather than being cancelled by the guard');
  assert.ok(f.logs.some((l) => /ABANDONED: the ticket was ACCEPTED and closed out/.test(l.msg)),
    'and it is the TOP gate that ends it, named by its own message — the merge-step '
    + 'abandon reads "ABANDONED at the merge step: the ticket is ...", so it cannot match this');
  assert.ok(!('mergeWaiting' in f.one()), 'with nothing re-stamped by that pass either');
  assert.ok(!('mergeError' in f.one()), 'and no MERGE FAILED on a ticket the lead had finished');

  // The board is where a frozen mark actually costs the lead something.
  f.injected.length = 0;
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'list', who: null, id: null, body: '' });
  const board = f.injected[f.injected.length - 1];
  assert.match(board, /t1 \[done\].*closed/, 'ENTER: the accepted row reached the board');
  assert.doesNotMatch(board, /merge waiting/,
    'and does not advertise a merge the accept has already ended');
});

// The gate's OTHER direction, and the one that decides between the two candidate
// fields. `finish()` stamps `acceptedAt` on EVERY accept arm — including this
// one (`!m.merged`), whose own reply ends "Merge it, then [agent:task accept
// <id>] again to clean up" — so a gate on
// `acceptedAt` would pass every assertion in the subject above and silently
// abandon a merge the lead is still waiting for. `closedOut` is passed by the
// calling arm precisely to keep the two apart, and this subject is what makes
// the choice falsifiable rather than argued.
test('t538: an accept that did NOT close the ticket out leaves the pending merge free to land', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the merge deferred');

  // NOT merged by hand this time, so the accept lands on the not-merged arm —
  // the one that keeps the tree and the branch and invites another accept.
  const replies = [];
  await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
    { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /accept t1\] again/,
    'ENTER: this is the arm whose reply says the merge is still owed');
  assert.ok(!('closedOut' in f.one()), 'ENTER: so it did not close the ticket out');
  assert.ok(f.one().acceptedAt,
    'ENTER: but it DID stamp acceptedAt — which is exactly why the gate cannot read that field');

  clearLock(repo);
  assert.strictEqual(await r.drain(), 1, 'the retry ran');

  assert.match(f.masterLog(), /Merge t1:/,
    'and the merge the lead is still waiting for landed, rather than being suppressed');
  assert.strictEqual(f.landed().length, 1, 'announced exactly once');
  assert.deepStrictEqual(f.esc(), [], 'and nothing escalated');
});

test('an exhausted retry escalates with the manual merge command intact', async (t) => {
  skipFsync(t);
  // A retry that gave up SILENTLY would be worse than the terminal refusal it
  // replaced: the lead would be waiting on a mechanism that had already stopped.
  // So exhaustion escalates with the same message the terminal refusal used,
  // including the exact command that lands the branch by hand.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const reads = replayPreGateReads();
  const f = mkMerge({ repo, gitOver: reads.gitOver });
  const r = captureRetries(f);
  const before = f.masterHead();
  plantLock(repo);   // never cleared: a wedged or abandoned lock

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  const attempts = await r.drain();

  // The ATTEMPT BOUND is what terminated this, and it must be the constant
  // rather than whatever the loop happened to do: a retry that stopped after two
  // because of an unrelated bug would satisfy every assertion below.
  assert.strictEqual(attempts, 40, 'forty retries, the attempt cap, and then it stops');
  assert.deepStrictEqual(r.scheduled, [], 'nothing is left armed after the last one');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation, at the END of the retries');
  assert.match(esc[0].body, /suite-in-flight/, 'named as its own step, not folded into clean-tree');
  assert.match(esc[0].body, new RegExp(String(process.pid)), 'and it names the pid holding the lock');
  assert.strictEqual(f.masterHead(), before, 'nothing was merged');
  assert.deepStrictEqual(f.landed(), [], 'and no merge was announced');
  assert.strictEqual(f.one().mergeError, 'suite-in-flight',
    'the exhausted ticket IS stamped, so the board shows it even if the DM never arrived');

  // The RECOVERY, and it is the assertion that matters most here: once the
  // retries are spent nothing else re-drives this merge, so the escalation must
  // not promise a mechanism that has stopped.
  assert.match(esc[0].body, /will NOT retry/, 'the lead is told plainly that no retry is coming');
  assert.match(esc[0].body, /already retried 40 times/, 'and that waiting was already tried');
  assert.ok(!/re-run the accept/.test(esc[0].body),
    'and is NOT pointed at a recovery the loop cannot perform');
  // includes, not match: the root is a real tmpdir path and regex-escaping it
  // just to assert a literal is a way to get the assertion itself wrong.
  assert.ok(esc[0].body.includes(`git -C ${repo.dir} merge --no-ff ${git(repo.dir, ['rev-parse', 'tl-1'])}`),
    'the exact hand-merge command is spelled out, root and reviewed sha included');

  // THE MESSAGE REPORTS, IT DOES NOT DIAGNOSE. The loop cannot tell one wedged
  // run from several legitimate ones back to back — and it holds evidence
  // AGAINST the wedge reading, since `holder` came from _suiteLockHolder, which
  // returns null for a dead pid. Asserting a wedge over a pid verified alive is
  // the reasoning that ends in clearing a valid lock and deadlocking two runs,
  // which is the same failure scripts/test-digest.sh's refusal was rewritten to
  // refuse. Fixing it there and reopening it here would defend the script's
  // message and leave the loop's open, aimed at the same reader.
  assert.ok(!/wedged or abandoned/.test(esc[0].body),
    'the escalation must not diagnose a wedge it never observed');
  assert.match(esc[0].body, /held on every sample/, 'it reports what it actually saw');
  assert.match(esc[0].body, /one wedged run or several legitimate ones/,
    'and names BOTH readings, so the lead is not steered to the destructive one');
  assert.match(esc[0].body, /do not clear the lock by hand/i,
    'and says outright not to clear the lock — the action this message could otherwise invite');
});

test('the TOTAL wait bounds the retry even when the attempt count has not run out', async () => {
  // Two bounds, two different failure shapes. The attempt cap alone is not
  // enough: the retries re-enter through the merge chain, so a busy chain can
  // stretch forty attempts over hours, and a ticket pending that long is
  // indistinguishable from a lost one. The clock is injected — a subject that
  // waited twenty real minutes for this branch is not a test anyone would run.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the first pass really did defer');
  // Past the 20-minute ceiling, on attempt TWO of forty: the deadline is the bound
  // under test and the attempt cap must not be what stops this.
  now += 21 * 60 * 1000;
  const attempts = await r.drain();

  assert.strictEqual(attempts, 1, 'the second pass gave up — the attempt cap was nowhere near spent');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /suite-in-flight/, 'the same step, reached by the other bound');
  assert.match(esc[0].body, /already retried 1 time over 1260s/,
    'and the message reports the real elapsed wait, not the attempt count dressed up as one');
});

test('a merge meeting a running suite waits at least twenty minutes before it escalates', async (t) => {
  skipFsync(t);
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const reads = replayPreGateReads();
  const f = mkMerge({ repo, gitOver: reads.gitOver });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  let ran = 0;
  let total = 0;
  while (r.scheduled.length && ran < 100) {
    ran += 1;
    const next = r.scheduled.shift();
    total += next.ms;
    now += next.ms;
    next.fn();
    await f.m._mergeChain;
  }

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the retries ran out and escalated');
  assert.match(esc[0].body, /suite-in-flight/);
  assert.strictEqual(f.one().mergeError, 'suite-in-flight');
  assert.ok(total >= 1_200_000,
    `the scheduled wait before escalating is ${total}ms, shorter than one suite at the runner's twenty-minute ceiling`);
});

test('the deferral and the escalation name the tree whose suite holds the root lock', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'tree'), '/work/wt-holder\n');
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  now += 21 * 60 * 1000;
  await r.drain();

  const deferred = f.logs.filter((l) => /deferred:/.test(l.msg));
  assert.strictEqual(deferred.length, 1, 'ENTER: the first sample deferred');
  assert.ok(deferred[0].msg.includes(`a suite running in /work/wt-holder holds ${repo.dir}'s lock (pid ${process.pid})`),
    `the deferral names the holding tree; got ${deferred[0].msg}`);
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.ok(esc[0].body.includes(`a test suite is running in /work/wt-holder and holds the lock of the root checkout ${repo.dir} (pid ${process.pid})`),
    `the escalation names the holding tree; got ${esc[0].body}`);
});

test('a holder with no tree file keeps the root-checkout wording', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  plantLock(repo);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  now += 21 * 60 * 1000;
  await r.drain();

  const deferred = f.logs.filter((l) => /deferred:/.test(l.msg));
  assert.strictEqual(deferred.length, 1, 'ENTER: the first sample deferred');
  assert.ok(deferred[0].msg.includes(`deferred: a suite holds ${repo.dir}'s lock (pid ${process.pid})`),
    `got ${deferred[0].msg}`);
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.ok(esc[0].body.includes(`a test suite is already running in the root checkout ${repo.dir} (pid ${process.pid}) — merging now`),
    `got ${esc[0].body}`);
  assert.ok(!/ and holds the lock of /.test(esc[0].body), 'no tree clause when no tree was recorded');
});

test('a change of holder between samples resets the retry budget instead of escalating', async (t) => {
  skipFsync(t);
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const reads = replayPreGateReads();
  const f = mkMerge({ repo, gitOver: reads.gitOver });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  const pids = [process.pid, process.ppid];
  plantLock(repo, pids[0]);
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'tree'), '/work/wt-a\n');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  let ran = 0;
  while (r.scheduled.length && ran < 45) {
    ran += 1;
    if (ran === 30) plantLock(repo, pids[1]);
    now += r.scheduled[0].ms;
    await stepRetry(r, f);
  }

  assert.strictEqual(ran, 45, 'forty-five retries ran, past the forty-attempt cap, without stopping');
  assert.deepStrictEqual(f.esc(), [], 'and nothing escalated while the holder kept changing');
  assert.strictEqual(r.scheduled.length, 1, 'a retry is still armed');
  const resets = f.logs.filter((l) => /budget reset/.test(l.msg));
  assert.strictEqual(resets.length, 1, 'one reset for the one holder change');
  assert.ok(resets[0].msg.includes(`holder changed (pid ${process.pid} → pid ${process.ppid} in /work/wt-a) — budget reset`),
    `got ${resets[0].msg}`);

  reads.goLive();
  clearLock(repo);
  assert.strictEqual(await r.drain(), 1, 'the lock clears and the next retry lands it');
  assert.match(f.masterLog(), /Merge t1:/);
});

test('the one-hour hard cap escalates even while holders keep changing, naming the distinct holders', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  const pids = [process.pid, process.ppid];
  plantLock(repo, pids[0]);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  let ran = 0;
  while (r.scheduled.length && ran < 20) {
    ran += 1;
    plantLock(repo, pids[ran % 2]);
    now += 10 * 60 * 1000;
    await stepRetry(r, f);
  }

  assert.strictEqual(ran, 6, 'it stopped at sixty minutes, six ten-minute samples each with a new holder');
  assert.strictEqual(f.logs.filter((l) => /budget reset/.test(l.msg)).length, 6, 'ENTER: every sample saw a new holder and reset the budget');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /suite-in-flight/);
  assert.ok(esc[0].body.includes('it waited 3600s, past the one-hour cap, and the lock was held on every sample by 2 distinct suites'),
    `got ${esc[0].body}`);
});

test('a NON-suite-in-flight failure is still terminal on the FIRST try', async () => {
  // The retry is scoped to ONE arm on purpose. Every other fail() here names a
  // state a human has to look at — a dirty tree, a moved branch, a red suite —
  // and retrying those just re-reports the same thing later while the lead waits
  // for a resolution that cannot come from waiting.
  //
  // Alone among the t440 subjects this one PASSES against the pre-retry code,
  // and necessarily so: it asserts an absence that was true when nothing retried
  // at all. It is not falsifiable against the old shape and is not meant to be —
  // what it guards is the retry being WIDENED later to every arm, which is the
  // cheap and plausible edit here.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  git(repo.dir, ['checkout', '-q', '-b', 'somewhere-else']);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'escalated at once, on the first pass');
  assert.match(esc[0].body, /merge: on-master/, 'ENTER: this really is the on-master arm, not suite-in-flight');
  assert.deepStrictEqual(r.scheduled, [], 'and NOTHING was armed to try again');
});

test('a merge waiting on the lock does not hold the merge chain against another ticket', async () => {
  // THE TRAP THIS TICKET IS ABOUT. _queueAutoMerge serializes every merge
  // process-wide through _mergeChain, because two overlapping merges mean one
  // rewrites the tree under the other's running suite. A retry that SLEPT inside
  // that chain would convert one blocked merge into every merge blocked — and
  // _mergePending's QUEUED line, which exists to make a wait visible, would be
  // describing a stall instead. So the wait happens OUTSIDE the chain: the
  // deferred call returns, its link resolves, and the queue drains.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'a.txt', 'work a\n');
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-2', 'b.txt', 'work b\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  const t1 = f.one('t1');
  f.tstore.save(f.team.root, [t1, {
    ...t1, id: 't2', taskDir: 'tasks/merge-fixture-2',
    spec: 'the second ticket — tasks/merge-fixture-2',
    worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha },
    rounds: [{ round: 1, headSha: git(repo.dir, ['rev-parse', 'tl-2']) }],
  }]);
  plantLock(repo);

  // t1 hits the held lock and defers. Fired the way _handleReviewDone fires
  // them: through the chain, not awaited.
  const p1 = f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  await p1;
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: t1 really is waiting, not merged and not escalated');
  assert.strictEqual(f.m._mergePending, 0,
    'and its link has LEFT the chain — a sleeping retry would still be counted here');

  // The holder finishes its run. t2 must now merge on the spot rather than
  // queueing behind t1's outstanding wait.
  clearLock(repo);
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'neither ticket escalated');
  const mid = f.masterLog();
  assert.match(mid, /Merge t2:/, 'the second ticket landed while the first was still waiting');
  assert.ok(!/Merge t1:/.test(mid), 'ENTER: and the first really had not landed yet');
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: t1 is STILL waiting — its retry has not run');

  // And the waiting one is not lost: its retry lands it afterwards.
  assert.strictEqual(await r.drain(), 1, 'one retry was enough once the lock cleared');
  assert.match(f.masterLog(), /Merge t1:/, 'so both tickets ended up on master');
  assert.strictEqual(f.m._mergePending, 0, 'and the in-flight count is not leaked');
});

test('a liveness probe that throws stops the merge instead of being read as "nobody"', async () => {
  // The gate's failure direction. A try/catch around the probe would swallow the
  // throw into "no holder", silently disabling the one check that keeps a merge
  // off a checkout with a suite running in it — a gate that fails open is worse
  // than no gate, because the escalation it owes never arrives either.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  // The injected probe throws, rather than a stubbed _suiteLockHolder: the
  // swallow this pins would live INSIDE that function, so replacing it wholesale
  // would step over the code under test.
  const f = mkMerge({ repo, isAliveOver: () => { throw new Error('probe exploded'); } });
  const before = f.masterHead();
  fsReal.mkdirSync(pathReal.join(repo.dir, '.test-digest.lock'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'pid'), '4242');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /probe exploded/, 'the throw reaches the lead');
  assert.strictEqual(f.masterHead(), before, 'and nothing was merged');
});

test('a lock naming a DEAD pid is stale and does not block the merge forever', async () => {
  // The runner reclaims a stale lock for exactly this reason: a killed suite
  // never cleans up, and refusing every merge afterwards would be a wedge with
  // no way out and no message.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  // A pid that has certainly exited: spawn one, wait for it, then use its pid.
  const corpse = require('node:child_process').spawnSync(process.execPath, ['-e', '0'], { timeout: 30000, killSignal: 'SIGKILL' });
  fsReal.mkdirSync(pathReal.join(repo.dir, '.test-digest.lock'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'pid'), String(corpse.pid));
  assert.ok(corpse.pid > 0, 'ENTER: we have a real pid, and it has already exited');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'a dead holder is not a reason to refuse');
  assert.match(f.masterLog(), /Merge t1:/, 'and the merge went through');
});

// ── the verdict→merge gap ──────────────────────────────────────────────────

test('a lead reject landing INSIDE the merge, after the gates have passed, still leaves master untouched', async () => {
  // Observed live on t482: the reject reopened the ticket and the merge landed
  // anyway. The read at the top of _autoMergeTicket covers only the queue→start
  // gap; the reject arrived AFTER it, inside the awaited git calls the gates run.
  //
  // Interleaved at `currentBranch` — the LAST await before the merge — through
  // the REAL `_taskReject`, not by writing `state` from the test: what is being
  // pinned is that the lead's actual veto verb beats the merge, and a hand-flipped
  // field would pass over a reject that had stopped reopening tickets at all.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let f = null;
  const realCurrentBranch = require('../git-worktree').currentBranch;
  const gitOver = {
    currentBranch: async (root) => {
      const out = await realCurrentBranch(root);
      const replies = [];
      f.m._taskReject(f.m.sessions.get('lead'), f.team, { id: 't1', body: 'round 3: the claim in the report is over-stated' },
        (msg) => replies.push(msg));
      // These two ENTERs cannot report themselves: the call site wraps this stub
      // in `.catch(e => ({ ok: false, error: e.message }))`, so an AssertionError
      // thrown here is swallowed into an `on-master` gate failure. The subject
      // still goes red — esc() is non-empty, mergeError is set, the ABANDONED log
      // is missing — but the red names on-master, not the line below. Debug from
      // the escalation text, not from where these appear to fail.
      assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject really landed, mid-merge');
      assert.strictEqual(f.one().state, 'open', 'ENTER: and it really reopened the ticket on the board');
      return out;
    },
  };
  f = mkMerge({ repo, gitOver });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(f.masterHead(), before, 'master is untouched — the veto beat the merge');
  assert.doesNotMatch(f.masterLog(), /Merge t1:/, 'and no merge commit exists for the rejected ticket');
  assert.deepStrictEqual(f.landed(), [], 'nothing was announced as merged');
  assert.deepStrictEqual(f.esc(), [], 'and the abandoned merge is silent, not an escalation');
  assert.strictEqual(f.one().state, 'open', 'the ticket is left open for the rework round');
  assert.ok(!('mergeError' in f.one()), 'and carries no merge error — nothing went wrong');
  assert.ok(f.logs.some((l) => /ABANDONED at the merge step/.test(l.msg)),
    'the abandoned merge is findable in the log');
});

test('t542: a lead ACCEPT landing inside the merge, after the gates have passed, leaves no MERGE FAILED behind', async () => {
  // The t538 defect at its OTHER entry, and the one `state` cannot see. The top
  // gate's `closedOut` check covers the queue→start gap and the deferred retry;
  // this covers the gates→merge gap, which is sub-second
  // and reachable on a FIRST run.
  //
  // Interleaved at `currentBranch` — the LAST await before the merge — through
  // the REAL `_taskAccept`, for the same reason the reject subject above does:
  // `closedOut` is set by the accept's merged arm, and hand-writing the field
  // would pin this against a belief about which arm sets it.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let f = null;
  let accepted = null;
  // Set BEFORE the inner work, not after the await resolves: nothing on today's
  // accept path calls currentBranch, but a future one that did would re-enter a
  // guard keyed on the RESULT and recurse forever instead of failing.
  let entered = false;
  const realCurrentBranch = require('../git-worktree').currentBranch;
  const gitOver = {
    currentBranch: async (root) => {
      const out = await realCurrentBranch(root);
      if (entered) return out;
      entered = true;
      // What makes the accept take the MERGED arm — the tear-down arm that
      // deletes the ref the merge below is about to name.
      git(repo.dir, ['merge', '--no-ff', '-q', '-m', 'Merge tl-1 by hand', 'tl-1']);
      const replies = [];
      await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
        { type: 'task', sub: 'accept', id: 't1', who: null, body: '' }, (msg) => replies.push(msg));
      accepted = replies.join('\n');
      return out;
    },
  };
  f = mkMerge({ repo, gitOver });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  // These ENTERs are read AFTER the run, not thrown from inside the stub: the
  // call site wraps `currentBranch` in `.catch(e => ({ ok: false, error }))`, so
  // an AssertionError raised in there is swallowed into an `on-master` failure
  // and reports the wrong line. Same hazard as the reject subject above.
  assert.match(String(accepted), /branch tl-1 deleted/,
    'ENTER: the accept really landed mid-merge and took the arm that deletes the ref');
  assert.strictEqual(f.one().closedOut, true, 'ENTER: and it closed the ticket out');
  assert.strictEqual(f.one().state, 'done',
    'ENTER: while leaving state at done — which is why the state-only check could not see it');

  assert.ok(!('mergeError' in f.one()),
    'no MERGE FAILED is stamped onto a row the lead had just accepted and closed out');
  assert.deepStrictEqual(f.esc(), [], 'and nothing escalated about a finished ticket');
  assert.deepStrictEqual(f.landed(), [], 'nothing was announced as merged either');
  // The thing itself, not its side effect: today an unfixed build fails anyway
  // because the ref is gone, but on the dirty-downgrade arm — which KEEPS the
  // branch — it would actually land.
  assert.doesNotMatch(f.masterLog(), /Merge t1:/,
    'and no loop merge commit exists for the accepted ticket');
  assert.ok(f.logs.some((l) => /ABANDONED at the merge step/.test(l.msg) && /closed out/.test(l.msg)),
    'and the log says WHICH condition fired — closed out, not a state change');
});

test('a ticket reopened between the verdict and the merge is not merged', async () => {
  // The gap is async (an ancestor check, then a whole suite) and the loop
  // re-loads across every other such gap. A `task reject`/`cancel` landing in it
  // reopens the ticket, and merging then lands work the team has just decided is
  // not finished.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { state: 'open' } });
  const before = f.masterHead();
  assert.strictEqual(f.one().state, 'open', 'ENTER: the ticket really is reopened');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(f.masterHead(), before, 'nothing was merged onto master');
  assert.deepStrictEqual(f.landed(), [], 'and nothing was announced');
  // Silent: the lead who reopened it does not need telling that the loop noticed.
  assert.deepStrictEqual(f.esc(), [], 'and it is not escalated either');
});

// ── an escalation the lead never receives ──────────────────────────────────

test('a merge failure is stamped on the ticket, not only sent in a DM', async () => {
  // loopStep is already deleted by the time the merge runs, so ticketInFlight is
  // false and the stall sweep will never look at this ticket again. An
  // escalation whose delivery fails is therefore lost outright — the lead can
  // end up never learning the accept did not land. The board carries what the DM
  // may not.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  git(repo.dir, ['checkout', '-q', '-b', 'somewhere-else']);
  assert.ok(!('mergeError' in f.one()), 'ENTER: the record starts with no stamp');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(f.one().mergeError, 'on-master',
    'the failing step is on the record, so the board shows it even if the DM never arrived');
});

test('a merge that later succeeds clears an earlier failure off the board', async () => {
  // A stale field on a board is read as current: a ticket that failed at
  // clean-tree, was fixed and then merged must not keep showing the old failure.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { mergeError: 'clean-tree' } });
  assert.strictEqual(f.one().mergeError, 'clean-tree', 'ENTER: a stamp is there to clear');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: this run really did merge');
  assert.ok(!('mergeError' in f.one()), 'the stale failure is gone');
});

// ── the wiring: only an ACCEPT, only a ticket review ───────────────────────

test('review-done with an ACCEPT drives the merge, not merely marks it', async () => {
  // The wiring pin. Every other subject in this file calls _autoMergeTicket
  // directly, so all of them stay green if review-done never fires it — an
  // accepted ticket would sit unmerged forever and only the lead would notice.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const rec = f.reviewer();
  const before = f.masterHead();

  f.m._handleReviewDone(f.m.sessions.get(rec.name), ACCEPT);
  // Fired unawaited from a sync handler, so let the git calls and the suite run.
  // Waits on the NOTIFICATION, not on master moving: the merge commit exists
  // before the post-merge suite does, so polling master would release this at a
  // point where the merge is still unverified and the notification not yet sent
  // — and the assertion below would then read 0 for a reason that is timing,
  // not behaviour.
  for (let i = 0; i < 400 && f.landed().length === 0 && f.esc().length === 0; i++) await new Promise((r) => setTimeout(r, 25));

  assert.notStrictEqual(f.masterHead(), before, 'closing the review reached an actual merge');
  assert.strictEqual(f.one().verdict, 'ACCEPT', 'ENTER: the verdict landed first');
  assert.strictEqual(f.landed().length, 1, 'and the lead was told once');
});

test('a REWORK verdict merges NOTHING, and is dispatched instead of merged', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const rec = f.reviewer();
  const before = f.masterHead();

  f.m._handleReviewDone(f.m.sessions.get(rec.name), 'VERDICT: REWORK\n\nMUST-FIX\n- the guard is inverted\n');
  await new Promise((r) => setTimeout(r, 300));

  assert.strictEqual(f.one().verdict, 'REWORK', 'ENTER: the REWORK landed on the record');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  assert.deepStrictEqual(f.landed(), [], 'nothing was announced as merged');
  assert.deepStrictEqual(f.esc(), [], 'and the merge path was never entered, so it escalated nothing');
  const toLead = f.gated.filter((g) => g.target === 'lead');
  assert.strictEqual(toLead.length, 1,
    't906: exactly one verdict notification to the lead, and it is the brief — the second delivery is the rework going to the seat, and the merge path this file pins stayed out of both');
  assert.match(toLead[0].body, /\[ticket t1 REWORK\]/);
});

test('an ad-hoc review with no ticket never reaches the merge path', async () => {
  // `[agent:team-review]` with no ticket seeds no reviewTicket, so
  // _landVerdictOnTicket returns null and the verdict falls through to the
  // asker. An ACCEPT there is a lead's question answered, not a ticket to land.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  f.persistence.upsert({ name: 'adhoc-1', ephemeral: true, reviewFor: 'lead' });
  f.seat('adhoc-1');
  const before = f.masterHead();

  f.m._handleReviewDone(f.m.sessions.get('adhoc-1'), ACCEPT);
  await new Promise((r) => setTimeout(r, 300));

  assert.strictEqual(f.gated.length, 1, 'ENTER: the verdict fell through to the asker');
  assert.strictEqual(f.gated[0].target, 'lead');
  assert.strictEqual(f.masterHead(), before, 'and nothing was merged');
  assert.deepStrictEqual(f.esc(), [], 'nor escalated');
});

test('a ticket worked in the SHARED checkout has no branch to land, and says nothing', async () => {
  // Same rule as the loop's: every step here is a question about a branch, and a
  // ticket without one has no answer. Silence, not an escalation — nothing went
  // wrong.
  const repo = mkRepo();
  const f = mkMerge({ repo, ticketOver: { worktree: null } });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'no escalation for a ticket that never had a tree');
  assert.deepStrictEqual(f.landed(), [], 'and no merge announced');
  assert.strictEqual(f.masterHead(), before);
});

// ── the absolute constraints ───────────────────────────────────────────────

test('no code path in the merge can push, and none stages with -A', () => {
  // A source pin because there is no fixture that can prove an absence at
  // runtime: a test asserting "no push happened" passes trivially against a
  // build that would push against a remote this fixture does not have. `push`
  // is irreversible in a way nothing else here is, and `add -A` would sweep a
  // sibling seat's uncommitted work into a merge commit.
  const gw = fsReal.readFileSync(pathReal.join(__dirname, '..', 'git-worktree.js'), 'utf8');
  const sm = fsReal.readFileSync(pathReal.join(__dirname, '..', 'session-manager.js'), 'utf8');
  // team-tickets.js holds the merge itself since the t380 split: _autoMergeTicket
  // and the whole merge/revert/suite-runner cluster live there, and it receives
  // `childProcess` in its deps and already calls it directly. Scanning only the
  // two files above left the likeliest module for a `push` edit unscanned - the
  // exact hole this pin exists to close.
  const tt = fsReal.readFileSync(pathReal.join(__dirname, '..', 'team-tickets.js'), 'utf8');
  for (const [name, src] of [['git-worktree.js', gw], ['session-manager.js', sm], ['team-tickets.js', tt]]) {
    // Every quoting style, not just single: the scan now covers a 7.5k-line
    // module, and `execFile('git', ["push", …])` is as irreversible as the
    // single-quoted form. No file scanned here carries a quoted `push` literal
    // in any style, so widening lands green rather than being weakened to fit.
    assert.ok(!/['"`]push['"`]/.test(src), `${name} must never invoke git push`);
  }
  // The staging ban is scoped to git-worktree.js and to argv shapes that could
  // STAGE, not to the two-character string '-A' anywhere in a 9000-line module.
  // A blanket scan fails on any future unrelated flag spelled -A, and the
  // maintainer's cheapest fix for a false alarm is to weaken the pin — so the
  // broad version protects less than the narrow one. git-worktree.js is the only
  // module that assembles git argv at all (session-manager.js reaches git solely
  // through it), which is what makes the narrowing lossless.
  assert.ok(!/'git'|"git"|`git`/.test(sm),
    'ENTER: session-manager.js never invokes git itself, or scoping the -A scan to git-worktree.js misses a site');
  assert.ok(!/'git'|"git"|`git`/.test(tt),
    'ENTER: team-tickets.js reaches git only through gitWorktree, or the -A scan must widen to it too');
  // `['add'` and not `'add',`: git-worktree.js legitimately runs
  // `git worktree add`, which stages nothing. The ban is on argv that BEGINS
  // with add — the staging command — and on the flags that would sweep a
  // sibling seat's uncommitted work into a merge commit.
  //
  // t698 opened ONE exception, narrowed to the exact argv rather than lifted:
  // the CHANGELOG union has to stage the file it just resolved before it can
  // commit the merge. A single literal pathspec is what makes that safe — it
  // stages that one path and nothing else, so a sibling seat's uncommitted work
  // is unreachable from it, which is the property the ban was protecting.
  for (const m of gw.match(/\['add'[^\]]*\]/g) || []) {
    assert.ok(["['add', 'CHANGELOG.md']", "['add', '--', `:(literal)${file}`]"].includes(m),
      `git-worktree.js may stage only the unioned CHANGELOG.md or one resolved union-paths file by literal pathspec, not ${m}`);
  }
  assert.match(gw, /\['add', 'CHANGELOG\.md'\]/,
    'ENTER: the one permitted add is really present, or the loop above vacuously passes over a module that stages nothing');
  assert.ok(!/'-A'|'--all'/.test(gw.split("['merge-base', '--all',").join('')), 'git-worktree.js must never stage with -A');
});

test('nothing awaits between the pre-merge state check and the merge itself', () => {
  // The t482 window, pinned as a source shape because no fixture can prove it:
  // a runtime test can only exercise the interleavings that exist TODAY, and
  // what this guards is that no FUTURE edit adds one.
  //
  // _autoMergeTicket re-reads the ticket immediately before merging and abandons
  // the merge if it is no longer done. That check is only worth its line if it is
  // the last thing that can be reached across an `await`: intent handlers are
  // synchronous, so `task reject` can interleave ONLY at an await, and an await
  // inserted below the check reopens exactly the gap that put a rejected t482 on
  // master. Three humans have verified this by hand across as many rounds; none
  // of that survives the next edit, so it is asserted here instead.
  const tt = fsReal.readFileSync(pathReal.join(__dirname, '..', 'team-tickets.js'), 'utf8');
  // Anchored on the two statements themselves, not on line numbers or comment
  // prose: the check's own `const`, and the merge call it protects.
  const start = tt.indexOf('const why = abandonedWhy();');
  const end = tt.indexOf('merged = await gitWorktree.mergeNoFf(');
  // ENTER, and the reason this pin is worth writing at all. If either anchor
  // stops matching after an innocent rename, `slice` silently yields '' or a
  // backwards empty range, and the absence assertion below becomes
  // `assert(!/await/.test(''))` — true forever, over a property nothing checks.
  assert.ok(start > 0, 'ENTER: the pre-merge state check was found — if this fails the anchor moved, and the pin below proves nothing');
  assert.ok(end > start, 'ENTER: the merge call was found AFTER the check — a backwards range would empty the slice and pass vacuously');
  // Exclusive of the merge call: `mergeNoFf` is itself awaited, and it is the
  // endpoint rather than a violation.
  const slice = tt.slice(start, end);
  assert.ok(slice.length > 200, `ENTER: the slice really spans the merge preamble (got ${slice.length} chars)`);
  assert.ok(!/\bawait\b/.test(slice),
    'no `await` may sit between the pre-merge ticket-state check and the merge — one there lets a `task reject` land in the gap and merge a ticket the lead just reopened (t482)');
});

test('the revert of a merge passes a mainline, or the undo is not possible at all', () => {
  // git REFUSES to revert a merge commit without -m: omitting it turns the undo
  // into an error at precisely the moment master is broken and the undo is the
  // only way back. Pinned against real git rather than by reading the source,
  // because the refusal is git's behaviour and not ours.
  const dir = mkTmpRoot('clodex-revert-');
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 't@t.t']);
  git(dir, ['config', 'user.name', 'T']);
  fsReal.writeFileSync(pathReal.join(dir, 'a.txt'), 'a\n');
  git(dir, ['add', 'a.txt']);
  git(dir, ['commit', '-q', '-m', 'a']);
  git(dir, ['checkout', '-q', '-b', 'side']);
  fsReal.writeFileSync(pathReal.join(dir, 'b.txt'), 'b\n');
  git(dir, ['add', 'b.txt']);
  git(dir, ['commit', '-q', '-m', 'b']);
  git(dir, ['checkout', '-q', 'master']);
  git(dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', 'merge side', 'side']);
  const mergeSha = git(dir, ['rev-parse', 'HEAD']);

  // Matched on git's actual wording, read off a real refusal: it says "is a
  // merge but no -m option was given", not "mainline". A regex guessed from the
  // documentation passed the throw and failed the message, which is the fixture
  // being wrong about the thing it is pinning.
  assert.throws(() => git(dir, ['revert', '--no-edit', mergeSha]),
    /is a merge but no -m option was given/, 'ENTER: git really refuses a mainline-less revert of a merge');
  const r = require('../git-worktree');
  return r.revertCommit(dir, mergeSha).then((out) => {
    assert.strictEqual(out.ok, true, 'the shipped revert passes a mainline and succeeds');
    assert.ok(!fsReal.existsSync(pathReal.join(dir, 'b.txt')), 'and the merged content is gone');
  });
});

// ── t3144: the hour counts only time deferred behind a lock holder ─────────

const MIN = 60 * 1000;

test('t3144: _requeueLockWait — a ticket first deferred 64 minutes ago that spent 50 of them queued behind another merge finds the lock held: deferred again, not escalated', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the first pass deferred');
  now += 14 * MIN;
  const blocker = { team: 'team', ticketId: 't0' };
  f.m._takeMergeTurn(blocker, 'the merge ahead');
  r.scheduled.shift().fn();
  assert.deepStrictEqual(f.m._mergeHeld.map((h) => h.ticketId), ['t0', 't1'], 'ENTER: t1 is queued behind the merge ahead');
  now += 50 * MIN;
  f.m._endMergeTurn(blocker);
  await f.m._mergeChain;

  assert.deepStrictEqual([f.esc(), r.scheduled.length, f.one().mergeWaiting, f.one().mergeError], [[], 1, 'suite-in-flight', undefined]);
  assert.strictEqual(f.logs.filter((l) => /deferred:/.test(l.msg)).length, 2, 'both passes deferred: 64 minutes since the first, 14 of them behind the holder');
});

test('t3144: MERGE_RETRY_HARD_CAP_MS — one that spent 61 minutes behind lock holders is escalated naming task retry, and task retry queues it again', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined } });
  const r = captureRetries(f);
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  plantLock(repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  now += 61 * MIN;
  assert.strictEqual(await r.drain(), 1, 'ENTER: the one retry ran and nothing re-armed');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: escalated');
  assert.ok(esc[0].body.includes('it waited 3660s, past the one-hour cap'), esc[0].body);
  assert.ok(esc[0].body.includes('To run this step again: [agent:task retry t1]'), esc[0].body);
  assert.strictEqual(f.one().mergeError, 'suite-in-flight');

  clearLock(repo);
  const said = [];
  await f.m._taskRetry(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'retry', id: 't1', body: '' }, (t) => said.push(t), (t) => said.push(t));
  assert.match(said.join('\n'), /^ticket t1: the merge of tl-1 is queued again and its suite runs from zero.*\(was escalated at "merge: suite-in-flight"\)$/);
  await f.m._mergeChain;
  assert.deepStrictEqual([f.one().mergeError, f.one().closedOut, f.esc().length], [undefined, true, 1]);
  assert.match(f.masterLog(), /Merge t1:/);
});

test('t3144: _requeueLockWaits — one team\'s free lock requeues its own deferred merges and never the other team\'s', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  let now = 1_000_000;
  f.m._mergeRetryNow = () => now;
  const other = { name: 'other', root: mkTmpRoot('clodex-merge-other-') };
  const waitOf = (team, ticketId) => ({ team, ticketId, landedOn: LANDED, verdictText: ACCEPT, retry: { attempt: 1, since: 1, firstSince: 1, heldMs: 2 * MIN }, unsure: null, firstSince: 1, deferredAt: now - 5000 });
  f.m._lockWaitsOf(other).push(waitOf(other, 't9'));
  f.m._lockWaitsOf(f.team).push(waitOf(f.team, 't2'));
  const calls = spyQueue(f);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(calls, [{ team: 'team', ticketId: 't2', landedOn: LANDED, verdictText: ACCEPT, retry: { attempt: 1, since: 1, firstSince: 1, heldMs: 2 * MIN + 5000 } }]);
  assert.deepStrictEqual([f.m._lockWaitsOf(f.team).length, f.m._lockWaitsOf(other).map((w) => w.ticketId)], [0, ['t9']]);
  assert.match(f.masterLog(), /Merge t1:/, 'ENTER: the lock really was free');
});
