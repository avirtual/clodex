'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

function gitAvailable() {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}
const SKIP = { skip: !gitAvailable() };

const run = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
const gitOut = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const MARKER = /^(<{7}|={7}$|>{7}|\|{7})/m;

function makeRepo(files) {
  const dir = mkTmpRoot('clodex-union-');
  run(dir, 'init', '-q', '-b', 'master');
  run(dir, 'config', 'user.email', 't@example.com');
  run(dir, 'config', 'user.name', 'Test');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', 'init');
  run(dir, 'branch', 'tl-1');
  return dir;
}

function commitOn(dir, branch, files, subject) {
  const cur = gitOut(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== cur) run(dir, 'checkout', '-q', branch);
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', subject);
  if (branch !== cur) run(dir, 'checkout', '-q', cur);
}

function proveConflict(dir, branch) {
  let out = '';
  try {
    out = execFileSync('git', ['-C', dir, 'merge', '--no-ff', '--no-edit', '-m', 'probe', branch],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    out = `${e.stdout || ''}${e.stderr || ''}`;
  }
  try { execFileSync('git', ['-C', dir, 'merge', '--abort'], { stdio: 'ignore' }); } catch {}
  return out;
}

function msgFile() {
  const p = path.join(mkTmpRoot('clodex-union-msg-'), 'merge-msg.txt');
  fs.writeFileSync(p, 'Merge t1\n\nbody line\n');
  return p;
}

const LIST_BASE = '{\n  "name": "x",\n  "items": [\n    "a"\n  ]\n}\n';
const listWith = (...extra) => `${JSON.stringify({ name: 'x', items: ['a', ...extra] }, null, 2)}\n`;

function assertRefused(dir, r, before, restored) {
  assert.deepStrictEqual(
    { ok: r.ok, aborted: r.aborted, wedged: r.wedged, sha: r.sha, moved: r.moved, unionedPaths: 'unionedPaths' in r, unioned: 'unioned' in r },
    { ok: false, aborted: true, wedged: false, sha: null, moved: false, unionedPaths: false, unioned: false },
  );
  assert.strictEqual(gitOut(dir, ['rev-parse', 'HEAD']), before, 'the trunk did not move');
  for (const [f, body] of Object.entries(restored)) assert.strictEqual(read(dir, f), body, `${f} is back byte for byte`);
  assert.strictEqual(gitOut(dir, ['status', '--porcelain']), '', 'the checkout is clean, not mid-merge');
}

test('a listed .json list appended on both sides merges to valid JSON with both items, the trunk\'s first', SKIP, async () => {
  const dir = makeRepo({ 'data/list.json': LIST_BASE });
  commitOn(dir, 'tl-1', { 'data/list.json': listWith('branch'), 'work.txt': 'w\n' }, 'branch item');
  commitOn(dir, 'master', { 'data/list.json': listWith('trunk') }, 'trunk item');
  assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*data\/list\.json/, 'ENTER: git refuses this merge on the list');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });

  assert.deepStrictEqual({ ok: r.ok, moved: r.moved, unionedPaths: r.unionedPaths, unioned: 'unioned' in r },
    { ok: true, moved: true, unionedPaths: ['data/list.json'], unioned: false });
  assert.strictEqual(read(dir, 'data/list.json'), '{\n  "name": "x",\n  "items": [\n    "a",\n    "trunk",\n    "branch"\n  ]\n}\n');
  assert.strictEqual(gitOut(dir, ['show', `${r.sha}:data/list.json`]), listWith('trunk', 'branch').trimEnd(), 'committed, not just written');
  assert.strictEqual(gitOut(dir, ['rev-parse', `${r.sha}^1`]), before, 'a merge commit on the trunk');
  assert.strictEqual(gitOut(dir, ['status', '--porcelain']), '');
});

test('a listed text file appended on both sides keeps both lines, the trunk\'s first, and no marker', SKIP, async () => {
  const dir = makeRepo({ 'docs/log.md': '# Log\n\n- one\n' });
  commitOn(dir, 'tl-1', { 'docs/log.md': '# Log\n\n- one\n- branch\n- same\n' }, 'branch line');
  commitOn(dir, 'master', { 'docs/log.md': '# Log\n\n- one\n- trunk\n- same\n' }, 'trunk line');
  assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*docs\/log\.md/, 'ENTER: git refuses this merge on the log');

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['docs/log.md'] });

  assert.deepStrictEqual({ ok: r.ok, unionedPaths: r.unionedPaths }, { ok: true, unionedPaths: ['docs/log.md'] });
  const committed = `${gitOut(dir, ['show', `${r.sha}:docs/log.md`])}\n`;
  assert.strictEqual(committed, '# Log\n\n- one\n- trunk\n- branch\n- same\n', 'a line identical on both sides is kept once');
  assert.ok(!MARKER.test(committed), 'no conflict marker in the committed file');
});

