'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, SUITE_STUBS, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, holdFile, holdOf, releases, plantLock,
  captureRetries, bootLoop, stepRetry, addMergeTicket, mergeMarker, hostHoldFor, landingFixture, mergeShaOf,
  waitings, plantRunner, mergeSubjects, trunkBranch, heldFixture, deadHoldBoot,
} = require('./lib/ticket-auto-merge-fixture');

test('t2928: _keepUnverifiedMerge, _stampMergeHold — a killed post-merge run keeps the merge and escalates with the design\'s text, and the record reads unverified', async () => {
  const { repo, f, before, run } = landingFixture('hang', { extraDeps: { ticketSuiteTimeoutMs: 400 } });
  await run();
  const sha = f.masterHead();
  assert.deepStrictEqual([mergeShaOf(repo), git(repo.dir, ['rev-parse', `${sha}^1`])], [sha, before], 'master is at the merge');
  const s = sha.slice(0, 12);
  const [body] = f.esc().map((e) => e.body);
  assert.strictEqual(f.esc().length, 1);
  const head = `[ticket t1 ESCALATED] the loop stopped at: merge: unverified\n\n`
    + `EVIDENCE: the post-merge suite for merge ${s} of tl-1 on master did not decide: the run on this host was killed at its 1 min limit, with no TOTALS line; that is not a test failure. `
    + `Route: home. Elapsed: 0 min since the merge landed. Ceilings: this host 1 min (of which up to 90 min is lock wait). master is at ${s}, which is that merge.\n`;
  assert.strictEqual(body.slice(0, head.length), head);
  assert.ok(body.includes(`\nALREADY TRIED: merged tl-1 as ${s}; ran the suite (merge, home): undecided, timeout. Nothing was reverted and no result is claimed. `
    + 'Merges onto master are held for every team on this repository until it is verified.\n'), body);
  assert.ok(body.includes(`\nRECOVERY: [agent:task verify t1] runs the suite again on master as it stands; nothing is merged again. `
    + '[agent:task verify t1 home] <reason> runs it on this host instead of the runner. '
    + '[agent:task unhold t1] <reason> ends the hold without a run and records your reason. '
    + `To undo the merge instead: \`git -C ${repo.dir} revert -m 1 ${s}\`, then verify or unhold.`), body);
  assert.doesNotMatch(body, /delet|This version/);
  const record = holdOf(repo);
  assert.deepStrictEqual([record.state, record.cause.code, record.cause.route, record.cause.homeMs, 'owner' in record], ['unverified', 'timeout', 'home', 400, false]);
  assert.deepStrictEqual(record.merges.map(({ mergedAt, ...m }) => m), [
    { ticket: 't1', team: 'team', teamRoot: repo.dir, branch: 'tl-1', site: repo.dir, tip: git(repo.dir, ['rev-parse', 'tl-1']), reviewRound: 1, sha, headBefore: before },
  ]);
  assert.deepStrictEqual(record.runs.map((r) => [r.trigger, r.by, r.route, r.tested, r.headEnd, r.outcome, r.code]), [['merge', 'ticket-loop', 'home', sha, sha, 'undecided', 'timeout']]);
  const row = f.one();
  assert.deepStrictEqual([row.mergeError, row.mergeHold], ['unverified', { ref: 'refs/heads/master', sha, cause: 'timeout', since: record.since }]);
  assert.deepStrictEqual(f.landed(), []);
});

for (const [suite, code, says] of [
  ['zero', 'zero-tests', 'the runner executed ZERO tests'],
  ['silent', 'no-totals', 'the runner printed no "TOTALS:'],
  ['exitOnly', 'red-unattributed', 'the run finished and was not green, but named no failing test (5/5 passing, 0 failing (exit 1)); a revert needs a failing test, so the merge was kept.'],
  ['redThenKilled', 'error', 'the runner was killed after it printed 4/5 passing, 1 failing'],
  ['redDirties', 'tree-dirty', 'has uncommitted changes after the run'],
]) {
  test(`t2928: a post-merge run that ends as ${suite} (${code}) keeps the merge and holds master`, async () => {
    const { repo, f, run } = landingFixture(suite);
    await run();
    assert.strictEqual(f.masterHead(), mergeShaOf(repo), 'master is at the merge, with nothing after it');
    assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')));
    assert.deepStrictEqual(f.esc().map((e) => /stopped at: (.*)/.exec(e.body)[1]), ['merge: unverified']);
    assert.ok(f.esc()[0].body.includes(says), f.esc()[0].body);
    assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).cause.code], ['unverified', code]);
  });
}

for (const [suite, kind] of [['greenMoves', 'green'], ['redMoves', 'red']]) {
  test(`t2928: a ${kind} post-merge result is discarded when a commit landed on master during the run`, async () => {
    const { repo, f, run } = landingFixture(suite);
    await run();
    const merge = mergeShaOf(repo);
    const top = f.masterHead();
    assert.strictEqual(git(repo.dir, ['log', '-1', '--format=%s %P', 'master']), `a commit on top ${merge}`, 'ENTER: the commit is on the merge, and nothing followed it');
    const [body] = f.esc().map((e) => e.body);
    assert.match(body, /merge: unverified/);
    assert.ok(body.includes(`HEAD of ${repo.dir} was ${merge.slice(0, 12)} when the run started and ${top.slice(0, 12)} when it ended (expected ${merge.slice(0, 12)}), so the ${kind} result describes a tree that is not this merge and was discarded`), body);
    assert.ok(body.includes(`master is at ${top.slice(0, 12)}, which is NOT that merge.`), body);
    assert.doesNotMatch(body, /green again|is back at the tree/);
    const { cause } = holdOf(repo);
    assert.deepStrictEqual([cause.code, cause.headWas, cause.headIs], ['head-moved', merge, top]);
    assert.deepStrictEqual(f.landed(), []);
    assert.strictEqual(f.one().closedOut, undefined);
  });
}

