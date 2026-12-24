'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

const MESSAGE = 'Merge t1: the candidate subject\n\nbody line\n';
const BASE_LOG = '# Changelog\n\nintro\n\n## Unreleased\n\n- old bullet one\n\n## 5.0.0\n';

const out = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function write(dir, files) {
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
}

function commitOn(dir, branch, files, subject) {
  const cur = out(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== cur) out(dir, 'checkout', '-q', branch);
  write(dir, files);
  out(dir, 'add', '-A');
  out(dir, 'commit', '-qm', subject);
  const sha = out(dir, 'rev-parse', 'HEAD');
  if (branch !== cur) out(dir, 'checkout', '-q', cur);
  return sha;
}

function mintRepo({ branch, trunk }) {
  const home = mkTmpRoot('clodex-candidate-');
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo);
  out(repo, 'init', '-q', '-b', 'master');
  out(repo, 'config', 'user.email', 't@example.com');
  out(repo, 'config', 'user.name', 'Test');
  write(repo, { 'a.txt': 'hi\n', 'b.txt': 'b\n', 'CHANGELOG.md': BASE_LOG });
  out(repo, 'add', '-A');
  out(repo, 'commit', '-qm', 'init');
  out(repo, 'branch', 't1');
  const tip = commitOn(repo, 't1', branch, 'the branch');
  const base = commitOn(repo, 'master', trunk, 'the trunk');
  return { home, repo, base, tip };
}

const TEMPLATES = new Map();

function mkRepo({ branch = { 'work.txt': 'the work\n' }, trunk = { 'trunk.txt': 'trunk moved on\n' } } = {}) {
  const key = JSON.stringify([branch, trunk]);
  if (!TEMPLATES.has(key)) TEMPLATES.set(key, mintRepo({ branch, trunk }));
  return copyOf(TEMPLATES.get(key));
}

function copyOf(f) {
  const home = mkTmpRoot('clodex-candidate-');
  const repo = path.join(home, 'repo');
  fs.cpSync(f.repo, repo, { recursive: true });
  return { ...f, home, repo };
}

let built = null;
async function mkBuilt() {
  if (!built) {
    const f = mkRepo();
    const c = await build(f);
    assert.strictEqual(c.ok, true, c.error);
    await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
    built = { ...f, c };
  }
  return copyOf(built);
}

const build = (f, over = {}) => wt.buildMergeCandidate({ repoTop: f.repo, base: f.base, tip: f.tip, message: MESSAGE, ...over });
const publish = (f, sha, over = {}) => wt.publishMergeCandidate({ repoTop: f.repo, trunk: 'master', base: f.base, sha, ...over });

const snapshot = (dir) => ({
  on: fs.readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim(),
  refs: out(dir, 'for-each-ref'),
  index: out(dir, 'ls-files', '-s'),
  status: out(dir, 'status', '--porcelain'),
  files: fs.readdirSync(dir).filter((n) => n !== '.git').sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]),
});