test('a listed text file merges the same under merge.conflictStyle zdiff3 and diff3: no base section, no marker', SKIP, async () => {
  for (const style of ['zdiff3', 'diff3']) {
    const dir = makeRepo({ 'docs/log.md': '# Log\n\n- one\n' });
    run(dir, 'config', 'merge.conflictStyle', style);
    commitOn(dir, 'tl-1', { 'docs/log.md': '# Log\n\n- one\n- branch\n- same\n' }, 'branch line');
    commitOn(dir, 'master', { 'docs/log.md': '# Log\n\n- one\n- trunk\n- same\n' }, 'trunk line');
    assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*docs\/log\.md/, `ENTER: git refuses this merge (${style})`);

    const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['docs/log.md'] });

    assert.strictEqual(r.ok, true, r.error);
    const committed = `${gitOut(dir, ['show', `${r.sha}:docs/log.md`])}\n`;
    assert.strictEqual(committed, '# Log\n\n- one\n- trunk\n- branch\n- same\n', style);
    assert.ok(!MARKER.test(committed), `no conflict marker in the committed file (${style})`);
  }
});

test('CHANGELOG.md and a listed file conflicting together land in one merge commit, both named', SKIP, async () => {
  const CL = '# Changelog\n\n## Unreleased\n\n- old\n\n## 1.0.0\n';
  const under = (line) => CL.replace('## Unreleased\n\n', `## Unreleased\n\n${line}\n`);
  const dir = makeRepo({ 'CHANGELOG.md': CL, 'data/list.json': LIST_BASE });
  commitOn(dir, 'tl-1', { 'CHANGELOG.md': under('- B'), 'data/list.json': listWith('branch') }, 'branch');
  commitOn(dir, 'master', { 'CHANGELOG.md': under('- A'), 'data/list.json': listWith('trunk') }, 'trunk');
  const probe = proveConflict(dir, 'tl-1');
  assert.match(probe, /CONFLICT[^\n]*CHANGELOG\.md/, 'ENTER: CHANGELOG.md conflicts');
  assert.match(probe, /CONFLICT[^\n]*data\/list\.json/, 'ENTER: and so does the listed file');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });

  assert.deepStrictEqual({ ok: r.ok, unioned: r.unioned, unionedPaths: r.unionedPaths }, { ok: true, unioned: 'CHANGELOG.md', unionedPaths: ['data/list.json'] });
  assert.strictEqual(gitOut(dir, ['rev-parse', `${r.sha}^1`]), before);
  assert.strictEqual(`${gitOut(dir, ['show', `${r.sha}:CHANGELOG.md`])}\n`, CL.replace('## Unreleased\n\n', '## Unreleased\n\n- A\n- B\n'));
  assert.strictEqual(`${gitOut(dir, ['show', `${r.sha}:data/list.json`])}\n`, listWith('trunk', 'branch'));
  assert.strictEqual(gitOut(dir, ['status', '--porcelain']), '');
});

test('a conflict that also touches an unlisted file escalates and resolves nothing', SKIP, async () => {
  const dir = makeRepo({ 'data/list.json': LIST_BASE, 'shared.txt': 'v0\n' });
  commitOn(dir, 'tl-1', { 'data/list.json': listWith('branch'), 'shared.txt': 'branch\n' }, 'branch');
  commitOn(dir, 'master', { 'data/list.json': listWith('trunk'), 'shared.txt': 'trunk\n' }, 'trunk');
  const probe = proveConflict(dir, 'tl-1');
  assert.match(probe, /CONFLICT[^\n]*shared\.txt/, 'ENTER: the unlisted file conflicts');
  assert.match(probe, /CONFLICT[^\n]*data\/list\.json/, 'ENTER: and so does the listed one');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });

  assert.match(r.error, /\(union-paths union not applied: shared\.txt conflicted and is neither CHANGELOG\.md nor on the team's union-paths \(conflicted: /);
  assertRefused(dir, r, before, { 'data/list.json': listWith('trunk'), 'shared.txt': 'trunk\n' });
});

test('a listed .json change that is not an append escalates, the path named', SKIP, async () => {
  const dir = makeRepo({ 'data/list.json': LIST_BASE });
  const scalar = (name) => LIST_BASE.replace('"x"', `"${name}"`);
  commitOn(dir, 'tl-1', { 'data/list.json': scalar('branch') }, 'branch renames');
  commitOn(dir, 'master', { 'data/list.json': scalar('trunk') }, 'trunk renames');
  assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*data\/list\.json/, 'ENTER: git refuses this merge');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });

  assert.match(r.error, /data\/list\.json: not resolvable as a JSON merge: \$\.name: changed differently on both sides/);
  assertRefused(dir, r, before, { 'data/list.json': scalar('trunk') });

  const dir2 = makeRepo({ 'data/list.json': LIST_BASE });
  commitOn(dir2, 'tl-1', { 'data/list.json': listWith('branch') }, 'branch appends');
  commitOn(dir2, 'master', { 'data/list.json': `${JSON.stringify({ name: 'x', items: ['trunk'] }, null, 2)}\n` }, 'trunk replaces');
  assert.match(proveConflict(dir2, 'tl-1'), /CONFLICT[^\n]*data\/list\.json/, 'ENTER: git refuses this merge');
  const before2 = gitOut(dir2, ['rev-parse', 'HEAD']);
  const r2 = await wt.mergeNoFf(dir2, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });
  assert.match(r2.error, /data\/list\.json: not resolvable as a JSON merge: \$\.items: the trunk removed or changed an existing item/);
  assertRefused(dir2, r2, before2, { 'data/list.json': `${JSON.stringify({ name: 'x', items: ['trunk'] }, null, 2)}\n` });
});

