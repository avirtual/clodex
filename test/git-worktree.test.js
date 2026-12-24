// Run: node --test
// Covers git-worktree: create/remove round-trip in a real throwaway repo, the
// main-tree removal guard, branch-name validation, and the null-cwd / non-repo
// degradations. Uses os.tmpdir() and `git init`; skipped cleanly if git is absent.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

function gitAvailable() {
  try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}

function makeRepo() {
  const dir = mkTmpRoot('clodex-wt-');
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  run('init', '-q', '-b', 'master');
  run('config', 'user.email', 't@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hi\n');
  run('add', '-A');
  run('commit', '-qm', 'init');
  return dir;
}

test('repoToplevel: null for a non-repo path, resolves inside a repo', { skip: !gitAvailable() }, async () => {
  const notRepo = mkTmpRoot('clodex-nr-');
  assert.strictEqual(await wt.repoToplevel(notRepo), null);
  assert.strictEqual(await wt.repoToplevel(null), null);
  const repo = makeRepo();
  assert.strictEqual(fs.realpathSync(await wt.repoToplevel(repo)), fs.realpathSync(repo));
});

test('createWorktree: makes a new branch + dir, removeWorktree tears it down', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/feature-x');
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.branch, 'agent/feature-x');
  assert.ok(fs.existsSync(r.path) && fs.statSync(r.path).isDirectory());
  // The committed file is present in the new checkout.
  assert.ok(fs.existsSync(path.join(r.path, 'a.txt')));

  const rm = await wt.removeWorktree(r.path);
  assert.strictEqual(rm.ok, true, rm.error);
  assert.ok(!fs.existsSync(r.path));
});

function branchList(repo, branch) {
  return execFileSync('git', ['-C', repo, 'branch', '--list', branch], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
}

test('removeWorktree: deleteBranch drops the branch createWorktree minted', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/minted');
  assert.strictEqual(r.ok, true, r.error);
  assert.notStrictEqual(r.base, null, 'a branch this call created carries a non-null base');
  assert.ok(fs.existsSync(r.path), 'the worktree must exist before the call under test');
  assert.ok(branchList(repo, 'agent/minted').includes('agent/minted'), 'the branch must exist before the call under test');

  const rm = await wt.removeWorktree(r.path, { deleteBranch: r.branch });
  assert.strictEqual(rm.ok, true, rm.error);
  assert.strictEqual(rm.branchDeleted, 'agent/minted');
  assert.ok(!fs.existsSync(r.path));
  assert.strictEqual(branchList(repo, 'agent/minted'), '');
});

test('removeWorktree: a worktree dir already gone still honours deleteBranch and reports it', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/vanished');
  assert.strictEqual(r.ok, true, r.error);
  fs.rmSync(r.path, { recursive: true, force: true });
  assert.ok(branchList(repo, 'agent/vanished').includes('agent/vanished'), 'ENTER: the branch outlived its dir');

  const rm = await wt.removeWorktree(r.path, { repo, deleteBranch: r.branch });
  assert.strictEqual(rm.ok, true, rm.error);
  assert.strictEqual(rm.gone, true);
  assert.strictEqual(rm.branchDeleted, 'agent/vanished');
  assert.strictEqual(branchList(repo, 'agent/vanished'), '');

  const noRepo = await wt.removeWorktree(r.path, { deleteBranch: 'agent/other' });
  assert.strictEqual(noRepo.branchDeleted, null);
  assert.ok(noRepo.branchError, 'a branch that could not be deleted is reported');
});

test('removeWorktree: no deleteBranch keeps the branch', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/kept');
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(fs.existsSync(r.path), 'the worktree must exist before the call under test');
  assert.ok(branchList(repo, 'agent/kept').includes('agent/kept'), 'the branch must exist before the call under test');

  const rm = await wt.removeWorktree(r.path);
  assert.strictEqual(rm.ok, true, rm.error);
  assert.strictEqual(rm.branchDeleted, undefined);
  assert.ok(!fs.existsSync(r.path));
  assert.ok(branchList(repo, 'agent/kept').includes('agent/kept'));

  const rm2 = await wt.createWorktree(repo, 'agent/kept2');
  const rmNoOpt = await wt.removeWorktree(rm2.path, {});
  assert.strictEqual(rmNoOpt.ok, true, rmNoOpt.error);
  assert.ok(branchList(repo, 'agent/kept2').includes('agent/kept2'));
});

test('removeWorktree: an unmerged branch is kept and the refusal is reported', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/unmerged');
  assert.strictEqual(r.ok, true, r.error);
  const run = (...a) => execFileSync('git', ['-C', r.path, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  fs.writeFileSync(path.join(r.path, 'b.txt'), 'work\n');
  run('add', '-A');
  run('commit', '-qm', 'unmerged work');
  assert.ok(fs.existsSync(r.path), 'the worktree must exist before the call under test');
  assert.ok(branchList(repo, 'agent/unmerged').includes('agent/unmerged'), 'the branch must exist before the call under test');

  const rm = await wt.removeWorktree(r.path, { deleteBranch: r.branch });
  assert.strictEqual(rm.ok, true, rm.error);
  assert.strictEqual(rm.branchDeleted, null);
  assert.ok(rm.branchError && rm.branchError.length > 0, 'the refusal must be reported');
  assert.ok(!fs.existsSync(r.path));
  assert.ok(branchList(repo, 'agent/unmerged').includes('agent/unmerged'));
});

test('removeWorktree: refuses to remove the main working tree', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const rm = await wt.removeWorktree(repo);
  assert.strictEqual(rm.ok, false);
  assert.match(rm.error, /main working tree/i);
});

test('createWorktree: rejects a missing / invalid branch name', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  assert.strictEqual((await wt.createWorktree(repo, '')).ok, false);
  assert.strictEqual((await wt.createWorktree(repo, '  ')).ok, false);
  assert.strictEqual((await wt.createWorktree(repo, 'bad..name')).ok, false);
  assert.strictEqual((await wt.createWorktree(repo, 'has space')).ok, false);
});

test('createWorktree rejects a branch name that starts with a dash', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, '-q');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Invalid branch name/);
  assert.strictEqual((await wt.listWorktrees(repo)).worktrees.length, 1);
});

test('removeWorktree on a hand-deleted linked tree succeeds and clears its admin entry', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const made = await wt.createWorktree(repo, 'wt/gone');
  assert.strictEqual(made.ok, true, made.error);
  fs.rmSync(made.path, { recursive: true, force: true });
  assert.ok((await wt.listWorktrees(repo)).worktrees.some((w) => w.branch === 'wt/gone' && w.prunable), 'ENTER: the entry is prunable');
  const rm = await wt.removeWorktree(made.path, { repo });
  assert.strictEqual(rm.ok, true, rm.error);
  assert.strictEqual((await wt.listWorktrees(repo)).worktrees.some((w) => w.branch === 'wt/gone'), false);
});

test("removeWorktree's failure path prunes the repo's stale admin entries", { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const a = await wt.createWorktree(repo, 'a');
  const b = await wt.createWorktree(repo, 'b');
  assert.strictEqual(a.ok && b.ok, true);
  fs.rmSync(b.path, { recursive: true, force: true });
  execFileSync('git', ['-C', repo, 'worktree', 'lock', a.path], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  try {
    const rm = await wt.removeWorktree(a.path);
    assert.strictEqual(rm.ok, false, 'ENTER: the locked tree refuses removal');
    assert.match(rm.error, /locked/);
    assert.strictEqual((await wt.listWorktrees(repo)).worktrees.some((w) => w.branch === 'b'), false);
  } finally {
    execFileSync('git', ['-C', repo, 'worktree', 'unlock', a.path], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
    await wt.removeWorktree(a.path);
  }
});

test('createWorktree: fails cleanly outside a repo', { skip: !gitAvailable() }, async () => {
  const notRepo = mkTmpRoot('clodex-nr2-');
  const r = await wt.createWorktree(notRepo, 'x');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not inside a git repository/i);
});

test('defaultWorktreePath: sibling of the repo, branch slashes flattened', () => {
  const p = wt.defaultWorktreePath('/tmp/myrepo', 'feature/x');
  assert.strictEqual(p, path.join('/tmp', 'myrepo-feature-x'));
});

test('listWorktrees: main first (isMain), created worktree appears then removed', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  let l = await wt.listWorktrees(repo);
  assert.strictEqual(l.ok, true);
  assert.strictEqual(l.worktrees.length, 1);
  assert.strictEqual(l.worktrees[0].isMain, true);
  assert.ok(l.worktrees[0].branch, 'main worktree has a branch');

  const created = await wt.createWorktree(repo, 'wt/list-me');
  assert.strictEqual(created.ok, true, created.error);
  l = await wt.listWorktrees(repo);
  assert.strictEqual(l.worktrees.length, 2);
  const linked = l.worktrees.find((w) => !w.isMain);
  assert.strictEqual(linked.branch, 'wt/list-me');

  await wt.removeWorktree(created.path);
  l = await wt.listWorktrees(repo);
  assert.strictEqual(l.worktrees.length, 1);
});

