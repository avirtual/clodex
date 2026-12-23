'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');

const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, mkRepoWithChangelog, plantLock, clearLock,
  captureRetries, WAITING, spyQueue, bootLoop, stepRetry, addMergeTicket, worktreeCount, topoSubjects,
  mergeMarker, earlierResult, boxMergeClient, hostHoldFor, mergeShaOf,
} = require('./lib/ticket-auto-merge-fixture');

test('a repo whose trunk is main with no master: the loop merges into main and the MERGED notice names main', async () => {
  const repo = mkRepo({ trunk: 'main' });
  assert.throws(() => git(repo.dir, ['rev-parse', '--verify', '--quiet', 'refs/heads/master']),
    'ENTER: the fixture repo has no master');
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = git(repo.dir, ['rev-parse', 'main']);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation, in particular not on-master');
  const head = git(repo.dir, ['rev-parse', 'main']);
  assert.notStrictEqual(head, before, 'main moved');
  assert.strictEqual(git(repo.dir, ['rev-list', '--parents', '-n', '1', 'main']).split(/\s+/).length, 3, 'a merge commit on main');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].body, /^\[ticket t1 MERGED\] tl-1 → main as /);
  assert.match(notes[0].body, /Suite on main after the merge/);
  assert.doesNotMatch(notes[0].body, /\bmaster\b/);
});

test('a configured trunk that is not the checked-out branch trips the guard, naming the configured branch', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'release']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  f.team.trunk = 'release';

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: on-master/, 'the fail key stays on-master');
  assert.match(esc[0].body, /on "master", not the team's trunk release/);
  assert.match(esc[0].body, /check out release in /);
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  assert.strictEqual(git(repo.dir, ['rev-parse', 'release']), repo.baseSha, 'nor did release');
});

test('trunk @head: a ticket that recorded feat-1 merges into feat-1 while the root is on feat-1', async () => {
  const repo = mkRepo();
  git(repo.dir, ['checkout', '-q', '-b', 'feat-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: repo.baseSha, baseBranch: 'feat-1' } } });
  f.team.trunk = '@head';

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.strictEqual(git(repo.dir, ['rev-list', '--parents', '-n', '1', 'feat-1']).split(/\s+/).length, 3, 'a merge commit on feat-1');
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].body, /^\[ticket t1 MERGED\] tl-1 → feat-1 as /);
});

test('trunk @head: a ticket that recorded feat-1 refuses on-master, naming feat-1, while the root is on feat-2', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'feat-1']);
  git(repo.dir, ['checkout', '-q', '-b', 'feat-2']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: repo.baseSha, baseBranch: 'feat-1' } } });
  f.team.trunk = '@head';

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: on-master/);
  assert.match(esc[0].body, /on "feat-2", not the team's trunk feat-1/);
  assert.match(esc[0].body, /check out feat-1 in /);
  assert.strictEqual(git(repo.dir, ['rev-parse', 'feat-1']), repo.baseSha, 'feat-1 did not move');
  assert.strictEqual(git(repo.dir, ['rev-parse', 'feat-2']), repo.baseSha, 'nor did feat-2');
});

function runnerFollowsSite(f, repo) {
  const sites = [];
  const orig = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = (team, ticket, runIn, opts) => {
    sites.push(runIn);
    if (runIn && runIn !== team.root && !(opts && opts.preMerge)) {
      fsReal.mkdirSync(pathReal.join(runIn, 'scripts'), { recursive: true });
      fsReal.copyFileSync(pathReal.join(repo.dir, 'scripts', 'run-tests.js'), pathReal.join(runIn, 'scripts', 'run-tests.js'));
    }
    return orig(team, ticket, runIn, opts);
  };
  return sites;
}

const rootHeadFile = (repo) => fsReal.readFileSync(pathReal.join(repo.dir, '.git', 'HEAD'), 'utf8');
const subjects = (repo, ref) => git(repo.dir, ['log', '--format=%s', ref]).split('\n');

