'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');

const { createSessionManager } = require('../session-manager');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, SUITE_STUBS, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, bootLoop, addMergeTicket, topoSubjects,
} = require('./lib/ticket-auto-merge-fixture');

const SEL_ONE = { ok: true, base: null, files: ['test/a.test.js'], changed: [], bySubject: ['test/a.test.js'], scanners: [], counts: '1 files: 0 changed, 1 by subject, 0 scanners', locked: false };
const SEL_NONE = { ...SEL_ONE, files: [], bySubject: [], counts: '0 files: 0 changed, 0 by subject, 0 scanners' };
const roundOne = () => ({ round: 1, report: 'r', reportedBy: 'team-hand', reportedAt: Date.now(), verdict: null, mustFix: null, reviewedAt: null, verdictFile: null, diffFile: null, deltaFile: null, headSha: null });

function stagingVerifyFixture({ sel = SEL_ONE, onSuite = null, stub = SUITE_STUBS.green } = {}) {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-2', 'trunk.txt', 'trunk work\n');
  const wt = pathReal.join(repo.dir, 'wt');
  const wt2 = pathReal.join(repo.dir, 'wt2');
  for (const [dir, branch] of [[wt, 'tl-1'], [wt2, 'tl-2']]) {
    git(repo.dir, ['worktree', 'add', '-q', dir, branch]);
    fsReal.mkdirSync(pathReal.join(dir, 'scripts'), { recursive: true });
    fsReal.writeFileSync(pathReal.join(dir, 'scripts', 'run-tests.js'), stub);
  }
  const children = [];
  const cp = require('node:child_process');
  const spy = (fn) => (...a) => {
    const argv = [a[0], ...(Array.isArray(a[1]) ? a[1] : [])];
    children.push(argv);
    if (onSuite && argv.some((x) => String(x).endsWith('run-tests.js'))) onSuite(argv);
    return cp[fn](...a);
  };
  const childProcess = { ...cp };
  for (const fn of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) childProcess[fn] = spy(fn);
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1', loopStep: 'verify', rounds: [roundOne()] }, extraDeps: { selectOwnTests: () => (typeof sel === 'function' ? sel() : sel), childProcess } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  const all = f.tstore.load(f.team.root);
  const { staging, ...first } = all[0];
  all.push({ ...first, id: 't2', worktree: { path: wt2, branch: 'tl-2', baseSha: repo.baseSha }, rounds: [roundOne()] });
  f.tstore.save(f.team.root, all);
  const runLoop = async (id) => {
    await f.m._runTicketLoop(f.team, id);
    await new Promise((r) => setImmediate(r));
    await f.m._mergeChain;
  };
  let release = null;
  const holdChain = () => { f.m._mergeChain = new Promise((r) => { release = r; }); };
  const releaseChain = async () => { release(); await new Promise((r) => setImmediate(r)); await f.m._mergeChain; };
  const suites = () => children.filter((a) => a.some((x) => String(x).endsWith('run-tests.js')));
  return { repo, f, wt, wt2, children, suites, runLoop, holdChain, releaseChain, runner: (dir) => pathReal.join(dir, 'scripts', 'run-tests.js') };
}

