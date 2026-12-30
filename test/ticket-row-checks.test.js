'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { git, mkRepo, mkMerge, addMergeTicket, commitOnBranch, roundsAt, SUITE_STUBS, LANDED, ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const realGit = require('../git-worktree');

const LIST = 'worktree list --porcelain';
const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };

function plantRunner(dir) {
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'run-tests.js'), SUITE_STUBS.green);
}

function world({ ticketOver = {}, gitOver = {}, extraDeps = {}, onList = () => {} } = {}) {
  const repo = mkRepo({ work: [[1, 'work.txt', 'the work\n'], [2, 'two.txt', 'two\n']] });
  const wt = path.join(repo.dir, 'wt');
  const wt2 = path.join(repo.dir, 'wt2');
  git(repo.dir, ['worktree', 'add', '-q', wt, 'tl-1']);
  git(repo.dir, ['worktree', 'add', '-q', wt2, 'tl-2']);
  git(repo.dir, ['branch', 'stage-1', repo.baseSha]);
  plantRunner(wt);
  const suites = [];
  const w = { repo, wt, wt2, suites, lists: 0 };
  const spawn = (cmd, args, opts) => { if (String((args || [])[0]).endsWith('run-tests.js')) suites.push(opts.cwd); return cp.spawn(cmd, args, opts); };
  const listed = async (cwd, args, ...rest) => {
    if (args.join(' ') === LIST) { w.lists += 1; onList(w, w.lists); if (w.gitDown) return { ok: false, code: 128, stdout: '', stderr: 'down' }; }
    return realGit.git(cwd, args, ...rest);
  };
  const f = mkMerge({ repo, ticketOver, gitOver: { git: listed, ...gitOver }, extraDeps: { ...extraDeps, childProcess: { ...cp, spawn } } });
  addMergeTicket(f, repo, 't2', 'tl-2', { state: 'open', loopStep: undefined, rounds: roundsAt(repo.tips[2]) });
  w.f = f;
  w.patch = (id, change) => f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === id ? { ...t, ...change(t) } : t)));
  w.tree = (id, change) => w.patch(id, (t) => ({ worktree: { ...t.worktree, ...change } }));
  w.at = (ref) => git(repo.dir, ['rev-parse', ref]);
  w.merge = () => f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  w.loop = async () => {
    w.patch('t1', () => ({ loopStep: 'verify' }));
    await f.m._runTicketLoop(f.team, 't1');
    await new Promise((r) => setImmediate(r));
  };
  w.escalated = () => f.esc().map((e) => e.body.split('\n')[0]);
  return w;
}