test('t2928: a red run is discarded when the checkout left master at the same sha', async () => {
  const { repo, f, run } = landingFixture('redSwitches');
  await run();
  assert.strictEqual(f.masterHead(), mergeShaOf(repo));
  assert.strictEqual(git(repo.dir, ['rev-parse', 'elsewhere']), mergeShaOf(repo), 'ENTER: the other branch was not reverted either');
  assert.match(f.esc()[0].body, /when the run started and [0-9a-f]{12} on branch elsewhere when it ended/);
  assert.strictEqual(holdOf(repo).cause.code, 'head-moved');
});

test('t2928: a commit that lands between a red result and its revert stops the revert', async () => {
  const { repo, f, run } = landingFixture('red');
  const real = f.m._writeTicketSuiteFailure.bind(f.m);
  f.m._writeTicketSuiteFailure = async (...a) => {
    const out = await real(...a);
    git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'a late commit']);
    return out;
  };
  await run();
  assert.strictEqual(git(repo.dir, ['log', '-1', '--format=%s', 'master']), 'a late commit');
  assert.ok(f.esc()[0].body.includes(`${f.masterHead().slice(0, 12)} once it had ended (expected`), f.esc()[0].body);
  assert.strictEqual(holdOf(repo).cause.code, 'head-moved');
});

test('t2928: a red merge is reverted to the tree before it, the notice says so, and the hold ends as reverted', async () => {
  const { repo, f, before, run } = landingFixture('red');
  await run();
  const [body] = f.esc().map((e) => e.body);
  assert.match(body, /merge: suite/);
  assert.ok(body.includes(`— master is back at the tree of ${before.slice(0, 12)} and the branch is untouched`), body);
  assert.doesNotMatch(body, /green again/);
  assert.strictEqual(git(repo.dir, ['rev-parse', 'master^{tree}']), git(repo.dir, ['rev-parse', `${before}^{tree}`]));
  assert.strictEqual(holdOf(repo), null);
  assert.deepStrictEqual(releases(repo), [['pre-merge', 't1', before, []], ['reverted', 't1', f.masterHead(), [mergeShaOf(repo)]]]);
  assert.deepStrictEqual([f.one().mergeError, 'mergeHold' in f.one()], ['suite', false]);
});

