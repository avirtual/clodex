'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkTmpRoot } = require('./lib/tmp-roots');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { selectOwnTests } = require('../own-test-selection');

const ROOTS = ['test'];

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

function commit(dir, msg, files) {
  for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
}

function mkRepo() {
  const dir = mkTmpRoot('own-sel-');
  git(dir, 'init', '-q', '-b', 'master');
  commit(dir, 'root', {
    'lib.js': 'module.exports = 1;\n',
    'test/lib.test.js': "require('../lib');\n",
    'test/comment-ratchet.test.js': '\n',
  });
  return dir;
}

function withRepo(fn) {
  const dir = mkRepo();
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('default base: a changed source pulls its subject test, an added test is changed, the scanner rides along', () => withRepo((dir) => {
  git(dir, 'checkout', '-q', '-b', 'feat');
  commit(dir, 'feat', { 'lib.js': 'module.exports = 2;\n', 'test/new.test.js': '\n' });
  const r = selectOwnTests({ tree: dir, roots: ROOTS });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.base, git(dir, 'rev-parse', 'master'));
  assert.deepStrictEqual(r.changed, ['test/new.test.js']);
  assert.deepStrictEqual(r.bySubject, ['test/lib.test.js']);
  assert.deepStrictEqual(r.scanners, ['test/comment-ratchet.test.js']);
  assert.deepStrictEqual(r.files, ['test/new.test.js', 'test/lib.test.js', 'test/comment-ratchet.test.js']);
  assert.strictEqual(r.counts, '3 files: 1 changed, 1 by subject, 1 scanners');
  assert.strictEqual(r.locked, false);
}));

test('base staging measures only the branch\'s own commit; the default base measures staging\'s too', () => withRepo((dir) => {
  git(dir, 'checkout', '-q', '-b', 'staging');
  commit(dir, 's1', { 'test/staged-a.test.js': '\n' });
  commit(dir, 's2', { 'test/staged-b.test.js': '\n' });
  git(dir, 'checkout', '-q', '-b', 'feat');
  commit(dir, 'mine', { 'test/mine.test.js': '\n' });
  const onStaging = selectOwnTests({ tree: dir, roots: ROOTS, base: 'staging' });
  assert.strictEqual(onStaging.ok, true);
  assert.strictEqual(onStaging.base, git(dir, 'rev-parse', 'staging'));
  assert.deepStrictEqual(onStaging.changed, ['test/mine.test.js']);
  const onMaster = selectOwnTests({ tree: dir, roots: ROOTS });
  assert.strictEqual(onMaster.base, git(dir, 'rev-parse', 'master'));
  assert.deepStrictEqual(onMaster.changed, ['test/mine.test.js', 'test/staged-a.test.js', 'test/staged-b.test.js']);
}));

test('no-base-ref: a base that does not resolve', () => withRepo((dir) => {
  assert.deepStrictEqual(selectOwnTests({ tree: dir, roots: ROOTS, base: 'staging' }), {
    ok: false,
    reason: 'no-base-ref',
    message: `own: nothing measured — \`staging\` does not resolve in ${dir}`,
  });
}));

test('no-merge-base: HEAD shares no history with the base', () => withRepo((dir) => {
  git(dir, 'checkout', '-q', '--orphan', 'lone');
  commit(dir, 'lone', { 'other.js': '\n' });
  assert.deepStrictEqual(selectOwnTests({ tree: dir, roots: ROOTS }), {
    ok: false,
    reason: 'no-merge-base',
    message: 'own: nothing measured — no merge base between `master` and HEAD',
  });
}));

test('nothing-touched: the branch equals the base and the tree is clean', () => withRepo((dir) => {
  git(dir, 'checkout', '-q', '-b', 'staging');
  assert.deepStrictEqual(selectOwnTests({ tree: dir, roots: ROOTS, base: 'staging' }), {
    ok: false,
    reason: 'nothing-touched',
    message: 'own: nothing to compare — branch equals staging and the tree is clean',
  });
}));

