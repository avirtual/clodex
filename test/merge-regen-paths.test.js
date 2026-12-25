'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const registry = require('../intent-registry');
const { normalizeRegenPaths } = require('../team-manifest');
const { mkTmpRoot } = require('./lib/tmp-roots');

function toolAvailable(bin) {
  try { execFileSync(bin, ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}
const SKIP = { skip: !(toolAvailable('git') && toolAvailable('npm')) };

const out = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const MESSAGE = 'Merge t1: first\n\nbody\n';
const NEXT_MESSAGE = 'Merge t2: second\n\nbody\n';
const REGEN = [{ file: 'dist/out.txt', script: 'build:out', gen: ['gen.js'], check: ['test/fresh.test.js'] }];

const GEN_JS = [
  "const fs = require('fs');",
  "const a = fs.readFileSync('src/a.txt', 'utf8').trim();",
  "const b = fs.readFileSync('src/b.txt', 'utf8').trim();",
  "fs.writeFileSync('dist/out.txt', `${a}+${b}\\n`);",
  "if (process.env.GEN_LOG) fs.appendFileSync(process.env.GEN_LOG, 'ran\\n');",
  "if (process.env.GEN_EXTRA) fs.writeFileSync(process.env.GEN_EXTRA, 'stray\\n');",
  "if (process.env.GEN_STAGE) { fs.appendFileSync('src/a.txt', 'tail\\n'); require('child_process').execFileSync('git', ['add', 'src/a.txt'], { timeout: 30000 }); }",
  "if (process.env.GEN_SIBLING) fs.writeFileSync('dist/len.txt', `${a.length + b.length}\\n`);",
  "if (process.env.GEN_ADD_ALL) require('child_process').execFileSync('git', ['add', '-A'], { timeout: 30000 });",
  "if (process.env.GEN_FAIL) process.exit(3);",
  "if (process.env.GEN_HANG) { fs.writeFileSync(process.env.GEN_HANG, String(process.pid)); setTimeout(() => {}, 20000); }",
  '',
].join('\n');

const pkg = (scripts) => `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts }, null, 2)}\n`;
const BASE_PKG = pkg({ 'build:out': 'node gen.js' });
const built = (a, b) => `${a}+${b}\n`;

function write(dir, files) {
  for (const [f, body] of Object.entries(files)) {
    if (body === null) { fs.rmSync(path.join(dir, f)); continue; }
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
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

function mintRepo() {
  const home = mkTmpRoot('clodex-regen-');
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo);
  out(repo, 'init', '-q', '-b', 'master');
  out(repo, 'config', 'user.email', 't@example.com');
  out(repo, 'config', 'user.name', 'Test');
  write(repo, {
    'package.json': BASE_PKG, 'gen.js': GEN_JS, 'src/a.txt': 'a0\n', 'src/b.txt': 'b0\n', 'dist/out.txt': built('a0', 'b0'),
    'test/fresh.test.js': '// checks dist/out.txt equals a rebuild\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- old\n',
  });
  out(repo, 'add', '-A');
  out(repo, 'commit', '-qm', 'init');
  const root = out(repo, 'rev-parse', 'HEAD');
  return { home, repo, root };
}

let template = null;
function mkRepo() {
  if (!template) template = mintRepo();
  const home = mkTmpRoot('clodex-regen-');
  const repo = path.join(home, 'repo');
  fs.cpSync(template.repo, repo, { recursive: true });
  const log = path.join(home, 'gen.log');
  return { home, repo, root: template.root, log, runs: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0) };
}

function branch(f, name, files, from = 'master') {
  out(f.repo, 'branch', name, from);
  return commitOn(f.repo, name, files, `${name} work`);
}

const regenRun = (f, env = {}, over = {}) => ({ env: { ...process.env, GEN_LOG: f.log, ...env }, ...over });

function twoRebuilders(f) {
  const tip1 = branch(f, 't1', { 'src/a.txt': 'alpha-one\n', 'dist/out.txt': built('alpha-one', 'b0') });
  const tip2 = branch(f, 't2', { 'src/b.txt': 'beta-two\n', 'dist/out.txt': built('a0', 'beta-two') });
  return { tip1, tip2, tips: [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }] };
}

const pairBuild = (f, tips, over = {}) => wt.buildMergeCandidate({ repoTop: f.repo, base: f.root, tips, ...over });
const fileAt = (repo, sha, file) => out(repo, 'show', `${sha}:${file}`);
const nothingBuilt = (f, master = f.root) => {
  const worktrees = out(f.repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
  assert.deepStrictEqual([fs.readdirSync(f.home).filter((n) => n !== 'gen.log' && n !== 'hang.pid' && n !== 'deps').sort(), worktrees, out(f.repo, 'rev-parse', 'master')], [['repo'], 1, master]);
};
const refused = (c, re) => {
  assert.strictEqual(c.ok, false, 'the build was refused');
  assert.deepStrictEqual([c.step, c.conflicts], ['merge', ['dist/out.txt']]);
  assert.match(c.error, re);
};

test('regen: two branches that each change a source and rebuild — one script run, both merged, the rebuilt file carries both changes', SKIP, async () => {
  const f = mkRepo();
  const { tip2, tips } = twoRebuilders(f);
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f) });
  assert.strictEqual(c.ok, true, c.error);
  const parents = out(f.repo, 'rev-parse', `${c.sha}^1`, `${c.sha}^2`).split('\n');
  assert.deepStrictEqual(
    { regenerated: c.regenerated, runs: f.runs(), out: fileAt(f.repo, c.sha, 'dist/out.txt'), a: fileAt(f.repo, c.sha, 'src/a.txt'), b: fileAt(f.repo, c.sha, 'src/b.txt'), parents, tree: out(f.repo, 'rev-parse', `${c.sha}^{tree}`), perMerge: c.merges.map((m) => [m.regenerated, 'regen' in m]), tip: c.tip, unioned: 'unionedPaths' in c },
    { regenerated: [{ file: 'dist/out.txt', script: 'build:out' }], runs: 1, out: 'alpha-one+beta-two', a: 'alpha-one', b: 'beta-two', parents: [c.merges[0].sha, tip2], tree: c.tree, perMerge: [[undefined, false], [[{ file: 'dist/out.txt', script: 'build:out' }], false]], tip: tip2, unioned: false },
  );
  assert.ok(fileAt(f.repo, c.sha, 'dist/out.txt').includes('alpha-one') && fileAt(f.repo, c.sha, 'dist/out.txt').includes('beta-two'));
  assert.strictEqual(out(c.dir, 'status', '--porcelain'), '', 'the candidate checkout is clean after the rebuild');
  assert.strictEqual(fileAt(f.repo, c.merges[0].sha, 'dist/out.txt'), 'alpha-one+b0', 'the first merge is untouched');
  assert.strictEqual(out(f.repo, 'rev-parse', 'master'), f.root, 'the root did not move');
  await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
});