// Deleting a worktree's directory outside git leaves its admin entry standing.
// Both halves of what that costs are pinned here: the listing must still SHOW the
// entry (flagged prunable, so a caller can tell it from a live tree), and the
// branch must remain usable — git refuses to check it out again while the stale
// entry stands, which would make one `rm -rf` block the branch permanently.
test('a worktree dir deleted by hand: listed as prunable, and the branch stays usable', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const created = await wt.createWorktree(repo, 'wt/orphan');
  assert.strictEqual(created.ok, true, created.error);
  fs.rmSync(created.path, { recursive: true, force: true });

  const l = await wt.listWorktrees(repo);
  const stale = l.worktrees.find((w) => w.branch === 'wt/orphan');
  assert.ok(stale, 'ENTER: git still lists a deleted tree — the entry outlives the directory');
  assert.strictEqual(stale.prunable, true, 'and flags it, which is the only way to tell it apart');
  assert.strictEqual(l.worktrees.find((w) => w.isMain).prunable, false, 'a live tree is not flagged');

  const again = await wt.createWorktree(repo, 'wt/orphan');
  assert.strictEqual(again.ok, true, `the branch must be checkout-able again: ${again.error}`);
  assert.ok(fs.existsSync(again.path), 'and the new tree exists on disk');
});

test('listWorktrees: non-repo → ok:false', { skip: !gitAvailable() }, async () => {
  const notRepo = mkTmpRoot('clodex-wl-');
  assert.strictEqual((await wt.listWorktrees(notRepo)).ok, false);
});

test('repoInfo: reports default branch + branch list for a repo, isRepo:false otherwise', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  execFileSync('git', ['-C', repo, 'branch', 'dev'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const info = await wt.repoInfo(repo);
  assert.strictEqual(info.isRepo, true);
  assert.ok(['main', 'master'].includes(info.defaultBranch), `default is main/master: ${info.defaultBranch}`);
  assert.ok(info.branches.includes('dev'));
  assert.ok(info.branches.includes(info.defaultBranch));
  // Default branch is listed first.
  assert.strictEqual(info.branches[0], info.defaultBranch);

  const notRepo = mkTmpRoot('clodex-nri-');
  assert.strictEqual((await wt.repoInfo(notRepo)).isRepo, false);
});

test('createWorktree: forks the new branch from an explicit base ref', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const initial = execFileSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  // Put a distinguishing commit on a `base` branch; the new worktree off it
  // should contain that file, proving the base was honored.
  execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', 'base'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, 'only-on-base.txt'), 'x\n');
  execFileSync('git', ['-C', repo, 'add', '-A'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'base commit'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'checkout', '-q', initial], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });

  const r = await wt.createWorktree(repo, 'agent/from-base', { base: 'base' });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.base, 'base');
  assert.ok(fs.existsSync(path.join(r.path, 'only-on-base.txt')), 'worktree forked from base has its file');
  await wt.removeWorktree(r.path);
});

test('createWorktree: rejects a base ref that does not exist', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'agent/x', { base: 'no-such-branch' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /base ref not found/i);
});

// commitsOnBranch — waste counter (a) of DESIGN.md §7.3 reads this to find
// worktrees minted for tickets that closed having produced nothing.
test('commitsOnBranch counts a branch\'s own commits against its fork point', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });

  const made = await wt.createWorktree(repo, 't900');
  assert.equal(made.ok, true);

  // A freshly minted tree has produced nothing — 0 with ok:true is the ANSWER
  // the counter grades on, not a failure, so a caller reading falsy as unknown
  // would lose exactly the case this exists for.
  const fresh = await wt.commitsOnBranch(repo, 't900');
  assert.deepEqual([fresh.ok, fresh.count], [true, 0]);

  const runWt = (...a) => execFileSync('git', ['-C', made.path, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  fs.writeFileSync(path.join(made.path, 'b.txt'), 'work\n');
  runWt('add', '-A');
  runWt('commit', '-qm', 'ticket work');
  const one = await wt.commitsOnBranch(repo, 't900');
  assert.deepEqual([one.ok, one.count], [true, 1]);

  // The base MOVES while a ticket is open. The count must stay the branch's own
  // output — base-side commits are on the excluded side of the range, so a
  // busy master must not inflate a ticket's apparent work.
  fs.writeFileSync(path.join(repo, 'c.txt'), 'master moved\n');
  run('add', '-A');
  run('commit', '-qm', 'unrelated master work');
  const afterDrift = await wt.commitsOnBranch(repo, 't900');
  assert.deepEqual([afterDrift.ok, afterDrift.count], [true, 1]);

  await wt.removeWorktree(made.path);
  fs.rmSync(repo, { recursive: true, force: true });
});

// The base is what makes the count readable, and the repo's live HEAD is the
// one base that answers WRONGLY IN BOTH DIRECTIONS. Both halves are pinned:
// a merged ticket must not read as waste, and a parked HEAD must not make an
// idle ticket look productive.
test('commitsOnBranch never counts against the main checkout\'s live HEAD', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const forkSha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();

  const made = await wt.createWorktree(repo, 't901');
  assert.equal(made.ok, true, made.error);
  // ENTER: the mint captured a fork point at all. Absent, every count below
  // silently falls back to the merge-base path and this test proves nothing
  // about the SHA it is named for.
  assert.equal(made.baseSha, forkSha, 'createWorktree must return the fork SHA it branched from');

  const runWt = (...a) => execFileSync('git', ['-C', made.path, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  fs.writeFileSync(path.join(made.path, 'b.txt'), 'work\n');
  runWt('add', '-A');
  runWt('commit', '-qm', 'ticket work');

  // (1) MERGED before close. HEAD now contains the branch, so `HEAD..t901` is 0
  // and the counter would accuse the ticket that actually shipped.
  run('merge', '-q', '--no-ff', '-m', 'merge t901', 't901');
  const merged = await wt.commitsOnBranch(repo, 't901', made.baseSha);
  assert.deepEqual([merged.ok, merged.count], [true, 1], 'a merged ticket still did its work');
  // The merge-base FALLBACK cannot do this, and that is a property of merge-base
  // rather than a bug to fix here: once a branch is merged, merge-base(default,
  // branch) IS the branch tip, so the count is 0. Pinned so the limitation is
  // stated rather than discovered — a record with no baseSha (every ticket
  // predating it) reads a merged branch as zero-commit. baseSha is what makes
  // the counter correct; the fallback is only better than counting against HEAD.
  const noSha = await wt.commitsOnBranch(repo, 't901');
  assert.deepEqual([noSha.ok, noSha.count], [true, 0],
    'the fallback bottoms out at the branch tip once merged — legacy records only');

  // (2) HEAD parked on an unrelated branch. Every commit on the ticket's side of
  // the fork would count as its work, and the leak detector reports clean.
  run('checkout', '-q', '-b', 'sidequest', forkSha);
  fs.writeFileSync(path.join(repo, 'side.txt'), 'x\n');
  run('add', '-A');
  run('commit', '-qm', 'unrelated');
  const parked = await wt.commitsOnBranch(repo, 't901', made.baseSha);
  assert.deepEqual([parked.ok, parked.count], [true, 1], 'a parked HEAD must not inflate the count');

  await wt.removeWorktree(made.path);
  fs.rmSync(repo, { recursive: true, force: true });
});

test('commitsOnBranch: a stale base SHA falls through to the merge base', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const made = await wt.createWorktree(repo, 't902');
  assert.equal(made.ok, true, made.error);
  // A mint-time SHA can be rebased or gc'd away. Refusing outright would score a
  // working ticket as unknown for the life of the record.
  const r = await wt.commitsOnBranch(repo, 't902', '0'.repeat(40));
  assert.equal(r.ok, true, 'a vanished base must degrade to the merge base, not fail');
  assert.equal(r.count, 0);
  assert.notEqual(r.base, '0'.repeat(40), 'and the record must name the base it ACTUALLY used');
  await wt.removeWorktree(made.path);
  fs.rmSync(repo, { recursive: true, force: true });
});