const worktrees = (repo) => out(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

async function twinMerge(f) {
  const twin = path.join(f.home, 'twin');
  fs.cpSync(f.repo, twin, { recursive: true });
  const msg = path.join(f.home, 'msg.txt');
  fs.writeFileSync(msg, MESSAGE);
  const r = await wt.mergeNoFf(twin, f.tip, msg);
  assert.strictEqual(r.ok, true, r.error);
  return { tree: out(twin, 'rev-parse', 'HEAD^{tree}') };
}

test('candidate build: a clean merge has the tree, parents and message the merge in the checkout makes, and leaves the root alone', async () => {
  const f = mkRepo();
  write(f.repo, { 'b.txt': 'an edit in progress\n', 'untracked.txt': 'mine\n' });
  const twin = await twinMerge(f);
  const before = snapshot(f.repo);
  assert.match(before.status, /b\.txt/, 'ENTER: the root holds an edit the build could disturb');

  const c = await build(f);

  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual(c, { ok: true, sha: c.sha, tree: twin.tree, base: f.base, tip: f.tip, dir: c.dir });
  assert.strictEqual(out(f.repo, 'rev-parse', `${c.sha}^{tree}`), twin.tree);
  assert.strictEqual(out(f.repo, 'log', '-1', '--format=%P', c.sha), `${f.base} ${f.tip}`);
  assert.strictEqual(out(f.repo, 'log', '-1', '--format=%B', c.sha), MESSAGE.trim());
  assert.strictEqual(out(c.dir, 'rev-parse', 'HEAD'), c.sha, 'the scratch checkout stands on the candidate');
  assert.strictEqual(out(c.dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'detached');
  assert.strictEqual(out(c.dir, 'status', '--porcelain'), '');
  assert.strictEqual(fs.readFileSync(path.join(c.dir, 'work.txt'), 'utf8'), 'the work\n');
  assert.deepStrictEqual(snapshot(f.repo), before, 'the root HEAD, refs, index and files are untouched');
});

test('candidate build: a conflict names its files and leaves no scratch checkout behind', async () => {
  const f = mkRepo({
    branch: { 'a.txt': 'branch\n', 'b.txt': 'branch\n', 'work.txt': 'w\n' },
    trunk: { 'a.txt': 'trunk\n', 'b.txt': 'trunk\n' },
  });
  const before = snapshot(f.repo);
  const c = await build(f);
  assert.match(c.error, /CONFLICT/);
  assert.deepStrictEqual(c, { ok: false, step: 'merge', conflicts: ['a.txt', 'b.txt'], error: c.error });
  assert.deepStrictEqual(fs.readdirSync(f.home), ['repo'], 'no scratch directory');
  assert.strictEqual(worktrees(f.repo), 1, 'no worktree record');
  assert.deepStrictEqual(snapshot(f.repo), before);
});

const underUnreleased = (body, line) => body.replace('## Unreleased\n\n', `## Unreleased\n\n${line}\n`);
const STAMPED = BASE_LOG.replace('## Unreleased\n', '## Unreleased\n\n## 5.1.0 — 2026-01-01\n');

const CHANGELOG_ROWS = [
  {
    name: 'an adjacent insert is unioned',
    branch: underUnreleased(BASE_LOG, '- **B.** branch'),
    trunk: underUnreleased(BASE_LOG, '- **A.** trunk'),
    conflicts: true,
    notes: { unioned: 'CHANGELOG.md' },
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **A.** trunk\n- **B.** branch\n- old bullet one\n\n## 5.0.0\n',
  },
  {
    name: 'a bullet git left under a stamped release is moved by an amend',
    branch: BASE_LOG.replace('- old bullet one\n', '- old bullet one\n- **B.** branch\n'),
    trunk: STAMPED,
    conflicts: false,
    notes: { rehomed: { file: 'CHANGELOG.md', lines: 1 } },
    expect: '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** branch\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n',
  },
];

for (const row of CHANGELOG_ROWS) {
  test(`candidate build: CHANGELOG.md — ${row.name}`, async () => {
    const f = mkRepo({ branch: { 'CHANGELOG.md': row.branch, 'work.txt': 'w\n' }, trunk: { 'CHANGELOG.md': row.trunk } });
    const check = await wt.mergeCheck(f.repo, f.base, f.tip);
    assert.strictEqual(!!check.changelogOnly, row.conflicts, 'ENTER: git conflicts exactly where the row says');

    const c = await build(f);

    assert.strictEqual(c.ok, true, c.error);
    assert.deepStrictEqual(c, { ok: true, sha: c.sha, tree: out(f.repo, 'rev-parse', `${c.sha}^{tree}`), base: f.base, tip: f.tip, dir: c.dir, ...row.notes });
    assert.strictEqual(fs.readFileSync(path.join(c.dir, 'CHANGELOG.md'), 'utf8'), row.expect);
    assert.strictEqual(out(f.repo, 'log', '-1', '--format=%P', c.sha), `${f.base} ${f.tip}`, 'one merge commit straight on the trunk sha');
  });
}

test('candidate build: the union paths it is given reach the merge', async () => {
  const f = mkRepo({ branch: { 'b.txt': 'b\nbranch\n' }, trunk: { 'b.txt': 'b\ntrunk\n' } });
  assert.deepStrictEqual((await build(f)).conflicts, ['b.txt'], 'ENTER: unlisted, it conflicts');
  const c = await build(f, { unionPaths: ['b.txt'] });
  assert.deepStrictEqual({ ok: c.ok, unionedPaths: c.unionedPaths }, { ok: true, unionedPaths: ['b.txt'] });
  assert.strictEqual(fs.readFileSync(path.join(c.dir, 'b.txt'), 'utf8'), 'b\ntrunk\nbranch\n');
});

test('candidate build: a tip already in the trunk is not a candidate, and nothing is left behind', async () => {
  const f = mkRepo();
  const tip = out(f.repo, 'rev-parse', `${f.base}^`);
  const c = await build(f, { tip });
  assert.deepStrictEqual(c, { ok: false, step: 'already-merged', conflicts: [], error: c.error });
  assert.deepStrictEqual(fs.readdirSync(f.home), ['repo']);
  assert.strictEqual(worktrees(f.repo), 1);
});

const BAD_BUILDS = [
  ['input', 'a branch name as the trunk sha', { base: 'master' }],
  ['input', 'a branch name as the tip', { tip: 't1' }],
  ['input', 'a blank message', { message: ' ' }],
  ['input', 'a directory that is no repository', { repoTop: path.parse(process.cwd()).root }],
  ['checkout', 'an unknown trunk sha', { base: '1'.repeat(40) }],
  ['merge', 'an unknown tip', { tip: '1'.repeat(40) }],
];

for (const [step, name, over] of BAD_BUILDS) {
  test(`candidate build: refused at ${step}, leaving nothing behind — ${name}`, async () => {
    const f = mkRepo();
    const c = await build(f, over);
    assert.deepStrictEqual(c, { ok: false, step, conflicts: [], error: c.error });
    assert.ok(c.error);
    assert.deepStrictEqual(fs.readdirSync(f.home), ['repo']);
    assert.strictEqual(worktrees(f.repo), 1);
  });
}

test('candidate build: a second build while the first exists gets its own checkout, and both stand', async () => {
  const f = mkRepo();
  const a = await build(f);
  const b = await build(f);
  assert.deepStrictEqual([a.ok, b.ok], [true, true], `${a.error} / ${b.error}`);
  assert.notStrictEqual(a.dir, b.dir);
  assert.strictEqual(a.tree, b.tree);
  assert.deepStrictEqual([out(a.dir, 'rev-parse', 'HEAD'), out(b.dir, 'rev-parse', 'HEAD')], [a.sha, b.sha]);
  assert.strictEqual(worktrees(f.repo), 3);
});

test('candidate build: a named directory that already exists is refused and kept', async () => {
  const f = mkRepo();
  const dir = path.join(f.home, 'trees', 'candidate');
  const a = await build(f, { dir });
  assert.deepStrictEqual([a.ok, a.dir], [true, dir], a.error);
  write(dir, { 'mark.txt': 'the first run\n' });
  const b = await build(f, { dir });
  assert.deepStrictEqual(b, { ok: false, step: 'scratch', conflicts: [], error: b.error });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'mark.txt'), 'utf8'), 'the first run\n');
  assert.strictEqual(out(dir, 'rev-parse', 'HEAD'), a.sha);
});