test('t2631: a staging ticket and a trunk ticket closed in one fixture: only the trunk one is reviewed and suite-checked after its merge', async () => {
  const s = stagingVerifyFixture();
  await s.runLoop('t1');
  const staged = { created: s.f.created.length, suites: s.suites() };
  s.children.length = 0;
  await s.runLoop('t2');
  const rec = s.f.persistence.list().find((e) => e.reviewTicket === 't2');
  assert.ok(rec, 'ENTER: the trunk ticket reserved a reviewer');
  s.f.m._handleReviewDone(s.f.seat(rec.name), ACCEPT);
  await s.f.m._mergeChain;

  assert.deepStrictEqual(s.f.esc(), []);
  assert.deepStrictEqual(staged, { created: 0, suites: [[process.execPath, s.runner(s.wt), '--reporter=dot', 'test/a.test.js']] });
  assert.deepStrictEqual([s.f.created.length - staged.created, s.suites().length], [1, 2]);
  assert.deepStrictEqual(s.suites().map((a) => a[1]), [s.runner(s.wt2), s.runner(s.repo.dir)]);
  assert.deepStrictEqual(topoSubjects(s.repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base']);
  assert.deepStrictEqual(topoSubjects(s.repo, 'master'), ['Merge t2: make the widget reentrant — tasks/merge-fixture', 'work on trunk.txt', 'base']);
});

test('t2631: _landUnreviewedAccept, through _saveRoundVerdict, stamps the staging ticket an unreviewed ACCEPT queued for merge, its round carrying the verified tip', async () => {
  const s = stagingVerifyFixture();
  const tip = git(s.repo.dir, ['rev-parse', 'tl-1']);
  s.holdChain();
  await s.f.m._runTicketLoop(s.f.team, 't1');
  const pick = (t) => ({ verdict: t.verdict, mustFix: t.mustFix, unreviewed: t.unreviewed, mergeWaiting: t.mergeWaiting, round: { unreviewed: t.rounds[0].unreviewed, headSha: t.rounds[0].headSha, verdict: t.rounds[0].verdict } });
  assert.deepStrictEqual(pick(s.f.one()), { verdict: 'ACCEPT', mustFix: 0, unreviewed: true, mergeWaiting: 'queued', round: { unreviewed: true, headSha: tip, verdict: 'ACCEPT' } });
  await s.releaseChain();
  assert.deepStrictEqual(pick(s.f.one()), { verdict: 'ACCEPT', mustFix: 0, unreviewed: true, mergeWaiting: undefined, round: { unreviewed: true, headSha: tip, verdict: 'ACCEPT' } });
  assert.strictEqual(git(s.repo.dir, ['rev-parse', 'stage-1^2']), tip, 'ENTER: the verified tip is what merged');
});

test('t2631: a commit landing on the staging ticket branch after verify read its tip is refused at tip-not-reviewed, nothing merged', async () => {
  let wt = null;
  const s = stagingVerifyFixture({ onSuite: () => { git(wt, ['commit', '-q', '--allow-empty', '-m', 'late']); } });
  wt = s.wt;
  await s.runLoop('t1');
  assert.deepStrictEqual(s.f.esc().map((e) => e.body.split('\n')[0]), ['[ticket t1 ESCALATED] the loop stopped at: merge: tip-not-reviewed']);
  assert.strictEqual(git(s.repo.dir, ['rev-parse', 'stage-1']), s.repo.baseSha, 'stage-1 did not move');
});

test('t2631: a commit landing during a red first run is refused at tip-not-reviewed after a green re-measure, nothing merged', async () => {
  let wt = null;
  let runs = 0;
  const s = stagingVerifyFixture({ stub: SUITE_STUBS.red, onSuite: () => {
    runs += 1;
    if (runs === 1) git(wt, ['commit', '-q', '--allow-empty', '-m', 'late']);
    else fsReal.writeFileSync(pathReal.join(wt, 'scripts', 'run-tests.js'), SUITE_STUBS.green);
  } });
  wt = s.wt;
  await s.runLoop('t1');
  assert.strictEqual(s.suites().length, 2, 'ENTER: the red first run was re-measured');
  assert.deepStrictEqual(s.f.esc().map((e) => e.body.split('\n')[0]), ['[ticket t1 ESCALATED] the loop stopped at: merge: tip-not-reviewed']);
  assert.strictEqual(git(s.repo.dir, ['rev-parse', 'stage-1']), s.repo.baseSha, 'stage-1 did not move');
});

test('t2631: a zero-files staging ticket merges with no child process at all', async () => {
  const s = stagingVerifyFixture({ sel: SEL_NONE });
  await s.runLoop('t1');
  assert.deepStrictEqual([s.f.esc(), s.children, s.f.created.length], [[], [], 0]);
  assert.deepStrictEqual(topoSubjects(s.repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base']);
});

test('t2631: the MERGED notice of a staging ticket says no cold review and no suite ran after the merge', async () => {
  const s = stagingVerifyFixture();
  await s.runLoop('t1');
  const sha = git(s.repo.dir, ['rev-parse', 'stage-1']);
  const notes = s.f.landed();
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].body, [
    `[ticket t1 MERGED] tl-1 → stage-1 as ${sha}`,
    '',
    'Step owed: `[agent:task accept t1]` — alone in a reply, no tool call beside it. The loop could not close it out: merged into stage-1; team-hand was LEFT RUNNING and its worktree KEPT — no record marks it a one-shot ticket seat, so acceptance does not retire it or touch its checkout; '
      + `branch tl-1 could NOT be deleted (tl-1 is checked out at ${fsReal.realpathSync(s.wt)}).`,
    '',
    'No cold review and no suite on stage-1 after the merge: staging tickets are checked when the branch is.',
    'This repo has no CHANGELOG.md at its root — no entry is owed.',
    'Nothing was torn down: the worktree and the branch are still there. [agent:task accept t1] retires them when you are ready.',
  ].join('\n'));
});

test('t2631: a lead reject of the unreviewed ACCEPT reopens the ticket and its queued merge does not run', async () => {
  const s = stagingVerifyFixture();
  s.holdChain();
  await s.f.m._runTicketLoop(s.f.team, 't1');
  assert.deepStrictEqual([s.f.one().verdict, s.f.one().unreviewed, s.f.one().mergeWaiting], ['ACCEPT', true, 'queued'], 'ENTER: the unreviewed ACCEPT is queued');
  const replies = [];
  s.f.m._taskReject(s.f.m.sessions.get('lead'), s.f.team, { id: 't1', body: 'not this way' }, (msg) => replies.push(msg));
  await s.releaseChain();
  assert.match(replies.join('\n'), /reopened \(rework\)/);
  assert.deepStrictEqual([s.f.one().state, s.f.one().reworkRound, s.f.one().mergeWaiting, s.f.landed().length], ['open', 1, undefined, 0]);
  assert.strictEqual(git(s.repo.dir, ['rev-parse', 'stage-1']), s.repo.baseSha, 'stage-1 did not move');
});

test('t2631: at boot a queued unreviewed staging merge is requeued and lands with no verdict file', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  const tip = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, bootTeams: true, ticketOver: {
    staging: 'stage-1', verdict: 'ACCEPT', mustFix: 0, unreviewed: true, mergeWaiting: 'queued', reviewRound: 1, loopStep: undefined,
    rounds: [{ ...roundOne(), verdict: 'ACCEPT', mustFix: 0, unreviewed: true, headSha: tip }],
  } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  const texts = [];
  const queue = f.m._queueAutoMerge.bind(f.m);
  f.m._queueAutoMerge = (team, id, landedOn, text, retry) => { texts.push(text); return queue(team, id, landedOn, text, retry); };

  await bootLoop(f);
  await f.m._mergeChain;

  assert.deepStrictEqual([texts, f.esc()], [['VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n'], []]);
  assert.strictEqual(git(repo.dir, ['rev-parse', 'stage-1^2']), tip);
  assert.strictEqual(f.landed().length, 1);
});

test('t2631: task list marks the unreviewed staging row and not the reviewed trunk row', async () => {
  const s = stagingVerifyFixture();
  s.holdChain();
  await s.f.m._runTicketLoop(s.f.team, 't1');
  const rows = s.f.m._taskListText(s.f.team, 'done', s.f.one().openedAt).split('\n').filter((l) => /^t\d /.test(l));
  assert.deepStrictEqual(rows, ['t1 [done] [staging] [unreviewed] hand 0s — (untitled) (merge waiting: queued)', 't2 [done] hand 0s — (untitled)']);
  await s.releaseChain();
});

test('t2631: a commit landing after the diff but before the own-scope run started is the tip the run verified, and it merges', async () => {
  let wt = null;
  let late = null;
  const s = stagingVerifyFixture({ sel: () => { git(wt, ['commit', '-q', '--allow-empty', '-m', 'before the run']); late = git(wt, ['rev-parse', 'HEAD']); return SEL_ONE; } });
  wt = s.wt;
  await s.runLoop('t1');
  assert.deepStrictEqual([s.f.esc(), s.f.one().rounds[0].headSha], [[], late]);
  assert.strictEqual(git(s.repo.dir, ['rev-parse', 'stage-1^2']), late);
});

const CHECK_NOW = Date.parse('2026-12-07T10:00:00.000Z');

async function checkFixture({ suite = 'green', rootSuite = 'green', premint = true, onSpawn = null, bootTeams = false } = {}) {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-2', 'trunk.txt', 'trunk work\n');
  const spawned = [];
  const reverts = [];
  const cp = require('node:child_process');
  const childProcess = {
    ...cp,
    spawn: (...a) => {
      if (String((a[1] || [])[0]).endsWith('run-tests.js')) {
        spawned.push({ runner: a[1][0], cwd: a[2].cwd, kind: a[2].env.CLODEX_SUITE_KIND, merge: a[2].env.CLODEX_TEST_LOCK_MERGE, lockDir: a[2].env.CLODEX_TEST_LOCK_DIR });
        if (onSpawn) onSpawn();
      }
      return cp.spawn(...a);
    },
  };
  const realGit = require('../git-worktree');
  const teamsDir = mkTmpRoot('clodex-check-teams-');
  const f = mkMerge({
    repo, suite: rootSuite, ticketOver: { staging: 'stage-1', unreviewed: true },
    gitOver: { revertCommit: (dir, sha) => { reverts.push(sha); return realGit.revertCommit(dir, sha); } },
    bootTeams, extraDeps: { teamsDir, childProcess },
  });
  f.team.trunk = 'master';
  f.team.staging = 'stage-1';
  f.team.worktrees = 'in-root';
  f.m._stagingCheckNow = () => CHECK_NOW;
  const tree = pathReal.join(repo.dir, '.clodex-wt', 'staging-stage-1');
  if (premint) {
    assert.strictEqual((await f.m._stagingMergeDir(f.team, 'stage-1')).dir, tree);
    fsReal.mkdirSync(pathReal.join(tree, 'scripts'), { recursive: true });
    fsReal.writeFileSync(pathReal.join(tree, 'scripts', 'run-tests.js'), SUITE_STUBS[suite]);
  }
  const ask = async () => { const out = []; await f.m._handleTeamStaging(f.team, { branch: 'check' }, (t) => out.push(t)); return out; };
  const told = () => f.gated.filter((x) => x.sender === 'ticket-loop' && x.body.startsWith('[staging check]')).map((x) => x.body);
  const recordFile = pathReal.join(teamsDir, 'team', 'staging-check.json');
  const record = () => JSON.parse(fsReal.readFileSync(recordFile, 'utf8'));
  const tip = () => git(repo.dir, ['rev-parse', 'stage-1']);
  return { repo, f, tree, spawned, reverts, ask, told, record, recordFile, tip, teamsDir };
}

test('staging check on a green tip: queued reply, one ticket-loop message, the stored record, one suite in the staging checkout, the tip unchanged', async () => {
  const c = await checkFixture();
  const tip = c.tip();
  assert.ok(c.tree.endsWith(pathReal.join('.clodex-wt', 'staging-stage-1')));

  assert.deepStrictEqual(await c.ask(), [`staging check of stage-1 at ${tip.slice(0, 12)} queued`]);
  await c.f.m._mergeChain;

  assert.deepStrictEqual(c.told(), [`[staging check] stage-1 at ${tip.slice(0, 12)}: green — 5/5 passing, 0 failing (exit 0)`]);
  assert.deepStrictEqual(c.record(), { branch: 'stage-1', sha: tip, outcome: 'green', summary: '5/5 passing, 0 failing (exit 0)', at: '2026-12-07T10:00:00.000Z' });
  assert.deepStrictEqual(c.spawned, [{ runner: pathReal.join(c.tree, 'scripts', 'run-tests.js'), cwd: c.tree, kind: 'staging-check', merge: '1', lockDir: pathReal.join(c.repo.dir, '.test-digest.lock') }]);
  assert.strictEqual(c.tip(), tip, 'the check moved nothing');
  assert.deepStrictEqual([c.f.m.inFlightMerges(), c.f.esc()], [[], []]);
});

test('t2922: a staging check whose box run is undecided is announced with its own next line and no do-not-commit line', async () => {
  const c = await checkFixture();
  c.f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  c.f.m._runnerPeerStatus = () => null;
  await c.ask();
  await c.f.m._mergeChain;
  assert.strictEqual(c.spawned.length, 1, 'ENTER: the check ran at home');
  const told = c.told();
  assert.strictEqual(told.length, 2, 'the notice, then the result');
  assert.strictEqual(told[0].replace(/ at \d{4}-\d\d-\d\dT[\d:.]+Z, \d+ min /, ' at <at>, <n> min '),
    '[staging check] the runner did not decide the staging check suite (runner unreachable) at <at>, <n> min after the attempt began: no suite client on this node.\n'
    + `The full suite now runs on this host in ${c.tree}, limit 111 min. Its result, or a kill at the 111 min limit, is reported to you; nothing is reverted.`);
  assert.match(told[1], /green/);
});

test('staging check on a red tip: failing lines and the preserved output in the message, record red, nothing reverted — while a red trunk post-merge in the same fixture does revert', async () => {
  const c = await checkFixture({ suite: 'red', rootSuite: 'red' });
  const tip = c.tip();
  assert.deepStrictEqual(await c.ask(), [`staging check of stage-1 at ${tip.slice(0, 12)} queued`]);
  await c.f.m._mergeChain;

  const told = c.told();
  assert.strictEqual(told.length, 1);
  const kept = /\nFull output preserved at (.+)$/.exec(told[0]);
  assert.ok(kept, told[0]);
  const store = pathReal.join(require('../clodex-paths').projectDirFor(c.f.home, c.repo.dir), 'tasks', 'staging-stage-1');
  assert.strictEqual(pathReal.dirname(kept[1]), store);
  assert.match(pathReal.basename(kept[1]), /^suite-failure-staging-check-\d{4}-.*\.txt$/);
  assert.deepStrictEqual(told[0], [
    `[staging check] stage-1 at ${tip.slice(0, 12)}: red — 3/5 passing, 2 failing (exit 1)`,
    'FAILING: the merge broke this; and this one too',
    `Full output preserved at ${kept[1]}`,
  ].join('\n'));
  assert.match(fsReal.readFileSync(kept[1], 'utf8'), /✖ the merge broke this/);
  assert.deepStrictEqual(c.record(), { branch: 'stage-1', sha: tip, outcome: 'red', summary: '3/5 passing, 2 failing (exit 1)', at: '2026-12-07T10:00:00.000Z' });
  assert.deepStrictEqual([c.tip(), c.reverts], [tip, []]);

  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { unreviewed: undefined });
  await c.f.m._autoMergeTicket(c.f.team, 't2', LANDED, ACCEPT);
  assert.strictEqual(c.reverts.length, 1, 'the trunk ticket\'s red post-merge suite reverted its merge');
});