test('regen: a branch that changes the generator is not rebuilt — the conflict goes back, nothing is built', SKIP, async () => {
  const f = mkRepo();
  const { tips } = twoRebuilders(f);
  commitOn(f.repo, 't2', { 'gen.js': `${GEN_JS}// changed\n` }, 'generator change');
  tips[1].tip = out(f.repo, 'rev-parse', 't2');
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f) });
  refused(c, /the branch side changed gen\.js, which the regen-paths setting names as the generator or freshness test of dist\/out\.txt, so it is not rebuilt/);
  assert.deepStrictEqual([c.tip, f.runs()], [tips[1].tip, 0]);
  nothingBuilt(f);
});

test('regen: a branch that changes the freshness test is not rebuilt either', SKIP, async () => {
  const f = mkRepo();
  const { tips } = twoRebuilders(f);
  commitOn(f.repo, 't2', { 'test/fresh.test.js': '// tightened\n' }, 'test change');
  tips[1].tip = out(f.repo, 'rev-parse', 't2');
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f) });
  refused(c, /the branch side changed test\/fresh\.test\.js, which the regen-paths setting names/);
  assert.strictEqual(f.runs(), 0);
  nothingBuilt(f);
});

for (const [name, scripts] of [
  ['the script string', { 'build:out': 'node gen.js --fast' }],
  ['a pre-hook', { 'prebuild:out': 'echo pre', 'build:out': 'node gen.js' }],
  ['a post-hook', { 'build:out': 'node gen.js', 'postbuild:out': 'echo post' }],
]) {
  test(`regen: a branch that changes ${name} in package.json is not rebuilt`, SKIP, async () => {
    const f = mkRepo();
    const { tips } = twoRebuilders(f);
    commitOn(f.repo, 't2', { 'package.json': pkg(scripts) }, 'script change');
    tips[1].tip = out(f.repo, 'rev-parse', 't2');
    const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f) });
    refused(c, /the branch side changed the "build:out" script or its pre\/post hooks in package\.json, so dist\/out\.txt is not rebuilt/);
    assert.strictEqual(f.runs(), 0);
    nothingBuilt(f);
  });
}