test('candidate cleanup: removes the directory and its worktree record, the commit stays publishable', async () => {
  const f = mkRepo();
  const c = await build(f);
  assert.strictEqual(worktrees(f.repo), 2, 'ENTER: the scratch checkout is registered');
  write(c.dir, { 'left-by-a-run.txt': 'x\n', 'a.txt': 'edited\n' });
  assert.deepStrictEqual(await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir }), { ok: true });
  assert.deepStrictEqual(fs.readdirSync(f.home), ['repo']);
  assert.strictEqual(worktrees(f.repo), 1);
  assert.strictEqual((await publish(f, c.sha)).ok, true);
});

test('candidate cleanup: a directory deleted by hand still loses its worktree record', async () => {
  const f = mkRepo();
  const c = await build(f);
  fs.rmSync(c.dir, { recursive: true, force: true });
  assert.strictEqual(worktrees(f.repo), 2, 'ENTER: the record outlived the directory');
  assert.strictEqual((await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir })).ok, true);
  assert.strictEqual(worktrees(f.repo), 1);
});

test('candidate cleanup: a directory git no longer registers is deleted; the repository and its parent are not', async () => {
  const f = mkRepo();
  const c = await build(f);
  fs.rmSync(path.join(c.dir, '.git'));
  out(f.repo, 'worktree', 'prune');
  assert.strictEqual(worktrees(f.repo), 1, 'ENTER: the directory outlived its record');
  assert.deepStrictEqual(await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir }), { ok: true });
  assert.deepStrictEqual(fs.readdirSync(f.home), ['repo']);
  for (const dir of [f.repo, f.home]) assert.strictEqual((await wt.removeMergeCandidate({ repoTop: f.repo, dir })).ok, false);
  assert.strictEqual(out(f.repo, 'rev-parse', 'HEAD'), f.base);
});