test('staging: a ticket stamped for stage-1 merges into stage-1, master does not move, and the MERGED notice names stage-1', async () => {
  const repo = mkRepo();
  git(repo.dir, ['checkout', '-q', '-b', 'stage-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1' } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.strictEqual(git(repo.dir, ['rev-list', '--parents', '-n', '1', 'stage-1']).split(/\s+/).length, 3, 'a merge commit on stage-1');
  assert.strictEqual(worktreeCount(repo), 1, 'the root on stage-1 is the merge site: no worktree was added');
  assert.strictEqual(fsReal.existsSync(pathReal.join(repo.dir, '.clodex-wt')), false);
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].body, /^\[ticket t1 MERGED\] tl-1 → stage-1 as /);
});

test('staging: with the root on master, a stage-1 ticket merges in the loop checkout and a trunk ticket in the root, each on its own branch', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-2', 'trunk.txt', 'trunk work\n');
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1' } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  addMergeTicket(f, repo, 't2', 'tl-2');
  const sites = runnerFollowsSite(f, repo);
  const stagingTree = pathReal.join(repo.dir, '.clodex-wt', 'staging-stage-1');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.deepStrictEqual(subjects(repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base']);
  assert.strictEqual(git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'master', 'the root is still on master');
  assert.strictEqual(rootHeadFile(repo), 'ref: refs/heads/master\n', 'the root HEAD file is untouched');
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  assert.strictEqual(git(stagingTree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'stage-1');
  assert.strictEqual(git(stagingTree, ['rev-parse', 'HEAD']), git(repo.dir, ['rev-parse', 'stage-1']));
  assert.deepStrictEqual(git(repo.dir, ['status', '--porcelain']), '', 'the root checkout stays clean');

  await f.m._autoMergeTicket(f.team, 't2', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.deepStrictEqual(subjects(repo, 'master'), ['Merge t2: make the widget reentrant — tasks/merge-fixture', 'work on trunk.txt', 'base']);
  assert.deepStrictEqual(subjects(repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base'], 'the trunk merge left stage-1 alone');
  assert.deepStrictEqual(sites, [repo.dir], 'only the trunk merge ran a post-merge suite');
  assert.deepStrictEqual(f.landed().map((n) => n.body.split(' as ')[0]), ['[ticket t1 MERGED] tl-1 → stage-1', '[ticket t2 MERGED] tl-2 → master']);
});

test('staging: a second stage-1 merge reuses the loop checkout, adding the worktree once', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  git(repo.dir, ['branch', 'tl-2']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-2', 'more.txt', 'more work\n');
  const real = require('../git-worktree');
  const adds = [];
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1' }, gitOver: { addBranchWorktree: (...a) => { adds.push(a); return real.addBranchWorktree(...a); } } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  addMergeTicket(f, repo, 't2', 'tl-2', { staging: 'stage-1' });
  runnerFollowsSite(f, repo);
  const stagingTree = pathReal.join(repo.dir, '.clodex-wt', 'staging-stage-1');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  await f.m._autoMergeTicket(f.team, 't2', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.deepStrictEqual(adds, [[repo.dir, stagingTree, 'stage-1']], 'one worktree add');
  assert.strictEqual(worktreeCount(repo), 2, 'the root and one staging checkout');
  assert.deepStrictEqual(subjects(repo, 'stage-1').filter((s) => s.startsWith('Merge ')), ['Merge t2: make the widget reentrant — tasks/merge-fixture', 'Merge t1: make the widget reentrant — tasks/merge-fixture']);
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
});

test('staging: with stage-1 checked out in a foreign worktree, the merge escalates on-staging with git\'s refusal and stage-1 stays put', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const foreign = pathReal.join(mkTmpRoot('clodex-merge-foreign-'), 'fw');
  git(repo.dir, ['worktree', 'add', '-q', foreign, 'stage-1']);
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1' } });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  const stagingTree = pathReal.join(repo.dir, '.clodex-wt', 'staging-stage-1');
  let refusal = null;
  try { execFileSync('git', ['-C', repo.dir, 'worktree', 'add', stagingTree, 'stage-1'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { refusal = String(e.stderr).trim(); }
  assert.ok(refusal, 'ENTER: git really refuses a second checkout of stage-1');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.strictEqual(esc[0].body, [
    '[ticket t1 ESCALATED] the loop stopped at: merge: on-staging',
    '',
    `EVIDENCE: the checkout of the staging branch stage-1 at ${stagingTree} could not be prepared: ${refusal}`,
    'ALREADY TRIED: nothing was merged; tl-1 still waits to land on stage-1',
    '',
    'Nothing was torn down — the worktree, the branch and the seat are exactly as they were.',
  ].join('\n'));
  assert.strictEqual(git(repo.dir, ['rev-parse', 'stage-1']), repo.baseSha, 'stage-1 did not move');
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  assert.strictEqual(fsReal.existsSync(stagingTree), false, 'no staging checkout was left behind');
  assert.strictEqual(f.one().mergeError, 'on-staging');
});

test('staging: a team root that is a symlink in a read-only parent lands its first staging merge in a checkout beside the real repo', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const realDir = fsReal.realpathSync(repo.dir);
  const linkParent = mkTmpRoot('clodex-merge-link-');
  const link = pathReal.join(linkParent, 'work');
  fsReal.symlinkSync(realDir, link);
  const tree = `${realDir}-staging-stage-1`;
  const f = mkMerge({ repo: { dir: link, baseSha: repo.baseSha }, ticketOver: { staging: 'stage-1' } });
  f.team.trunk = 'master';
  f.team.worktrees = 'sibling';
  fsReal.chmodSync(linkParent, 0o555);
  try {
    await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  } finally {
    fsReal.chmodSync(linkParent, 0o755);
  }

  assert.deepStrictEqual(f.esc().map((e) => e.body.split('\n')[0]), [], 'no escalation');
  assert.deepStrictEqual(subjects(repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base']);
  assert.strictEqual(git(tree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'stage-1', 'the checkout sits beside the real repo');
  assert.deepStrictEqual(fsReal.readdirSync(linkParent), ['work'], 'nothing was created beside the link');
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
  git(realDir, ['worktree', 'remove', '--force', tree]);
});

test('t2631: a staging merge runs no post-merge suite, so a red runner in the staging checkout reverts nothing', async () => {
  const repo = mkRepo();
  git(repo.dir, ['branch', 'stage-1']);
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { staging: 'stage-1' }, suite: 'red' });
  f.team.trunk = 'master';
  f.team.worktrees = 'in-root';
  const sites = runnerFollowsSite(f, repo);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), []);
  assert.deepStrictEqual(topoSubjects(repo, 'stage-1'), ['Merge t1: make the widget reentrant — tasks/merge-fixture', 'work on work.txt', 'base']);
  assert.deepStrictEqual([sites, f.masterHead(), (f.one().suiteProvenance || {}).postMerge || null, f.one().mergeWaiting || null], [[], repo.baseSha, null, null]);
});

test('trunk @head: a ticket with no recorded base branch refuses, naming the cause', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  f.team.trunk = '@head';

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /could not resolve the merge target branch for team: trunk is @head and this ticket recorded no base branch/);
  assert.strictEqual(f.masterHead(), repo.baseSha, 'master did not move');
});

test('bare [agent:team trunk] on an @head team says each ticket merges into its start branch', async () => {
  const repo = mkRepo();
  const f = mkMerge({ repo });
  f.team.trunk = '@head';
  const replies = [];
  await f.m._handleTeamTrunk(f.team, { type: 'team', sub: 'trunk', branch: null }, (msg) => replies.push(msg));
  assert.deepStrictEqual(replies, ['trunk of team is @head — each ticket merges into the branch the root was on when it started']);
});

test('[agent:team trunk <branch>] refuses a branch the root repo does not have, naming the ones it does', async () => {
  const repo = mkRepo();
  const f = mkMerge({ repo });
  const intent = require('../intent-registry').parseWithRegistry('[agent:team trunk nope]');
  assert.strictEqual(intent && intent.sub, 'trunk');
  assert.strictEqual(intent.branch, 'nope');
  const replies = [];
  await f.m._handleTeamTrunk(f.team, intent, (msg) => replies.push(msg));
  assert.strictEqual(replies.length, 1);
  assert.match(replies[0], /^error: no branch "nope" in /);
  assert.match(replies[0], /it has: .*\bmaster\b/);
  assert.match(replies[0], /\btl-1\b/);
  assert.strictEqual(f.team.trunk, undefined, 'nothing was written');
});

test('bare [agent:team trunk] reports the derived value when none is set', async () => {
  const repo = mkRepo({ trunk: 'main' });
  const f = mkMerge({ repo });
  const replies = [];
  await f.m._handleTeamTrunk(f.team, { type: 'team', sub: 'trunk', branch: null }, (msg) => replies.push(msg));
  assert.match(replies[0], /trunk of team is "main" \(derived from the repo's default branch; not set/);
});

test('t1237: a reject after ACCEPT cancels the merge that verdict queued, even once the rework is done again', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { verdict: 'ACCEPT', reviewRound: 1 } });
  const before = f.masterHead();
  let release;
  f.m._mergeChain = new Promise((r) => { release = r; });
  const chain = f.m._queueAutoMerge(f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT);

  const replies = [];
  f.m._taskReject(f.m.sessions.get('lead'), f.team,
    { id: 't1', body: 'the CHANGELOG line is false' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject landed while the merge was queued');
  const rows = f.tstore.load(f.team.root);
  Object.assign(rows[0], { state: 'done', loopStep: 'verify', closedAt: Date.now() });
  f.tstore.save(f.team.root, rows);

  release();
  await chain;

  assert.strictEqual(f.masterHead(), before, 'the stale ACCEPT merged nothing');
  assert.deepStrictEqual(f.landed(), [], 'and no MERGED notice went out');
  assert.ok(f.logs.some((l) => /auto-merge for t1 CANCELLED/.test(l.msg)),
    `the skipped chain entry says why. Logs:\n${f.logs.map((l) => l.msg).join('\n')}`);
  assert.strictEqual(f.one().loopStep, 'verify', 'the rework round is left to the loop');
});

test('t1237: a task done after a reject that landed mid-merge goes back to review, not to a close-out', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { verdict: 'ACCEPT', reviewRound: 1 } });
  const realCloseOut = f.m._closeOutMergedTicket.bind(f.m);
  let closeOutCalls = 0;
  f.m._closeOutMergedTicket = async (...args) => { closeOutCalls += 1; return realCloseOut(...args); };
  const loops = [];
  f.m._runTicketLoop = (team, id) => { loops.push(id); };

  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const out = await realSuite(...args);
    const replies = [];
    f.m._taskReject(f.m.sessions.get('lead'), f.team,
      { id: 't1', body: 'round 2: the report over-states the claim' }, (msg) => replies.push(msg));
    assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject landed mid-suite');
    f.m._taskDone(f.m.sessions.get('team-hand'), f.team,
      { id: 't1', body: 'reworked; suite green' }, (msg) => replies.push(msg));
    return out;
  };

  await f.m._autoMergeTicket(f.team, 't1', { ...LANDED, reworkRound: 0 }, ACCEPT);

  const t = f.one();
  assert.strictEqual(t.state, 'done', 'ENTER: the rework was closed again before the close-out');
  assert.deepStrictEqual(loops, ['t1'], 'ENTER: the task done started the loop for round 2');
  assert.strictEqual(closeOutCalls, 0, 'the stale ACCEPT does not close out the rework round');
  assert.strictEqual(t.loopStep, 'verify', 'the rework is still on its way to review round 2');
  assert.ok(!t.closedOut && !t.loopClosedOut && t.acceptedBy === undefined, 'nothing accepted the rework');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the in-flight merge itself stands and is reported');
  assert.ok(notes[0].body.includes('Reopened by rework (rejected, rework round 1) during the post-merge suite'),
    `the notice says the rework round is live. Got:\n${notes[0].body}`);
});

test('t1237: a merge whose branch moved past the merged sha names both in the MERGED notice', async () => {
  const repo = mkRepo();
  const mergedTip = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  let tip = null;
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const out = await realSuite(...args);
    tip = git(repo.dir, ['commit-tree', `${mergedTip}^{tree}`, '-p', mergedTip, '-m', 'rework']);
    git(repo.dir, ['update-ref', 'refs/heads/tl-1', tip]);
    return out;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the merge landed');
  assert.ok(notes[0].body.includes(`Merged tl-1 at ${mergedTip}, NOT its tip: the branch is now at ${tip}`),
    `the notice names the merged sha and the tip. Got:\n${notes[0].body}`);
});

test('t1237: a merge of the branch tip adds no tip line', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the merge landed');
  assert.ok(!/NOT its tip/.test(notes[0].body), `Got:\n${notes[0].body}`);
});