test('t2928: a revert that fails keeps the hold and leads the recovery with the revert', async () => {
  const { repo, f, run } = landingFixture('red', { gitOver: { revertCommit: async () => ({ ok: false, aborted: false, error: 'revert exploded' }) } });
  await run();
  const [body] = f.esc().map((e) => e.body);
  assert.strictEqual(f.masterHead(), mergeShaOf(repo));
  assert.ok(body.includes('the suite FAILED (FAILING: the merge broke this; and this one too) and the revert also failed: revert exploded (and `git revert --abort` failed too'), body);
  assert.match(body, /\nRECOVERY: undo the merge: `git -C /);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).cause.code], ['unverified', 'revert-failed']);
});

test('t2928: a revert that lands on a moved master is not reported as a clean undo', async () => {
  const real = require('../git-worktree');
  const { repo, f, run } = landingFixture('red', { gitOver: { revertCommit: async (cwd, sha) => {
    fsReal.writeFileSync(pathReal.join(cwd, 'foreign.txt'), 'x\n');
    git(cwd, ['add', 'foreign.txt']);
    git(cwd, ['commit', '-q', '-m', 'foreign']);
    return real.revertCommit(cwd, sha);
  } } });
  await run();
  const [body] = f.esc().map((e) => e.body);
  assert.match(body, /merge: unverified/);
  const top = f.masterHead().slice(0, 12);
  assert.ok(body.includes(`the merge was reverted as ${top}, but HEAD of ${repo.dir} moved in between`), body);
  assert.ok(body.includes(`The merge was reverted as ${top} and no result is claimed.`), body);
  assert.doesNotMatch(body, /Nothing was reverted/);
  assert.strictEqual(holdOf(repo).cause.code, 'head-moved');
});

test('t2928: a run that throws keeps the merge and holds master', async () => {
  const { repo, f, run } = landingFixture('green');
  f.m._runTicketSuite = async () => { throw new Error('suite exploded'); };
  await run();
  assert.strictEqual(f.masterHead(), mergeShaOf(repo));
  assert.match(f.esc()[0].body, /merge: unverified[\s\S]*the loop threw before it could decide \(suite exploded\)/);
  assert.strictEqual(f.esc().length, 1);
  assert.strictEqual(holdOf(repo).cause.code, 'unexpected');
});

test('t2928: a run that never started reports its held cause, not a moved HEAD', async () => {
  for (const [heldCode, says] of [['restart', 'the runner did not decide (run budget): killed, and a restart was waiting on this host, so the suite was not run here; a verify is refused until that restart is over'], ['runner-undecided', 'the runner did not decide (run budget): killed, and the team is set to fallback:hold']]) {
    const { repo, f, run } = landingFixture('green');
    f.m._runTicketSuite = async () => ({ ran: false, green: false, slowOnly: false, slow: [], code: null, held: true, heldCode, fallback: 'run budget', fallbackWhy: 'killed', head: null, headEnd: null });
    await run();
    assert.strictEqual(holdOf(repo).cause.code, heldCode);
    assert.ok(f.esc()[0].body.includes(says), f.esc()[0].body);
  }
});

test('t2928: the claim precedes the merge, names it while the suite runs, and a green run ends it at the merge sha', async () => {
  const real = require('../git-worktree');
  const seen = [];
  const { repo, f, before, run } = landingFixture('green', { gitOver: { mergeNoFf: async (...a) => { seen.push(holdOf(repo)); return real.mergeNoFf(...a); } } });
  const suite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...a) => { seen.push(holdOf(repo)); return suite(...a); };
  await run();
  const sha = f.masterHead();
  assert.deepStrictEqual(seen.map((r) => [r.state, r.merges[0].sha, r.merges[0].headBefore]), [['claimed', undefined, undefined], ['verifying', sha, before]]);
  assert.ok(seen[1].owner.deadline - seen[1].merges[0].mergedAt >= 111 * 60 * 1000, 'the owner deadline covers the suite limit');
  assert.strictEqual(f.landed().length, 1, 'ENTER: merged');
  assert.strictEqual(holdOf(repo), null);
  assert.deepStrictEqual(releases(repo), [['green', 't1', sha, [sha]]]);
});

test('t2928: a merge that fails drops its claim', async () => {
  const { repo, f, before, run } = landingFixture('green', { gitOver: { mergeNoFf: async () => ({ ok: false, error: 'merge exploded' }) } });
  await run();
  assert.match(f.esc()[0].body, /merge: merge[\s\S]*merge exploded/);
  assert.strictEqual(f.masterHead(), before);
  assert.strictEqual(holdOf(repo), null);
  assert.deepStrictEqual(releases(repo), [['claim-dropped', 't1', null, []]]);
});

test('t2928: _keepUnverifiedMerge — a claim another process took after ours was deleted is never named as ours', async () => {
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const { repo, f, run } = landingFixture('crash');
  const suite = f.m._runTicketSuite.bind(f.m);
  const other = testMergeHold();
  f.m._runTicketSuite = async (...a) => {
    const key = await other.keyFor(repo.dir, 'master');
    fsReal.unlinkSync(key.file);
    assert.strictEqual(other.claim(key, { ticket: 't9', team: 'beta' }, 60000).ok, true);
    return suite(...a);
  };
  await run();
  const [body] = f.esc().map((e) => e.body);
  assert.match(body, /merge: unverified/);
  assert.match(body, /The hold on this merge is gone, and master is held for another one: a merge onto it was started and has not reported a result \(t9, team beta, claimed/);
  assert.match(body, /ran the suite \(merge, home\): undecided, no-totals\. Nothing was reverted/);
  assert.ok(body.includes(`run the suite in ${repo.dir} yourself.`), body);
  assert.ok(!body.includes(fsReal.realpathSync(holdFile(repo))), body);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).merges[0].ticket, 'mergeHold' in f.one()], ['claimed', 't9', false]);
});

test('t2928: a revert whose commit git cannot name is still reported as reverted', async () => {
  const real = require('../git-worktree');
  const { f, run } = landingFixture('red', { gitOver: { revertCommit: async (...a) => ({ ...(await real.revertCommit(...a)), sha: null }) } });
  await run();
  const [body] = f.esc().map((e) => e.body);
  assert.match(f.masterLog(), /Revert/, 'ENTER: the revert landed');
  assert.ok(body.includes('the merge was reverted, but git could not name the revert commit, so master was not shown to be back at the tree it had before the merge'), body);
  assert.ok(body.includes('The merge was reverted as a commit git could not name and no result is claimed.'), body);
  assert.doesNotMatch(body, /Nothing was reverted|To undo the merge instead/);
});

test('t2928: nothing merges when the hold cannot be named or claimed', async () => {
  for (const [over, step, says] of [
    [{ keyFor: async () => ({ ok: false, error: 'git is gone' }) }, 'hold-unreadable', 'could not name the repository of'],
    [{ claim: () => ({ ok: false, held: null, error: 'ENOSPC' }) }, 'hold-unwritable', 'could not be claimed: ENOSPC'],
  ]) {
    const { testMergeHold } = require('./lib/merge-hold-fixture');
    const { f, before, run } = landingFixture('green', { extraDeps: { mergeHold: { ...testMergeHold(), ...over } } });
    await run();
    assert.strictEqual(f.masterHead(), before);
    assert.strictEqual(f.one().mergeError, step);
    assert.ok(f.esc()[0].body.includes(says), f.esc()[0].body);
  }
});

test('t2928: _settleLandedMerge — a green merge whose hold cannot be ended says which file still blocks the next one', async () => {
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const { repo, f, run } = landingFixture('green', { extraDeps: { mergeHold: testMergeHold({ fs: { ...fsReal, appendFileSync: () => { throw new Error('ENOSPC'); } } }) } });
  await run();
  assert.strictEqual(f.landed().length, 1, 'ENTER: merged and closed out');
  assert.strictEqual(holdOf(repo).state, 'verifying');
  assert.ok(f.landed()[0].body.includes(`The merge hold on master could not be ended (ENOSPC), so the next merge onto it waits: [agent:task unhold t1] <reason> ends it.`), f.landed()[0].body);
});

test('t2928: a run over a tip that is not the merge itself never reverts', async () => {
  const { repo, f, run } = landingFixture('crash');
  await run();
  const merge = mergeShaOf(repo);
  git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'a commit on top']);
  const tip = f.masterHead();
  fsReal.writeFileSync(pathReal.join(repo.dir, 'scripts', 'run-tests.js'), SUITE_STUBS.red);
  const hold = f.deps.mergeHold;
  const key = await hold.keyFor(repo.dir, 'master');
  const { record } = hold.update(key, (r) => ({ ...r, state: 'verifying', owner: hold.owner(60000) }));
  await f.m._verifyLandedMerge({ team: f.team, ticket: f.one(), key, merge: record.merges[0], target: 'master', site: repo.dir, trigger: 'verify', by: 'lead', expect: tip, landedOn: LANDED });
  assert.strictEqual(f.masterHead(), tip, 'nothing was reverted');
  assert.ok(f.esc()[1].body.includes(`the suite FAILS on master at ${tip.slice(0, 12)} (FAILING: the merge broke this; and this one too), and ${tip.slice(0, 12)} is not a single merge the loop may undo`), f.esc()[1].body);
  assert.deepStrictEqual(holdOf(repo).runs.map((r) => [r.trigger, r.by, r.tested, r.outcome, r.code]), [
    ['merge', 'ticket-loop', merge, 'undecided', 'no-totals'], ['verify', 'lead', tip, 'red', 'red-reverify'],
  ]);
});

test('t2928: with a foreign suite on the root lock, an undecided run still reports its own cause, and the next merge waits on the hold it leaves, not on that suite', async () => {
  const { repo, f, run } = landingFixture('crash');
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...a) => {
    const out = await real(...a);
    fsReal.mkdirSync(pathReal.join(repo.dir, '.test-digest.lock'));
    fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'pid'), String(process.pid));
    return out;
  };
  await run();
  assert.strictEqual(holdOf(repo).cause.code, 'no-totals');
  git(repo.dir, ['branch', 'tl-2', repo.baseSha]);
  const tip = commitOnBranch(repo.dir, 'tl-2', 'other.txt', 'other\n');
  const [row] = f.tstore.load(f.team.root);
  f.tstore.save(f.team.root, [row, { ...row, id: 't2', mergeError: undefined, mergeHold: undefined, events: [], worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha }, rounds: [{ round: 1, headSha: tip }] }]);
  await f.m._autoMergeTicket(f.team, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual([f.one('t2').mergeError, f.one('t2').mergeWaiting], [undefined, 'trunk-held']);
});

test('t2934: _parkHeldMerge — a merge queued before the hold reaches it at its own start, waits, says so once, and starts by itself when the hold is gone', async () => {
  const { repo, f } = landingFixture('crash');
  const r = captureRetries(f);
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2');
  f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  const sha = f.masterHead();
  const { since } = holdOf(repo);
  const file = fsReal.realpathSync(holdFile(repo));
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t1'], 'only the first merge is on master');
  assert.deepStrictEqual([f.one('t2').mergeWaiting, f.one('t2').mergeWaitingHold, 'mergeError' in f.one('t2')],
    ['trunk-held', { ref: 'refs/heads/master', ticket: 't1', team: 'team', since }, false]);
  const [told] = waitings(f);
  assert.strictEqual(told.target, 'lead');
  assert.strictEqual(told.body.replace(/, \d+s\)/, ', <age>)'), `[ticket t2 MERGE WAITING] master is held, so tl-2 was not merged yet: it carries an unverified merge ${sha.slice(0, 12)} `
    + `(t1, team team, no-totals, held since ${new Date(since).toISOString()}, <age>). It merges by itself when the hold ends; there is nothing to send again. `
    + '[agent:task verify t2] runs the suite on master as it stands, and a green run ends the hold; [agent:task unhold t2] <reason> ends it without a run.');
  assert.deepStrictEqual(r.scheduled.map((s) => s.ms), [30000]);
  await stepRetry(r, f);
  assert.strictEqual(waitings(f).length, 1, 'said once');
  assert.deepStrictEqual([mergeSubjects(repo), r.scheduled.length], [['Merge t1'], 1], 'ENTER: the check ran, found the hold and went on waiting');
  plantRunner(repo, 'green');
  fsReal.unlinkSync(file);
  await stepRetry(r, f);
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t2', 'Merge t1']);
  assert.strictEqual(f.landed().length, 1);
  assert.deepStrictEqual(['mergeWaiting' in f.one('t2'), 'mergeWaitingHold' in f.one('t2'), r.scheduled.length, f.m._mergeTrunkHeld.size], [false, false, 0, 0]);
  assert.strictEqual(f.esc().length, 1, 'and nothing escalated but t1');
});

test('t2934: _wakeHeldMerges — a hold this process ends starts the waiting merges at once, after the merge that ended it', async () => {
  const { repo, f, r, sha, park } = await heldFixture();
  await park();
  assert.strictEqual(f.one('t2').mergeWaiting, 'trunk-held', 'ENTER');
  plantRunner(repo, 'green');
  const hold = f.deps.mergeHold;
  const key = await hold.keyFor(repo.dir, 'master');
  await f.m._onMergeChain({ team: 'team', ticketId: 't1' }, 'verify t1', () => {
    const { record } = hold.update(key, (x) => ({ ...x, state: 'verifying', owner: hold.owner(60000) }));
    return f.m._verifyLandedMerge({ team: f.team, ticket: f.one(), key, merge: record.merges[0], target: 'master', site: repo.dir, trigger: 'verify', by: 'lead', expect: sha, landedOn: LANDED });
  });
  await f.m._mergeChain;
  assert.deepStrictEqual(f.landed().map((l) => /^\[ticket (\S+)/.exec(l.body)[1]), ['t1', 't2']);
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t2', 'Merge t1']);
  assert.strictEqual(r.scheduled.length, 1, 'ENTER: the timed check never ran');
  await stepRetry(r, f);
  assert.deepStrictEqual([mergeSubjects(repo).length, r.scheduled.length], [2, 0], 'and the check left over finds nothing to do');
});

test('t2934: the hold is checked again when each waiting merge starts, so the second one waits behind the first', async () => {
  const { repo, f, r, file, park } = await heldFixture({}, [2, 3]);
  await park('t2');
  await park('t3');
  assert.strictEqual(r.scheduled.length, 1, 'one check per held branch');
  fsReal.unlinkSync(file);
  await stepRetry(r, f);
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t2', 'Merge t1'], 't2 merged and its run gave no result');
  assert.deepStrictEqual([f.one('t2').mergeError, f.one('t3').mergeWaiting, f.one('t3').mergeWaitingHold.ticket], ['unverified', 'trunk-held', 't2']);
  assert.deepStrictEqual(waitings(f).map((w) => [/^\[ticket (\S+)/.exec(w.body)[1], /\((t\d+), team/.exec(w.body)[1]]), [['t2', 't1'], ['t3', 't1'], ['t3', 't2']]);
});

test('t2934: _checkHeldTrunk — a manual revert by the lead does not end the hold', async () => {
  const { repo, f, r, sha, park } = await heldFixture();
  await park();
  git(repo.dir, ['revert', '--no-edit', '-m', '1', sha]);
  const reverted = f.masterHead();
  await stepRetry(r, f);
  assert.deepStrictEqual([f.masterHead(), f.one('t2').mergeWaiting, holdOf(repo).state, r.scheduled.length], [reverted, 'trunk-held', 'unverified', 1]);
  assert.strictEqual(holdOf(repo).merges[0].sha, sha);
});

test('t2934: a held branch is a wait even while its checkout is dirty or busy with a suite', async () => {
  const { repo, f, park } = await heldFixture();
  fsReal.writeFileSync(pathReal.join(repo.dir, 'left-behind.txt'), 'x');
  plantLock(repo);
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.merge-waiting'), '{"ticket":"t2","at":1}\n');
  await park();
  assert.deepStrictEqual([f.one('t2').mergeWaiting, 'mergeError' in f.one('t2'), waitings(f).length], ['trunk-held', false, 1]);
  assert.strictEqual(mergeMarker(repo), null, 'a merge waiting on a hold does not ask new suites to stand back');
});

test('t2934: a ticket sent back while its merge waits behind a hold is not merged when the hold ends', async () => {
  const { repo, f, r, sha, file, park } = await heldFixture();
  await park();
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => {
    if (t.id !== 't2') return t;
    const { mergeWaiting, ...rest } = t;
    return { ...rest, state: 'open', reworkRound: 1 };
  }));
  await stepRetry(r, f);
  assert.ok(!('mergeWaiting' in f.one('t2')), 'the check does not stamp the row back');
  fsReal.unlinkSync(file);
  await stepRetry(r, f);
  assert.deepStrictEqual([f.masterHead(), f.landed().length, r.scheduled.length], [sha, 0, 0]);
  const { repo: repo2, f: g, park: again } = await heldFixture();
  g.tstore.save(g.team.root, g.tstore.load(g.team.root).map((t) => (t.id === 't2' ? { ...t, state: 'open' } : t)));
  await again();
  assert.deepStrictEqual([mergeSubjects(repo2), waitings(g).length], [['Merge t1'], 0]);
});

test('t2934: a waiting notice that did not reach the lead is sent again at the next check, then not again', async () => {
  const { f, r, park } = await heldFixture();
  const real = f.m._gatedDeliver;
  f.m._gatedDeliver = () => ({ error: 'no such agent "lead"' });
  await park();
  assert.deepStrictEqual([waitings(f).length, f.one('t2').mergeWaitingHold.untold], [0, true]);
  f.m._gatedDeliver = real;
  await stepRetry(r, f);
  await stepRetry(r, f);
  assert.deepStrictEqual([waitings(f).length, 'untold' in f.one('t2').mergeWaitingHold], [1, false]);
});

test('t2934: a ticket sent back while its merge is at the hold, or before its notice got through, is not marked waiting again', async () => {
  const { f, r, park } = await heldFixture();
  const reopen = () => f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => {
    if (t.id !== 't2') return t;
    const { mergeWaiting, mergeWaitingHold, ...rest } = t;
    return { ...rest, state: 'open' };
  }));
  const deliver = f.m._gatedDeliver;
  f.m._gatedDeliver = () => ({ error: 'no such agent "lead"' });
  await park();
  assert.strictEqual(f.one('t2').mergeWaitingHold.untold, true, 'ENTER: the notice is still owed');
  f.m._gatedDeliver = deliver;
  reopen();
  await stepRetry(r, f);
  assert.deepStrictEqual([waitings(f).length, 'mergeWaiting' in f.one('t2')], [0, false]);

  const real = require('../git-worktree');
  let hit = 0;
  const late = await heldFixture({ gitOver: { isMerged: async (...a) => { if (a[2] === 'tl-2') { hit += 1; late.f.tstore.save(late.f.team.root, late.f.tstore.load(late.f.team.root).map((t) => (t.id === 't2' ? { ...t, state: 'open' } : t))); } return real.isMerged(...a); } } });
  await late.park();
  assert.deepStrictEqual([hit, waitings(late.f).length, 'mergeWaiting' in late.f.one('t2'), late.r.scheduled.length], [1, 0, false, 0]);
});

test('t2934: a restart wait keeps the mark of a merge that waits behind a hold', async () => {
  const { f, r, park } = await heldFixture();
  await park();
  const hold = hostHoldFor(f);
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  await park();
  assert.deepStrictEqual([f.one('t2').mergeWaiting, f.one('t2').mergeWaitingHold.ticket], ['trunk-held', 't1']);
  hold.onWaitEvent({ phase: 'dropped' });
  await f.m._mergeChain;
  assert.deepStrictEqual([f.one('t2').mergeWaiting, waitings(f).length, r.scheduled.length], ['trunk-held', 1, 1]);
});

test('t2934: two processes that reach the claim at once make one merge; the other waits, is told not to touch the claim, and merges after it', async () => {
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const real = require('../git-worktree');
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  trunkBranch(repo, 2);
  let open = null;
  let arrived = 0;
  const both = new Promise((res) => { open = res; });
  let merged = null;
  const claimed = new Promise((res) => { merged = res; });
  const arrive = () => { arrived += 1; if (arrived === 2) open(); return both; };
  const one = mkMerge({ repo, gitOver: {
    mergeBase: async (...a) => { await arrive(); return real.mergeBase(...a); },
    mergeNoFf: async (...a) => { merged(); return real.mergeNoFf(...a); },
  } });
  const two = mkMerge({ repo, gitOver: { mergeBase: async (...a) => { await arrive(); await claimed; return real.mergeBase(...a); } }, extraDeps: { mergeHold: testMergeHold({ pid: process.ppid }) }, ticketOver: { id: 't2', worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha } } });
  const retries = [captureRetries(one), captureRetries(two)];
  const suite = one.m._runTicketSuite.bind(one.m);
  let second = null;
  one.m._runTicketSuite = async (...a) => { await second; return suite(...a); };
  const first = one.m._queueAutoMerge(one.team, 't1', LANDED, ACCEPT);
  second = two.m._queueAutoMerge(two.team, 't2', LANDED, ACCEPT);
  await Promise.all([first, second]);
  assert.strictEqual(arrived, 2, 'ENTER: both were past the first check before either claimed');
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t1']);
  assert.deepStrictEqual([one.landed().length, two.one('t2').mergeWaiting, two.esc().length], [1, 'trunk-held', 0]);
  const [told] = waitings(two);
  assert.match(told.body, /a merge onto it was started and has not reported a result \(t1, team team, claimed, held since /);
  assert.match(told.body, new RegExp(`still being made or verified by Clodex process ${process.pid} on test-host, which ends the hold itself on a green run or a revert\\. Without a result by \\S+, \\[agent:task unhold t2\\] <reason> can end it\\.$`));
  assert.deepStrictEqual([retries[0].scheduled.length, retries[1].scheduled.length], [0, 1]);
  await stepRetry(retries[1], two);
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t2', 'Merge t1']);
});

test('t2934: two teams on one trunk wait on one record, from one root and from a linked worktree, and a team on another repository is not delayed', async () => {
  const { repo, f, r, sha } = await heldFixture({}, [2, 3]);
  const beta = { ...f.team, name: 'beta', lead: 'b-lead' };
  f.seat('b-lead');
  const linked = pathReal.join(mkTmpRoot('clodex-merge-linked-'), 'tree');
  git(repo.dir, ['worktree', 'add', '-q', '-b', 'elsewhere', linked]);
  const gamma = { ...f.team, name: 'gamma', lead: 'g-lead', root: linked, trunk: 'master' };
  f.seat('g-lead', linked);
  const t2 = f.one('t2');
  f.tstore.save(linked, [{ ...f.one('t3'), team: 'gamma' }]);
  const other = mkRepo();
  commitOnBranch(other.dir, 'tl-1', 'work.txt', 'the work\n');
  fsReal.mkdirSync(pathReal.join(other.dir, 'scripts'));
  fsReal.mkdirSync(pathReal.join(other.dir, 'node_modules'));
  plantRunner(other, 'green');
  const delta = { ...f.team, name: 'delta', lead: 'd-lead', root: other.dir };
  f.seat('d-lead', other.dir);
  f.tstore.save(other.dir, [{ ...t2, id: 't7', team: 'delta', worktree: { path: pathReal.join(other.dir, 'wt'), branch: 'tl-1', baseSha: other.baseSha }, rounds: [{ round: 1, headSha: git(other.dir, ['rev-parse', 'tl-1']) }] }]);
  const before = fsReal.readFileSync(holdFile(repo), 'utf8');

  f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  f.m._queueAutoMerge(gamma, 't3', LANDED, ACCEPT);
  await f.m._queueAutoMerge(delta, 't7', LANDED, ACCEPT);

  assert.deepStrictEqual([...f.m._mergeTrunkHeld.values()].map((h) => h.waiting.size), [2], 'one record, two waiting teams');
  assert.deepStrictEqual(waitings(f).map((w) => [w.target, /\((t\d+), team (\w+),/.exec(w.body).slice(1), /The lead of team team is lead\./.test(w.body)]),
    [['b-lead', ['t1', 'team'], false], ['g-lead', ['t1', 'team'], false]]);
  assert.strictEqual(f.masterHead(), sha);
  assert.deepStrictEqual([mergeSubjects(other), f.landed().map((l) => l.target), holdOf(other)], [['Merge t7'], ['d-lead'], null], 'the unrelated repository merged, was verified and is free');
  assert.strictEqual(fsReal.readFileSync(holdFile(repo), 'utf8'), before, 'and the record of the held one is untouched');
  assert.strictEqual(r.scheduled.length, 1);
});

test('t2934: a staging branch of a held trunk\'s repository still merges', async () => {
  const { repo, f, sha } = await heldFixture({}, []);
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  git(repo.dir, ['branch', 'stage-1', repo.baseSha]);
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { staging: 'stage-1', mergeError: undefined, mergeHold: undefined, events: [] });
  await f.m._autoMergeTicket(f.team, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual([mergeSubjects(repo, 'stage-1'), f.masterHead(), holdOf(repo).state, waitings(f).length], [['Merge t2'], sha, 'unverified', 0]);
});

test('t2934: _normaliseDeadHold — a claim left by a process that stopped before its merge is unverified at boot, never clear; its ticket is told once, waits, and merges when the record goes', async () => {
  const { repo, f, r, plant } = deadHoldBoot();
  await plant();
  await bootLoop(f);
  await f.m._mergeChain;
  const record = holdOf(repo);
  assert.deepStrictEqual([record.state, record.cause.code, 'owner' in record, 'sha' in record.merges[0]], ['unverified', 'crash', false, false]);
  assert.deepStrictEqual([f.masterHead(), f.one().mergeWaiting, f.esc().length, waitings(f).length], [repo.baseSha, 'trunk-held', 0, 1]);
  assert.ok(waitings(f)[0].body.includes(`Clodex process ${process.pid} on test-host stopped or ran past its deadline after it claimed master and before tl-1 was merged: tl-1 is not on master.`), waitings(f)[0].body);
  assert.ok(waitings(f)[0].body.includes(`Look at ${repo.dir} first: finish or abort a merge left there. [agent:task verify t1] runs the suite on master as it stands`), waitings(f)[0].body);
  assert.deepStrictEqual(f.gated.length, 1, 'one message in all');
  fsReal.unlinkSync(holdFile(repo));
  await stepRetry(r, f);
  assert.deepStrictEqual([mergeSubjects(repo), f.landed().length], [['Merge t1'], 1]);
});

for (const [name, state, waiting] of [['a claim whose merge did land', 'claimed', 'queued'], ['a run cut short', 'verifying', 'merging']]) {
  test(`t2934: ${name} is unverified at boot with its merge named, and the ticket is told once over two boots`, async () => {
    const { repo, f, plant } = deadHoldBoot({ landed: true, state, row: { mergeWaiting: waiting } });
    const key = await plant();
    const sha = f.masterHead();
    await bootLoop(f);
    const record = holdOf(repo);
    assert.deepStrictEqual([record.state, record.cause.code, record.merges[0].sha, record.merges[0].headBefore], ['unverified', 'crash', sha, repo.baseSha]);
    const row = f.one();
    assert.deepStrictEqual([row.mergeError, row.mergeHold, 'mergeWaiting' in row], ['unverified', { ref: 'refs/heads/master', sha, cause: 'crash', since: record.since }, false]);
    const [body] = f.esc().map((e) => e.body);
    assert.match(body, /stopped at: merge: unverified\n/);
    assert.ok(body.includes(`the post-merge suite for merge ${sha.slice(0, 12)} of tl-1 on master did not decide: Clodex process ${process.pid} on test-host stopped or ran past its deadline ${state === 'claimed'
      ? 'after tl-1 was merged and before a post-merge suite reported a result' : 'before it recorded a result for the post-merge suite, so there is none'}`), body);
    assert.ok(body.includes('[agent:task unhold t1] <reason> ends the hold without a run') && !body.includes(key.file), body);
    assert.ok(body.includes(`\`git -C ${repo.dir} revert -m 1 ${sha.slice(0, 12)}\``), body);
    await bootLoop(f);
    assert.deepStrictEqual([f.gated.length, f.masterHead()], [1, sha], 'the second boot says nothing and runs nothing');
    assert.deepStrictEqual(holdOf(repo), record);
  });
}