test('candidate publish: a trunk that moves after the head check is trunk-moved, not ff-refused', async (t) => {
  const f = await mkBuilt();
  const late = out(f.repo, 'commit-tree', '-p', f.base, '-m', 'late', `${f.base}^{tree}`);
  const bin = path.join(f.home, 'bin');
  const { PATH } = process.env;
  const real = execFileSync('/usr/bin/which', ['git'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *--ff-only*) "${real}" -C "${f.repo}" update-ref refs/heads/master ${late};; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const r = await publish(f, f.c.sha);
  assert.deepStrictEqual({ code: r.code, head: r.head }, { code: 'trunk-moved', head: late }, r.error);
  assert.strictEqual(out(f.repo, 'rev-parse', 'refs/heads/master'), late);
});

test('candidate publish: moves HEAD, the index and the files together, keeping an untracked file', async () => {
  const f = await mkBuilt();
  const { c } = f;
  write(f.repo, { 'untracked.txt': 'mine\n' });
  const r = await publish(f, c.sha);
  assert.deepStrictEqual(r, { ok: true, sha: c.sha, from: f.base, trunk: 'master' });
  const after = snapshot(f.repo);
  assert.deepStrictEqual(
    { on: after.on, status: after.status },
    { on: 'ref: refs/heads/master', status: '?? untracked.txt' },
  );
  assert.strictEqual(out(f.repo, 'rev-parse', 'refs/heads/master'), c.sha);
  assert.strictEqual(out(f.repo, 'write-tree'), c.tree);
  assert.strictEqual(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), 'the work\n');
});

const REFUSALS = [
  { name: 'the trunk gained a commit', code: 'trunk-moved', arrange: (f) => { commitOn(f.repo, 'master', { 'late.txt': 'x\n' }, 'late'); } },
  { name: 'the trunk moved to a commit the candidate contains', code: 'trunk-moved', arrange: (f) => { out(f.repo, 'reset', '-q', '--hard', f.tip); } },
  { name: 'an unstaged edit', code: 'dirty', arrange: (f) => { write(f.repo, { 'b.txt': 'editing\n' }); } },
  { name: 'a staged edit', code: 'dirty', arrange: (f) => { write(f.repo, { 'b.txt': 'editing\n' }); out(f.repo, 'add', 'b.txt'); } },
  { name: 'another branch at the same commit', code: 'not-on-trunk', arrange: (f) => { out(f.repo, 'checkout', '-q', '-b', 'side'); } },
  { name: 'a detached HEAD at the same commit', code: 'not-on-trunk', arrange: (f) => { out(f.repo, 'checkout', '-q', '--detach'); } },
  { name: 'a commit that does not descend from the trunk', code: 'not-descendant', sha: (f) => f.tip },
  { name: 'the trunk commit itself', code: 'not-descendant', sha: (f) => f.base },
  { name: 'a commit the repository does not have', code: 'git-failed', sha: () => '1'.repeat(40) },
  { name: 'an untracked file the merge would overwrite', code: 'ff-refused', arrange: (f) => { write(f.repo, { 'work.txt': 'not committed\n' }); } },
  { name: 'a branch name instead of a sha', code: 'bad-input', sha: () => 't1' },
  { name: 'no trunk name', code: 'bad-input', over: { trunk: '' } },
];