test('staging check asked twice back to back runs once; asked while it runs, the reply names the sha it reads', async () => {
  let during = null;
  const c = await checkFixture({ onSpawn: () => { during = c.ask(); } });
  const tip = c.tip();
  const [a, b] = await Promise.all([c.ask(), c.ask()]);
  assert.deepStrictEqual([a, b], [
    [`staging check of stage-1 at ${tip.slice(0, 12)} queued`],
    [`staging check of stage-1 already waiting — it reads the tip when it starts (now ${tip.slice(0, 12)}); not queued again`],
  ]);
  await c.f.m._mergeChain;
  assert.deepStrictEqual(await during, [`staging check of stage-1 already running at ${tip.slice(0, 12)} — not queued again`]);
  assert.deepStrictEqual([c.spawned.length, c.told().length], [1, 1]);
});

test('staging check asked while a staging merge is in flight runs after it and reads the post-merge tip', async () => {
  const c = await checkFixture();
  const before = c.tip();
  const work = git(c.repo.dir, ['rev-parse', 'tl-1']);
  let release = null;
  c.f.m._mergeChain = new Promise((r) => { release = r; });
  const merge = c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT);
  assert.deepStrictEqual(await c.ask(), [`staging check of stage-1 at ${before.slice(0, 12)} queued`]);
  assert.deepStrictEqual(c.f.m.inFlightMerges(), ['ticket t1 auto-merge and its post-merge suite (team team)', 'staging check of stage-1 queued behind it (team team)']);
  release();
  await merge;
  await c.f.m._mergeChain;

  const after = c.tip();
  assert.notStrictEqual(after, before, 'ENTER: the merge moved stage-1');
  assert.strictEqual(git(c.repo.dir, ['rev-parse', 'stage-1^2']), work);
  assert.deepStrictEqual(c.told(), [`[staging check] stage-1 at ${after.slice(0, 12)}: green — 5/5 passing, 0 failing (exit 0)`]);
  assert.strictEqual(c.record().sha, after);
});