test('regen: a package.json change elsewhere (a version bump) does not block the rebuild', SKIP, async () => {
  const f = mkRepo();
  const { tips } = twoRebuilders(f);
  commitOn(f.repo, 't2', { 'package.json': BASE_PKG.replace('"1.0.0"', '"1.0.1"') }, 'version bump');
  tips[1].tip = out(f.repo, 'rev-parse', 't2');
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f) });
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual([fileAt(f.repo, c.sha, 'dist/out.txt'), f.runs()], ['alpha-one+beta-two', 1]);
  await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
});

for (const [name, env, re] of [
  ['writes an unrelated file', { GEN_EXTRA: 'dist/extra.txt' }, /the script changed more than the declared file\(s\): \?\? dist\/extra\.txt/],
  ['stages an unrelated file', { GEN_STAGE: '1' }, /the script changed more than the declared file\(s\): M src\/a\.txt/],
  ['fails', { GEN_FAIL: '1' }, /npm run build:out exited 3/],
]) {
  test(`regen: a script that ${name} ends the attempt and nothing of it is in the merge`, SKIP, async () => {
    const f = mkRepo();
    const { tips } = twoRebuilders(f);
    const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f, env) });
    refused(c, re);
    assert.match(c.error, /^dist\/out\.txt conflicted and the regen-paths rebuild was not applied: /);
    assert.deepStrictEqual([c.tip, f.runs()], [tips[1].tip, 1]);
    nothingBuilt(f);
  });
}

const linkDeps = (f) => (dir) => { fs.symlinkSync(path.join(f.home, 'deps'), path.join(dir, 'node_modules')); return null; };

test('regen: the node_modules link the loop plants is ignored as untracked, but a script that stages it is refused', SKIP, async () => {
  const f = mkRepo();
  fs.mkdirSync(path.join(f.home, 'deps'));
  const { tips } = twoRebuilders(f);
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f, { GEN_ADD_ALL: '1' }, { link: linkDeps(f) }) });
  refused(c, /the script changed more than the declared file\(s\): A node_modules/);
  assert.strictEqual(f.runs(), 1);
  nothingBuilt(f);
});

test('regen: the node_modules link alone does not refuse the rebuild', SKIP, async () => {
  const f = mkRepo();
  fs.mkdirSync(path.join(f.home, 'deps'));
  const { tips } = twoRebuilders(f);
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f, {}, { link: linkDeps(f) }) });
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual([fileAt(f.repo, c.sha, 'dist/out.txt'), out(f.repo, 'ls-tree', '--name-only', c.sha, 'node_modules')], ['alpha-one+beta-two', '']);
  await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
});

