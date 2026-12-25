'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const SKIPS = `const { test, describe } = require('node:test');
test('plain', () => {});
test('opt skip', { skip: 'needs docker' }, () => {});
test('runtime skip', (t) => { t.skip('no xz'); });
describe.skip('group skipped', () => { test('child', () => {}); });
`;
const LIST = [
  { file: 'skips.test.js', name: 'opt skip', reason: 'needs docker', when: 'a box with docker' },
  { file: 'skips.test.js', name: 'runtime skip', reason: 'no xz', when: 'a box with xz' },
  { file: 'skips.test.js', name: 'group skipped', reason: '', when: 'never here' },
];

function run(files, args = [], extra = {}) {
  const root = fs.realpathSync(mkTmpRoot('clx-skip-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), body);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), ...args],
    { encoding: 'utf8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...extra } });
  const totalsLines = r.stdout.split('\n').filter((l) => /^TOTALS: /.test(l));
  assert.ok(totalsLines.length, `ENTER: the run printed its totals\n${r.stdout.slice(-600)}${r.stderr.slice(-600)}`);
  const totals = /^TOTALS: (\d+) pass, (\d+) fail, (\d+) tests$/.exec(totalsLines[totalsLines.length - 1]);
  assert.ok(totals, `the TOTALS line keeps its shape: ${totalsLines[totalsLines.length - 1]}`);
  return { code: r.status, out: r.stdout, err: r.stderr, root, totals: totals.slice(1).map(Number) };
}

const skipLines = (out) => out.split('\n').filter((l) => /^SKIP: /.test(l));
const unlistedLines = (out) => [...out.matchAll(/^UNLISTED SKIP: (\S+) (.+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
const countLine = (out) => {
  const m = /^SKIPPED: (\d+)$/m.exec(out);
  return m ? Number(m[1]) : null;
};
const NAMED = [
  'SKIP: skips.test.js opt skip — needs docker',
  'SKIP: skips.test.js runtime skip — no xz',
  'SKIP: skips.test.js group skipped — (no reason given)',
];

for (const [scope, args, extra] of [
  ['a run of named files', ['skips.test.js'], {}],
  ['an own-scope run', ['--reporter=dot', 'skips.test.js'], { CLODEX_TEST_SLOW_ADVISORY: '1' }],
]) {
  test(`skips: ${scope} with one pass and three skips counts and names them, and stays green`, () => {
    const r = run({ 'skips.test.js': SKIPS }, args, extra);
    assert.strictEqual(countLine(r.out), 3, r.out);
    assert.deepStrictEqual(skipLines(r.out), NAMED);
    assert.deepStrictEqual(unlistedLines(r.out), [], 'a named-file run does not fail on an unlisted skip');
    assert.deepStrictEqual([r.code, r.totals], [0, [1, 0, 3]]);
    assert.ok(r.out.indexOf('SKIPPED: 3') < r.out.indexOf('TOTALS: '), 'the skip lines come before TOTALS');
  });
}

test('skips: a full run fails on each skip that test/skipped-tests.json does not list, +1 fail and +1 test each', () => {
  const r = run({ 'skips.test.js': SKIPS }, []);
  assert.strictEqual(countLine(r.out), 3, r.out);
  assert.deepStrictEqual(skipLines(r.out), NAMED);
  assert.deepStrictEqual(unlistedLines(r.out), [
    'skips.test.js opt skip',
    'skips.test.js runtime skip',
    'skips.test.js group skipped',
  ]);
  assert.match(r.out, /^✖ skips\.test\.js opt skip \(0ms\)$/m, 'in the shape the failure collectors parse');
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(r.totals, [2, 3, 7], 'plain + the test-escapes.js container pass; 4 points + 3 unlisted');
  const { files } = JSON.parse(fs.readFileSync(path.join(r.root, '.test-times.full.json'), 'utf8'));
  const sum = (k) => files.reduce((n, f) => n + f[k], 0);
  assert.deepStrictEqual([sum('pass'), sum('fail'), sum('tests')], r.totals, 'the times record adds up to TOTALS, unlisted skips included');
  assert.deepStrictEqual(files.find((f) => f.file === 'skips.test.js'), { ...files.find((f) => f.file === 'skips.test.js'), pass: 1, fail: 3, tests: 6 });
});

test('skips: a full run passes when every skip is listed, and still counts and names them', () => {
  const r = run({ 'skips.test.js': SKIPS, 'test/skipped-tests.json': JSON.stringify(LIST) }, []);
  assert.strictEqual(countLine(r.out), 3, r.out);
  assert.deepStrictEqual(skipLines(r.out), NAMED);
  assert.deepStrictEqual([r.code, unlistedLines(r.out), r.totals], [0, [], [2, 0, 4]]);
});

test('skips: a partial list fails the full run on the one skip it leaves out', () => {
  const r = run({ 'skips.test.js': SKIPS, 'test/skipped-tests.json': JSON.stringify(LIST.slice(0, 2)) }, []);
  assert.deepStrictEqual([r.code, unlistedLines(r.out), r.totals], [1, ['skips.test.js group skipped'], [2, 1, 5]]);
});

test('skips: a list entry for another file does not cover a same-named skip', () => {
  const list = LIST.map((e) => ({ ...e, file: 'other.test.js' }));
  const r = run({ 'skips.test.js': SKIPS, 'test/skipped-tests.json': JSON.stringify(list) }, []);
  assert.deepStrictEqual([r.code, unlistedLines(r.out).length], [1, 3]);
});

test('skips: a name-filtered sweep prints the skips and does not fail on them', () => {
  const r = run({ 'skips.test.js': SKIPS }, ['--test-name-pattern=skip']);
  assert.deepStrictEqual([r.code, unlistedLines(r.out)], [0, []]);
  assert.ok(countLine(r.out) >= 1, r.out);
});

test('skips: a malformed list refuses the run rather than treating every skip as allowed', () => {
  for (const body of ['{"file":"x"}', '[{"name":"x"}]', 'nope']) {
    const root = fs.realpathSync(mkTmpRoot('clx-skip-bad-'));
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.mkdirSync(path.join(root, 'test'));
    for (const f of ['run-tests.js', 'test-escapes.js']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
    }
    fs.writeFileSync(path.join(root, 'skips.test.js'), SKIPS);
    fs.writeFileSync(path.join(root, 'test', 'skipped-tests.json'), body);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js')],
      { encoding: 'utf8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env });
    assert.strictEqual(r.status, 1, body);
    assert.match(r.stderr, /test\/skipped-tests\.json/, body);
    assert.ok(!/^TOTALS: /m.test(r.stdout), `${body}: no totals over a run the list could not gate`);
  }
});

test('skips: the checked-in list names real files and tests, and each entry carries its reason and condition', () => {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'skipped-tests.json'), 'utf8'));
  assert.ok(Array.isArray(list) && list.length > 0, 'ENTER: the list has entries');
  for (const e of list) {
    assert.deepStrictEqual(Object.keys(e).sort(), ['file', 'name', 'reason', 'when'], JSON.stringify(e));
    assert.ok(fs.existsSync(path.join(ROOT, e.file)), `${e.file} exists`);
    assert.ok(e.name.length && typeof e.when === 'string' && e.when.length, `${e.file} ${e.name}: a condition is required`);
  }
  const keys = list.map((e) => `${e.file}\n${e.name}`);
  assert.strictEqual(new Set(keys).size, keys.length, 'no duplicate entries');
});