test('t1237: a boot-requeued merge still waiting in the chain is cancelled by a reject, even once the rework is done again', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: WAITING, bootTeams: true });
  const before = f.masterHead();
  let release;
  f.m._mergeChain = new Promise((r) => { release = r; });
  const queued = [];
  const realQueue = f.m._queueAutoMerge.bind(f.m);
  f.m._queueAutoMerge = (...args) => { const p = realQueue(...args); queued.push(p); return p; };

  await f.m._requeueWaitingMerges();
  assert.strictEqual(queued.length, 1, 'ENTER: the boot pass requeued the waiting merge');

  const replies = [];
  f.m._taskReject(f.m.sessions.get('lead'), f.team,
    { id: 't1', body: 'the CHANGELOG line is false' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject landed while the requeued merge waited');
  const rows = f.tstore.load(f.team.root);
  Object.assign(rows[0], { state: 'done', loopStep: 'verify', closedAt: Date.now() });
  f.tstore.save(f.team.root, rows);

  release();
  await queued[0];

  assert.strictEqual(f.masterHead(), before, 'the stale ACCEPT merged nothing');
  assert.deepStrictEqual(f.landed(), [], 'and no MERGED notice went out');
  assert.ok(f.logs.some((l) => /auto-merge for t1 CANCELLED/.test(l.msg)),
    `the skipped chain entry says why. Logs:\n${f.logs.map((l) => l.msg).join('\n')}`);
  assert.strictEqual(f.one().loopStep, 'verify', 'the rework round is left to the loop');
});