test('regen: a script that passes its time limit is killed with its process group and the conflict goes back', SKIP, async () => {
  const f = mkRepo();
  const { tips } = twoRebuilders(f);
  const pidFile = path.join(f.home, 'hang.pid');
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f, { GEN_HANG: pidFile }, { timeoutMs: 10000 }) });
  refused(c, /npm run build:out passed its 10000ms time limit and was killed/);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 0, 'ENTER: the generator itself started and wrote its pid');
  const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(alive(pid), false, 'the hung generator is gone, not just npm');
  nothingBuilt(f);
});

for (const [name, files, re] of [
  ['the generator', { 'gen.js': `${GEN_JS}// changed\n` }, /a later tip changed gen\.js, which the regen-paths setting names as the generator or freshness test of dist\/out\.txt, so it is not rebuilt/],
  ['a pre-hook', { 'package.json': pkg({ 'prebuild:out': 'echo pre', 'build:out': 'node gen.js' }) }, /a later tip changed the "build:out" script or its pre\/post hooks in package\.json, so dist\/out\.txt is not rebuilt/],
]) {
  test(`regen: when the first tip conflicted and a clean second tip changes ${name}, nothing is rebuilt and the second tip is named`, SKIP, async () => {
    const f = mkRepo();
    const base = commitOn(f.repo, 'master', { 'src/a.txt': 'alpha-trunk\n', 'dist/out.txt': built('alpha-trunk', 'b0') }, 'trunk rebuilt');
    const tip1 = branch(f, 't1', { 'src/b.txt': 'beta-one\n', 'dist/out.txt': built('a0', 'beta-one') }, f.root);
    const tip2 = branch(f, 't2', files, f.root);
    const c = await wt.buildMergeCandidate({ repoTop: f.repo, base, tips: [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], regenPaths: REGEN, regenRun: regenRun(f) });
    refused(c, re);
    assert.deepStrictEqual([c.tip, f.runs()], [tip2, 0]);
    nothingBuilt(f, base);
  });
}

test('regen: a clean first tip that changes the generator blocks the rebuild of a conflicting second tip (the trunk-side arm)', SKIP, async () => {
  const f = mkRepo();
  const base = commitOn(f.repo, 'master', { 'src/a.txt': 'alpha-trunk\n', 'dist/out.txt': built('alpha-trunk', 'b0') }, 'trunk rebuilt');
  const tip1 = branch(f, 't1', { 'gen.js': `${GEN_JS}// changed\n` }, f.root);
  const tip2 = branch(f, 't2', { 'src/b.txt': 'beta-two\n', 'dist/out.txt': built('a0', 'beta-two') }, f.root);
  const c = await wt.buildMergeCandidate({ repoTop: f.repo, base, tips: [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], regenPaths: REGEN, regenRun: regenRun(f) });
  refused(c, /the trunk side changed gen\.js, which the regen-paths setting names as the generator or freshness test of dist\/out\.txt, so it is not rebuilt/);
  assert.deepStrictEqual([c.tip, f.runs()], [tip2, 0]);
  nothingBuilt(f, base);
});

test('regen: a linker that reports missing dependencies, or a package.json with dependencies and no node_modules, refuses — the loop never installs', SKIP, async () => {
  const f = mkRepo();
  const { tips } = twoRebuilders(f);
  const c = await pairBuild(f, tips, { regenPaths: REGEN, regenRun: regenRun(f, {}, { link: () => 'neither link nor root node_modules exists' }) });
  refused(c, /the candidate checkout has no dependencies and the loop never runs an install \(neither link nor root node_modules exists\)/);
  nothingBuilt(f);
  const g = mkRepo();
  const two = twoRebuilders(g);
  const withDeps = `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { left: '1.0.0' }, scripts: { 'build:out': 'node gen.js' } }, null, 2)}\n`;
  commitOn(g.repo, 'master', { 'package.json': withDeps }, 'deps');
  const base = out(g.repo, 'rev-parse', 'master');
  const d = await wt.buildMergeCandidate({ repoTop: g.repo, base, tips: two.tips, regenPaths: REGEN, regenRun: regenRun(g) });
  refused(d, /the candidate checkout has no node_modules and the loop never runs an install/);
  assert.strictEqual(g.runs(), 0);
});