test('staging check refusals: no staging branch, a checkout git will not make, a dirty staging checkout', async () => {
  const none = await checkFixture();
  delete none.f.team.staging;
  assert.deepStrictEqual(await none.ask(), ['error: staging of team: none set — [agent:team staging <branch>] sets the branch a check runs on']);

  const foreign = await checkFixture({ premint: false });
  const fw = pathReal.join(mkTmpRoot('clodex-check-foreign-'), 'fw');
  git(foreign.repo.dir, ['worktree', 'add', '-q', fw, 'stage-1']);
  let refusal = null;
  try { execFileSync('git', ['-C', foreign.repo.dir, 'worktree', 'add', foreign.tree, 'stage-1'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: 'pipe' }); } catch (e) { refusal = String(e.stderr).trim(); }
  assert.ok(refusal, 'ENTER: git refuses a second checkout of stage-1');
  assert.deepStrictEqual(await foreign.ask(), [`error: the checkout of the staging branch stage-1 at ${foreign.tree} could not be prepared: ${refusal}`]);

  const dirty = await checkFixture();
  fsReal.writeFileSync(pathReal.join(dirty.tree, 'scratch.txt'), 'x\n');
  assert.deepStrictEqual(await dirty.ask(), [`error: the staging checkout ${dirty.tree} has uncommitted changes, so a suite there would not measure stage-1`]);

  for (const c of [none, foreign, dirty]) {
    await c.f.m._mergeChain;
    assert.deepStrictEqual([c.spawned, c.told(), fsReal.existsSync(c.recordFile)], [[], [], false]);
  }
});