test('an accept that closes the ticket out while the merge resolves its target stamps no MERGE FAILED and escalates nothing', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  let f = null;
  f = mkMerge({
    repo,
    gitOver: {
      mergeTargetFor: async (team) => {
        const board = f.tstore.load(f.team.root);
        Object.assign(board[0], { closedOut: true, acceptedAt: Date.now(), acceptedBy: 'lead' });
        f.tstore.save(f.team.root, board);
        git(repo.dir, ['branch', '-D', 'tl-1']);
        return require('../git-worktree').mergeTargetFor(team);
      },
    },
  });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.throws(() => git(repo.dir, ['rev-parse', '--verify', '--quiet', 'tl-1']), 'ENTER: tl-1 no longer resolves');
  assert.strictEqual(f.one().closedOut, true, 'ENTER: the accept closed the ticket out');
  assert.strictEqual(f.one().mergeError, undefined);
  assert.deepStrictEqual(f.esc(), []);
});

test('a branch that moves CHANGELOG.md out of the root is not told no entry is owed', async () => {
  const { repo, ticketOver } = mkRepoWithChangelog();
  git(repo.dir, ['checkout', '-q', 'tl-1']);
  fsReal.mkdirSync(pathReal.join(repo.dir, 'docs'), { recursive: true });
  git(repo.dir, ['mv', 'CHANGELOG.md', 'docs/CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'move the changelog']);
  git(repo.dir, ['checkout', '-q', 'master']);
  const f = mkMerge({ repo, ticketOver });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge happened');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: exactly one merge notification');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'CHANGELOG.md')), 'ENTER: the root CHANGELOG.md is gone');
  assert.doesNotMatch(notes[0].body, /no entry is owed/);
});