test('regen: a delete/modify conflict on the regen file is not rebuilt', SKIP, async () => {
  const f = mkRepo();
  const tip1 = branch(f, 't1', { 'src/a.txt': 'alpha-one\n', 'dist/out.txt': built('alpha-one', 'b0') });
  const tip2 = branch(f, 't2', { 'dist/out.txt': null });
  const c = await pairBuild(f, [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], { regenPaths: REGEN, regenRun: regenRun(f) });
  refused(c, /dist\/out\.txt: not a plain content conflict \(stage 3 missing: a delete, rename or add on one side\), so it is not rebuilt/);
  assert.strictEqual(f.runs(), 0);
  nothingBuilt(f);
});

test('regen: a pair where only the first tip conflicted — the script runs once, after the second tip is in', SKIP, async () => {
  const f = mkRepo();
  const base = commitOn(f.repo, 'master', { 'src/a.txt': 'alpha-trunk\n', 'dist/out.txt': built('alpha-trunk', 'b0') }, 'trunk rebuilt');
  const tip1 = branch(f, 't1', { 'src/b.txt': 'beta-one\n', 'dist/out.txt': built('a0', 'beta-one') }, f.root);
  const tip2 = branch(f, 't2', { 'other.txt': 'second\n' }, f.root);
  const c = await wt.buildMergeCandidate({ repoTop: f.repo, base, tips: [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], regenPaths: REGEN, regenRun: regenRun(f) });
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual(
    { runs: f.runs(), out: fileAt(f.repo, c.sha, 'dist/out.txt'), other: fileAt(f.repo, c.sha, 'other.txt'), parents: out(f.repo, 'rev-parse', `${c.sha}^1`, `${c.sha}^2`).split('\n'), firstOut: fileAt(f.repo, c.merges[0].sha, 'dist/out.txt'), regenerated: c.regenerated, perMerge: c.merges.map((m) => [m.regenerated, 'regen' in m]) },
    { runs: 1, out: 'alpha-trunk+beta-one', other: 'second', parents: [c.merges[0].sha, tip2], firstOut: 'alpha-trunk+b0', regenerated: [{ file: 'dist/out.txt', script: 'build:out' }], perMerge: [[[{ file: 'dist/out.txt', script: 'build:out' }], false], [undefined, false]] },
  );
  await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
});

test('regen: a same-script sibling that the rebuild changed without conflicting is named on the last merge that carried the conflict', SKIP, async () => {
  const f = mkRepo();
  const base = commitOn(f.repo, 'master', { 'dist/len.txt': '0\n' }, 'sibling tracked');
  const tip1 = branch(f, 't1', { 'src/a.txt': 'alpha-one\n', 'dist/out.txt': built('alpha-one', 'b0') }, base);
  const tip2 = branch(f, 't2', { 'src/b.txt': 'beta-two\n', 'dist/out.txt': built('a0', 'beta-two') }, base);
  const both = [{ file: 'dist/out.txt', script: 'build:out' }, { file: 'dist/len.txt', script: 'build:out' }];
  const c = await wt.buildMergeCandidate({ repoTop: f.repo, base, tips: [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], regenPaths: [...REGEN, { file: 'dist/len.txt', script: 'build:out', gen: ['gen.js'] }], regenRun: regenRun(f, { GEN_SIBLING: '1' }) });
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual(
    { len: fileAt(f.repo, c.sha, 'dist/len.txt'), regenerated: c.regenerated, perMerge: c.merges.map((m) => m.regenerated), clean: out(c.dir, 'status', '--porcelain') },
    { len: '17', regenerated: both, perMerge: [undefined, both], clean: '' },
  );
  await wt.removeMergeCandidate({ repoTop: f.repo, dir: c.dir });
});

