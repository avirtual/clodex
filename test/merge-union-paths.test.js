'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

function gitAvailable() {
  try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}
const SKIP = { skip: !gitAvailable() };

const run = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
const gitOut = (dir, args) => execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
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
      { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    out = `${e.stdout || ''}${e.stderr || ''}`;
  }
  try { execFileSync('git', ['-C', dir, 'merge', '--abort'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); } catch {}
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

test('a listed .json with a 1.0 or a \\u00e9 elsewhere merges an append by splice, those bytes kept', SKIP, async () => {
  for (const [label, odd] of [['number', '1.0'], ['escape', '"caf\\u00e9"']]) {
    const base = `{\n  "v": ${odd},\n  "items": [\n    "a"\n  ]\n}\n`;
    const withItem = (item) => base.replace('"a"\n', `"a",\n    "${item}"\n`);
    assert.notStrictEqual(`${JSON.stringify(JSON.parse(base), null, 2)}\n`, base, `ENTER ${label}: a re-serialise would rewrite this file`);
    const { r } = await mergeListed({ base, trunk: withItem('trunk'), branch: withItem('branch') });

    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.text, `{\n  "v": ${odd},\n  "items": [\n    "a",\n    "trunk",\n    "branch"\n  ]\n}\n`, label);
  }
});