for (const row of [
  { terminal: 'merged', finish: (repo) => { clearLock(repo); }, escalations: 0 },
  { terminal: 'failed at clean-tree', finish: (repo) => { clearLock(repo); fsReal.writeFileSync(pathReal.join(repo.dir, 'dirty.txt'), 'x\n'); }, escalations: 1 },
  { terminal: 'escalated at the one-hour cap', finish: (repo, f, clock) => { clock.now = 8_600_001; }, escalations: 1 },
]) {
  test(`t2228: a deferred merge leaves a merge-waiting marker and clears it once ${row.terminal}`, async () => {
    const repo = mkRepo();
    commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
    const f = mkMerge({ repo });
    const r = captureRetries(f);
    const clock = { now: 5_000_000 };
    f.m._mergeRetryNow = () => clock.now;
    plantLock(repo);

    await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
    assert.deepStrictEqual(mergeMarker(repo), { ticket: 't1', at: 5_000_000 }, 'the deferral wrote the marker');
    assert.ok(r.scheduled[0].ms < 180_000, 'the retry rewrites the marker inside run-tests.js\'s three-minute freshness window');

    row.finish(repo, f, clock);
    await stepRetry(r, f);

    assert.strictEqual(r.scheduled.length, 0, 'ENTER: the retry reached a terminal state');
    assert.strictEqual(f.esc().length, row.escalations);
    assert.strictEqual(mergeMarker(repo), null, 'the marker is gone');
  });
}