test('t2934: an unverified hold survives a relaunch untouched: no run, no second notice, and the merge behind it waits on', async () => {
  const { repo, f, r, sha, file, park } = await heldFixture({ bootTeams: true });
  await park();
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => ({ ...t, verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined })));
  assert.deepStrictEqual([f.esc().length, waitings(f).length], [1, 1], 'ENTER: both leads were told before the relaunch');
  const bytes = fsReal.readFileSync(file, 'utf8');
  f.m._mergeTrunkHeld = new Map();
  r.scheduled.length = 0;
  let suites = 0;
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = (...a) => { suites += 1; return real(...a); };
  await bootLoop(f);
  await f.m._mergeChain;
  assert.deepStrictEqual([fsReal.readFileSync(file, 'utf8') === bytes, suites, f.masterHead(), f.one().mergeError], [true, 0, sha, 'unverified']);
  assert.deepStrictEqual([f.one('t2').mergeWaiting, f.esc().length, waitings(f).length], ['trunk-held', 1, 1]);
  plantRunner(repo, 'green');
  fsReal.unlinkSync(file);
  await stepRetry(r, f);
  assert.deepStrictEqual([mergeSubjects(repo), suites], [['Merge t2', 'Merge t1'], 1]);
});

for (const [name, hostId] of [['another host', 'box-id'], ['a record from before host ids', undefined]]) {
  test(`t2934: at boot a hold of ${name} is left alone until its deadline, then it is unverified and its ticket is told once`, async () => {
    const { repo, f, r, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, over: { hostId } });
    const key = await plant();
    const bytes = fsReal.readFileSync(key.file, 'utf8');
    await bootLoop(f);
    assert.deepStrictEqual([fsReal.readFileSync(key.file, 'utf8') === bytes, f.gated.length, f.one().mergeWaiting, r.scheduled.length], [true, 0, 'merging', 1]);
    await stepRetry(r, f);
    assert.deepStrictEqual([holdOf(repo).state, f.gated.length, r.scheduled.length], ['verifying', 0, 1], 'ENTER: a check before the deadline changes nothing');
    const record = holdOf(repo);
    fsReal.writeFileSync(key.file, JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
    await stepRetry(r, f);
    assert.deepStrictEqual([holdOf(repo).state, f.esc().length, f.one().mergeError, f.gated.length, r.scheduled.length], ['unverified', 1, 'unverified', 1, 0]);
  });
}