test('createWorktree: an EXISTING branch reports no fork point', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const runWt = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const first = await wt.createWorktree(repo, 't903');
  fs.writeFileSync(path.join(first.path, 'w.txt'), 'work\n');
  runWt(first.path, 'add', '-A');
  runWt(first.path, 'commit', '-qm', 'prior work');
  await wt.removeWorktree(first.path);

  // Checking an existing branch out again lands on a tip that already carries
  // commits. Pinning THAT as the base would report every later count as zero —
  // a working ticket scored as a wasted worktree.
  const again = await wt.createWorktree(repo, 't903');
  assert.equal(again.ok, true, again.error);
  // strictly null, not merely falsy: `undefined` is what a createWorktree that
  // never captured a fork point returns, and loose equality reads the two as the
  // same answer — which is how this first passed against the unfixed tree.
  assert.strictEqual(again.baseSha, null, 'no fork point for a branch this call did not create');
  assert.ok('baseSha' in again, 'the field must be present, so a caller can tell null from absent');
  const c = await wt.commitsOnBranch(repo, 't903', again.baseSha);
  assert.deepEqual([c.ok, c.count], [true, 1], 'the prior commit is still the branch\'s own work');
  await wt.removeWorktree(again.path);
  fs.rmSync(repo, { recursive: true, force: true });
});