test('regen: a regen file conflicting beside a non-listed file goes back, naming the outsider', SKIP, async () => {
  const f = mkRepo();
  const tip1 = branch(f, 't1', { 'src/a.txt': 'alpha-one\n', 'dist/out.txt': built('alpha-one', 'b0') });
  const tip2 = branch(f, 't2', { 'src/a.txt': 'alpha-two\n', 'dist/out.txt': built('alpha-two', 'b0') });
  const c = await pairBuild(f, [{ tip: tip1, message: MESSAGE }, { tip: tip2, message: NEXT_MESSAGE }], { regenPaths: REGEN, regenRun: regenRun(f) });
  assert.strictEqual(c.ok, false);
  assert.match(c.error, /src\/a\.txt conflicted and is neither CHANGELOG\.md nor on the team's union-paths or regen-paths \(conflicted: dist\/out\.txt, src\/a\.txt\)/);
  assert.strictEqual(f.runs(), 0);
  nothingBuilt(f);
});

test('regen: a team without the setting behaves as today', SKIP, async () => {
  const f = mkRepo();
  const { tip2, tips } = twoRebuilders(f);
  const c = await pairBuild(f, tips);
  assert.deepStrictEqual({ ...c, error: c.error.split('\n').filter((l) => !l.startsWith('Command failed:')) }, {
    ok: false, step: 'merge', conflicts: ['dist/out.txt'], tip: tip2,
    error: ['Auto-merging dist/out.txt', 'CONFLICT (content): Merge conflict in dist/out.txt', 'Automatic merge failed; fix conflicts and then commit the result.', '(CHANGELOG-only union not applied: the conflict is not CHANGELOG.md alone (conflicted: dist/out.txt))'],
  });
  assert.strictEqual(f.runs(), 0);
  nothingBuilt(f);
});

test('regen: the verb parses like union-paths', () => {
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:team regen-paths web-dist/index.html=build:web gen:scripts/build-web.js check:test/web-dist-fresh.test.js]'),
    { type: 'team', sub: 'regen-paths', paths: ['web-dist/index.html=build:web', 'gen:scripts/build-web.js', 'check:test/web-dist-fresh.test.js'], body: '' });
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:team regen-paths off]').paths, ['off']);
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:team regen-paths]').paths, []);
});

for (const [input, want] of [
  [[{ file: 'web-dist/index.html', script: 'build:web', gen: ['scripts/build-web.js'] }], [{ file: 'web-dist/index.html', script: 'build:web', gen: ['scripts/build-web.js'] }]],
  [[{ file: 'd/o.txt', script: 'b', check: ['t/f.test.js', 't/f.test.js'] }], [{ file: 'd/o.txt', script: 'b', check: ['t/f.test.js'] }]],
  [[{ file: 'd/o.txt', script: 'b' }], null],
  [[{ file: 'd/o.txt', script: 'b', gen: [] }], null],
  [[{ file: 'd/o.txt', script: 'b', gen: ['d/o.txt'] }], null],
  [[{ file: 'd/o.txt', script: 'b', gen: ['../x'] }], null],
  [[{ file: 'd/o.txt', script: '-b', gen: ['g.js'] }], null],
  [[{ file: 'd/o.txt', script: 'b c', gen: ['g.js'] }], null],
  [[{ file: 'd/*.txt', script: 'b', gen: ['g.js'] }], null],
  [[{ file: 'd/o.txt', script: 'b', gen: ['g.js'] }, { file: 'd/o.txt', script: 'c', gen: ['g.js'] }], null],
  [[], null],
  ['d/o.txt=b', null],
]) {
  test(`normalizeRegenPaths(${JSON.stringify(input)}) → ${JSON.stringify(want)}`, () => {
    assert.deepStrictEqual(normalizeRegenPaths(input), want);
  });
}