test('t2934: a record that cannot be read is a hold at boot and at the gate, and is left as it is', async () => {
  const { repo, f, r } = deadHoldBoot();
  fsReal.mkdirSync(pathReal.dirname(holdFile(repo)), { recursive: true });
  fsReal.writeFileSync(holdFile(repo), '{"v":1,"sta');
  await bootLoop(f);
  await f.m._mergeChain;
  assert.deepStrictEqual([f.masterHead(), f.one().mergeWaiting, fsReal.readFileSync(holdFile(repo), 'utf8')], [repo.baseSha, 'trunk-held', '{"v":1,"sta']);
  assert.match(waitings(f)[0].body, /its merge-hold record cannot be read \(.+\), which counts as held\..*The record does not say which merge it was for: check master yourself, then \[agent:task unhold t1\] <reason> ends the hold\.$/);
  await stepRetry(r, f);
  assert.deepStrictEqual([waitings(f).length, f.masterHead(), r.scheduled.length], [1, repo.baseSha, 1]);
});

test('t2934: _tellStaleHold — a dead hold whose ticket was sent back tells that ticket\'s lead and leaves the row alone', async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { state: 'open', mergeWaiting: undefined } });
  await plant();
  await bootLoop(f);
  assert.deepStrictEqual([holdOf(repo).state, f.one().mergeError, f.gated.length, f.gated[0].target], ['unverified', undefined, 1, 'lead']);
  assert.match(f.gated[0].body, /^\[ticket t1 MERGE HOLD\] merges onto master are held for t1: .*The ticket itself is open and was left as it is\. The loop now runs the suite on master again by itself, once, .*\. \[agent:task verify t1\] runs the suite on master as it stands/);
});