test('t2228: a merge does not clear a marker another queued merge wrote', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.merge-waiting'), '{"ticket":"t7","at":5000000}\n');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.match(f.masterLog(), /Merge t1:/, 'ENTER: t1 merged');
  assert.deepStrictEqual(mergeMarker(repo), { ticket: 't7', at: 5_000_000 });
});

test('t2264: under gate:shadow the post-merge shadow job carries the merge commit\'s sha, not the branch\'s', async () => {
  const { createSuiteClient } = require('../suite-client');
  const repo = mkRepo();
  const branchSha = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const posts = [];
  const conn = {
    suiteAsk: async (method, p, body) => {
      if (p === '/api/suite/info') return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
      if (method === 'POST' && p === '/api/suite/jobs') { posts.push(body); return { status: 200, body: { ok: false, error: 'stop here' } }; }
      return { status: 200, body: { ok: true } };
    },
  };
  f.deps.getSuiteClient = () => createSuiteClient({ getPeerManager: () => ({ get: () => conn }), sleep: async () => {} });
  f.m._runnerPeerStatus = () => ({ id: 'p1' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'shadow' };
  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge landed green');
  const merged = f.masterHead();
  assert.notStrictEqual(merged, branchSha);
  assert.deepStrictEqual(posts.map((b) => [b.kind, b.ticket, b.sha]), [['post-merge', 't1', merged]]);
});

for (const [box, home] of [['green', 'red'], ['red', 'green']]) {
  test(`t2338: under gate:on a post-merge box ${box} decides over a ${home} home suite, which never runs`, async () => {
    const repo = mkRepo();
    commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
    const f = mkMerge({ repo, suite: home });
    await earlierResult(repo, []);
    const posts = [];
    const b = boxMergeClient(box, posts);
    f.deps.getSuiteClient = () => b.client;
    f.m._runnerPeerStatus = () => ({ id: 'p1' });
    f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
    f.team.dir = mkTmpRoot('clodex-box-merge-');
    require('../team-box').writeBox(f.team.dir, b.def);
    const homeRuns = [];
    const real = f.m._runTicketSuite.bind(f.m);
    f.m._runTicketSuite = async (...args) => { const out = await real(...args); homeRuns.push(out.runnerPid); return out; };
    await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
    assert.deepStrictEqual(posts.length, 1, 'ENTER: one box job');
    assert.deepStrictEqual(homeRuns, [null], 'the home suite never spawned');
    if (box === 'green') {
      assert.deepStrictEqual(f.esc(), []);
      assert.strictEqual(f.landed().length, 1, 'ENTER: merged');
      assert.match(f.landed()[0].body, /Suite on master after the merge: 5\/5 passing, 0 failing \(exit 0\) \(box\)\./);
    } else {
      const esc = f.esc();
      assert.strictEqual(esc.length, 1, 'ENTER: the red box escalated');
      assert.match(esc[0].body, /REVERTED the merge/);
      assert.match(esc[0].body, /after the merge — 4\/5 passing, 1 failing \(exit 1\) \(box\)\nFAILING: box only/);
    }
  });
}

for (const [result, notice, merged] of [
  [{ unknown: 'the suite did not finish within 1800000ms (killed)', res: null, record: null }, '(run budget) at <at>, <n> min after the attempt began: the suite did not finish within 1800000ms (killed).', 'green'],
  [{ unknown: 'cancelled on runner', res: null, record: null }, '(outcome unknown) at <at>, <n> min after the attempt began: cancelled on runner.', 'red'],
]) {
  test(`t2922: _announceHomeRun, _stampHomeSuite — a post-merge box run that ends ${JSON.stringify(result.unknown)} sends the lead one notice before the ${merged} home suite spawns, and the board names the home run`, async () => {
    const repo = mkRepo();
    commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
    const cp = require('node:child_process');
    const atSpawn = [];
    let f = null;
    const notes = () => f.gated.filter((g) => g.target === 'lead' && /the runner did not decide the/.test(g.body)).map((g) => g.body);
    f = mkMerge({ repo, suite: merged, extraDeps: { childProcess: { ...cp, spawn: (...a) => {
      if (String((a[1] || [])[0]).endsWith('run-tests.js')) atSpawn.push({ notes: notes().length, cwd: a[2].cwd, board: f.m._taskListText(f.team, 'done', Date.now()) });
      return cp.spawn(...a);
    } } } });
    const b = boxMergeClient('green', []);
    f.deps.getSuiteClient = () => ({ ...b.client, run: async () => result });
    f.m._runnerPeerStatus = () => ({ id: 'p1' });
    f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
    f.team.dir = mkTmpRoot('clodex-box-merge-');
    require('../team-box').writeBox(f.team.dir, b.def);
    await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
    const seen = merged === 'green' ? [[1, repo.dir]] : [[1, repo.dir], [2, repo.dir], [3, `${repo.dir}-pre-merge-${mergeShaOf(repo).slice(0, 12)}`]];
    assert.deepStrictEqual(atSpawn.map((s) => [s.notes, s.cwd]), seen, 'each home suite after its notice, in the team root unless it is the pre-merge one');
    assert.match(atSpawn[0].board, /\(merge waiting: merging, suite at home \(\d+s of 111 min\)\)/);
    assert.deepStrictEqual(notes().slice(0, 1).map((n) => n.replace(/ at \d{4}-\d\d-\d\dT[\d:.]+Z, \d+ min /, ' at <at>, <n> min ')), [
      `[ticket t1] the runner did not decide the post-merge suite ${notice}\n`
      + `The full suite now runs on this host in ${repo.dir}, limit 111 min. A pass closes the ticket; a failure is measured once more before a revert; a kill at the 111 min limit keeps the merge, holds the branch it is on and escalates to you.\n`
      + `Do not commit or merge anything in ${repo.dir} until the result arrives.`,
    ]);
    assert.deepStrictEqual([f.landed().length, f.esc().length], merged === 'green' ? [1, 0] : [0, 1]);
    assert.deepStrictEqual(['mergeWaiting' in f.one(), 'mergeWaitingHome' in f.one()], [false, false]);
  });
}

test('t2412: a rerouted post-merge box pass with a late red from the abandoned attempt names both runners and adds the late line to MERGED', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'red' });
  const b = boxMergeClient('green', []);
  const attempts = [{ runner: 'runner-0', jobId: 'j', outcome: 'late-fail' }, { runner: 'runner-1', jobId: 'j-2', outcome: 'pass' }];
  const client = { ...b.client, run: async (o) => ({ ...(await b.client.run(o)), attempts, rerouted: { from: 'runner-0', to: 'runner-1' } }) };
  f.deps.getSuiteClient = () => client;
  f.m._runnerPeerStatus = () => ({ id: 'p1' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  f.team.dir = mkTmpRoot('clodex-box-merge-');
  require('../team-box').writeBox(f.team.dir, b.def);
  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.deepStrictEqual(f.esc(), []);
  assert.strictEqual(f.landed().length, 1, 'ENTER: merged');
  const body = f.landed()[0].body;
  assert.match(body, /Suite on master after the merge: 5\/5 passing, 0 failing \(exit 0\) \(box, rerouted from runner-0 to runner-1\)\./);
  assert.deepStrictEqual(body.split('\n').filter((l) => /reported red late/.test(l)), ['runner runner-0 reported red late for the abandoned attempt; runner-1 decided green']);
});