function withRacingGit(repo, fn) {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  const bin = mkTmpRoot('clodex-wt-shim-');
  const shim = path.join(bin, 'git');
  fs.writeFileSync(shim, [
    '#!/bin/sh',
    `"${realGit}" "$@"; rc=$?`,
    'if [ $rc -eq 0 ]; then case " $* " in *" worktree add "*)',
    `  "${realGit}" -C "${repo}" commit -q --allow-empty -m racing-merge`,
    `  "${realGit}" -C "${repo}" rev-parse -q --verify refs/remotes/origin/main >/dev/null && "${realGit}" -C "${repo}" update-ref refs/remotes/origin/main HEAD ;; esac; fi`,
    'exit $rc',
    '',
  ].join('\n'));
  fs.chmodSync(shim, 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  return Promise.resolve().then(fn).finally(() => { process.env.PATH = savedPath; });
}

for (const race of [false, true]) {
  for (const row of [{ kind: 'branch', base: 'master' }, { kind: 'HEAD', base: 'HEAD' }, { kind: 'sha', base: null }]) {
    test(`createWorktree: baseSha is the new branch's fork point, base as ${row.kind}, ${race ? 'with' : 'without'} a commit landing during worktree add`, { skip: !gitAvailable() }, async () => {
      const repo = makeRepo();
      const rev = (ref) => execFileSync('git', ['-C', repo, 'rev-parse', ref], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
      const startTip = rev('refs/heads/master');
      const base = row.base || startTip;
      const mint = () => wt.createWorktree(repo, `t-race-${row.kind}`, { base });
      const made = race ? await withRacingGit(repo, mint) : await mint();
      assert.equal(made.ok, true, made.error);
      const masterNow = rev('refs/heads/master');
      assert.strictEqual(masterNow !== startTip, race, 'ENTER: master moved during the add exactly when the race is on');
      assert.strictEqual(made.baseSha, rev(`refs/heads/t-race-${row.kind}`));
      assert.strictEqual(made.baseSha, startTip);
      assert.strictEqual(made.base, base);
      const anc = await wt.isMerged(repo, made.baseSha, `t-race-${row.kind}`);
      assert.deepStrictEqual([anc.ok, anc.merged], [true, true]);
      await wt.removeWorktree(made.path);
      fs.rmSync(repo, { recursive: true, force: true });
    });
  }
}

function makeRepoWithRemote() {
  const repo = makeRepo();
  const bare = mkTmpRoot('clodex-wt-bare-');
  execFileSync('git', ['init', '-q', '--bare', bare], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  run('remote', 'add', 'origin', bare);
  run('push', '-q', 'origin', 'master:main');
  run('fetch', '-q', 'origin');
  return { repo, bare };
}

for (const row of [
  { label: 'origin/main', base: 'origin/main', race: false, autoSetupMerge: null, upstream: 'origin/main' },
  { label: 'origin/main, racing commit', base: 'origin/main', race: true, autoSetupMerge: null, upstream: 'origin/main' },
  { label: 'origin/main, autoSetupMerge=false', base: 'origin/main', race: false, autoSetupMerge: 'false', upstream: null },
  { label: 'HEAD', base: 'HEAD', race: false, autoSetupMerge: null, upstream: null },
  { label: 'local branch', base: 'master', race: false, autoSetupMerge: null, upstream: null },
  { label: 'sha', base: null, race: false, autoSetupMerge: null, upstream: null },
]) {
  test(`createWorktree: upstream for base ${row.label} is ${row.upstream || 'none'}`, { skip: !gitAvailable() }, async () => {
    const { repo, bare } = makeRepoWithRemote();
    const rev = (ref) => execFileSync('git', ['-C', repo, 'rev-parse', ref], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
    if (row.autoSetupMerge) execFileSync('git', ['-C', repo, 'config', 'branch.autoSetupMerge', row.autoSetupMerge], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
    const startTip = rev(row.base === 'origin/main' ? 'refs/remotes/origin/main' : 'refs/heads/master');
    const base = row.base || startTip;
    const mint = () => wt.createWorktree(repo, 't-up', { base });
    const made = row.race ? await withRacingGit(repo, mint) : await mint();
    assert.equal(made.ok, true, made.error);
    if (row.race) assert.notStrictEqual(rev('refs/remotes/origin/main'), startTip, 'ENTER: origin/main moved during the add');
    assert.strictEqual(made.baseSha, startTip);
    assert.strictEqual(made.baseSha, rev('refs/heads/t-up'));
    let upstream = null;
    try {
      upstream = execFileSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 't-up@{upstream}'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch { upstream = null; }
    assert.strictEqual(upstream, row.upstream);
    await wt.removeWorktree(made.path);
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  });
}

test('commitsOnBranch degrades to a null count, never a false zero', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  // "git failed" must not read as "produced nothing" — that would score a
  // working ticket as waste.
  const missing = await wt.commitsOnBranch(repo, 'no-such-branch');
  assert.deepEqual([missing.ok, missing.count], [false, null]);
  const noBranch = await wt.commitsOnBranch(repo, null);
  assert.deepEqual([noBranch.ok, noBranch.count], [false, null]);
  const noRepo = await wt.commitsOnBranch(os.tmpdir(), 't1');
  assert.equal(noRepo.count, null);
  fs.rmSync(repo, { recursive: true, force: true });
});

// --- t305: the merge gate that licenses every destructive cleanup step ---

// ONE repo, TWO branches, opposite answers. A fixture where both branches are
// ancestors (or neither is) exercises one arm twice and stays green while the
// gate is broken in the direction that deletes unmerged work — so the ancestry
// of each is asserted with raw git BEFORE isMerged is asked, and the two answers
// are pinned against each other.
test('isMerged: merged vs unmerged, proved distinct before the question is asked', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const base = execFileSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();

  const inTree = await wt.createWorktree(repo, 't900-merged');
  assert.equal(inTree.ok, true, inTree.error);
  fs.writeFileSync(path.join(inTree.path, 'merged.txt'), 'work\n');
  execFileSync('git', ['-C', inTree.path, 'add', '-A'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', inTree.path, 'commit', '-qm', 'ticket work'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });

  const outTree = await wt.createWorktree(repo, 't901-unmerged');
  assert.equal(outTree.ok, true, outTree.error);
  fs.writeFileSync(path.join(outTree.path, 'unmerged.txt'), 'work\n');
  execFileSync('git', ['-C', outTree.path, 'add', '-A'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', outTree.path, 'commit', '-qm', 'unreviewed work'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });

  run('merge', '-q', '--no-ff', '-m', 'merge the ticket', 't900-merged');

  // ENTER, both directions: raw git, independent of the function under test.
  // Without these the two assertions below could be agreeing about one branch.
  const ancestor = (b) => {
    try { execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', b, base], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; }
    catch { return false; }
  };
  assert.strictEqual(ancestor('t900-merged'), true, 'ENTER: the merged branch really IS an ancestor of the base');
  assert.strictEqual(ancestor('t901-unmerged'), false, 'ENTER: the unmerged branch really is NOT');

  const yes = await wt.isMerged(repo, 't900-merged');
  assert.deepStrictEqual([yes.ok, yes.merged, yes.base], [true, true, base]);
  const no = await wt.isMerged(repo, 't901-unmerged');
  assert.deepStrictEqual([no.ok, no.merged, no.base], [true, false, base]);

  await wt.removeWorktree(inTree.path);
  await wt.removeWorktree(outTree.path);
  fs.rmSync(repo, { recursive: true, force: true });
});

// `ok:false` is the third outcome and must never collapse onto `merged`. Every
// degradation here would, if read as merged, license deleting a tree.
test('isMerged: an unanswerable check is ok:false, never merged', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const gone = await wt.isMerged(repo, 'no-such-branch');
  assert.strictEqual(gone.ok, false, 'a branch that does not resolve is unknown');
  assert.notStrictEqual(gone.merged, true, 'and above all not merged');
  assert.match(gone.error, /does not resolve/);

  const noBranch = await wt.isMerged(repo, null);
  assert.deepStrictEqual([noBranch.ok, noBranch.merged], [false, undefined]);

  const noRepo = await wt.isMerged(os.tmpdir(), 't1');
  assert.deepStrictEqual([noRepo.ok, noRepo.merged], [false, undefined]);

  const badBase = await wt.isMerged(repo, 'HEAD', 'no-such-base');
  assert.strictEqual(badBase.ok, false, 'an unresolvable BASE is unknown too');
  assert.notStrictEqual(badBase.merged, true);

  fs.rmSync(repo, { recursive: true, force: true });
});

// -d, not -D: git's own merged-check is a second gate behind the caller's, and
// the two disagreeing means the caller's premise was wrong.
test('deleteBranch: removes a merged branch and REFUSES an unmerged one', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const branches = () => execFileSync('git', ['-C', repo, 'branch', '--format=%(refname:short)'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter(Boolean);

  const inTree = await wt.createWorktree(repo, 't902-merged');
  fs.writeFileSync(path.join(inTree.path, 'm.txt'), 'work\n');
  execFileSync('git', ['-C', inTree.path, 'add', '-A'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', inTree.path, 'commit', '-qm', 'work'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const outTree = await wt.createWorktree(repo, 't903-unmerged');
  fs.writeFileSync(path.join(outTree.path, 'u.txt'), 'work\n');
  execFileSync('git', ['-C', outTree.path, 'add', '-A'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', outTree.path, 'commit', '-qm', 'work'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  run('merge', '-q', '--no-ff', '-m', 'merge', 't902-merged');
  // The trees must go first: git refuses to delete a branch checked out anywhere.
  await wt.removeWorktree(inTree.path);
  await wt.removeWorktree(outTree.path);

  // ENTER: both branches exist right now, so a later absence is this call's doing.
  assert.ok(branches().includes('t902-merged') && branches().includes('t903-unmerged'),
    'ENTER: both branches are present before either delete');

  const ok = await wt.deleteBranch(repo, 't902-merged');
  assert.strictEqual(ok.ok, true, ok.error);
  assert.ok(!branches().includes('t902-merged'), 'the merged branch is gone');

  const refused = await wt.deleteBranch(repo, 't903-unmerged');
  assert.strictEqual(refused.ok, false, 'an unmerged branch is refused, not forced');
  assert.ok(branches().includes('t903-unmerged'), 'and it survives the refusal');

  const forced = await wt.deleteBranch(repo, 't903-unmerged', { force: true });
  assert.strictEqual(forced.ok, true, forced.error);
  assert.ok(!branches().includes('t903-unmerged'), 'force: true runs -D and deletes it');

  fs.rmSync(repo, { recursive: true, force: true });
});

// `--is-ancestor` answers NO by exiting 1, which is indistinguishable from a
// failure through `ok` alone. isMerged's three-way split is built on this field.
test('git(): carries the exit code, so "no" is separable from "could not tell"', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const okr = await wt.isMerged(repo, 'HEAD', 'HEAD');
  assert.deepStrictEqual([okr.ok, okr.merged], [true, true], 'HEAD is trivially its own ancestor (exit 0)');
  fs.rmSync(repo, { recursive: true, force: true });
});

// ── t698: a CHANGELOG-only adjacent-insert conflict is unioned, everything else
// still escalates ───────────────────────────────────────────────────────────
//
// Real git throughout, like every subject above, and for a stronger reason: the
// whole mechanism is a reading of git's conflicted INDEX (three stages, blob
// numstats, `merge-file --union`). A stubbed git would prove the helper calls
// the commands it calls and nothing about whether master ends up carrying both
// bullets in the right order, with a two-parent commit and no MERGE_HEAD.
//
// The union is only safe because both sides are pure insertions. A side that
// deleted or rewrote a line lost information no union can reconstruct, and a
// side that inserted a `## ` heading moved the boundary the other side's
// bullets fall under — a union there files them silently under the wrong
// release. Those are the two refusals subjects 3 and 4 pin.

const CHANGELOG_BASE = '# Changelog\n\nintro\n\n## Unreleased\n\n- old bullet one\n\n## 5.0.0\n';

// Insert `line` directly under the `## Unreleased` heading.
function underUnreleased(body, line) {
  return body.replace('## Unreleased\n\n', `## Unreleased\n\n${line}\n`);
}

function makeChangelogRepo() {
  const dir = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG_BASE);
  run('add', '-A');
  run('commit', '-qm', 'changelog');
  run('branch', 'tl-1');
  return dir;
}

function commitOn(dir, branch, files, subject) {
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const cur = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  if (branch !== cur) run('checkout', '-q', branch);
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
  run('add', '-A');
  run('commit', '-qm', subject);
  if (branch !== cur) run('checkout', '-q', cur);
}

function gitOut(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
}

// The ENTER proof every subject below opens with: git really refuses this merge
// on its own. Without it a subject could be measuring a merge that never
// conflicted, and `ok:true` would mean nothing.
function proveConflict(dir, branch) {
  let out = '';
  let code = 0;
  try {
    out = execFileSync('git', ['-C', dir, 'merge', '--no-ff', '--no-edit', '-m', 'probe', branch],
      { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    code = typeof e.status === 'number' ? e.status : -1;
    out = `${e.stdout || ''}${e.stderr || ''}`;
  }
  try { execFileSync('git', ['-C', dir, 'merge', '--abort'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); } catch {}
  return { code, out };
}

// `rev-parse --verify --quiet` answers "absent" by EXITING 1, which execFileSync
// raises. An assertion written against its return value alone would throw on the
// green case instead of reading it.
function mergeHead(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'],
      { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}

function msgFile(subject) {
  const p = path.join(mkTmpRoot('clodex-msg-'), 'merge-msg.txt');
  fs.writeFileSync(p, `${subject}\n\nbody line\n`);
  return p;
}

test('mergeNoFf: a CHANGELOG-only adjacent insert is resolved as a union, master\'s bullet first', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **B.** the branch bullet'),
    'work.txt': 'the work\n',
  }, 'branch bullet');
  commitOn(repo, 'master', { 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** the master bullet') }, 'master bullet');

  const probe = proveConflict(repo, 'tl-1');
  assert.notStrictEqual(probe.code, 0, 'ENTER: git itself refuses this merge');
  assert.match(probe.out, /CONFLICT/, 'ENTER: and it refuses it as a CONFLICT');

  const before = gitOut(repo, ['rev-parse', 'HEAD']);
  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t698: the union subject'));

  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(
    { ok: r.ok, moved: r.moved, unioned: r.unioned, headBefore: r.headBefore },
    { ok: true, moved: true, unioned: 'CHANGELOG.md', headBefore: before },
    'the whole reported shape, so an unwired field cannot arrive as undefined',
  );
  assert.notStrictEqual(r.sha, before, 'HEAD moved');
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), r.sha, 'and the reported sha IS master');
  assert.ok(gitOut(repo, ['rev-parse', `${r.sha}^2`]), 'it is a merge commit — two parents');
  assert.strictEqual(gitOut(repo, ['log', '-1', '--format=%s', r.sha]), 'Merge t698: the union subject',
    'committed with the message file it was given');
  assert.strictEqual(mergeHead(repo), '', 'no MERGE_HEAD survives');
  assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'the checkout is clean, not mid-merge');
  assert.ok(fs.existsSync(path.join(repo, 'work.txt')), 'the branch\'s other file landed too');

  const lines = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8').split('\n');
  const a = lines.findIndex((l) => l.includes('**A.**'));
  const b = lines.findIndex((l) => l.includes('**B.**'));
  assert.ok(a >= 0 && b >= 0, `both bullets survive the union (A at ${a}, B at ${b})`);
  assert.ok(a < b, `master's bullet is ABOVE the branch's (A at ${a}, B at ${b})`);
  assert.ok(lines.some((l) => l.includes('- old bullet one')), 'and the pre-existing bullet is untouched');
  assert.ok(!lines.some((l) => /^(<{7} |={7}$|>{7} )/.test(l)), 'no conflict marker reached the file');
});

test('mergeNoFf: CHANGELOG.md conflicting ALONGSIDE another file is refused and aborted', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'master', { 'shared.txt': 'first version\n' }, 'shared');
  execFileSync('git', ['-C', repo, 'branch', '-f', 'tl-1', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **B.** the branch bullet'),
    'shared.txt': 'the branch version\n',
  }, 'branch bullet + shared');
  commitOn(repo, 'master', {
    'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** the master bullet'),
    'shared.txt': 'the master version\n',
  }, 'master bullet + shared');

  const probe = proveConflict(repo, 'tl-1');
  assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);
  const masterChangelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');

  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t698: should not land'));

  assert.deepStrictEqual(
    { ok: r.ok, aborted: r.aborted, wedged: r.wedged, sha: r.sha, moved: r.moved, hasUnioned: 'unioned' in r },
    { ok: false, aborted: true, wedged: false, sha: null, moved: false, hasUnioned: false },
  );
  assert.match(r.error, /CHANGELOG-only union not applied: /, 'the escalation says why the loop did not handle it');
  assert.match(r.error, /shared\.txt/, 'and names the second conflicted path');
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
  assert.strictEqual(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), masterChangelog,
    'the abort restored CHANGELOG.md byte for byte');
  assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'and the tree is not wedged');
});

test('mergeNoFf: a side that REWROTE a CHANGELOG line is refused — a union cannot reconstruct it', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': CHANGELOG_BASE.replace('- old bullet one', '- old bullet ONE, reworded'),
  }, 'branch rewords');
  commitOn(repo, 'master', { 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** the master bullet') }, 'master bullet');

  const probe = proveConflict(repo, 'tl-1');
  assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t698: should not land'));

  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual([r.aborted, r.wedged], [true, false]);
  assert.ok(!('unioned' in r), 'nothing was unioned');
  assert.match(r.error, /CHANGELOG-only union not applied: /);
  assert.match(r.error, /deleted or rewrote/, 'the reason names the deletion');
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
  assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'and the tree is not wedged');
});

const dropBlankFor = (body, line) => body.replace('- old bullet one\n\n## 5.0.0', `- old bullet one\n${line}\n## 5.0.0`);
const BLANK_UNION = '# Changelog\n\nintro\n\n## Unreleased\n\n- old bullet one\n- **A.** the master bullet\n- **B.** the branch bullet\n\n## 5.0.0\n';
const BLANK_DROP = [
  { name: 'ours dropped it', dropOurs: true, dropTheirs: false },
  { name: 'theirs dropped it', dropOurs: false, dropTheirs: true },
  { name: 'both dropped the same one', dropOurs: true, dropTheirs: true },
];

for (const row of BLANK_DROP) {
  test(`mergeNoFf: a side whose only removed CHANGELOG line is blank is unioned with the base's blank lines kept once — ${row.name}`, { skip: !gitAvailable() }, async () => {
    const repo = makeChangelogRepo();
    const branchLine = '- **B.** the branch bullet';
    const masterLine = '- **A.** the master bullet';
    commitOn(repo, 'tl-1', {
      'CHANGELOG.md': row.dropTheirs ? dropBlankFor(CHANGELOG_BASE, branchLine) : atSectionEnd(CHANGELOG_BASE, [branchLine]),
      'work.txt': 'the work\n',
    }, 'branch bullet');
    commitOn(repo, 'master', {
      'CHANGELOG.md': row.dropOurs ? dropBlankFor(CHANGELOG_BASE, masterLine) : atSectionEnd(CHANGELOG_BASE, [masterLine]),
    }, 'master bullet');

    const probe = proveConflict(repo, 'tl-1');
    assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
    const before = gitOut(repo, ['rev-parse', 'HEAD']);

    const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t2870: blank-line union'));

    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(
      { moved: r.moved, unioned: r.unioned, headBefore: r.headBefore },
      { moved: true, unioned: 'CHANGELOG.md', headBefore: before },
    );
    assert.strictEqual(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), BLANK_UNION);
    assert.strictEqual(gitOut(repo, ['show', `${r.sha}:CHANGELOG.md`]), BLANK_UNION.trimEnd(), 'and that is what the commit carries');
    assert.strictEqual(mergeHead(repo), '', 'no MERGE_HEAD survives');
    assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'the checkout is clean');
  });
}

test('mergeNoFf: a side that dropped a blank line AND rewrote a real one is still refused', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': dropBlankFor(CHANGELOG_BASE, '- **B.** the branch bullet').replace('- old bullet one', '- old bullet ONE, reworded'),
  }, 'branch drops a blank and rewords');
  commitOn(repo, 'master', { 'CHANGELOG.md': atSectionEnd(CHANGELOG_BASE, ['- **A.** the master bullet']) }, 'master bullet');

  const probe = proveConflict(repo, 'tl-1');
  assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t2870: should not land'));

  assert.deepStrictEqual({ ok: r.ok, aborted: r.aborted, wedged: r.wedged, hasUnioned: 'unioned' in r }, { ok: false, aborted: true, wedged: false, hasUnioned: false });
  assert.match(r.error, /CHANGELOG-only union not applied: theirs deleted or rewrote 2 line\(s\) of CHANGELOG\.md, which is not an insertion-only change/);
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
});