for (const row of REFUSALS) {
  test(`candidate publish: refused as ${row.code}, changing nothing — ${row.name}`, async () => {
    const f = await mkBuilt();
    if (row.arrange) row.arrange(f);
    const before = snapshot(f.repo);
    const r = await publish(f, row.sha ? row.sha(f) : f.c.sha, row.over);
    assert.deepStrictEqual({ ok: r.ok, code: r.code }, { ok: false, code: row.code }, r.error);
    assert.ok(r.error);
    assert.deepStrictEqual(snapshot(f.repo), before);
  });
}

const NEXT_MESSAGE = 'Merge t2: the second subject\n\nsecond body\n';

function withSecond(f, files) {
  out(f.repo, 'branch', 't2', `${f.base}^`);
  const tip2 = commitOn(f.repo, 't2', files, 'the second branch');
  return { ...f, tip2, tips: [{ tip: f.tip, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }] };
}
const pair = (f, over = {}) => wt.buildMergeCandidate({ repoTop: f.repo, base: f.base, tips: f.tips, ...over });
const nothingBuilt = (f) => assert.deepStrictEqual([fs.readdirSync(f.home), worktrees(f.repo)], [['repo'], 1]);

test('t3036: buildMergeCandidate — two tips make two merges in a row, each on the one before with its own message, and the result is the last one', async () => {
  const f = withSecond(mkRepo(), { 'second.txt': 'second\n' });
  const before = snapshot(f.repo);
  const c = await pair(f);
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual(c, {
    ok: true, sha: c.sha, tree: out(f.repo, 'rev-parse', `${c.sha}^{tree}`), base: f.base, tip: f.tip2, dir: c.dir,
    merges: [{ tip: f.tip, sha: out(f.repo, 'rev-parse', `${c.sha}^1`) }, { tip: f.tip2, sha: c.sha }],
  });
  const [one, two] = c.merges;
  const log = (sha) => [out(f.repo, 'log', '-1', '--format=%P', sha), out(f.repo, 'log', '-1', '--format=%B', sha)];
  assert.deepStrictEqual([log(one.sha), log(two.sha)], [[`${f.base} ${f.tip}`, MESSAGE.trim()], [`${one.sha} ${f.tip2}`, NEXT_MESSAGE.trim()]]);
  assert.deepStrictEqual(['work.txt', 'second.txt', 'trunk.txt'].filter((n) => !fs.existsSync(path.join(c.dir, n))), []);
  assert.strictEqual(out(c.dir, 'rev-parse', 'HEAD'), c.sha);
  assert.deepStrictEqual(snapshot(f.repo), before);
  assert.strictEqual((await publish(f, c.sha)).ok, true, 'one fast-forward lands both');
});

test('t3036: buildMergeCandidate — one entry in tips gives what tip and message give, plus merges', async () => {
  const f = mkRepo();
  const c = await wt.buildMergeCandidate({ repoTop: f.repo, base: f.base, tips: [{ tip: f.tip, message: MESSAGE }] });
  const single = await build(f);
  assert.deepStrictEqual(c, { ...single, sha: c.sha, dir: c.dir, merges: [{ tip: f.tip, sha: c.sha }] });
});

for (const [which, second, files] of [
  ['second', { 'work.txt': 'other\n', 'b.txt': 'other\n' }, ['work.txt']],
  ['first', { 'second.txt': 'second\n' }, ['a.txt']],
]) {
  test(`t3036: buildMergeCandidate — a conflict on the ${which} of two merges names that tip and its files, and leaves no scratch checkout`, async () => {
    const f = withSecond(mkRepo({ branch: { 'work.txt': 'w\n', ...(which === 'first' ? { 'a.txt': 'branch\n' } : {}) }, trunk: { 'a.txt': 'trunk\n' } }), second);
    const c = await pair(f);
    assert.match(c.error, /CONFLICT/);
    assert.deepStrictEqual(c, { ok: false, step: 'merge', conflicts: files, error: c.error, tip: which === 'first' ? f.tip : f.tip2 });
    nothingBuilt(f);
  });
}