test('a one-line ACCEPT verdict whose MUST-FIX reads "(none)" merges', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
    '**VERDICT**: ACCEPT — **MUST-FIX**: (none) — **NITS**: (1) the helper is duplicated in two files');

  assert.deepStrictEqual(f.esc(), [], 'the trailing separator and the NITS section are not a must-fix');
  assert.notStrictEqual(f.masterHead(), before, 'the branch landed');
});

test('a one-line ACCEPT verdict with a real must-fix still refuses', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
    '**VERDICT**: ACCEPT — **MUST-FIX**: (1) the lock is never released — **NITS**: (none)');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the gate refused');
  assert.match(esc[0].body, /the verdict is ACCEPT but its MUST-FIX body is not empty \(1 item\): 1\. the lock is never released/);
  assert.strictEqual(f.masterHead(), before, 'master did not move');
});

test('t2379: the post-merge run writes postMerge and leaves a box-decided verify record as it was', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const verify = {
    at: '2026-11-23T06:00:00.000Z', decidedBy: 'box', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: 'a'.repeat(40),
    runner: 'runner-1', jobId: 'job-1', definitionHash: 'd'.repeat(64), image: `sha256:${'e'.repeat(64)}`, fallback: null, fallbackCode: null, fallbackClass: null,
  };
  const f = mkMerge({ repo, ticketOver: { suiteProvenance: { verify, postMerge: null } } });
  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.landed().length, 1, 'ENTER: the merge landed');
  const got = f.one().suiteProvenance;
  assert.deepStrictEqual(got.verify, verify);
  assert.deepStrictEqual({ ...got.postMerge, at: typeof got.postMerge.at }, {
    at: 'string', decidedBy: 'home', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: null,
    runner: null, jobId: null, definitionHash: null, image: null, fallback: null, fallbackCode: null, fallbackClass: null,
  });
});