test('bare [agent:team staging] counts commits ahead of the trunk, the unreviewed merges among them, and the last check', async () => {
  const c = await checkFixture({ premint: false });
  const { repo, f } = c;
  const a = git(repo.dir, ['rev-parse', 'tl-1']);
  const b = git(repo.dir, ['rev-parse', 'tl-2']);
  git(repo.dir, ['merge', '-q', '--ff-only', 'tl-2']);
  git(repo.dir, ['checkout', '-q', 'stage-1']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1', 'tl-1']);
  const m1 = git(repo.dir, ['rev-parse', 'HEAD']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t2', 'tl-2']);
  git(repo.dir, ['checkout', '-q', 'master']);
  const row = (id, over) => ({ id, state: 'done', staging: 'stage-1', unreviewed: true, rounds: [{ round: 1, headSha: a }], ...over });
  f.tstore.save(repo.dir, [
    row('t1'),
    row('t2', { rounds: [{ round: 1, headSha: b }] }),
    row('t3', { staging: 'stage-2' }),
    row('t4', { unreviewed: undefined }),
    row('t5', { rounds: [{ round: 1, headSha: git(repo.dir, ['rev-parse', 'master~1']) }] }),
    row('t6', { team: 'other' }),
  ]);
  const status = async (m = f.m) => { const out = []; await m._handleTeamStaging(f.team, { branch: null }, (t) => out.push(t)); return out[0].split('\n').slice(1); };

  assert.deepStrictEqual(await status(), ['3 commits ahead of master, 2 of them merges of unreviewed tickets (t1, t2)', 'last full check: never run']);
  f.m._writeStagingCheck(f.team, { branch: 'stage-1', sha: m1, outcome: 'green', summary: '5/5 passing, 0 failing (exit 0)', at: '2026-12-07T08:00:00.000Z' });
  assert.deepStrictEqual(await status(), ['3 commits ahead of master, 2 of them merges of unreviewed tickets (t1, t2)', `last full check: green at ${m1.slice(0, 12)}, 2 commits ago, 2h ago`]);
  f.m._writeStagingCheck(f.team, { branch: 'stage-1', sha: b, outcome: 'red', summary: 'x', at: '2026-12-07T09:30:00.000Z' });
  assert.deepStrictEqual((await status())[1], `last full check: red at ${b.slice(0, 12)}, 3 commits ago, 30m ago`);
  const gone = commitOnBranch(repo.dir, 'tl-1', 'gone.txt', 'gone\n');
  f.m._writeStagingCheck(f.team, { branch: 'stage-1', sha: gone, outcome: 'green', summary: 'x', at: '2026-12-07T09:59:00.000Z' });
  assert.deepStrictEqual((await status())[1], `last full check: green at ${gone.slice(0, 12)}, on a commit no longer in the branch, 1m ago`);
});

test('the staging check record written by one manager is read by a fresh one', async () => {
  const c = await checkFixture();
  const tip = c.tip();
  await c.ask();
  await c.f.m._mergeChain;
  const SessionManager = createSessionManager(c.f.deps);
  const fresh = new SessionManager();
  fresh._stagingCheckNow = () => CHECK_NOW + 3 * 3600_000;
  assert.deepStrictEqual(fresh._readStagingCheck(c.f.team), { branch: 'stage-1', sha: tip, outcome: 'green', summary: '5/5 passing, 0 failing (exit 0)', at: '2026-12-07T10:00:00.000Z' });
  const out = [];
  await fresh._handleTeamStaging(c.f.team, { branch: null }, (t) => out.push(t));
  assert.strictEqual(out[0].split('\n').pop(), `last full check: green at ${tip.slice(0, 12)}, the current tip, 3h ago`);
});

test('an unreviewed staging merge says so in its commit message; a reviewed trunk merge in the same fixture keeps rounds and verdict', async () => {
  const c = await checkFixture();
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { unreviewed: undefined });
  await c.f.m._autoMergeTicket(c.f.team, 't1', LANDED, ACCEPT);
  await c.f.m._autoMergeTicket(c.f.team, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual(c.f.esc(), []);
  assert.strictEqual(git(c.repo.dir, ['log', '-1', '--format=%B', 'stage-1']),
    'Merge t1: make the widget reentrant — tasks/merge-fixture\n\nBranch: tl-1\nUnreviewed staging merge: own-scope tests only.');
  assert.strictEqual(git(c.repo.dir, ['log', '-1', '--format=%B', 'master']),
    'Merge t2: make the widget reentrant — tasks/merge-fixture\n\nBranch: tl-2\nReview rounds: 1\nVerdict: ACCEPT (auto-merged by the ticket loop)');
});

async function promoteFixture({ verify = 'green', plant = true } = {}) {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  git(repo.dir, ['branch', 'tl-2']);
  const one = commitOnBranch(repo.dir, 'tl-1', 'one.txt', 'one\n');
  const two = commitOnBranch(repo.dir, 'tl-2', 'two.txt', 'two\n');
  const shared = commitOnBranch(repo.dir, 'master', 'shared.txt', 'shared\n');
  git(repo.dir, ['checkout', '-q', 'stage-1']);
  git(repo.dir, ['merge', '-q', '--ff-only', 'master']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1', 'tl-1']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t2', 'tl-2']);
  git(repo.dir, ['checkout', '-q', 'master']);
  const children = [];
  const cp = require('node:child_process');
  const childProcess = { ...cp };
  for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    childProcess[fn] = (...a) => { children.push([a[0], ...(Array.isArray(a[1]) ? a[1] : [])]); return cp[fn](...a); };
  }
  const teamsDir = mkTmpRoot('clodex-promote-teams-');
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1', unreviewed: true, rounds: [{ round: 1, headSha: one }] }, extraDeps: { teamsDir, childProcess } });
  const board = f.tstore.load(f.team.root);
  board.push({ ...board[0], id: 't2', worktree: { path: pathReal.join(repo.dir, 'wt2'), branch: 'tl-2', baseSha: repo.baseSha }, rounds: [{ round: 1, headSha: two }] });
  f.tstore.save(f.team.root, board);
  f.team.trunk = 'master';
  f.team.staging = 'stage-1';
  f.team.worktrees = 'in-root';
  const loops = [];
  const orig = f.m._runTicketLoop.bind(f.m);
  f.m._runTicketLoop = (team, id) => {
    const t = f.one(id);
    if (plant && t && t.promotion) {
      fsReal.mkdirSync(pathReal.join(t.worktree.path, 'scripts'), { recursive: true });
      fsReal.writeFileSync(pathReal.join(t.worktree.path, 'scripts', 'run-tests.js'), SUITE_STUBS[verify]);
    }
    const p = orig(team, id);
    loops.push(p);
    return p;
  };
  const promote = async () => { const out = []; await f.m._handleTeamStaging(f.team, { branch: 'promote' }, (t) => out.push(t)); return out; };
  const settle = async () => { await Promise.all(loops); await new Promise((r) => setImmediate(r)); await f.m._mergeChain; await f.m._promotionTeardown; };
  const suites = () => children.filter((a) => a.some((x) => String(x).endsWith('run-tests.js')));
  const branchExists = (b) => git(repo.dir, ['branch', '--list', b]) !== '';
  const review = (id, verdict) => {
    const rec = f.persistence.list().find((e) => e.reviewTicket === id);
    assert.ok(rec, `ENTER: a reviewer was reserved for ${id}`);
    f.m._handleReviewDone(f.seat(rec.name), verdict);
  };
  const tip = () => git(repo.dir, ['rev-parse', 'stage-1']);
  return { repo, f, shared, one, two, promote, settle, suites, branchExists, review, tip, teamsDir, toLead: () => f.gated.filter((x) => x.sender === 'ticket-loop').map((x) => x.body) };
}