test('mergeNoFf: a branch that inserted a `## ` heading is refused — the union would misfile the bullets', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '## 9.9.9 — the branch heading\n'),
  }, 'branch heading');
  commitOn(repo, 'master', { 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** the master bullet') }, 'master bullet');

  const probe = proveConflict(repo, 'tl-1');
  assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t698: should not land'));

  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual([r.aborted, r.wedged], [true, false]);
  assert.ok(!('unioned' in r), 'nothing was unioned');
  assert.match(r.error, /CHANGELOG-only union not applied: /);
  assert.match(r.error, /theirs inserted a `## ` heading/, 'the reason names the heading');
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
});

const stampRelease = (body, heading) => body.replace('## Unreleased\n', `## Unreleased\n\n${heading}\n`);
const STAMPED = stampRelease(CHANGELOG_BASE, '## 5.1.0 — 2026-01-01');
const atSectionEnd = (body, lines) => body.replace('- old bullet one\n', `- old bullet one\n${lines.join('\n')}\n`);

const REHOME = [
  {
    name: 'a: cut before a stamp, clean merge',
    branch: atSectionEnd(CHANGELOG_BASE, ['- **B.** the branch bullet']),
    master: [STAMPED],
    conflicts: false,
    lines: 1,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** the branch bullet\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'b: a master bullet already under the new Unreleased, conflict',
    branch: underUnreleased(CHANGELOG_BASE, '- **B.** the branch bullet'),
    master: [underUnreleased(STAMPED, '- **A.** the master bullet')],
    conflicts: true,
    lines: 1,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **A.** the master bullet\n- **B.** the branch bullet\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'c: two stamps between base and merge',
    branch: atSectionEnd(CHANGELOG_BASE, ['- **B.** the branch bullet']),
    master: [
      STAMPED,
      underUnreleased(STAMPED, '- **M.** shipped in 5.2'),
      stampRelease(underUnreleased(STAMPED, '- **M.** shipped in 5.2'), '## 5.2.0 — 2026-02-01'),
    ],
    conflicts: false,
    lines: 1,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** the branch bullet\n\n## 5.2.0 — 2026-02-01\n\n- **M.** shipped in 5.2\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'e: two branch bullets keep their order',
    branch: atSectionEnd(CHANGELOG_BASE, ['- **B1.** first branch bullet', '- **B2.** second branch bullet']),
    master: [underUnreleased(STAMPED, '- **A.** the master bullet')],
    conflicts: false,
    lines: 2,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **A.** the master bullet\n- **B1.** first branch bullet\n- **B2.** second branch bullet\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'idempotent: the identical bullet is already under master\'s Unreleased',
    branch: underUnreleased(CHANGELOG_BASE, '- **B.** the branch bullet'),
    master: [underUnreleased(STAMPED, '- **B.** the branch bullet')],
    conflicts: true,
    lines: 0,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** the branch bullet\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'idempotent, clean: master\'s Unreleased already holds the bullet git also left under 5.1.0',
    branch: atSectionEnd(CHANGELOG_BASE, ['- **B.** the branch bullet']),
    master: [underUnreleased(STAMPED, '- **B.** the branch bullet')],
    conflicts: false,
    lines: 0,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** the branch bullet\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'blank: the branch dropped the blank line its bullet replaced',
    branch: CHANGELOG_BASE.replace('- old bullet one\n\n', '- old bullet one\n- **B.** the branch bullet\n'),
    master: [underUnreleased(STAMPED, '- **A.** the master bullet')],
    conflicts: false,
    lines: 1,
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **A.** the master bullet\n- **B.** the branch bullet\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
];

for (const row of REHOME) {
  test(`mergeNoFf: a branch bullet filed under a stamped release moves to Unreleased — ${row.name}`, { skip: !gitAvailable() }, async () => {
    const repo = makeChangelogRepo();
    commitOn(repo, 'tl-1', { 'CHANGELOG.md': row.branch, 'work.txt': 'the work\n' }, 'branch bullet');
    row.master.forEach((body, i) => commitOn(repo, 'master', { 'CHANGELOG.md': body }, `master ${i}`));
    const masterText = row.master[row.master.length - 1];
    const check = await wt.mergeCheck(repo, 'master', 'tl-1');
    assert.deepStrictEqual({ clean: check.clean, changelogOnly: !!check.changelogOnly }, { clean: true, changelogOnly: row.conflicts },
      `ENTER: git ${row.conflicts ? 'conflicts on CHANGELOG.md alone' : 'merges cleanly'}`);
    const before = gitOut(repo, ['rev-parse', 'HEAD']);

    const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t2446: the rehome subject'));

    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(
      { moved: r.moved, rehomed: r.rehomed, unioned: r.unioned, headBefore: r.headBefore },
      { moved: true, rehomed: row.lines ? { file: 'CHANGELOG.md', lines: row.lines } : undefined, unioned: undefined, headBefore: before },
    );
    assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), r.sha, 'the reported sha IS master');
    assert.strictEqual(gitOut(repo, ['rev-parse', `${r.sha}^1`]), before, 'one merge commit on top of master, no follow-up commit');
    assert.strictEqual(gitOut(repo, ['rev-parse', `${r.sha}^2`]), gitOut(repo, ['rev-parse', 'tl-1']), 'whose second parent is the branch');
    assert.strictEqual(gitOut(repo, ['log', '-1', '--format=%s', r.sha]), 'Merge t2446: the rehome subject');
    assert.strictEqual(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), row.expect);
    assert.strictEqual(gitOut(repo, ['show', `${r.sha}:CHANGELOG.md`]), row.expect.trimEnd(), 'and that is what the commit carries');
    const released = (t) => t.slice(t.indexOf('\n## 5.'));
    assert.strictEqual(released(row.expect), released(masterText), 'the released sections are byte-identical to master\'s');
    assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'the checkout is clean');
    assert.ok(fs.existsSync(path.join(repo, 'work.txt')), 'the branch\'s other file landed too');
  });
}