const until = async (ready) => {
  for (let i = 0; i < 20000 && !ready(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(ready(), 'ENTER: the loop got there');
};

const TREE_CASES = [
  ['folder-not-recorded', (w) => w.tree('t1', { path: 'wt' })],
  ['folder-unread', (w) => { w.gitDown = true; }],
  ['folder-not-listed', (w) => { const dir = mkTmpRoot('clodex-elsewhere-'); plantRunner(dir); w.tree('t1', { path: dir }); }],
  ['folder-is-primary', (w) => w.tree('t1', { path: w.repo.dir })],
  ['folder-prunable', (w) => { fs.renameSync(w.wt, `${w.wt}-gone`); }],
  ['branch-mismatch', (w) => git(w.wt, ['checkout', '-q', '-b', 'tl-other'])],
  ['folder-shared', (w) => w.tree('t2', { path: w.wt })],
  ['branch-shared', (w) => w.tree('t2', { branch: 'tl-1' })],
];

for (const [key, breakIt] of TREE_CASES) {
  test(`_mergeReady: ${key} merges nothing and tells the lead`, async () => {
    const w = world();
    breakIt(w);
    await w.merge();
    assert.deepStrictEqual(w.escalated(), [`[ticket t1 ESCALATED] the loop stopped at: merge: ${key}`]);
    assert.ok(w.f.esc()[0].body.includes(`ticket t1 does not match git or the team settings (${key}): `), w.f.esc()[0].body);
    assert.deepStrictEqual([w.f.one().mergeError, w.at('master'), w.suites], [key, w.repo.baseSha, []]);
  });

  test(`_runTicketSuiteOnce: ${key} makes no link and starts no child`, async () => {
    const w = world();
    breakIt(w);
    const row = w.f.one();
    const links = [];
    w.f.m._linkWorktreeNodeModules = (...a) => { links.push(a); return null; };
    const out = await w.f.m._runTicketSuite(w.f.team, row);
    assert.deepStrictEqual([out.refused, out.ran, links, w.suites], [key, false, [], []]);
    assert.ok(out.error.startsWith(`ticket t1 does not match git or the team settings (${key}): `), out.error);
  });
}

test('_mergeReady: a row that matches git merges', async () => {
  const w = world();
  await w.merge();
  assert.deepStrictEqual([w.escalated(), w.at('master^2')], [[], w.repo.tips[1]]);
});

test('_runTicketSuiteOnce: a row that matches git runs in its folder', async () => {
  const w = world();
  const out = await w.f.m._runTicketSuite(w.f.team, w.f.one());
  assert.deepStrictEqual([out.refused, out.green, w.suites], [undefined, true, [w.wt]]);
  assert.ok(fs.lstatSync(path.join(w.wt, 'node_modules')).isSymbolicLink());
});

test('ticketTreeCheck: a bare repository is refused and a worktree beside it is not', async () => {
  const { repo } = world();
  const bare = path.join(mkTmpRoot('clodex-bare-'), 'r.git');
  git(repo.dir, ['clone', '-q', '--bare', repo.dir, bare]);
  const dir = path.join(path.dirname(bare), 'wt');
  git(bare, ['worktree', 'add', '-q', dir, 'tl-1']);
  const check = (p) => realGit.ticketTreeCheck({ root: bare, row: { worktree: { path: p, branch: 'tl-1' } } });
  assert.deepStrictEqual(await check(bare), { ok: false, reason: 'folder-bare' });
  assert.deepStrictEqual(await check(dir), { ok: true });
});

test('ticketTreeCheck: a path through a link is the folder it leads to', async () => {
  const { repo, wt } = world();
  const link = path.join(mkTmpRoot('clodex-link-'), 'l');
  fs.symlinkSync(wt, link);
  assert.deepStrictEqual(await realGit.ticketTreeCheck({ root: repo.dir, row: { worktree: { path: link, branch: 'tl-1' } } }), { ok: true });
});

for (const [what, change] of [
  ['closed out', { state: 'done', closedOut: true }],
  ['accepted', { state: 'done', acceptedAt: 5 }],
  ['cancelled', { state: 'cancelled' }],
]) {
  test(`_ticketTreeRefusal: a ${what} ticket that names the same folder is no other holder`, async () => {
    const w = world();
    w.tree('t2', { path: w.wt, branch: 'tl-1' });
    assert.strictEqual(await w.f.m._ticketTreeRefusal(w.f.team, w.f.one()), 'folder-shared', 'ENTER: while open it is one');
    w.patch('t2', () => change);
    assert.strictEqual(await w.f.m._ticketTreeRefusal(w.f.team, w.f.one()), null);
  });
}

test('_autoMergeTicket: a row that kept its branch and lost its fork point goes to the lead, a row with no tree at all does not', async () => {
  const w = world();
  w.tree('t1', { baseSha: undefined });
  await w.merge();
  assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: merge: folder-not-recorded']);
  const none = world();
  none.patch('t1', () => ({ worktree: undefined }));
  await none.merge();
  assert.deepStrictEqual([none.escalated(), none.at('master')], [[], none.repo.baseSha]);
});

test('_batchMate: a waiting ticket is a mate only while its folder matches git', async () => {
  const w = world();
  w.patch('t2', () => ({ state: 'done', ...QUEUED }));
  w.patch('t1', () => QUEUED);
  w.f.m._mergeHeld = [{ team: 'team', ticketId: 't2', of: w.f.team, landedOn: LANDED, verdictText: ACCEPT }];
  const mate = () => w.f.m._batchMate({ team: w.f.team, ticket: w.f.one(), ticketId: 't1', target: 'master' });
  assert.deepStrictEqual(((m) => [m.ticketId, m.tip])(await mate()), ['t2', w.repo.tips[2]]);
  git(w.wt2, ['checkout', '-q', '-b', 'tl-other']);
  assert.strictEqual(await mate(), null);
});

test('_runTicketLoop: a refused folder holds the ticket at verify, no reviewer is reserved, and task retry verifies again', async () => {
  const w = world();
  git(w.wt, ['checkout', '-q', '-b', 'tl-other']);
  await w.loop();
  const reviewers = () => w.f.persistence.list().filter((e) => e.reviewTicket === 't1');
  assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: verify: branch-mismatch']);
  assert.deepStrictEqual([w.f.one().loopStep, w.f.one().verifyHold.recovery, reviewers(), w.suites], ['verify', 'infra', [], []]);
  git(w.wt, ['checkout', '-q', 'tl-1']);
  const said = [];
  w.f.m._taskRetry(w.f.m.sessions.get('lead'), w.f.team, { type: 'task', sub: 'retry', id: 't1' }, (m) => said.push(m));
  await until(() => reviewers().length || w.f.esc().length > 1);
  assert.deepStrictEqual([w.f.esc().length, w.suites], [1, [w.wt]], said.join('\n'));
});

test('_runTicketLoop: a folder that stops matching before the second measurement of a red run goes to the lead, not back to the hand', async () => {
  const w = world({ onList: (x, n) => { if (n === 3) git(x.wt, ['checkout', '-q', '-b', 'tl-other']); } });
  fs.writeFileSync(path.join(w.wt, 'scripts', 'run-tests.js'), SUITE_STUBS.red);
  await w.loop();
  assert.deepStrictEqual([w.escalated(), w.suites.length, w.f.one().state], [['[ticket t1 ESCALATED] the loop stopped at: verify: branch-mismatch'], 1, 'done']);
});

for (const [gate, breakAt, want] of [
  ['shadow', 2, { shadow: 0, box: 0, suites: 0, refused: 'branch-mismatch' }],
  ['shadow', 0, { shadow: 1, box: 0, suites: 1, refused: null }],
  ['on', 2, { shadow: 0, box: 0, suites: 0, refused: 'branch-mismatch' }],
  ['on', 3, { shadow: 1, box: 1, suites: 0, refused: 'branch-mismatch' }],
  ['on', 0, { shadow: 1, box: 1, suites: 1, refused: null }],
]) {
  test(`_runTicketSuiteOnce: under gate:${gate}, a folder that stops matching at check ${breakAt || 'none'} is not handed on`, async () => {
    const w = world({ onList: (x, n) => { if (n === breakAt) git(x.wt, ['checkout', '-q', '-b', 'tl-other']); } });
    w.f.team.testRunner = { peer: 'runner-1', gate };
    const seen = { shadow: 0, box: 0 };
    w.f.m._shadowSubmit = async () => { seen.shadow += 1; return null; };
    w.f.m._boxDecideMerge = async () => { seen.box += 1; return { decided: false, fallback: 'runner unreachable', fallbackCode: 'runner-unreachable', why: 'gone', out: null, client: null, jobId: null }; };
    const out = await w.f.m._runTicketSuite(w.f.team, w.f.one());
    assert.deepStrictEqual({ ...seen, suites: w.suites.length, refused: out.refused || null }, want);
  });
}

test('mergeTargetFor, mergeTargetForSync: a staging row has a target only while the team names that branch and it is not the trunk', async () => {
  const { repo } = world();
  for (const [what, team, staging, want] of [
    ['the branch the team has', { trunk: 'master', staging: 'stage-1' }, 'stage-1', 'stage-1'],
    ['the branch the team has, trunk derived', { staging: 'stage-1' }, 'stage-1', 'stage-1'],
    ['a team with no staging branch', { trunk: 'master' }, 'stage-1', null],
    ['another branch', { trunk: 'master', staging: 'stage-2' }, 'stage-1', null],
    ['the trunk, on the row alone', { trunk: 'master', staging: 'stage-1' }, 'master', null],
    ['the trunk, on both', { trunk: 'master', staging: 'master' }, 'master', null],
    ['the derived trunk, on both', { staging: 'master' }, 'master', null],
    ['an @head trunk', { trunk: '@head', staging: 'stage-1' }, 'stage-1', null],
    ['a value that is no name', { trunk: 'master', staging: 'stage-1' }, true, null],
  ]) {
    const args = [{ root: repo.dir, ...team }, { staging, worktree: { baseBranch: 'master' } }];
    assert.deepStrictEqual([await realGit.mergeTargetFor(...args), realGit.mergeTargetForSync(...args)], [want, want], what);
  }
});

for (const [what, setUp] of [
  ['the team moved to another branch', (w) => { w.f.team.staging = 'stage-2'; }],
  ['the team cleared its branch', (w) => { delete w.f.team.staging; }],
  ['the row names the trunk', (w) => w.patch('t1', () => ({ staging: 'master' }))],
  ['the row of an unreviewed ACCEPT lost its branch', (w) => w.patch('t1', () => ({ staging: undefined, unreviewed: true }))],
]) {
  test(`_autoMergeTicket: ${what}: merged nowhere, staging-mismatch`, async () => {
    const w = world({ ticketOver: { staging: 'stage-1' } });
    setUp(w);
    await w.merge();
    assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: merge: staging-mismatch']);
    assert.deepStrictEqual([w.f.one().mergeError, w.at('master'), w.at('stage-1')], ['staging-mismatch', w.repo.baseSha, w.repo.baseSha]);
  });
}

test('_autoMergeTicket: a staging branch the team changes after the first check stops the merge right before it', async () => {
  const w = world({ ticketOver: { staging: 'stage-1' }, gitOver: { mergeBase: async (...a) => { w.f.team.staging = 'stage-2'; return realGit.mergeBase(...a); } } });
  await w.merge();
  assert.deepStrictEqual([w.f.one().mergeError, w.at('stage-1')], ['staging-mismatch', w.repo.baseSha]);
});

test('_autoMergeTicket: a staging row that matches the team merges into that branch, and after a mismatch task retry merges it once the team is back', async () => {
  const w = world({ ticketOver: { staging: 'stage-1', ...QUEUED, unreviewed: true } });
  w.f.team.staging = 'stage-2';
  await w.merge();
  assert.strictEqual(w.f.one().mergeError, 'staging-mismatch', 'ENTER: refused first');
  w.f.team.staging = 'stage-1';
  const said = [];
  w.f.m._taskRetry(w.f.m.sessions.get('lead'), w.f.team, { type: 'task', sub: 'retry', id: 't1' }, (m) => said.push(m));
  await w.f.m._mergeChain;
  assert.deepStrictEqual([w.at('stage-1^2'), w.at('master')], [w.repo.tips[1], w.repo.baseSha], said.join('\n'));
  assert.match(said.join('\n'), /is queued again, on the ACCEPT/);
});

for (const [what, during, want] of [
  ['the team changed its branch while the row was verified', (w) => { w.f.team.staging = 'stage-2'; }, ['verify: staging-mismatch', undefined, undefined]],
  ['the row lost its branch while it was verified', (w) => w.patch('t1', () => ({ staging: undefined })), ['verify: staging-mismatch', undefined, undefined]],
  ['nothing changed', () => {}, [undefined, 'ACCEPT', true]],
]) {
  test(`_landUnreviewedAccept: ${what}`, async () => {
    const w = world({ ticketOver: { staging: 'stage-1' }, extraDeps: { selectOwnTests: () => { during(w); return { ok: true, base: w.repo.baseSha, files: [], counts: '0 files' }; } } });
    const queued = [];
    w.f.m._queueAutoMerge = (_team, id) => queued.push(id);
    await w.loop();
    const t = w.f.one();
    assert.deepStrictEqual([(t.verifyHold || {}).step, t.verdict, t.unreviewed], want);
    assert.deepStrictEqual(queued, want[1] ? ['t1'] : []);
  });
}

test('_runTicketLoop: a staging folder switched to another branch at the staging tip selects no tests, and task retry selects them once the folder is back', async () => {
  const picked = [];
  const w = world({ ticketOver: { staging: 'stage-1' }, extraDeps: { selectOwnTests: ({ tree }) => { picked.push(git(tree, ['rev-parse', 'HEAD'])); return { ok: false, reason: 'nothing-touched', message: 'none' }; } } });
  const queued = [];
  w.f.m._queueAutoMerge = (_team, id) => queued.push(id);
  git(w.wt, ['checkout', '-q', '-b', 'tl-other', 'stage-1']);
  await w.loop();
  const t = w.f.one();
  assert.deepStrictEqual([picked, t.verdict, t.unreviewed, queued], [[], undefined, undefined, []]);
  assert.deepStrictEqual([t.verifyHold.step, t.verifyHold.recovery, t.loopStep], ['verify: branch-mismatch', 'infra', 'verify']);
  assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: verify: branch-mismatch']);

  git(w.wt, ['checkout', '-q', 'tl-1']);
  w.f.m._taskRetry(w.f.m.sessions.get('lead'), w.f.team, { type: 'task', sub: 'retry', id: 't1' }, () => {});
  await until(() => queued.length);
  assert.deepStrictEqual([picked, w.f.one().verdict, queued], [[w.repo.tips[1]], 'ACCEPT', ['t1']]);
});

test('_resumeSnapshot: the seat of an open staging ticket reads its staging branch as the target', () => {
  const w = world({ ticketOver: { staging: 'stage-1', state: 'open', loopStep: undefined } });
  assert.match(w.f.m._resumeSnapshot(w.f.m.sessions.get('team-hand')), /; stage-1 [0-9a-f]+ "/);
});

const reviewers = (f) => f.persistence.list().filter((e) => e.reviewTicket === 't1');

test('_spawnTicketReview, _reviewBindingOf: the binding carries the commit git gave for the diff, and a row that records another one spawns no reviewer', async () => {
  const good = world();
  await good.loop();
  assert.deepStrictEqual([good.escalated(), reviewers(good.f).map((r) => r.reviewHead)], [[], [good.repo.tips[1]]]);

  const w = world();
  const spawn = w.f.m._spawnTicketReview;
  w.f.m._spawnTicketReview = (...a) => {
    w.patch('t1', (t) => ({ rounds: t.rounds.map((r) => ({ ...r, headSha: w.repo.tips[2] })) }));
    return spawn.apply(w.f.m, a);
  };
  await w.loop();
  assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: review: head-moved']);
  assert.ok(w.f.esc()[0].body.includes('ticket t1 does not match git or the team settings (head-moved): '));
  assert.deepStrictEqual([reviewers(w.f), w.f.one().verifyHold.step, w.f.one().loopStep], [[], 'review: head-moved', 'verify']);
  assert.strictEqual(w.f.m._reviewBindingOf(w.f.team, w.f.one(), 1).reviewHead, w.repo.tips[1]);

  w.f.m._spawnTicketReview = spawn;
  w.f.m._taskRetry(w.f.m.sessions.get('lead'), w.f.team, { type: 'task', sub: 'retry', id: 't1' }, () => {});
  await until(() => reviewers(w.f).length || w.f.esc().length > 1);
  assert.deepStrictEqual(reviewers(w.f).map((r) => r.reviewHead), [w.repo.tips[1]], 'task retry writes the diff again and binds to it');
});

test('_spawnTicketReview: a row with no entry for the round gets no reviewer', async () => {
  const w = world();
  const spawn = w.f.m._spawnTicketReview;
  w.f.m._spawnTicketReview = (...a) => { w.patch('t1', (t) => ({ rounds: t.rounds.filter((r) => r.round !== 1) })); return spawn.apply(w.f.m, a); };
  await w.loop();
  assert.deepStrictEqual(w.escalated(), ['[ticket t1 ESCALATED] the loop stopped at: review: head-moved']);
  assert.deepStrictEqual([reviewers(w.f), w.f.one().verifyHold.step], [[], 'review: head-moved']);
});

for (const [key, breakIt] of TREE_CASES) {
  test(`_runTicketLoop, review-first: ${key} writes no diff and starts no reviewer`, async () => {
    const w = world();
    w.f.team.mergeLane = 'review-first';
    breakIt(w);
    await w.loop();
    assert.deepStrictEqual(w.escalated(), [`[ticket t1 ESCALATED] the loop stopped at: verify: ${key}`]);
    assert.deepStrictEqual([reviewers(w.f), w.f.one().rounds[0].diffFile, w.f.one().verifyHold.recovery], [[], undefined, 'infra']);
  });
}

test('_runTicketLoop, review-first: the folder is read against git once, and a row with no folder is not checked', async () => {
  const w = world();
  w.f.team.mergeLane = 'review-first';
  await w.loop();
  assert.deepStrictEqual([w.lists, reviewers(w.f).length], [1, 1]);
  const none = world();
  none.f.team.mergeLane = 'review-first';
  none.tree('t1', { path: undefined });
  await none.loop();
  assert.deepStrictEqual([none.lists, reviewers(none.f).length], [0, 1]);
});

async function accepted(w) {
  await w.loop();
  const [rec] = reviewers(w.f);
  assert.strictEqual(rec.reviewHead, w.repo.tips[1], 'ENTER: the reviewer is bound to the diffed commit');
  let release;
  w.f.m._mergeChain = new Promise((r) => { release = r; });
  w.f.seat(rec.name);
  w.f.m._handleReviewDone(w.f.m.sessions.get(rec.name), ACCEPT);
  assert.strictEqual(w.f.one().mergeWaiting, 'queued', 'ENTER: the merge waits its turn');
  return async () => { release(); await new Promise((r) => setImmediate(r)); await w.f.m._mergeChain; };
}
const setHead = (w, sha) => w.patch('t1', (t) => ({ rounds: t.rounds.map((r) => ({ ...r, headSha: sha })) }));

for (const [what, change] of [
  ['the branch moved and the row followed it', (w) => setHead(w, commitOnBranch(w.repo.dir, 'tl-1', 'late.txt', 'late\n'))],
  ['the row alone records another commit', (w) => setHead(w, w.repo.tips[2])],
  ['the branch moved', (w) => commitOnBranch(w.repo.dir, 'tl-1', 'late.txt', 'late\n')],
]) {
  test(`_mergeReady: ${what} after the ACCEPT: tip-not-reviewed`, async () => {
    const w = world();
    const turn = await accepted(w);
    change(w);
    await turn();
    assert.deepStrictEqual([w.escalated(), w.at('master')], [['[ticket t1 ESCALATED] the loop stopped at: merge: tip-not-reviewed'], w.repo.baseSha]);
  });
}

test('_noteHead, _notedHead, _mergeReady: an ACCEPT whose commit is still the tip merges that commit', async () => {
  const w = world();
  await (await accepted(w))();
  assert.deepStrictEqual([w.escalated(), w.at('master^2')], [[], w.repo.tips[1]]);
});

test('_autoMergeTicket: a commit that lands between the last check and the merge stays out of it', async () => {
  let late = null;
  const w = world({ gitOver: { mergeNoFf: async (...a) => { late = commitOnBranch(w.repo.dir, 'tl-1', 'late.txt', 'late\n'); return realGit.mergeNoFf(...a); } } });
  await w.merge();
  assert.deepStrictEqual([w.at('tl-1'), w.at('master^2')], [late, w.repo.tips[1]]);
});

test('_landMergeCandidate: what is published is the commit that was tested, not the one the row names by then', async () => {
  const c = candidateFixture(['green']);
  const land = c.f.m._landMergeCandidate;
  c.f.m._landMergeCandidate = (...a) => {
    const row = c.f.one();
    const other = git(c.repo.dir, ['commit-tree', '-p', row.mergeCandidate.sha, '-m', 'untested', `${row.mergeCandidate.sha}^{tree}`]);
    c.f.tstore.save(c.f.team.root, [{ ...row, mergeCandidate: { ...row.mergeCandidate, sha: other } }]);
    return land.apply(c.f.m, a);
  };
  await c.run();
  assert.deepStrictEqual([c.published.map((p) => p.sha), c.f.masterHead()], [[c.built[0].sha], c.built[0].sha]);
});

async function stoppedAtSpawn() {
  const w = world();
  const { create } = w.f.m;
  w.f.m.create = async () => { throw new Error('no pty'); };
  await w.loop();
  await until(() => w.f.esc().length > 0);
  w.f.m.create = create;
  assert.deepStrictEqual([w.escalated(), reviewers(w.f)], [['[ticket t1 ESCALATED] the loop stopped at: review: spawn'], []], 'ENTER');
  w.said = [];
  w.retry = () => w.f.m._taskRetry(w.f.m.sessions.get('lead'), w.f.team, { type: 'task', sub: 'retry', id: 't1' }, (m) => w.said.push(m));
  return w;
}

test('_taskRetry: a seat that switched its branch after the escalation gets no reviewer until its folder is back', async () => {
  const w = await stoppedAtSpawn();
  git(w.wt, ['checkout', '-q', '-b', 'tl-other']);
  const before = w.f.one();
  w.retry();
  await until(() => w.said.length > 0);
  assert.match(w.said[0], /^error: ticket t1 does not match git or the team settings \(branch-mismatch\): .*; no reviewer was spawned and nothing was re-run$/);
  assert.deepStrictEqual([w.said.length, w.f.created, reviewers(w.f), w.f.one()], [1, [], [], before]);

  git(w.wt, ['checkout', '-q', 'tl-1']);
  w.retry();
  await until(() => w.f.created.length > 0);
  assert.match(w.said[1], /^ticket t1 spawning its reviewer again on tl-1 at /);
});

for (const [what, meanwhile, spawned] of [
  ['a second retry', (w) => w.retry(), 1],
  ['a new commit on the branch', (w) => git(w.wt, ['commit', '-q', '--allow-empty', '-m', 'late']), 0],
  ['a cancel', (w) => w.patch('t1', () => ({ state: 'cancelled' })), 0],
]) {
  test(`_taskRetry: ${what} while the folder is checked is refused or refuses it`, async () => {
    const w = await stoppedAtSpawn();
    w.retry();
    meanwhile(w);
    await until(() => w.said.length === 1 + spawned && w.f.created.length === spawned);
    const refused = 'error: ticket t1 or its branch changed while its folder was checked; nothing was re-run';
    assert.strictEqual(w.said.filter((m) => m === refused).length, 1, w.said.join('\n'));
  });
}

test('_taskRetry: a check that throws is a reply, and the row stays as it was', async () => {
  const w = await stoppedAtSpawn();
  const before = w.f.one();
  w.f.m._ticketTreeRefusal = async () => { throw new Error('the board is unread'); };
  w.retry();
  await until(() => w.said.length > 0);
  assert.deepStrictEqual([w.said, w.f.created, w.f.one()], [['error: task retry failed: the board is unread'], [], before]);
});