test('t2633: a promotion freezes the staging tip, runs the full suite, a cold review of base..HEAD, and merges the tip into the trunk', async () => {
  const p = await promoteFixture();
  const { f, repo } = p;
  const T = p.tip();
  const B = p.shared;
  const branch = `promote-${T.slice(0, 12)}`;
  const tree = pathReal.join(repo.dir, '.clodex-wt', branch);
  const masterBefore = f.masterHead();

  assert.deepStrictEqual(await p.promote(), [`promotion of stage-1 at ${T.slice(0, 12)} filed as t3: 4 commits since ${B.slice(0, 12)}; verify, review and merge follow`]);
  const filed = f.one('t3');
  assert.deepStrictEqual(filed.promotion, { staging: 'stage-1', tip: T, base: B });
  assert.deepStrictEqual(filed.worktree, { path: tree, branch, baseSha: B, baseBranch: 'master' });
  assert.strictEqual(filed.title, 'Promote stage-1 into master: 4 commits, 2 unreviewed merges (t1, t2)');
  assert.strictEqual(filed.assignee, 'lead');
  assert.strictEqual(filed.report, `Promotion of stage-1 at ${T.slice(0, 12)}; range ${B.slice(0, 12)}..${T.slice(0, 12)}.`);
  assert.ok(!('staging' in filed), 'a promotion merges into the trunk, so it carries no staging stamp');
  await p.settle();

  assert.deepStrictEqual(p.suites()[0], [process.execPath, pathReal.join(tree, 'scripts', 'run-tests.js'), '--reporter=dot'], 'the verify run is the full suite');
  assert.strictEqual(f.created.length, 1, 'one cold reviewer');
  assert.ok(f.created[0].systemPrompt.includes(`REVIEW RANGE: ${B}..HEAD on branch ${branch}.`), f.created[0].systemPrompt);
  p.review('t3', ACCEPT);
  await p.settle();

  assert.deepStrictEqual(f.esc(), []);
  const head = f.masterHead();
  assert.deepStrictEqual(git(repo.dir, ['rev-list', '--parents', '-n', '1', head]).split(' '), [head, masterBefore, T]);
  assert.strictEqual(p.tip(), T, 'the staging branch is untouched');
  assert.strictEqual(p.branchExists(branch), false, 'the promote branch is gone');
  assert.strictEqual(fsReal.existsSync(tree), false, 'the promote worktree is gone');
  assert.strictEqual(p.suites().length, 2, 'the verify run and the post-merge run');
  assert.ok(f.one('t3').loopClosedOut, 'the loop closed it out');
});

test('t2633: a commit landing on staging after the promote is not in the trunk merge, while the frozen tip is', async () => {
  const p = await promoteFixture();
  const { f, repo } = p;
  await p.promote();
  const late = commitOnBranch(repo.dir, 'stage-1', 'late.txt', 'late\n');
  await p.settle();
  p.review('t3', ACCEPT);
  await p.settle();
  const files = git(repo.dir, ['ls-tree', '--name-only', 'master']).split('\n');
  assert.ok(files.includes('one.txt') && files.includes('two.txt'), `ENTER: the frozen tip's changes landed: ${files}`);
  assert.ok(!files.includes('late.txt'), 'the late commit waits for the next promotion');
  assert.throws(() => git(repo.dir, ['merge-base', '--is-ancestor', late, 'master']));
  assert.strictEqual(p.tip(), late);
});

test('t2633: a red verify suite stops the promotion: cancelled, one lead message, trunk unchanged, tree and branch removed, no hand delivery', async () => {
  const p = await promoteFixture({ verify: 'red' });
  const { f, repo } = p;
  const T = p.tip();
  const branch = `promote-${T.slice(0, 12)}`;
  const tree = pathReal.join(repo.dir, '.clodex-wt', branch);
  const masterBefore = f.masterHead();
  await p.promote();
  await p.settle();
  const t = f.one('t3');
  assert.strictEqual(t.state, 'cancelled');
  const dir = f.m._ticketDiffDest(f.team, t).dir;
  const saved = fsReal.readdirSync(dir).filter((n) => /^suite-failure-t3-r1-.*\.txt$/.test(n));
  assert.strictEqual(saved.length, 1, `ENTER: the failing output was preserved: ${fsReal.readdirSync(dir)}`);
  const kept = pathReal.join(dir, saved[0]);
  assert.deepStrictEqual(p.toLead().filter((b) => b.startsWith('[promotion')), [
    `[promotion t3 STOPPED] the full suite FAILS on ${branch} — 3/5 passing, 2 failing (exit 1)\n\n`
    + 'FAILING (run 2): the merge broke this; and this one too\n'
    + 'FAILING (run 1): the merge broke this; and this one too\n\n'
    + 'Both runs were red. Same names both times means the failure is real; different names means the box was starved and you should say so in your report rather than hunt.\n\n'
    + `FULL OUTPUT (assertion text, diff and stack): ${kept}\n`
    + 'Read it instead of re-running the suite.\n\n'
    + 'Nothing reached master. Fix on stage-1 with staging tickets, then [agent:team staging promote] again.',
  ]);
  assert.deepStrictEqual(f.gated.filter((x) => x.target !== 'lead'), [], 'no hand delivery');
  assert.strictEqual(f.masterHead(), masterBefore);
  assert.strictEqual(p.branchExists(branch), false);
  assert.strictEqual(fsReal.existsSync(tree), false);
  assert.strictEqual(p.tip(), T);
});