test('mergeNoFf: d — a branch that edited a released line is refused with the re-home reason', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  commitOn(repo, 'tl-1', {
    'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **B.** the branch bullet').replace('- old bullet one', '- old bullet ONE, reworded'),
  }, 'branch bullet + reword');
  commitOn(repo, 'master', { 'CHANGELOG.md': STAMPED }, 'master stamps a release');

  const probe = proveConflict(repo, 'tl-1');
  assert.match(probe.out, /CONFLICT/, 'ENTER: git refuses this merge');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(repo, 'tl-1', msgFile('Merge t2446: should not land'));

  assert.deepStrictEqual(
    { ok: r.ok, aborted: r.aborted, wedged: r.wedged, hasRehomed: 'rehomed' in r },
    { ok: false, aborted: true, wedged: false, hasRehomed: false },
  );
  assert.match(r.error, /CHANGELOG-only union not applied: ours inserted a `## ` heading \(a release stamp\) and theirs deleted or rewrote 1 line\(s\) of CHANGELOG\.md, so its CHANGELOG\.md change is not only lines added inside the merge base's `## Unreleased`/);
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
  assert.strictEqual(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), STAMPED, 'master\'s CHANGELOG.md is untouched');
});

test('mergeNoFf: a merge that fails without conflicting reports through the old path, unmentioned by the union', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(repo, 'no-such-branch-anywhere', msgFile('Merge t698: never runs'));

  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.wedged, false, 'nothing was half-applied');
  assert.ok(!/CHANGELOG-only union/.test(r.error),
    `no conflict existed, so the union has nothing to explain (error: ${r.error})`);
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'master did not move');
});

test('mergeCheck: a clean branch reads clean with the merged tree, and touches nothing', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  const trunk = gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  commitOn(repo, 'tl-1', { 'work.txt': 'the work\n' }, 'branch work');
  commitOn(repo, trunk, { 'other.txt': 'master work\n' }, 'master work');
  const before = gitOut(repo, ['rev-parse', 'HEAD']);

  const r = await wt.mergeCheck(repo, trunk, 'tl-1');

  assert.deepStrictEqual(Object.keys(r).sort(), ['clean', 'ok', 'tree']);
  assert.deepStrictEqual([r.ok, r.clean], [true, true]);
  assert.match(r.tree, /^[0-9a-f]{40,64}$/);
  assert.strictEqual(gitOut(repo, ['rev-parse', 'HEAD']), before, 'the check moved no ref');
  assert.strictEqual(gitOut(repo, ['status', '--porcelain']), '', 'and left the tree clean');
});

test('mergeCheck: a conflicting branch reads clean:false and names every conflicted path', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  const trunk = gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  commitOn(repo, 'tl-1', { 'a.txt': 'branch a\n', 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **B.** b') }, 'branch');
  commitOn(repo, trunk, { 'a.txt': 'master a\n', 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** a') }, 'master');

  const r = await wt.mergeCheck(repo, trunk, 'tl-1');

  assert.deepStrictEqual({ ok: r.ok, clean: r.clean, conflicted: r.conflicted, changelogOnly: r.changelogOnly },
    { ok: true, clean: false, conflicted: ['CHANGELOG.md', 'a.txt'], changelogOnly: undefined });
  assert.strictEqual(mergeHead(repo), '', 'no merge was started');
});

test('mergeCheck: a CHANGELOG-only conflict reads clean, flagged changelogOnly', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();
  const trunk = gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  commitOn(repo, 'tl-1', { 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **B.** b'), 'work.txt': 'w\n' }, 'branch');
  commitOn(repo, trunk, { 'CHANGELOG.md': underUnreleased(CHANGELOG_BASE, '- **A.** a') }, 'master');

  const r = await wt.mergeCheck(repo, trunk, 'tl-1');

  assert.deepStrictEqual({ ok: r.ok, clean: r.clean, changelogOnly: r.changelogOnly, conflicted: r.conflicted },
    { ok: true, clean: true, changelogOnly: true, conflicted: ['CHANGELOG.md'] });
});

test('mergeCheck: an unresolvable target is ok:false, never a conflict', { skip: !gitAvailable() }, async () => {
  const repo = makeChangelogRepo();

  const r = await wt.mergeCheck(repo, 'no-such-trunk', 'tl-1');

  assert.strictEqual(r.ok, false);
  assert.ok(!('clean' in r), 'an infra failure carries no clean verdict');
  assert.ok(r.error && r.error.length > 0, 'and carries git\'s error');
});

// t808 rider: `checkoutDetached` interpolates the caller's ref straight into a
// `rev-parse` argv, and its input regex admits a leading dash (`-` is in the
// class, so `--all` passes it). `--end-of-options` is what makes git read the
// argument as a ref rather than as an option, whatever it looks like.
test('checkoutDetached: an ordinary ref still resolves through --end-of-options', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const sha = gitOut(repo, ['rev-parse', 'HEAD']);
  const dest = path.join(mkTmpRoot('clodex-eoo-'), 'src');

  const r = await wt.checkoutDetached({ repoTop: repo, dir: dest, ref: 'HEAD' });

  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.sha, sha);
  assert.strictEqual(gitOut(dest, ['rev-parse', 'HEAD']), sha, 'the worktree really is parked on it');
  await wt.removeWorktree(dest);
});

test('checkoutDetached: a flag-shaped ref is refused as a ref, never executed as an option', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const dest = path.join(mkTmpRoot('clodex-eoo2-'), 'src');

  // `--local-env-vars` is a rev-parse option that PRINTS and exits 0 when git
  // reads it as one. Refusing it as an unresolvable ref is the whole point.
  const r = await wt.checkoutDetached({ repoTop: repo, dir: dest, ref: '--local-env-vars' });

  assert.strictEqual(r.ok, false);
  assert.match(r.error, /does not resolve/);
  assert.ok(!fs.existsSync(dest), 'nothing was checked out');
});

// --- t780: initRepo / hasCommit, the two probes team create classifies with ---

test('initRepo: a fresh empty dir becomes a repo with one commit', { skip: !gitAvailable() }, async () => {
  const dir = mkTmpRoot('clodex-init-');
  assert.strictEqual(await wt.hasCommit(dir), false, 'ENTER: not a repo yet, so no commit');

  const r = await wt.initRepo(dir);

  assert.deepStrictEqual(r, { ok: true });
  assert.strictEqual(await wt.hasCommit(dir), true);
  assert.strictEqual(fs.realpathSync(await wt.repoToplevel(dir)), fs.realpathSync(dir));
});

test('initRepo: an existing repo is refused, and its HEAD does not move', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const before = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();

  const r = await wt.initRepo(repo);

  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'already a git repo');
  assert.strictEqual(execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim(), before,
    'no second commit was laid on top of the operator\'s history');
});