test('t2934: _heldTeam — a dead hold of a team with the same name on another root is unverified, and nobody here is told', async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { state: 'open', mergeWaiting: undefined }, entry: { teamRoot: '/elsewhere' } });
  await plant();
  await bootLoop(f);
  assert.deepStrictEqual([holdOf(repo).state, f.gated.length], ['unverified', 0]);
  assert.ok(f.logs.some((l) => /names t1 of team team, which this Clodex does not run/.test(l.msg)));
});

test('t2934: _currentHold — a merge that meets a hold whose owner died marks it unverified, tells the ticket it names, and waits', async () => {
  const { repo, f, r, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' } });
  await plant();
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { mergeWaiting: 'queued' });
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual([holdOf(repo).state, f.one('t1').mergeError, f.one('t2').mergeWaiting], ['unverified', 'unverified', 'trunk-held']);
  assert.deepStrictEqual(f.gated.map((g) => /^\[ticket (\S+ [A-Z ]+)\]/.exec(g.body)[1]), ['t1 ESCALATED', 't2 MERGE WAITING']);
  assert.strictEqual(r.scheduled.length, 1);
});

test('t2934: _requeueOneWaiting — a row left at merging by a stop between the record and the row is told from the record, and one already told is only cleared', async () => {
  for (const [mergeError, told] of [[undefined, 1], ['unverified', 0]]) {
    const { repo, f, plant, past } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging', mergeError } });
    const key = await plant();
    past.update(key, (x) => ({ ...x, state: 'unverified', cause: { code: 'timeout', detail: 'it was killed at its limit' } }));
    await bootLoop(f);
    assert.deepStrictEqual([f.esc().length, f.one().mergeError, 'mergeWaiting' in f.one(), holdOf(repo).cause.code], [told, 'unverified', false, 'timeout']);
    if (told) assert.match(f.esc()[0].body, /did not decide: it was killed at its limit\n/);
  }
});