test('t2633: a REWORK verdict stops the promotion with its must-fix list in the one lead message', async () => {
  const p = await promoteFixture();
  const { f, repo } = p;
  const T = p.tip();
  const branch = `promote-${T.slice(0, 12)}`;
  const masterBefore = f.masterHead();
  await p.promote();
  await p.settle();
  const before = p.toLead().length;
  p.review('t3', 'VERDICT: REWORK\n\nMUST-FIX\n- the guard is inverted\n');
  await p.settle();
  const verdictPath = pathReal.join(f.m._ticketDiffDest(f.team, f.one('t3')).dir, f.one('t3').rounds[0].verdictFile);
  assert.ok(verdictPath, 'ENTER: the verdict was written');
  assert.deepStrictEqual(p.toLead().slice(before), [
    '[promotion t3 STOPPED] the review came back REWORK (review round 1)\n\n'
    + 'MUST-FIX:\n- the guard is inverted\n\n'
    + `FULL VERDICT (the reasoning, the nits and what was checked): ${verdictPath}\n`
    + 'Read it; it is why, and the items above are only what.\n\n'
    + 'Nothing reached master. Fix on stage-1 with staging tickets, then [agent:team staging promote] again.',
  ]);
  assert.strictEqual(f.one('t3').state, 'cancelled');
  assert.deepStrictEqual(f.gated.filter((x) => x.target !== 'lead'), []);
  assert.strictEqual(f.masterHead(), masterBefore);
  assert.strictEqual(p.branchExists(branch), false);
});

test('t2633: promote refusals, each with its literal reason', async () => {
  const p = await promoteFixture();
  const { f, repo } = p;
  const T = p.tip();
  f.team.staging = undefined;
  assert.deepStrictEqual(await p.promote(), ['error: staging of team: none set — [agent:team staging <branch>] sets the branch a promotion takes into the trunk']);
  f.team.staging = 'stage-1';

  f.m._mergeHeld = [{ team: 'team', check: true, branch: 'stage-1', sha: null }];
  assert.deepStrictEqual(await p.promote(), ['error: the staging check of stage-1 is in flight on the merge chain — promote once it lands, so the frozen tip includes it']);
  f.m._mergeHeld = [{ team: 'team', ticketId: 't1' }, { team: 'team', ticketId: 'tx' }, { team: 'other', check: true, branch: 'stage-1' }];
  assert.deepStrictEqual(await p.promote(), ['error: the staging merge of t1 is in flight on the merge chain — promote once it lands, so the frozen tip includes it']);
  f.m._mergeHeld = [];

  f.m._writeStagingCheck(f.team, { branch: 'stage-1', sha: T, outcome: 'red', summary: 'x', at: '2026-12-07T09:00:00.000Z' });
  assert.deepStrictEqual(await p.promote(), [`error: the last staging check of stage-1 at ${T.slice(0, 12)} is red — fix it on stage-1 first; a tip known red is not promoted`]);
  f.m._writeStagingCheck(f.team, { branch: 'stage-1', sha: T, outcome: 'green', summary: 'x', at: '2026-12-07T09:00:00.000Z' });

  git(repo.dir, ['branch', `promote-${T.slice(0, 12)}`, 'master']);
  assert.deepStrictEqual(await p.promote(), [`error: branch promote-${T.slice(0, 12)} exists at ${f.masterHead().slice(0, 12)}, not at ${T.slice(0, 12)} — delete or rename it, then promote again`]);
  git(repo.dir, ['branch', '-D', `promote-${T.slice(0, 12)}`]);
  assert.deepStrictEqual(f.tstore.load(repo.dir).map((t) => t.id), ['t1', 't2'], 'no refusal filed a ticket');

  f.m._runTicketLoop = () => {};
  assert.match((await p.promote())[0], /^promotion of stage-1 at \S+ filed as t3:/);
  assert.deepStrictEqual(await p.promote(), ['error: promotion t3 of team is already open — it ends merged or stopped, or [agent:task cancel t3] drops it']);
  const verb = async (branch) => { const out = []; await f.m._handleTeamStaging(f.team, { branch }, (t) => out.push(t)); return out; };
  assert.deepStrictEqual(await verb('off'), ['error: staging of team cannot be cleared while promotion t3 is open — it ends merged or stopped, or [agent:task cancel t3] drops it']);
  assert.deepStrictEqual(await verb('tl-2'), ['error: staging of team cannot be changed while promotion t3 is open — it ends merged or stopped, or [agent:task cancel t3] drops it']);
  assert.strictEqual(f.team.staging, 'stage-1');

  git(repo.dir, ['branch', '-f', 'stage-1', 'master']);
  f.tstore.save(repo.dir, f.tstore.load(repo.dir).filter((t) => t.id !== 't3'));
  assert.deepStrictEqual(await p.promote(), ['error: stage-1 is not ahead of master — nothing to promote']);
});