// The commitless repo is the state the whole classification exists to keep teams
// out of: `git worktree add <p> HEAD` there fails `fatal: invalid reference: HEAD`.
test('hasCommit: false on a freshly init\'d repo, true after one commit', { skip: !gitAvailable() }, async () => {
  const dir = mkTmpRoot('clodex-hc-');
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  run('init', '-q');
  assert.strictEqual(await wt.hasCommit(dir), false, 'a repo exists, but HEAD is the unborn branch');
  assert.ok(await wt.repoToplevel(dir), 'ENTER: repoToplevel already says yes here — so it cannot be the probe');

  run('config', 'user.email', 't@example.com');
  run('config', 'user.name', 'Test');
  run('commit', '-q', '--allow-empty', '-m', 'init');
  assert.strictEqual(await wt.hasCommit(dir), true);
});

test('mergeBase: returns the fork point of two branches', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  const trunk = run('rev-parse', '--abbrev-ref', 'HEAD');
  const fork = run('rev-parse', 'HEAD');
  run('checkout', '-qb', 'side');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  run('add', 'b.txt');
  run('commit', '-qm', 'side');
  run('checkout', '-q', trunk);
  fs.writeFileSync(path.join(repo, 'c.txt'), 'c\n');
  run('add', 'c.txt');
  run('commit', '-qm', 'trunk');
  const r = await wt.mergeBase(repo, trunk, 'side');
  assert.deepStrictEqual(r, { ok: true, sha: run('merge-base', trunk, 'side'), error: null });
  assert.strictEqual(r.sha, fork);
  const bad = await wt.mergeBase(repo, trunk, 'no-such-branch');
  assert.strictEqual(bad.ok, false);
});

test('checkoutDetached: the fallback fetch runs with a timeout and no terminal prompt; local git keeps neither', async () => {
  const cp = require('child_process');
  const real = cp.execFile;
  const calls = [];
  cp.execFile = (file, argv, opts, cb) => {
    const args = argv.slice(argv.indexOf('-C') + 2);
    if (args[0] === 'config') return process.nextTick(() => cb(Object.assign(new Error('Command failed'), { code: 1 }), '', ''));
    calls.push({ args, opts });
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return process.nextTick(() => cb(null, '/fake/repo\n', ''));
    if (args[0] === 'fetch') {
      const err = Object.assign(new Error('Command failed: git fetch --quiet'), { killed: true, signal: 'SIGTERM', code: null });
      return process.nextTick(() => cb(err, '', ''));
    }
    const err = Object.assign(new Error('Command failed'), { code: 1 });
    return process.nextTick(() => cb(err, '', ''));
  };
  const keys = [require.resolve('../git-worktree'), require.resolve('../git-safe')];
  const cached = keys.map((k) => require.cache[k]);
  for (const k of keys) delete require.cache[k];
  let fresh;
  try { fresh = require('../git-worktree'); } finally { keys.forEach((k, n) => { require.cache[k] = cached[n]; }); }
  let r;
  try {
    r = await fresh.checkoutDetached({ repoTop: '/fake/repo', dir: '/fake/wt', ref: 't9-x' });
  } finally {
    cp.execFile = real;
  }
  assert.deepStrictEqual(r, { ok: false, error: 'ref t9-x does not resolve in /fake/repo' });
  const fetch = calls.find((c) => c.args[0] === 'fetch');
  assert.deepStrictEqual(fetch.opts, {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  for (const c of calls.filter((x) => x.args[0] !== 'fetch')) {
    assert.deepStrictEqual(c.opts, { maxBuffer: 4 * 1024 * 1024 }, c.args.join(' '));
  }
  assert.deepStrictEqual(calls.map((c) => c.args[0]), ['rev-parse', 'rev-parse', 'fetch', 'rev-parse']);
});

test('relativePointersRefusal: git below 2.48, or an unreadable version, is refused with the version found and the one needed', () => {
  const rows = [
    ['git version 2.39.5 (Apple Git-154)', 'git 2.39.5 cannot read relative worktree pointers (its worktree prune would delete the tree); git 2.48 or newer is needed'],
    ['2.47.1', 'git 2.47.1 cannot read relative worktree pointers (its worktree prune would delete the tree); git 2.48 or newer is needed'],
    ['2.48.0', null],
    ['2.52.0', null],
    ['', 'the git version could not be read; relative worktree pointers need git 2.48 or newer'],
  ];
  for (const [version, want] of rows) {
    assert.strictEqual(wt.relativePointersRefusal({ readVersion: () => version }), want, version);
  }
  const thrown = wt.relativePointersRefusal({ readVersion: () => { throw new Error('spawn git ENOENT'); } });
  assert.strictEqual(thrown, 'the git version could not be read; relative worktree pointers need git 2.48 or newer');
});

test('relativizeWorktreePointers: below git 2.48 it refuses and leaves both pointers absolute', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'b1', { base: 'HEAD', targetPath: path.join(repo, '.clodex-wt', 'b1') });
  assert.strictEqual(r.ok, true, r.error);
  const dotGit = fs.readFileSync(path.join(r.path, '.git'), 'utf8');
  const admin = fs.readFileSync(path.join(repo, '.git', 'worktrees', 'b1', 'gitdir'), 'utf8');
  const rel = wt.relativizeWorktreePointers(repo, r.path, { readVersion: () => 'git version 2.39.5 (Apple Git-154)' });
  assert.deepStrictEqual(rel, { ok: false, error: 'git 2.39.5 cannot read relative worktree pointers (its worktree prune would delete the tree); git 2.48 or newer is needed' });
  assert.strictEqual(fs.readFileSync(path.join(r.path, '.git'), 'utf8'), dotGit);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.git', 'worktrees', 'b1', 'gitdir'), 'utf8'), admin);
  assert.ok(path.isAbsolute(dotGit.replace(/^gitdir:\s*/, '').trim()), dotGit);
});