test('t3036: buildMergeCandidate — a second tip that is already in the first merge is refused by name', async () => {
  const f = mkRepo();
  const c = await pair({ ...f, tips: [{ tip: f.tip, message: MESSAGE }, { tip: f.tip, message: NEXT_MESSAGE }] });
  assert.deepStrictEqual(c, { ok: false, step: 'already-merged', conflicts: [], error: c.error, tip: f.tip });
  nothingBuilt(f);
});

test('t3036: buildMergeCandidate — union paths and the CHANGELOG union reach both merges, and the notes are those of both', async () => {
  const f = withSecond(mkRepo({ branch: { 'b.txt': 'b\nbranch\n' }, trunk: { 'a.txt': 'hi\ntrunk\n', 'b.txt': 'b\ntrunk\n', 'CHANGELOG.md': underUnreleased(BASE_LOG, '- **A.** trunk') } }),
    { 'a.txt': 'hi\nsecond\n', 'b.txt': 'b\nsecond\n', 'CHANGELOG.md': underUnreleased(BASE_LOG, '- **C.** second') });
  const listed = { unionPaths: ['a.txt', 'b.txt'] };
  const c = await pair(f, listed);
  assert.deepStrictEqual([c.ok, c.unionedPaths, c.unioned], [true, ['b.txt', 'a.txt'], 'CHANGELOG.md'], c.error);
  assert.deepStrictEqual(c.merges.map((m) => m.unionedPaths), [['b.txt'], ['a.txt', 'b.txt']]);
  assert.strictEqual(fs.readFileSync(path.join(c.dir, 'b.txt'), 'utf8'), 'b\ntrunk\nbranch\nsecond\n');
  assert.match(fs.readFileSync(path.join(c.dir, 'CHANGELOG.md'), 'utf8'), /- \*\*A\.\*\* trunk\n- \*\*C\.\*\* second\n/);
  const swapped = await pair({ ...f, tips: [f.tips[1], f.tips[0]] }, listed);
  assert.deepStrictEqual([swapped.unionedPaths, swapped.unioned], [['a.txt', 'b.txt'], 'CHANGELOG.md'], 'a note of the first merge is kept');
});

test('t3039: buildMergeCandidate — when both merges move CHANGELOG lines out of a stamped release, the joined note is their sum and each merge keeps its own', async () => {
  const added = (...lines) => ({ 'CHANGELOG.md': BASE_LOG.replace('- old bullet one\n', `- old bullet one\n${lines.map((l) => `- ${l}\n`).join('')}`) });
  const f = withSecond(mkRepo({ branch: added('**B.** branch'), trunk: { 'CHANGELOG.md': STAMPED } }), added('**C.** second', '**D.** second'));
  const c = await pair(f);
  assert.strictEqual(c.ok, true, c.error);
  const moved = (lines) => ({ file: 'CHANGELOG.md', lines });
  assert.deepStrictEqual([c.rehomed, c.merges], [moved(3), [{ tip: f.tip, sha: out(f.repo, 'rev-parse', `${c.sha}^1`), rehomed: moved(1) }, { tip: f.tip2, sha: c.sha, rehomed: moved(2) }]]);
  const text = fs.readFileSync(path.join(c.dir, 'CHANGELOG.md'), 'utf8');
  assert.deepStrictEqual(text.slice(0, text.indexOf('## 5.1.0')).match(/\*\*[A-Z]\.\*\*/g).sort(), ['**B.**', '**C.**', '**D.**']);
});

for (const [name, tips] of [
  ['no tip', () => []],
  ['three tips', (f) => [f.tips[0], f.tips[1], f.tips[0]]],
  ['a branch name as the second tip', (f) => [f.tips[0], { tip: 't2', message: NEXT_MESSAGE }]],
  ['a blank second message', (f) => [f.tips[0], { tip: f.tip2, message: ' ' }]],
]) {
  test(`t3036: buildMergeCandidate — tips refused at input, with nothing left behind: ${name}`, async () => {
    const f = withSecond(mkRepo(), { 'second.txt': 'second\n' });
    const c = await pair(f, { tips: tips(f) });
    assert.deepStrictEqual(c, { ok: false, step: 'input', conflicts: [], error: c.error });
    nothingBuilt(f);
  });
}
