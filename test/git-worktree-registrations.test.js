'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

const GIT_OPTS = { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], GIT_OPTS);

function gitAvailable() {
  try { execFileSync('git', ['--version'], GIT_OPTS); return true; } catch { return false; }
}

function makeRepo() {
  const root = fs.realpathSync(mkTmpRoot('clodex-wtreg-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hi\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  return { root, repo };
}

function registered(repo) {
  return git(repo, 'worktree', 'list', '--porcelain').split('\n')
    .filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
}

const CREATORS = [
  ['createWorktree', async (repo, dest) => wt.createWorktree(repo, 'other', { targetPath: dest })],
  ['addBranchWorktree', async (repo, dest) => {
    git(repo, 'branch', 'other');
    return wt.addBranchWorktree(repo, dest, 'other');
  }],
  ['checkoutDetached', async (repo, dest) => wt.checkoutDetached({ repoTop: repo, dir: dest, ref: 'master' })],
];

for (const [name, create] of CREATORS) {
  test(`${name}: a tree whose folder cannot be seen stays registered and works once it is back`, { skip: !gitAvailable() }, async () => {
    const { root, repo } = makeRepo();
    const unseen = path.join(root, 'unseen');
    git(repo, 'worktree', 'add', '-q', '-b', 'live', unseen);
    fs.renameSync(unseen, `${unseen}-hidden`);

    const r = await create(repo, path.join(root, 'new'));
    assert.strictEqual(r.ok, true, r.error);

    fs.renameSync(`${unseen}-hidden`, unseen);
    assert.strictEqual(git(unseen, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'live');
  });

  test(`${name}: a path whose old folder was deleted can be used again`, { skip: !gitAvailable() }, async () => {
    const { root, repo } = makeRepo();
    const dest = path.join(root, 'new');
    git(repo, 'worktree', 'add', '-q', '--detach', dest);
    fs.rmSync(dest, { recursive: true, force: true });

    const r = await create(repo, dest);
    assert.strictEqual(r.ok, true, r.error);
    assert.ok(fs.existsSync(path.join(dest, '.git')));
  });
}

const BRANCH_HOLDERS = [
  ['createWorktree', (repo, dest) => wt.createWorktree(repo, 'held', { targetPath: dest })],
  ['addBranchWorktree', (repo, dest) => wt.addBranchWorktree(repo, dest, 'held')],
];

function writeIgnored(repo, tree) {
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'wip.txt\n');
  fs.writeFileSync(path.join(tree, 'wip.txt'), 'unsaved\n');
  return path.join(tree, 'wip.txt');
}

for (const [name, create] of BRANCH_HOLDERS) {
  test(`${name}: a branch held by a live tree is refused and that tree keeps its files`, { skip: !gitAvailable() }, async () => {
    const { root, repo } = makeRepo();
    const live = path.join(root, 'live');
    git(repo, 'worktree', 'add', '-q', '-b', 'held', live);
    const wip = writeIgnored(repo, live);

    const r = await create(repo, path.join(root, 'new'));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(fs.existsSync(wip), true, 'the live tree was removed');
  });

  test(`${name}: a branch held by a registration with a missing folder can be checked out`, { skip: !gitAvailable() }, async () => {
    const { root, repo } = makeRepo();
    const old = path.join(root, 'old');
    const unseen = path.join(root, 'unseen');
    git(repo, 'worktree', 'add', '-q', '-b', 'held', old);
    git(repo, 'worktree', 'add', '-q', '-b', 'live', unseen);
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(unseen, `${unseen}-hidden`);
    const dest = path.join(root, 'new');

    const r = await create(repo, dest);
    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(registered(repo).sort(), [dest, repo, unseen].sort());
  });
}

test('checkoutDetached: an emptied tree folder is re-created', { skip: !gitAvailable() }, async () => {
  const { root, repo } = makeRepo();
  const dest = path.join(root, 'tree');
  git(repo, 'worktree', 'add', '-q', '--detach', dest);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest);

  const r = await wt.checkoutDetached({ repoTop: repo, dir: dest, ref: 'master' });
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(fs.existsSync(path.join(dest, '.git')));
});

test('checkoutDetached: re-using a live tree keeps its files', { skip: !gitAvailable() }, async () => {
  const { root, repo } = makeRepo();
  const dest = path.join(root, 'tree');
  git(repo, 'worktree', 'add', '-q', '--detach', dest);
  const wip = writeIgnored(repo, dest);

  const r = await wt.checkoutDetached({ repoTop: repo, dir: dest, ref: 'master' });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(fs.existsSync(wip), true, 'the live tree was removed');
});