test('a listed .json whose trunk would not survive a re-serialise (1.0, \\u00e9) escalates instead of merging', SKIP, async () => {
  for (const [label, odd] of [['number', '1.0'], ['escape', '"caf\\u00e9"']]) {
    const base = `{\n  "v": ${odd},\n  "items": [\n    "a"\n  ]\n}\n`;
    const withItem = (item) => base.replace('"a"\n', `"a",\n    "${item}"\n`);
    const dir = makeRepo({ 'data/list.json': base });
    commitOn(dir, 'tl-1', { 'data/list.json': withItem('branch') }, 'branch item');
    commitOn(dir, 'master', { 'data/list.json': withItem('trunk') }, 'trunk item');
    assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*data\/list\.json/, `ENTER ${label}: git refuses this merge`);
    const before = gitOut(dir, ['rev-parse', 'HEAD']);

    const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['data/list.json'] });

    assert.match(r.error, /data\/list\.json: not resolvable: data\/list\.json would be rewritten by the merge \(the trunk side/, label);
    assertRefused(dir, r, before, { 'data/list.json': withItem('trunk') });
  }
});

test('a listed .js whose union does not parse escalates with the syntax error', SKIP, async () => {
  const BASE = 'module.exports = {\n  a: 1\n};\n';
  const dir = makeRepo({ 'lib/table.js': BASE });
  commitOn(dir, 'tl-1', { 'lib/table.js': 'module.exports = {\n  a: 1,\n  c: 3\n};\n' }, 'branch key');
  commitOn(dir, 'master', { 'lib/table.js': 'module.exports = {\n  a: 1,\n  b: 2\n};\n' }, 'trunk key');
  assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*lib\/table\.js/, 'ENTER: git refuses this merge');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);

  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: ['lib/table.js'] });

  assert.match(r.error, /lib\/table\.js: the union fails the syntax check: SyntaxError/);
  assertRefused(dir, r, before, { 'lib/table.js': 'module.exports = {\n  a: 1,\n  b: 2\n};\n' });
});

test('a team with no list is unchanged: the same conflict escalates exactly as before, CHANGELOG-only wording', SKIP, async () => {
  for (const opts of [undefined, { unionPaths: [] }]) {
    const dir = makeRepo({ 'data/list.json': LIST_BASE });
    commitOn(dir, 'tl-1', { 'data/list.json': listWith('branch') }, 'branch item');
    commitOn(dir, 'master', { 'data/list.json': listWith('trunk') }, 'trunk item');
    const probe = proveConflict(dir, 'tl-1');
    assert.match(probe, /CONFLICT[^\n]*data\/list\.json/, 'ENTER: git refuses this merge');
    const before = gitOut(dir, ['rev-parse', 'HEAD']);

    const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), opts);

    assert.ok(r.error.endsWith('\n(CHANGELOG-only union not applied: the conflict is not CHANGELOG.md alone (conflicted: data/list.json))'), r.error);
    assertRefused(dir, r, before, { 'data/list.json': listWith('trunk') });
    const mc = await wt.mergeCheck(dir, 'master', 'tl-1', opts);
    assert.deepStrictEqual({ clean: mc.clean, conflicted: mc.conflicted, unionOnly: 'unionOnly' in mc }, { clean: false, conflicted: ['data/list.json'], unionOnly: false });
  }
});

test('mergeCheck passes a conflict confined to listed files and CHANGELOG.md, and only that', SKIP, async () => {
  const dir = makeRepo({ 'data/list.json': LIST_BASE, 'other.txt': 'v0\n' });
  commitOn(dir, 'tl-1', { 'data/list.json': listWith('branch') }, 'branch item');
  commitOn(dir, 'master', { 'data/list.json': listWith('trunk') }, 'trunk item');
  const mc = await wt.mergeCheck(dir, 'master', 'tl-1', { unionPaths: ['data/list.json'] });
  assert.deepStrictEqual({ clean: mc.clean, unionOnly: mc.unionOnly, conflicted: mc.conflicted }, { clean: true, unionOnly: true, conflicted: ['data/list.json'] });
  const other = await wt.mergeCheck(dir, 'master', 'tl-1', { unionPaths: ['other.txt'] });
  assert.strictEqual(other.clean, false, 'a list that does not name the conflicted file passes nothing');
});