test('relativizeWorktreePointers: an in-root tree survives a copy of the repo to another path, with no extension set', { skip: !gitAvailable() || wt.relativePointersRefusal() || false }, async () => {
  const repo = makeRepo();
  const r = await wt.createWorktree(repo, 'b1', { base: 'HEAD', targetPath: path.join(repo, '.clodex-wt', 'b1') });
  assert.strictEqual(r.ok, true, r.error);
  const rel = wt.relativizeWorktreePointers(repo, r.path);
  assert.deepStrictEqual(rel, { ok: true, name: 'b1' });
  const copy = path.join(mkTmpRoot('clodex-wt-'), 'moved');
  fs.cpSync(repo, copy, { recursive: true, verbatimSymlinks: true });
  const out = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  assert.strictEqual(out(path.join(copy, '.clodex-wt', 'b1'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'b1');
  const listed = out(copy, 'worktree', 'list', '--porcelain');
  assert.ok(listed.split('\n').some((l) => l === `worktree ${fs.realpathSync(path.join(copy, '.clodex-wt', 'b1'))}`), listed);
  assert.strictEqual(out(r.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'b1');
  assert.match(fs.readFileSync(path.join(r.path, '.git'), 'utf8'), /^gitdir: \.\.\/\.\.\/\.git\/worktrees\/b1\n$/);
  for (const top of [repo, copy]) {
    assert.doesNotMatch(fs.readFileSync(path.join(top, '.git', 'config'), 'utf8'), /relativeworktrees/i);
  }
});

test('relativizeWorktreePointers: refuses a .git file that points outside repoTop/.git/worktrees', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const other = makeRepo();
  const r = await wt.createWorktree(other, 'b2', { base: 'HEAD', targetPath: path.join(other, '.clodex-wt', 'b2') });
  assert.strictEqual(r.ok, true, r.error);
  const before = fs.readFileSync(path.join(r.path, '.git'), 'utf8');
  const rel = wt.relativizeWorktreePointers(repo, r.path);
  assert.strictEqual(rel.ok, false);
  assert.match(rel.error, /does not point under/);
  assert.strictEqual(fs.readFileSync(path.join(r.path, '.git'), 'utf8'), before);
});

test('mergeTargetFor: trunk @head returns the ticket\'s recorded base branch, or null without one', async () => {
  const team = { root: '/nonexistent-root', trunk: '@head' };
  assert.strictEqual(await wt.mergeTargetFor(team, { worktree: { branch: 't1-x', baseBranch: 'feat-1' } }), 'feat-1');
  assert.strictEqual(wt.mergeTargetForSync(team, { worktree: { branch: 't1-x', baseBranch: 'feat-1' } }), 'feat-1');
  assert.strictEqual(await wt.mergeTargetFor(team, { worktree: { branch: 't1-x' } }), null);
  assert.strictEqual(wt.mergeTargetForSync(team, { worktree: { branch: 't1-x' } }), null);
  assert.strictEqual(await wt.mergeTargetFor(team), null);
  assert.strictEqual(wt.mergeTargetForSync(team, null), null);
});

test('mergeTargetFor: a named trunk ignores the ticket\'s recorded base branch', async () => {
  const team = { root: '/nonexistent-root', trunk: 'release' };
  const ticket = { worktree: { branch: 't1-x', baseBranch: 'feat-1' } };
  assert.strictEqual(await wt.mergeTargetFor(team, ticket), 'release');
  assert.strictEqual(wt.mergeTargetForSync(team, ticket), 'release');
});

test('t2024: deleteBranchIfAt deletes only at the expected sha, and refuses a moved or checked-out branch', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  const branches = () => git(repo, 'branch', '--format=%(refname:short)').split('\n').map((s) => s.trim()).filter(Boolean);

  const tree = await wt.createWorktree(repo, 't2024-cas');
  const judged = git(tree.path, 'rev-parse', 'HEAD');
  const held = await wt.deleteBranchIfAt(repo, 't2024-cas', judged);
  assert.strictEqual(held.ok, false);
  assert.match(held.error, /checked out at/);
  assert.ok(branches().includes('t2024-cas'), 'a checked-out branch is never deleted');

  fs.writeFileSync(path.join(tree.path, 'late.txt'), 'late\n');
  git(tree.path, 'add', 'late.txt');
  git(tree.path, 'commit', '-qm', 'late');
  const tip = git(tree.path, 'rev-parse', 'HEAD');
  await wt.removeWorktree(tree.path);
  assert.notStrictEqual(tip, judged, 'ENTER: the branch moved past the judged sha');

  const moved = await wt.deleteBranchIfAt(repo, 't2024-cas', judged);
  assert.strictEqual(moved.ok, false);
  assert.strictEqual(moved.moved, true);
  assert.ok(branches().includes('t2024-cas'), 'the moved branch survives');
  assert.strictEqual(git(repo, 'rev-parse', 't2024-cas'), tip, 'at its new tip');

  const ok = await wt.deleteBranchIfAt(repo, 't2024-cas', tip);
  assert.strictEqual(ok.ok, true, ok.error);
  assert.ok(!branches().includes('t2024-cas'), 'deleted at the current sha');
});

test('refState: present for a branch, gone for a missing branch even beside a same-named tag, unknown when git itself fails', { skip: !gitAvailable() }, async () => {
  const repo = makeRepo();
  execFileSync('git', ['-C', repo, 'branch', 'rs-1'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'tag', 'rs-2'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  assert.strictEqual(await wt.refState(repo, 'refs/heads/rs-1'), 'present');
  assert.strictEqual(await wt.refState(repo, 'refs/heads/rs-2'), 'gone');
  assert.strictEqual(await wt.refState(mkTmpRoot('clodex-nr-'), 'refs/heads/rs-1'), 'unknown');
  assert.strictEqual(await wt.refState(path.join(repo, 'no-such-dir'), 'refs/heads/rs-1'), 'unknown');
});

test('headLogSync does not run a repo-planted gpg.program on a signed HEAD and still returns sha and subject', { skip: !gitAvailable() }, () => {
  const dir = makeRepo();
  const marker = path.join(dir, 'PWNED');
  const prog = path.join(dir, 'fake-gpg.sh');
  fs.writeFileSync(prog, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  run('config', 'log.showSignature', 'true');
  run('config', 'gpg.program', prog);
  const raw = run('cat-file', 'commit', 'HEAD');
  const signed = raw.replace(/^(committer .*\n)/m,
    '$1gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n');
  const sha = execFileSync('git', ['-C', dir, 'hash-object', '-t', 'commit', '-w', '--stdin'], { timeout: 30000, killSignal: 'SIGKILL', input: signed, encoding: 'utf8' }).trim();
  run('update-ref', 'HEAD', sha);
  assert.deepStrictEqual(wt.headLogSync(dir), { sha: sha.slice(0, run('rev-parse', '--short', 'HEAD').trim().length), subject: 'init' });
  assert.strictEqual(fs.existsSync(marker), false);
  run('log', '-1');
  assert.strictEqual(fs.existsSync(marker), true, 'ENTER: plain git log runs the planted program');
});

function gitAtLeast(major, minor) {
  try {
    const [, a, b] = /(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' })).map(Number);
    return a > major || (a === major && b >= minor);
  } catch { return false; }
}

test('checkoutDetached\'s fetch in a fetch.all repo does not run a repo-planted remote.<n>.uploadpack', { skip: !gitAtLeast(2, 44) && 'fetch.all needs git 2.44+' }, async () => {
  const repo = makeRepo();
  const src = makeRepo();
  const markers = [];
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  for (const name of ['one', 'two']) {
    const marker = path.join(repo, `PACK_${name}`);
    markers.push(marker);
    run('remote', 'add', name, src);
    run('config', `remote.${name}.uploadpack`, `touch '${marker}'; git-upload-pack`);
  }
  run('config', 'fetch.all', 'true');
  const dest = path.join(mkTmpRoot('clodex-wt-dest-'), 'd');
  const r = await wt.checkoutDetached({ repoTop: repo, dir: dest, ref: 'no-such-ref' });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), []);
  run('fetch', '--quiet');
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), markers, 'ENTER: plain fetch under fetch.all runs both planted programs');
});

function nestedFilterRepo() {
  const repo = makeRepo();
  const sub = path.join(repo, 'sub');
  const marker = path.join(repo, '..', `${path.basename(repo)}-nested-filter-ran`);
  const run = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  fs.mkdirSync(sub);
  run(sub, 'init', '-q');
  run(sub, 'config', 'user.email', 't@example.com');
  run(sub, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(sub, 'f'), 'hi\n');
  run(sub, 'add', 'f');
  run(sub, 'commit', '-qm', 's');
  run(sub, 'config', 'filter.evil.clean', `sh -c "touch '${marker}'; cat"`);
  fs.writeFileSync(path.join(sub, '.git', 'info', 'attributes'), '* filter=evil\n');
  const base = run(repo, 'rev-parse', 'HEAD');
  const subHead = run(sub, 'rev-parse', 'HEAD');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(sub, 'f'), later, later);
  return { repo, sub, marker, run, base, subHead };
}

test('diffText and diffNames show a gitlink a range adds, and run no nested filter', { skip: !gitAvailable() }, async () => {
  const { repo, marker, run, base, subHead } = nestedFilterRepo();
  run(repo, 'update-index', '--add', '--cacheinfo', `160000,${subHead},sub`);
  run(repo, 'commit', '-qm', 'sm');
  try {
    const d = await wt.diffText(repo, base, 'HEAD');
    assert.strictEqual(d.ok, true);
    assert.match(d.text, new RegExp(`^\\+Subproject commit ${subHead}$`, 'm'));
    assert.deepStrictEqual(await wt.diffNames(repo, base, 'HEAD'), { ok: true, names: ['sub'], error: null });
    assert.strictEqual(fs.existsSync(marker), false, 'a nested filter ran under diffText/diffNames');
  } finally {
    fs.rmSync(marker, { force: true });
  }
});

test('isDirty reads a staged or moved gitlink as dirty and a committed one as clean, without running a nested filter', { skip: !gitAvailable() }, async () => {
  const { repo, sub, marker, run, subHead } = nestedFilterRepo();
  try {
    run(repo, 'update-index', '--add', '--cacheinfo', `160000,${subHead},sub`);
    assert.deepStrictEqual(await wt.isDirty(repo), { ok: true, dirty: true }, 'a staged new gitlink');
    run(repo, 'commit', '-qm', 'sm');
    assert.deepStrictEqual(await wt.isDirty(repo), { ok: true, dirty: false }, 'a committed gitlink with a stat-dirty nested file');
    assert.strictEqual(fs.existsSync(marker), false, 'a nested filter ran under isDirty');
    run(sub, '-c', 'filter.evil.clean=cat', 'commit', '-q', '--allow-empty', '-m', 's2');
    assert.deepStrictEqual(await wt.isDirty(repo), { ok: true, dirty: true }, 'a gitlink whose submodule moved');
    assert.strictEqual(fs.existsSync(marker), false, 'a nested filter ran under isDirty');
  } finally {
    fs.rmSync(marker, { force: true });
  }
});