function countMerges(f) {
  const calls = [];
  const orig = f.m._autoMergeTicket;
  f.m._autoMergeTicket = function (...a) { calls.push(a[1]); return orig.apply(this, a); };
  return calls;
}

test('t2530: an ACCEPT under a host hold does not merge, reads queued, and merges once when the hold ends', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const hold = hostHoldFor(f);
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  assert.strictEqual(hold.active(), true, 'ENTER: the hold is engaged');
  const before = f.masterHead();
  const calls = countMerges(f);

  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(f.masterHead(), before, 'no merge commit while the restart waits');
  assert.strictEqual(f.one().mergeWaiting, 'queued');
  assert.deepStrictEqual(f.landed(), []);

  hold.onWaitEvent({ phase: 'dropped' });
  await f.m._mergeChain;

  assert.deepStrictEqual(calls, ['t1', 't1'], 'one held pass, then one start at release');
  assert.match(f.masterLog(), /Merge t1:/);
  assert.strictEqual(f.landed().length, 1);
  assert.ok(!('mergeWaiting' in f.one()));
});

test('t2530: a merge held by the host hold is requeued by the boot path after the relaunch', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined }, bootTeams: true });
  const hold = hostHoldFor(f);
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  const before = f.masterHead();

  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'queued', 'ENTER: the row is left queued');
  assert.strictEqual(f.masterHead(), before);

  f.deps.hostHold = null;
  f.m._mergeHostHeld = new Map();
  f.m._mergeRetryNow = () => 5_000_000;
  const calls = spyQueue(f);
  await bootLoop(f);

  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].ticketId, 't1');
  assert.deepStrictEqual(calls[0].retry, { attempt: 0, since: 5_000_000 });
  assert.deepStrictEqual(f.esc(), []);
});

test('t2530: a merge already merging when the host hold begins runs to its end', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const hold = hostHoldFor(f);
  const orig = f.m._runTicketSuite;
  let stampAtHold = null;
  f.m._runTicketSuite = function (...a) {
    stampAtHold = f.one().mergeWaiting;
    hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
    return orig.apply(this, a);
  };

  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(stampAtHold, 'merging', 'ENTER: the hold began mid-merge');
  assert.strictEqual(hold.active(), true);
  assert.match(f.masterLog(), /Merge t1:/);
  assert.strictEqual(f.landed().length, 1);
  assert.ok(!('mergeWaiting' in f.one()));
});

test('t2530: _resumeHostHeldMerges restarts a held lock-retry\'s budget, so a busy lock at release defers instead of failing', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const hold = hostHoldFor(f);
  const r = captureRetries(f);
  f.m._mergeRetryNow = () => 5_000_000;
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });

  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT, { attempt: 5, since: 1_000_000, firstSince: 1_000_000 });
  assert.strictEqual(f.one().mergeWaiting, 'queued', 'ENTER: the retrying merge was held');
  assert.strictEqual(r.scheduled.length, 0);

  plantLock(repo);
  hold.onWaitEvent({ phase: 'dropped' });
  await f.m._mergeChain;

  assert.strictEqual(r.scheduled.length, 1, 'the busy lock deferred the merge again');
  assert.ok(!('mergeError' in f.one()), `no MERGE FAILED: ${f.one().mergeError}`);
  assert.strictEqual(f.one().mergeWaiting, 'suite-in-flight');
  assert.deepStrictEqual(f.esc(), []);
  clearLock(repo);
});
