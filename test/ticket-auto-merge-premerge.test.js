'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const {
  git, holdFile, holdOf, plantLock, bootLoop, worktreeCount, boxMergeClient, landingFixture, mergeShaOf,
  deadHoldBoot, leadVerb, history, ledgerRun, undecidedMerge, armRestart, relaunch,
} = require('./lib/ticket-auto-merge-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { testMergeHold } = require('./lib/merge-hold-fixture');

const worktreesLeft = (repo) => [worktreeCount(repo), fsReal.readdirSync(pathReal.dirname(repo.dir)).filter((n) => n.startsWith(`${pathReal.basename(repo.dir)}-pre-merge-`)).length];
const onPreMerge = (f, fn) => {
  const real = f.m._runTicketSuite;
  f.m._runTicketSuite = async function (team, ticket, runIn, opts) {
    if (!(opts && opts.preMerge)) return real.call(this, team, ticket, runIn, opts);
    return fn(() => real.call(this, team, ticket, runIn, opts), { runIn, opts });
  };
};
const UNMEASURED = 'pre-merge-unmeasured';

for (const [what, pre, home, code, failing] of [
  ['red on the same names', 'oldRed', 'oldRed', 'trunk-red', ['old one', 'old two']],
  ['red on those names and more', 'oldRed', 'oldOne', 'trunk-red', ['old one', 'old two']],
  ['green', 'green', 'oldRed', 'reverted', []],
  ['red without one of the names that fail now', 'oldOne', 'oldRed', 'reverted', ['old one']],
  ['cut short with no TOTALS line', 'crash', 'oldRed', UNMEASURED],
  ['killed after its TOTALS line', 'redThenKilled', 'oldRed', UNMEASURED],
  ['a run of zero tests', 'zero', 'oldRed', UNMEASURED],
  ['red with an incomplete list of names', 'uncounted', 'oldRed', UNMEASURED],
  ['red with its checkout left dirty', 'redDirties', 'oldRed', UNMEASURED],
  ['not startable, the commit has no runner', null, 'oldRed', UNMEASURED],
]) {
  test(`t2976: _measurePreMerge — no earlier result and the pre-merge run is ${what}: ${code}`, async () => {
    const { repo, f, before, run, homeRuns, preRuns } = undecidedMerge({ gate: 'off' }, { homes: [home], pre });
    let during = null;
    onPreMerge(f, async (real) => { during = holdOf(repo); return real(); });
    await run();
    assert.deepStrictEqual([homeRuns.length, preRuns.length], [1, pre ? 1 : 0]);
    assert.deepStrictEqual([during.state, during.preMerge], ['verifying', { sha: before, tree: `${repo.dir}-pre-merge-${mergeShaOf(repo).slice(0, 12)}` }]);
    assert.deepStrictEqual(worktreesLeft(repo), [1, 0]);
    const reverted = git(repo.dir, ['log', '-1', '--format=%s', 'master']).startsWith('Revert ');
    const record = holdOf(repo);
    assert.deepStrictEqual([reverted, record ? record.cause.code : 'reverted', f.one().mergeError, f.esc().length], [code === 'reverted', code, code === 'reverted' ? 'suite' : 'unverified', 1]);
    const recorded = failing ? history(repo).filter((l) => l.how === 'pre-merge').map((l) => [l.ticket, l.tip, l.result.sha, l.result.failing]) : fsReal.existsSync(pathReal.join(pathReal.dirname(holdFile(repo)), 'history.jsonl'));
    assert.deepStrictEqual(recorded, failing ? [['t1', before, before, failing]] : false);
    const { body } = f.esc()[0];
    if (reverted) {
      assert.deepStrictEqual(history(repo).map((l) => [l.how, l.result.failing]), [['pre-merge', failing], ['reverted', failing]]);
      assert.ok(body.includes(`\nNo suite result for master at ${before.slice(0, 12)}, the commit it was merged onto, was on record, so the suite ran there before the revert: ${failing.length ? '8/9 passing, 1 failing (exit 1), FAILING: old one.' : '5/5 passing, 0 failing (exit 0).'}`), body);
      return;
    }
    assert.ok(body.includes(code === UNMEASURED ? 'did not decide: pre-merge tree not measured: the suite FAILED (FAILING: old one; old two), ' : 'did not decide: trunk already red: old one'), body);
    assert.ok(body.includes('[agent:task verify t1] runs the suite again') && body.includes('[agent:task unhold t1] <reason> ends the hold') && body.includes('Nothing was reverted'), body);
    assert.deepStrictEqual(record.runs.map((r) => [r.trigger, r.tested, Array.isArray(r.failing)]), [['merge', mergeShaOf(repo), true], ...(during ? [['pre-merge', before, false]] : [])]);
  });
}

for (const [pre, runs, kept] of [['uncounted', 1, UNMEASURED], ['oldRed', 1, 'trunk-red'], ['crash', 3, UNMEASURED]]) {
  test(`t2976: a verify and a boot after a pre-merge run that was ${pre} make ${runs} run(s) there in all: only one that never ended is repeated`, async () => {
    const c = undecidedMerge({ gate: 'off' }, { homes: Array(4).fill('oldRed'), pre, bootTeams: true });
    await c.run();
    assert.deepStrictEqual([c.preRuns.length, holdOf(c.repo).cause.code], [1, kept], pre);
    await leadVerb(c.f, 'verify');
    const record = holdOf(c.repo);
    assert.deepStrictEqual([record.cause.code, /the one run this hold gets there ended at /.test(record.cause.detail)], [kept, pre === 'uncounted']);
    fsReal.writeFileSync(holdFile(c.repo), JSON.stringify({ ...record, cause: { ...record.cause, code: 'crash' } }));
    await relaunch(c.f);
    assert.deepStrictEqual([c.homeRuns.length, c.preRuns.length, holdOf(c.repo).cause.code, holdOf(c.repo).auto], [4, runs, kept, { crash: 1 }], pre);
    assert.deepStrictEqual(worktreesLeft(c.repo), [1, 0]);
  });
}

test('t2976: a pre-merge run that throws, or whose checkout cannot be made, keeps the merge and leaves no checkout behind', async () => {
  for (const [breakIt, says] of [
    [(f) => { f.m._remeasureLanded = async () => { throw new Error('it broke'); }; }, 'it threw (it broke)'],
    [(f) => { f.deps.gitWorktree.isDirty = ((real) => async (dir) => { if (/-pre-merge-/.test(dir)) throw new Error('no status'); return real(dir); })(f.deps.gitWorktree.isDirty); }, 'tree-dirty'],
    [(f) => { f.deps.gitWorktree.checkoutDetached = async () => ({ ok: false, error: 'disk full' }); }, 'no scratch checkout of it could be made (disk full)'],
  ]) {
    const { repo, f, run } = landingFixture('red');
    breakIt(f);
    await run();
    assert.deepStrictEqual([f.masterHead(), holdOf(repo).cause.code, worktreesLeft(repo)], [mergeShaOf(repo), UNMEASURED, [1, 0]]);
    assert.ok(holdOf(repo).cause.detail.includes(says), holdOf(repo).cause.detail);
  }
});

for (const pre of ['green', 'red', 'crash']) {
  test(`t2976: a commit that lands on the trunk during a ${pre} pre-merge run stops the revert and is what the lead is told`, async () => {
    const { repo, f, run } = landingFixture('red', { pre });
    onPreMerge(f, async (real) => { const r = await real(); git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']); return r; });
    await run();
    assert.deepStrictEqual([git(repo.dir, ['log', '-1', '--format=%s', 'master']), holdOf(repo).cause.code], ['on top', 'head-moved']);
    assert.deepStrictEqual(worktreesLeft(repo), [1, 0]);
  });
}

test('t2976: the pre-merge run goes to the runner first, and a red the runner decided there keeps the merge', async () => {
  const c = undecidedMerge();
  const { client } = boxMergeClient('red', []);
  const trees = [];
  c.f.deps.getSuiteClient = () => ({ ...client, run: (o) => { trees.push(o.tree); return client.run(o); } });
  await c.run();
  assert.deepStrictEqual([c.homeRuns.length, c.preRuns.length, holdOf(c.repo).cause.code], [0, 0, 'trunk-red']);
  assert.deepStrictEqual(trees, [c.repo.dir, `${c.repo.dir}-pre-merge-${mergeShaOf(c.repo).slice(0, 12)}`]);
});

for (const [what, stop, ran, says] of [
  ['nothing', () => {}, 1, null],
  ['a restart', (c) => armRestart(c.f), 0, 'a restart was waiting on this host'],
  ['a full run of the merge checkout that this host just killed', (c) => ledgerRun(c.f, c.repo.dir), 0, 'the last full run on this host in '],
]) {
  test(`t2976: _homeStop — the pre-merge run after an undecided runner is stopped here by what stops a post-merge run: ${what}`, async () => {
    const c = undecidedMerge({}, { homes: ['oldRed', 'oldRed'], pre: 'oldRed', during: (f, n) => { if (n === 3) stop(c); } });
    await c.run();
    assert.deepStrictEqual([c.asked(), c.homeRuns.length, c.preRuns.length, holdOf(c.repo).cause.code], [3, 2, ran, says ? UNMEASURED : 'trunk-red']);
    if (says) { assert.ok(holdOf(c.repo).cause.detail.includes(says), holdOf(c.repo).cause.detail); return; }
    const notes = c.f.gated.filter((g) => /did not decide the pre-merge suite/.test(g.body));
    assert.strictEqual(notes.length, 1);
    assert.ok(notes[0].body.includes('This run is on the commit a failed merge was put onto') && notes[0].body.includes(`Do not commit or merge anything in ${c.repo.dir} until`), notes[0].body);
  });
}

test('t2976: a team with no gate runner starts no pre-merge run while a restart waits', async () => {
  const c = undecidedMerge({ gate: 'off' }, { homes: ['oldRed'] });
  const real = c.f.m._writeTicketSuiteFailure;
  c.f.m._writeTicketSuiteFailure = function (...a) { armRestart(c.f); return real.apply(this, a); };
  await c.run();
  assert.deepStrictEqual([c.preRuns.length, holdOf(c.repo).cause.code], [0, UNMEASURED]);
  assert.ok(holdOf(c.repo).cause.detail.includes('a restart was waiting on this host'), holdOf(c.repo).cause.detail);
});

test('t2976: verify home on a team with a gate runner starts no pre-merge run while a restart waits', async () => {
  const c = undecidedMerge({ fallback: 'hold' }, { homes: ['oldRed'], pre: 'oldRed' });
  await c.run();
  assert.deepStrictEqual([c.homeRuns.length, holdOf(c.repo).cause.code], [0, 'runner-undecided'], 'ENTER: held with no home run');
  const real = c.f.m._writeTicketSuiteFailure;
  c.f.m._writeTicketSuiteFailure = function (...a) { armRestart(c.f); return real.apply(this, a); };
  await leadVerb(c.f, 'verify', { home: true, body: 'the runner is down' });
  assert.deepStrictEqual([c.homeRuns.length, c.preRuns.length, holdOf(c.repo).cause.code], [1, 0, UNMEASURED]);
  assert.ok(holdOf(c.repo).cause.detail.includes('a restart was waiting on this host'), holdOf(c.repo).cause.detail);
});

test('t2976: an in-root team gets its pre-merge checkout under the root, which stays clean, and the checkout is removed', async () => {
  const c = undecidedMerge({ gate: 'off' }, { homes: ['oldRed'], pre: 'oldRed' });
  c.f.team.worktrees = 'in-root';
  let status = null;
  onPreMerge(c.f, async (real) => { status = git(c.repo.dir, ['status', '--porcelain', '--', '.clodex-wt']); return real(); });
  await c.run();
  const tree = pathReal.join(c.repo.dir, '.clodex-wt', `pre-merge-${mergeShaOf(c.repo).slice(0, 12)}`);
  assert.deepStrictEqual([c.preRuns, status, holdOf(c.repo).cause.code], [[tree], '', 'trunk-red']);
  assert.deepStrictEqual([fsReal.existsSync(tree), worktreeCount(c.repo)], [false, 1]);
});

test('t2976: a failing name that holds the checkout path is the same name on the merge and on the commit before it', async () => {
  const { repo, f, before, run } = landingFixture('namesItsPath', { pre: 'namesItsPath' });
  await run();
  assert.strictEqual(holdOf(repo).cause.code, 'trunk-red');
  assert.deepStrictEqual(history(repo).map((l) => [l.how, l.result.sha, l.result.failing]), [['pre-merge', before, [`${fsReal.realpathSync(repo.dir)}/a.test.js`]]]);
  assert.strictEqual(f.masterHead(), mergeShaOf(repo));
});

test('t2976: the record names the pre-merge checkout until it is gone, and says when its result could not be recorded', async () => {
  const { repo, f, before, run } = landingFixture('oldRed', { pre: 'oldRed' });
  const tree = `${repo.dir}-pre-merge-`;
  const removals = [];
  const remove = f.deps.gitWorktree.removeWorktree;
  f.deps.gitWorktree.removeWorktree = async (dir, o) => { if (dir.startsWith(tree)) removals.push(holdOf(repo).preMerge); return remove(dir, o); };
  f.deps.mergeHold.recordResult = () => ({ ok: false, error: 'disk full' });
  await run();
  const path = `${tree}${mergeShaOf(repo).slice(0, 12)}`;
  assert.deepStrictEqual(removals.map((r) => [r.sha, r.tree, !!r.ended, r.why]), [[before, path, false, undefined], [before, path, true, 'its result could not be recorded (disk full)']]);
  assert.strictEqual(holdOf(repo).cause.code, 'trunk-red');
});

test('t2976: the lock left by the pre-merge runner itself does not block the revert', async () => {
  const { repo, f, run } = landingFixture('red', { isAliveOver: () => true });
  onPreMerge(f, async (real) => { const r = await real(); plantLock(repo, r.runnerPid); return r; });
  await run();
  assert.deepStrictEqual([holdOf(repo), f.one().mergeError], [null, 'suite']);
});

test('t2976: _normaliseDeadHold — a pre-merge checkout left by a process that stopped is removed when its hold is marked at boot', async () => {
  const { repo, f, past, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' } });
  const key = await plant();
  const tree = `${repo.dir}-pre-merge-${mergeShaOf(repo).slice(0, 12)}`;
  git(repo.dir, ['worktree', 'add', '-q', '--detach', tree, repo.baseSha]);
  past.update(key, (r) => ({ ...r, preMerge: { sha: repo.baseSha, tree } }));
  assert.deepStrictEqual(worktreesLeft(repo), [2, 1], 'ENTER: the checkout is there');
  await bootLoop(f);
  assert.deepStrictEqual([holdOf(repo).cause.code, worktreesLeft(repo)], ['crash', [1, 0]]);
});

const asRoot = process.getuid && process.getuid() === 0 ? 'runs as root, which a read-only folder does not stop' : false;

function preMergeRun(pre, home = 'oldRed') {
  const c = undecidedMerge({ gate: 'off' }, { homes: [home], pre });
  const seen = [];
  const real = c.f.m._runTicketSuite;
  c.f.m._runTicketSuite = async function (team, ticket, runIn, opts) {
    if (opts && opts.preMerge) seen.push({ runIn, recorded: holdOf(c.repo).preMerge.tree });
    return real.call(this, team, ticket, runIn, opts);
  };
  c.seen = seen;
  c.leaf = () => `pre-merge-${git(c.repo.dir, ['log', '--merges', '-1', '--format=%H', '--grep=^Merge t1:', 'master']).slice(0, 12)}`;
  return c;
}

async function runFromLockedLink(c) {
  const { f, repo } = c;
  const real = fsReal.realpathSync(repo.dir);
  const locked = mkTmpRoot('clodex-locked-');
  const link = pathReal.join(locked, 'work');
  fsReal.symlinkSync(real, link);
  f.tstore.save(link, f.tstore.load(f.team.root));
  f.team.root = link;
  fsReal.chmodSync(locked, 0o500);
  try { await c.run(); } finally { fsReal.chmodSync(locked, 0o700); }
}

async function lockedRealParent(c, fn) {
  const parent = fsReal.realpathSync(mkTmpRoot('clodex-locked-'));
  const real = pathReal.join(parent, 'repo');
  fsReal.renameSync(c.repo.dir, real);
  fsReal.symlinkSync(real, c.repo.dir);
  fsReal.chmodSync(parent, 0o500);
  try { await fn(real); } finally { fsReal.chmodSync(parent, 0o700); }
}

test('t3065: a team root that is a link inside a read-only folder has its pre-merge checkout beside the real checkout', { skip: asRoot }, async () => {
  const c = preMergeRun('oldRed');
  const { f, repo } = c;
  const real = fsReal.realpathSync(repo.dir);
  await runFromLockedLink(c);
  const tree = `${real}-${c.leaf()}`;
  assert.deepStrictEqual(c.seen, [{ runIn: tree, recorded: tree }]);
  assert.deepStrictEqual([holdOf(repo).cause.code, fsReal.existsSync(tree)], ['trunk-red', false]);
  assert.doesNotMatch(f.esc()[0].body, /scratch checkout/);
});

test('t3065: the default layout places the pre-merge checkout beside the checkout and names no scratch in the notice', async () => {
  const c = preMergeRun('green');
  await c.run();
  const tree = `${c.repo.dir}-${c.leaf()}`;
  assert.deepStrictEqual(c.seen, [{ runIn: tree, recorded: tree }]);
  assert.strictEqual(c.f.esc().length, 1);
  assert.match(c.f.esc()[0].body, /so the suite ran there before the revert: /);
  assert.doesNotMatch(c.f.esc()[0].body, /scratch checkout/);
});

for (const [pre, says] of [
  ['green', (spare) => `so the suite ran there before the revert, in scratch checkout ${spare}: `],
  ['oldRed', (spare) => `That result is from a run in scratch checkout ${spare}`],
  ['crash', (spare, usual) => `The scratch checkout was ${spare}, not ${usual}, whose folder is not writable`],
]) {
  test(`t3065: when the folder beside the checkout cannot be written the pre-merge run (${pre}) is in the app folder and the notice names it`, { skip: asRoot }, async () => {
    const c = preMergeRun(pre);
    await lockedRealParent(c, async (real) => {
      await c.run();
      const spare = pathReal.join(c.f.m._candidateFallbackDir(real), c.leaf());
      assert.ok(spare.startsWith(pathReal.join(fsReal.realpathSync(c.f.home), 'scratch')), spare);
      assert.deepStrictEqual(c.seen, [{ runIn: spare, recorded: spare }]);
      assert.strictEqual(fsReal.existsSync(spare), false);
      const { body } = c.f.esc()[0];
      assert.ok(body.includes(says(spare, `${real}-${c.leaf()}`)), body);
    });
  });
}

test('t3065: a pre-merge checkout that can be made in neither folder keeps the merge and names both', { skip: asRoot }, async () => {
  const c = preMergeRun('green');
  await lockedRealParent(c, async (real) => {
    fsReal.writeFileSync(pathReal.join(c.f.home, 'scratch'), 'in the way\n');
    await c.run();
    const spare = pathReal.join(c.f.m._candidateFallbackDir(real), c.leaf());
    assert.deepStrictEqual([c.seen, holdOf(c.repo).cause.code], [[], 'pre-merge-unmeasured']);
    const { body } = c.f.esc()[0];
    assert.ok(body.includes('no scratch checkout of it could be made') && body.includes(spare) && body.includes(`${real}-${c.leaf()}`), body);
  });
});

for (const [where, drive] of [
  ['beside the real checkout', runFromLockedLink],
  ['in the app folder', (c) => lockedRealParent(c, () => c.run())],
]) {
  test(`t3065: a failing name that holds the checkout path still matches on a linked root, pre-merge checkout ${where}`, { skip: asRoot }, async () => {
    const c = preMergeRun('namesItsPath', 'namesItsPath');
    await drive(c);
    const real = fsReal.realpathSync(c.repo.dir);
    assert.strictEqual(holdOf(c.repo).cause.code, 'trunk-red');
    assert.strictEqual(c.f.masterHead(), git(c.repo.dir, ['log', '--merges', '-1', '--format=%H', '--grep=^Merge t1:', 'master']));
    assert.deepStrictEqual(history(c.repo).filter((l) => l.how === 'pre-merge').map((l) => l.result.failing), [[`${real}/a.test.js`]]);
  });
}

test('t3067: the post lane reads a test recorded red under the linked spelling of the root as the one that fails now', async () => {
  const c = preMergeRun('green', 'namesItsPath');
  const { f, repo } = c;
  const link = pathReal.join(mkTmpRoot('clodex-linked-'), 'work');
  fsReal.symlinkSync(fsReal.realpathSync(repo.dir), link);
  f.tstore.save(link, f.tstore.load(f.team.root));
  f.team.root = link;
  const holds = testMergeHold();
  const key = await holds.keyFor(repo.dir, 'master');
  fsReal.mkdirSync(`${repo.dir}/.git/clodex/merge-holds`, { recursive: true });
  assert.strictEqual(holds.recordResult(key, { merge: { team: 'team', ticket: 't8' }, by: 'x', result: { sha: c.before, at: 1, failing: [`${link}/a.test.js`] } }).ok, true);
  await c.run();
  assert.deepStrictEqual([c.seen, holdOf(repo).cause.code], [[], 'trunk-red']);
});

for (const [what, homes, known] of [
  ['the post-merge run names the runner box and the trunk record this host', ['boxPath'], (repo) => `${repo.dir}/a.test.js`],
  ['the post-merge run names this host and the trunk record the runner box', ['namesItsPath'], () => '/job/tree/a.test.js'],
  ['the first post-merge run names the runner box, the second this host, the trunk record this host', ['boxPath', 'namesItsPath'], (repo) => `${repo.dir}/a.test.js`],
  ['the first post-merge run names this host, the second the runner box, the trunk record the runner box', ['namesItsPath', 'boxPath'], () => '/job/tree/a.test.js'],
]) {
  test(`t3111: _checkoutNames — the post lane keeps the merge when ${what}`, async () => {
    const c = undecidedMerge({ gate: homes.length === 1 ? 'off' : 'on' }, { homes });
    const { f, repo } = c;
    const holds = testMergeHold();
    const key = await holds.keyFor(repo.dir, 'master');
    fsReal.mkdirSync(`${repo.dir}/.git/clodex/merge-holds`, { recursive: true });
    assert.strictEqual(holds.recordResult(key, { merge: { team: 'team', ticket: 't8' }, by: 'x', result: { sha: c.before, at: 1, failing: [known(repo)] } }).ok, true);
    await c.run();
    assert.deepStrictEqual([c.homeRuns.length, c.preRuns.length, holdOf(repo).cause.code, f.masterHead() === mergeShaOf(repo), f.one().mergeError], [homes.length, 0, 'trunk-red', true, 'unverified']);
    const [{ body }] = f.esc();
    assert.deepStrictEqual([f.esc().length, body.includes("already failed every test that fail"), body.includes("Failed in only one of the two runs")], [1, true, false], body);
  });
}