test('uncommitted and untracked test files are counted as changed', () => withRepo((dir) => {
  git(dir, 'checkout', '-q', '-b', 'feat');
  put(dir, 'test/lib.test.js', "require('../lib');\nexports.x = 1;\n");
  put(dir, 'test/fresh.test.js', '\n');
  const r = selectOwnTests({ tree: dir, roots: ROOTS });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.changed, ['test/fresh.test.js', 'test/lib.test.js']);
  assert.strictEqual(r.counts, '3 files: 2 changed, 0 by subject, 1 scanners');
}));

for (const [label, change] of [
  ['added', (dir) => commit(dir, 'c', { 'test/fixtures/eval/eval.js': 'x\n' })],
  ['added, untracked', (dir) => put(dir, 'test/fixtures/eval/eval.js', 'x\n')],
  ['renamed', (dir) => { git(dir, 'mv', 'test/fixtures/old/a.txt', 'test/fixtures/old/a.js'); git(dir, 'commit', '-qm', 'c'); }],
  ['moved out', (dir) => { git(dir, 'mv', 'test/fixtures/old/a.txt', 'notes.bin'); git(dir, 'commit', '-qm', 'c'); }],
  ['deleted', (dir) => { git(dir, 'rm', '-q', 'test/fixtures/old/a.txt'); git(dir, 'commit', '-qm', 'c'); }],
]) {
  test(`a fixture ${label} under test/fixtures/ selects the fixtures shape test`, () => withRepo((dir) => {
    commit(dir, 'seed', { 'test/fixtures/old/a.txt': 'a\n', 'test/fixtures-shape.test.js': '\n', 'test/other.test.js': '\n' });
    git(dir, 'checkout', '-q', '-b', 'feat');
    change(dir);
    const r = selectOwnTests({ tree: dir, roots: ROOTS });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.changed, []);
    assert.deepStrictEqual(r.bySubject, ['test/fixtures-shape.test.js']);
  }));
}

const REPO = path.join(__dirname, '..');
const PINNED = [
  'test/fixtures-shape.test.js',
  'test/preserve-census.test.js',
  'test/real-os-session-deps.test.js',
  'test/seat-env-host-credentials.test.js',
  'test/test-child-guard.test.js',
];

function selectedAfter(changed) {
  let selected = null;
  withRepo((dir) => {
    commit(dir, 'seed', Object.fromEntries(PINNED.map((t) => [t, fs.readFileSync(path.join(REPO, t), 'utf8')])));
    git(dir, 'checkout', '-q', '-b', 'feat');
    commit(dir, 'change', { [changed]: 'x\n' });
    const r = selectOwnTests({ tree: dir, roots: ROOTS });
    assert.strictEqual(r.ok, true);
    selected = r.files;
  });
  return selected;
}

for (const [changed, expected] of [
  ['test/lib/zz.js', 'test/real-os-session-deps.test.js'],
  ['test/lib/zz.js', 'test/test-child-guard.test.js'],
  ['zz.js', 'test/seat-env-host-credentials.test.js'],
  ['stores.js', 'test/preserve-census.test.js'],
  ['session-manager.js', 'test/preserve-census.test.js'],
  ['engine.js', 'test/preserve-census.test.js'],
  ['team-tickets.js', 'test/preserve-census.test.js'],
]) {
  test(`a branch touching ${changed} selects ${expected}`, () => {
    const files = selectedAfter(changed);
    assert.ok(files.includes(expected), files.join(' '));
  });
}

test('a docs-only branch selects none of the five whole-tree checks', () => {
  const files = selectedAfter('docs/zz.md');
  assert.ok(files.includes('test/comment-ratchet.test.js'), `ENTER: the selection ran: ${files.join(' ')}`);
  assert.deepStrictEqual(files.filter((f) => PINNED.includes(f)), []);
});