async function mergeListed({ base, trunk, branch, file = 'data/list.json' }) {
  const dir = makeRepo({ [file]: base });
  commitOn(dir, 'tl-1', { [file]: branch }, 'branch');
  commitOn(dir, 'master', { [file]: trunk }, 'trunk');
  assert.match(proveConflict(dir, 'tl-1'), /CONFLICT[^\n]*data\/list\.json/, 'ENTER: git refuses this merge on the list');
  const before = gitOut(dir, ['rev-parse', 'HEAD']);
  const r = await wt.mergeNoFf(dir, 'tl-1', msgFile(), { unionPaths: [file] });
  if (r.ok) {
    r.text = execFileSync('git', ['-C', dir, 'show', `${r.sha}:${file}`], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.strictEqual(read(dir, file), r.text, 'the worktree holds the committed text');
    assert.strictEqual(gitOut(dir, ['status', '--porcelain']), '');
  }
  return { dir, r, before };
}

test('a hand-formatted list with blocks and one-line entries takes two appends in their own text, the trunk\'s first', SKIP, async () => {
  const base = '{\n  "entries": [\n    {\n      "id": "a",\n      "tags": ["x", "y"]\n    },\n    { "id": "b" },\n    {\n      "id": "c"\n    }\n  ]\n}\n';
  const trunk = base.replace('      "id": "c"\n    }\n', '      "id": "c"\n    },\n    {\n      "id": "t",\n      "n": 2\n    }\n');
  const branch = base.replace('      "id": "c"\n    }\n', '      "id": "c"\n    },\n    {"id":"br", "n": 1.0}\n');
  assert.notStrictEqual(`${JSON.stringify(JSON.parse(base), null, 2)}\n`, base, 'ENTER: a re-serialise would rewrite this file');

  const { r } = await mergeListed({ base, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(r.unionedPaths, ['data/list.json']);
  assert.strictEqual(r.text, '{\n  "entries": [\n    {\n      "id": "a",\n      "tags": ["x", "y"]\n    },\n    { "id": "b" },\n    {\n      "id": "c"\n    },\n    {\n      "id": "t",\n      "n": 2\n    },\n    {"id":"br", "n": 1.0}\n  ]\n}\n');
});

test('a splice appends into a nested array and adds a key, every other byte of the trunk kept', SKIP, async () => {
  const base = '{\n  "groups": {\n    "g1": {\n      "members": [\n        "a",\n        "b"\n      ]\n    },\n    "g2": { "members": ["z"] }\n  }\n}\n';
  const trunk = base.replace('        "b"\n', '        "b",\n        "t"\n');
  const branch = base.replace('        "b"\n      ]\n    },', '        "b",\n        "br"\n      ],\n      "lead": "q"\n    },');

  const { r } = await mergeListed({ base, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.text, '{\n  "groups": {\n    "g1": {\n      "members": [\n        "a",\n        "b",\n        "t",\n        "br"\n      ],\n      "lead": "q"\n    },\n    "g2": { "members": ["z"] }\n  }\n}\n');
});

test('an item appended by both sides is kept once, as the trunk\'s text', SKIP, async () => {
  const base = '{\n  "items": [\n    { "k": 0 },\n    { "k": 1 }\n  ]\n}\n';
  const trunk = base.replace('    { "k": 1 }\n', '    { "k": 1 },\n    { "k": 2 },\n    { "k": 3 }\n');
  const branch = base.replace('    { "k": 1 }\n', '    { "k": 1 },\n    {"k":2},\n    {"k":4}\n');

  const { r } = await mergeListed({ base, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.text, '{\n  "items": [\n    { "k": 0 },\n    { "k": 1 },\n    { "k": 2 },\n    { "k": 3 },\n    {"k":4}\n  ]\n}\n');
});

test('an empty trunk array takes the branch\'s inner text; a one-item trunk array takes the branch\'s separator', SKIP, async () => {
  const empty = await mergeListed({
    base: '{\n  "items": []\n}\n',
    trunk: '{\n  "items": [],\n  "t": 1\n}\n',
    branch: '{\n  "items": [\n      "b1",  "b2"\n  ]\n}\n',
  });
  assert.strictEqual(empty.r.ok, true, empty.r.error);
  assert.strictEqual(empty.r.text, '{\n  "items": [\n      "b1",  "b2"\n  ],\n  "t": 1\n}\n');

  const one = await mergeListed({
    base: '{\n  "items": [\n    "a"\n  ]\n}\n',
    trunk: '{\n  "items": [\n    "a"\n  ],\n  "t": 1\n}\n',
    branch: '{\n  "items": [\n    "a" ,  "b"\n  ]\n}\n',
  });
  assert.strictEqual(one.r.ok, true, one.r.error);
  assert.strictEqual(one.r.text, '{\n  "items": [\n    "a" ,  "b"\n  ],\n  "t": 1\n}\n');
});

test('a CRLF list keeps CRLF for the inserted item, whatever the branch\'s line endings', SKIP, async () => {
  const crlf = (s) => s.replace(/\n/g, '\r\n');
  const base = '{\n  "items": [\n    "a",\n    "b"\n  ]\n}\n';
  const trunk = base.replace('    "b"\n', '    "b",\n    "t"\n');
  const branch = base.replace('    "b"\n', '    "b",\n    {\n      "id": "br"\n    }\n');
  for (const branchEol of ['crlf', 'lf']) {
    const { r } = await mergeListed({ base: crlf(base), trunk: crlf(trunk), branch: branchEol === 'crlf' ? crlf(branch) : branch });

    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.text, crlf('{\n  "items": [\n    "a",\n    "b",\n    "t",\n    {\n      "id": "br"\n    }\n  ]\n}\n'), branchEol);
  }
});

test('a listed .json insert before the end still escalates through the structural merge', SKIP, async () => {
  const base = '{\n  "items": [\n    "a"\n  ]\n}\n';
  const trunk = '{\n  "items": [\n    "a",\n    "t"\n  ]\n}\n';
  const branch = '{\n  "items": [\n    "b",\n    "a"\n  ]\n}\n';

  const { dir, r, before } = await mergeListed({ base, trunk, branch });

  assert.match(r.error, /data\/list\.json: not resolvable as a JSON merge: \$\.items: the branch removed or changed an existing item/);
  assertRefused(dir, r, before, { 'data/list.json': trunk });
});

test('a changed existing value takes the structural merge: re-serialised when stable, refused when not', SKIP, async () => {
  const base = '{\n  "list": [\n    "x"\n  ],\n  "a": 1,\n  "c": 5\n}\n';
  const trunk = '{\n  "list": [\n    "x"\n  ],\n  "a": 2,\n  "c": 5\n}\n';
  const branch = '{\n  "list": [\n    "x"\n  ],\n  "a": 1\n}\n';
  const stable = await mergeListed({ base, trunk, branch });
  assert.strictEqual(stable.r.ok, true, stable.r.error);
  assert.strictEqual(stable.r.text, '{\n  "list": [\n    "x"\n  ],\n  "a": 2\n}\n');

  const hand = (s) => s.replace('[\n    "x"\n  ]', '["x"]');
  const { dir, r, before } = await mergeListed({ base: hand(base), trunk: hand(trunk), branch: hand(branch) });
  assert.match(r.error, /data\/list\.json: not resolvable: data\/list\.json would be rewritten by the merge \(the trunk side/);
  assertRefused(dir, r, before, { 'data/list.json': hand(trunk) });
});

const LANE_BASE = [
  '{',
  '  "neutral": [',
  '    "n.js"',
  '  ],',
  '  "always": [',
  '    "al.js"',
  '  ],',
  '  "pins": [',
  '    { "id": "p1", "file": "test/p1.test.js" }',
  '  ,',
  '    { "id": "p2", "file": "test/p2.test.js" }',
  '  ],',
  '  "lanes": [',
  '    {',
  '      "name": "v1",',
  '      "files": [',
  '        "v1/lib/cat-rename.js",',
  '        "v1/lib/cat-sort.js"',
  '      ]',
  '    }',
  '  ],',
  '  "allow": [',
  '    { "importer": "v1/lib/a.js", "imports": ["x.js"], "reason": "r1" }',
  '  ,',
  '    { "importer": "v1/lib/b.js", "imports": ["y.js"], "reason": "r2" }',
  '  ]',
  '}',
  '',
].join('\n');
const PIN_LAST = '    { "id": "p2", "file": "test/p2.test.js" }\n';
const pinsPlus = (text, ...ids) => text.replace(PIN_LAST, PIN_LAST + ids.map((id) => `  ,\n    { "id": "${id}", "file": "test/${id}.test.js" }\n`).join(''));
const ALLOW_FIRST = '    { "importer": "v1/lib/a.js", "imports": ["x.js"], "reason": "r1" }\n';
const laneInsert = (text) => text.replace('        "v1/lib/cat-rename.js",\n', '        "v1/lib/cat-rename.js",\n        "v1/lib/cat-move.js",\n');
const allowEdit = (text, entry) => text.replace(ALLOW_FIRST, `${entry}\n`);

test('both sides append to one list while one side also inserts mid-list and edits an entry elsewhere: merged, trunk then branch', SKIP, async () => {
  const trunkEntry = '    { "importer": "v1/lib/a.js", "imports": ["x.js", "v1/lib/cat-move.js"], "reason": "r1, and cat-move" }';
  const trunk = allowEdit(laneInsert(pinsPlus(LANE_BASE, 'p3', 'p4')), trunkEntry);
  const branch = pinsPlus(LANE_BASE, 'p5');
  assert.notStrictEqual(`${JSON.stringify(JSON.parse(LANE_BASE), null, 2)}\n`, LANE_BASE, 'ENTER: a re-serialise would rewrite this file');

  const { r } = await mergeListed({ base: LANE_BASE, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(r.unionedPaths, ['data/list.json']);
  assert.strictEqual(r.text, [
    '{',
    '  "neutral": [',
    '    "n.js"',
    '  ],',
    '  "always": [',
    '    "al.js"',
    '  ],',
    '  "pins": [',
    '    { "id": "p1", "file": "test/p1.test.js" }',
    '  ,',
    '    { "id": "p2", "file": "test/p2.test.js" }',
    '  ,',
    '    { "id": "p3", "file": "test/p3.test.js" }',
    '  ,',
    '    { "id": "p4", "file": "test/p4.test.js" }',
    '  ,',
    '    { "id": "p5", "file": "test/p5.test.js" }',
    '  ],',
    '  "lanes": [',
    '    {',
    '      "name": "v1",',
    '      "files": [',
    '        "v1/lib/cat-rename.js",',
    '        "v1/lib/cat-move.js",',
    '        "v1/lib/cat-sort.js"',
    '      ]',
    '    }',
    '  ],',
    '  "allow": [',
    '    { "importer": "v1/lib/a.js", "imports": ["x.js", "v1/lib/cat-move.js"], "reason": "r1, and cat-move" }',
    '  ,',
    '    { "importer": "v1/lib/b.js", "imports": ["y.js"], "reason": "r2" }',
    '  ]',
    '}',
    '',
  ].join('\n'));
});

test('the mirror, the other changes on the branch side: merged, the branch\'s edited entry in the branch\'s bytes', SKIP, async () => {
  const branchEntry = '    {"importer":"v1/lib/a.js","imports":["x.js","v1/lib/cat-move.js"],"reason":"r1+"}';
  const trunk = pinsPlus(LANE_BASE, 'p3', 'p4');
  const branch = allowEdit(laneInsert(pinsPlus(LANE_BASE, 'p5')), branchEntry);

  const { r } = await mergeListed({ base: LANE_BASE, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.text, [
    '{',
    '  "neutral": [',
    '    "n.js"',
    '  ],',
    '  "always": [',
    '    "al.js"',
    '  ],',
    '  "pins": [',
    '    { "id": "p1", "file": "test/p1.test.js" }',
    '  ,',
    '    { "id": "p2", "file": "test/p2.test.js" }',
    '  ,',
    '    { "id": "p3", "file": "test/p3.test.js" }',
    '  ,',
    '    { "id": "p4", "file": "test/p4.test.js" }',
    '  ,',
    '    { "id": "p5", "file": "test/p5.test.js" }',
    '  ],',
    '  "lanes": [',
    '    {',
    '      "name": "v1",',
    '      "files": [',
    '        "v1/lib/cat-rename.js",',
    '        "v1/lib/cat-move.js",',
    '        "v1/lib/cat-sort.js"',
    '      ]',
    '    }',
    '  ],',
    '  "allow": [',
    '    {"importer":"v1/lib/a.js","imports":["x.js","v1/lib/cat-move.js"],"reason":"r1+"}',
    '  ,',
    '    { "importer": "v1/lib/b.js", "imports": ["y.js"], "reason": "r2" }',
    '  ]',
    '}',
    '',
  ].join('\n'));
});

test('both sides editing the same allow entry differently is refused, the path named', SKIP, async () => {
  const trunk = allowEdit(pinsPlus(LANE_BASE, 'p3'), '    { "importer": "v1/lib/a.js", "imports": ["x.js"], "reason": "trunk" }');
  const branch = allowEdit(pinsPlus(LANE_BASE, 'p5'), '    { "importer": "v1/lib/a.js", "imports": ["x.js"], "reason": "branch" }');

  const { dir, r, before } = await mergeListed({ base: LANE_BASE, trunk, branch });

  assert.match(r.error, /data\/list\.json: not resolvable as a JSON merge: \$\.allow: the trunk removed or changed an existing item/);
  assertRefused(dir, r, before, { 'data/list.json': trunk });
});

test('one side appending to pins while the other removes a pins item is refused', SKIP, async () => {
  const trunk = pinsPlus(LANE_BASE, 'p3');
  const branch = LANE_BASE.replace(`  ,\n${PIN_LAST}`, '');
  assert.ok(!branch.includes('"p2"'), 'ENTER: the branch removed p2');

  const { dir, r, before } = await mergeListed({ base: LANE_BASE, trunk, branch });

  assert.match(r.error, /data\/list\.json: not resolvable as a JSON merge: \$\.pins: the branch removed or changed an existing item/);
  assertRefused(dir, r, before, { 'data/list.json': trunk });
});

test('both sides append to pins and the trunk also appends to allow: merged', SKIP, async () => {
  const allowLast = '    { "importer": "v1/lib/b.js", "imports": ["y.js"], "reason": "r2" }\n';
  const trunk = pinsPlus(LANE_BASE, 'p3').replace(allowLast, `${allowLast}  ,\n    { "importer": "v1/lib/c.js", "imports": [], "reason": "r3" }\n`);
  const branch = pinsPlus(LANE_BASE, 'p5');

  const { r } = await mergeListed({ base: LANE_BASE, trunk, branch });

  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.text, pinsPlus(LANE_BASE, 'p3', 'p5').replace(allowLast, `${allowLast}  ,\n    { "importer": "v1/lib/c.js", "imports": [], "reason": "r3" }\n`));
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