test('t2633: a suite that could not run holds the promotion: ticket, worktree and branch kept for the lead to re-run', async () => {
  const p = await promoteFixture({ plant: false });
  const { f, repo } = p;
  const branch = `promote-${p.tip().slice(0, 12)}`;
  const tree = pathReal.join(repo.dir, '.clodex-wt', branch);
  await f.m._promoteStaging(f.team, () => {});
  await p.settle();
  const t = f.one('t3');
  assert.strictEqual(t.state, 'done');
  assert.deepStrictEqual([t.loopStep, t.verifyHold.step, t.verifyHold.recovery], ['verify', 'verify: suite', 'infra']);
  assert.ok(p.branchExists(branch));
  assert.ok(fsReal.existsSync(tree));
  assert.ok(!p.toLead().some((b) => b.startsWith('[promotion')), 'a hold is not a stop');
  const row = f.m._taskListText(f.team, 'done', t.openedAt).split('\n').find((l) => l.startsWith('t3 '));
  assert.match(row, /^t3 \[done\] \[promotion\]( |\[)/);
});

test('t2633: reject and respec are refused on a promotion; cancel ends it and removes its tree and branch', async () => {
  const p = await promoteFixture({ plant: false });
  const { f, repo } = p;
  const branch = `promote-${p.tip().slice(0, 12)}`;
  const tree = pathReal.join(repo.dir, '.clodex-wt', branch);
  await p.promote();
  await p.settle();
  const lead = f.m.sessions.get('lead');
  const refusal = (verb) => `error: ticket t3 is a promotion of stage-1 — it has no hand, so nothing can be sent back to it (${verb} refused): a promotion that fails stops, and the fix goes to stage-1 as staging tickets before [agent:team staging promote] again; [agent:task cancel t3] drops it`;
  const out = [];
  f.m._taskReject(lead, f.team, { id: 't3', body: 'fix it' }, (t) => out.push(t));
  f.m._taskRespec(lead, f.team, { id: 't3', body: 'new spec' }, (t) => out.push(t));
  const spill = (verb, n) => ` — your task ${verb} body (${n} bytes) is saved for the next 30 minutes and then swept: /tmp/spill-stub.txt — copy it out before then`;
  assert.deepStrictEqual(out, [refusal('reject') + spill('reject', 6), refusal('respec') + spill('respec', 8)]);
  assert.strictEqual(f.one('t3').state, 'done');
  await f.m._taskCancel(lead, f.team, { id: 't3', body: 'not now' }, (t) => out.push(t));
  assert.deepStrictEqual(out.slice(2), [`ticket t3 cancelled — removed ${tree} and deleted ${branch}`]);
  assert.strictEqual(f.one('t3').state, 'cancelled');
  assert.strictEqual(p.branchExists(branch), false);
  assert.strictEqual(fsReal.existsSync(tree), false);
});

test('t2633: a second promotion after a green one ranges from the previous tip', async () => {
  const p = await promoteFixture();
  const { f, repo } = p;
  const T1 = p.tip();
  await p.promote();
  await p.settle();
  p.review('t3', ACCEPT);
  await p.settle();
  assert.strictEqual(f.one('t3').loopClosedOut ? 'closed' : 'open', 'closed', 'ENTER: the first promotion merged');
  git(repo.dir, ['branch', 'tl-3', 'stage-1']);
  const three = commitOnBranch(repo.dir, 'tl-3', 'three.txt', 'three\n');
  git(repo.dir, ['checkout', '-q', 'stage-1']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t4', 'tl-3']);
  git(repo.dir, ['checkout', '-q', 'master']);
  const board = f.tstore.load(repo.dir);
  board.push({ ...board[0], id: 't4', rounds: [{ round: 1, headSha: three }] });
  f.tstore.save(repo.dir, board);
  const T2 = p.tip();
  assert.deepStrictEqual(await p.promote(), [`promotion of stage-1 at ${T2.slice(0, 12)} filed as t5: 2 commits since ${T1.slice(0, 12)}; verify, review and merge follow`]);
  assert.deepStrictEqual(f.one('t5').promotion, { staging: 'stage-1', tip: T2, base: T1 });
  assert.strictEqual(f.one('t5').title, 'Promote stage-1 into master: 2 commits, 1 unreviewed merge (t4)');
  await p.settle();
});

test('t2750: a merge failure writes merge-failed and escalated, and the Assistant queues exactly one ticket-escalated', async () => {
  const { tapAssistant } = require('./lib/assistant-tap');
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'base.txt', 'the branch version\n');
  fsReal.writeFileSync(pathReal.join(repo.dir, 'base.txt'), 'the master version\n');
  git(repo.dir, ['add', 'base.txt']);
  git(repo.dir, ['commit', '-q', '-m', 'master moved']);
  const f = mkMerge({ repo, ticketOver: { conflictReturn: { at: 1, where: 'verify', target: repo.baseSha, tip: null, base: repo.baseSha, paths: ['base.txt'] } } });
  const tap = tapAssistant(f.tstore, f.team.root, f.team.name);
  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.esc().length, 1, 'ENTER: the merge failure escalated');
  const evs = f.one().events.filter((e) => e.kind === 'merge-failed' || e.kind === 'escalated').map((e) => [e.kind, e.step]);
  assert.deepStrictEqual(evs, [['merge-failed', 'merge'], ['escalated', 'merge: merge']]);
  assert.deepStrictEqual(tap.kinds('t1'), ['ticket-escalated']);
  tap.dispose();
});

for (const running of [false, true]) {
  test(`t3034: _tellDroppedAsk — a staging check ${running ? 'running' : 'queued'} when the app stops is reported to the lead at boot, once`, async () => {
    const seen = [];
    const c = await checkFixture({ bootTeams: true, onSpawn: () => seen.push(asks()) });
    const file = pathReal.join(c.teamsDir, 'team', 'chain-asks.json');
    const asks = () => JSON.parse(fsReal.readFileSync(file, 'utf8'));
    let open = null;
    if (!running) c.f.m._onMergeChain({ team: 'gamma', ticketId: 't8' }, 'another merge', () => new Promise((r) => { open = r; }));
    await c.ask();
    if (running) await c.f.m._mergeChain;
    const left = running ? seen[0] : asks();
    assert.deepStrictEqual(left.map((a) => [a.kind, a.by, a.branch]), [['check', 'lead', 'stage-1']]);
    if (running) assert.deepStrictEqual(asks(), [], 'a check that ended is not reported');
    const before = c.told().length;
    fsReal.writeFileSync(file, JSON.stringify(left.map((a) => ({ ...a, owner: { ...a.owner, instance: 'stopped' } }))));
    Object.assign(c.f.m, { _mergeChain: undefined, _mergePending: 0, _mergeHeld: [], _mergeTurns: undefined });
    for (const boot of [1, 2]) {
      await bootLoop(c.f);
      const told = c.told().slice(before);
      assert.strictEqual(told.length, 1, `boot ${boot}`);
      assert.match(told[0], /^\[staging check\] stage-1: the check you asked for at \d{4}-\S+Z was queued or running when the app stopped, and has no result\. \[agent:team staging check\] asks for it again\.$/);
    }
    assert.deepStrictEqual([asks(), c.spawned.length], [[], running ? 1 : 0]);
    if (open) open();
  });
}
