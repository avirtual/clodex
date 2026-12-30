'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const RUN_TESTS = path.join(ROOT, 'scripts', 'clodex-run-tests.js');
const PASS_THROUGH = JSON.stringify({ argv: ['/usr/bin/env'], env: [] });
const EMPTY_TEST = "require('node:test').test('a', () => {});\n";

function git(root, ...args) {
  const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
}

function put(root, rel, body) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
}

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(SUITE|TEST|SEAT|RUN_TESTS)/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  delete env.CLODEX_NODE;
  return { ...env, ...extra };
}

function mkTree() {
  const root = fs.realpathSync(mkTmpRoot('seat-ledger-'));
  const tree = path.join(root, 'tree');
  put(tree, 'scripts/run-tests.js', "require('fs').writeFileSync('../seen.json', JSON.stringify({ ledger: process.env.CLODEX_SUITE_LEDGER, mark: process.env.CLODEX_SEAT_SANDBOXED || null }));\nconsole.log('TOTALS: 1 pass, 0 fail, 1 tests');\n");
  put(tree, 'NOTES.txt', 'v1\n');
  git(tree, 'init', '-q', '-b', 'master');
  git(tree, 'add', '.');
  git(tree, 'commit', '-qm', 'base');
  git(tree, 'checkout', '-q', '-b', 'feature');
  put(tree, 'NOTES.txt', 'v2\n');
  git(tree, 'commit', '-aqm', 'work');
  return { root, tree, home: path.join(root, 'home') };
}

function runTests(fx, payload, env) {
  const r = spawnSync(process.execPath, [RUN_TESTS], {
    cwd: fx.tree, input: payload, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
    env: cleanEnv({ HOME: fx.root, CLODEX_HOME: fx.home, ...env }),
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stderr;
}

const rows = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : null);

for (const [label, env, ledger, other, mark] of [
  ['no mark', {}, 'logs/suite-runs.jsonl', 'projects/suite-runs-seat.jsonl', null],
  ['the outer process of a wrapped run', { CLODEX_SEAT_WRAP: PASS_THROUGH }, 'projects/suite-runs-seat.jsonl', 'logs/suite-runs.jsonl', '1'],
  ['the re-executed process inside the wrapper', { CLODEX_SEAT_SANDBOXED: '1', CLODEX_RUN_TESTS_REEXEC: '1' }, 'projects/suite-runs-seat.jsonl', 'logs/suite-runs.jsonl', '1'],
]) {
  test(`seat ledger: ${label}: the runner is handed, and an empty selection writes, ${ledger}`, () => {
    const fx = mkTree();
    runTests(fx, '{}', env);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(fx.root, 'seen.json'), 'utf8')), { ledger: `${fx.home}/${ledger}`, mark });
    assert.match(runTests(fx, '{"scope":"own"}', env), /own: 0 test files selected/, 'ENTER: the bin wrote its own rows');
    const got = rows(`${fx.home}/${ledger}`);
    assert.deepStrictEqual(got.map((r) => [r.phase, r.named, r.sandboxed]), [['start', 0, mark ? true : undefined], ['end', undefined, mark ? true : undefined]]);
    assert.strictEqual(got.some((r) => 'sandboxed' in r), Boolean(mark));
    assert.strictEqual(rows(`${fx.home}/${other}`), null);
  });
}

test('seat ledger: a symlink planted at the seat ledger does not carry the outer process\'s rows into the home ledger', () => {
  const fx = mkTree();
  put(fx.home, 'logs/suite-runs.jsonl', '{"id":"home"}\n');
  fs.mkdirSync(path.join(fx.home, 'projects'));
  fs.symlinkSync(path.join(fx.home, 'logs', 'suite-runs.jsonl'), path.join(fx.home, 'projects', 'suite-runs-seat.jsonl'));
  assert.match(runTests(fx, '{"scope":"own"}', { CLODEX_SEAT_WRAP: PASS_THROUGH }), /own: 0 test files selected/, 'ENTER: the bin reached its own rows');
  assert.strictEqual(fs.readFileSync(path.join(fx.home, 'logs', 'suite-runs.jsonl'), 'utf8'), '{"id":"home"}\n');
});

function mkfifoAt(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    execFileSync('mkfifo', [file], { timeout: 5000, killSignal: 'SIGKILL' });
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
  return true;
}

test('seat ledger: a FIFO at the seat ledger path does not block the bin\'s own rows', (t) => {
  const fx = mkTree();
  const fifo = path.join(fx.home, 'projects', 'suite-runs-seat.jsonl');
  if (!mkfifoAt(fifo)) return t.skip('mkfifo is not installed on this host');
  const r = spawnSync(process.execPath, [RUN_TESTS], {
    cwd: fx.tree, input: '{"scope":"own"}', encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
    env: cleanEnv({ HOME: fx.root, CLODEX_HOME: fx.home, CLODEX_SEAT_WRAP: PASS_THROUGH }),
  });
  assert.deepStrictEqual([r.signal, r.status], [null, 0], r.stderr);
  assert.match(r.stderr, /own: 0 test files selected/, 'ENTER: the bin reached its own rows');
  assert.strictEqual(fs.lstatSync(fifo).isFIFO(), true);
  assert.strictEqual(rows(`${fx.home}/logs/suite-runs.jsonl`), null);
});

test('seat ledger: a FIFO at the seat ledger path does not block the runner\'s rows', (t) => {
  const dir = mkTmpRoot('seat-ledger-fifo-');
  const fifo = path.join(dir, 'projects', 'suite-runs-seat.jsonl');
  if (!mkfifoAt(fifo)) return t.skip('mkfifo is not installed on this host');
  runRunner(fifo, { CLODEX_SEAT_SANDBOXED: '1' }, 5000);
  assert.strictEqual(fs.lstatSync(fifo).isFIFO(), true);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'projects')), ['suite-runs-seat.jsonl']);
});

function mkRedTree() {
  const fx = mkTree();
  put(fx.tree, 'scripts/run-tests.js', "console.log('TOTALS: 0 pass, 1 fail, 1 tests');\nprocess.exitCode = 1;\n");
  return fx;
}

function redRun(fx, env) {
  const r = spawnSync(process.execPath, [RUN_TESTS], {
    cwd: fx.tree, input: '{}', encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    env: cleanEnv({ HOME: fx.root, CLODEX_HOME: path.join(fx.root, '.clodex'), ...env }),
  });
  assert.strictEqual(r.status, 1, r.stderr);
  return r.stderr;
}

const LONG_SEAT = `seat-${'s'.repeat(59)}`;

for (const [label, env, folder, other, SEAT] of [
  ['no mark', {}, 'test-failures', 'projects/test-failures-seat', 'seat-a'],
  ['the outer process of a wrapped run', { CLODEX_SEAT_WRAP: PASS_THROUGH }, 'test-failures', 'projects/test-failures-seat', 'seat-a'],
  ['a process inside the wrapper', { CLODEX_SEAT_SANDBOXED: '1' }, 'projects/test-failures-seat', 'test-failures', LONG_SEAT],
]) {
  test(`seat keep: ${label}: a red run keeps one log under ${folder} and the digest names it`, () => {
    const fx = mkRedTree();
    const stderr = redRun(fx, { CLODEX_SEAT: SEAT, ...env });
    const kept = fs.readdirSync(path.join(fx.root, '.clodex', folder, SEAT));
    assert.strictEqual(kept.length, 1, stderr);
    assert.ok(stderr.includes(`(~/.clodex/${folder}/${SEAT}/${kept[0]})`), stderr);
    assert.strictEqual(fs.existsSync(path.join(fx.root, '.clodex', other)), false);
  });
}

test('seat keep: a link planted at the seat folder root gets nothing from the outer process of a wrapped run', () => {
  const fx = mkRedTree();
  const victim = path.join(fx.root, 'victim');
  fs.mkdirSync(victim);
  fs.mkdirSync(path.join(fx.root, '.clodex', 'projects'), { recursive: true });
  fs.symlinkSync(victim, path.join(fx.root, '.clodex', 'projects', 'test-failures-seat'));
  const stderr = redRun(fx, { CLODEX_SEAT: 'seat-a', CLODEX_SEAT_WRAP: PASS_THROUGH });
  assert.match(stderr, /0\/1 green, 1 failing/, 'ENTER: the run reported its red');
  assert.deepStrictEqual(fs.readdirSync(victim), []);
});

function plantedStaging(plant) {
  const fx = mkTree();
  put(fx.tree, 'scripts/run-tests.js', [
    "const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');",
    "const dir = path.join(process.env.CLODEX_HOME, 'test-failures', process.env.CLODEX_SEAT);",
    'fs.mkdirSync(dir, { recursive: true });',
    'const tmp = path.join(dir, `${process.env.CLODEX_SUITE_RUN_ID}.txt.${process.env.CLODEX_TEST_WRAPPER_PID}.tmp`);',
    plant,
    "fs.writeFileSync('../planted', '');",
    "console.log('TOTALS: 0 pass, 1 fail, 1 tests');",
    'process.exitCode = 1;',
  ].join('\n'));
  return fx;
}

function stagingRun(fx, timeout) {
  const r = spawnSync(process.execPath, [RUN_TESTS], {
    cwd: fx.tree, input: '{}', encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    env: cleanEnv({ HOME: fx.root, CLODEX_HOME: path.join(fx.root, '.clodex'), CLODEX_SEAT: 'seat-a', CLODEX_SEAT_WRAP: PASS_THROUGH }),
  });
  assert.deepStrictEqual([r.signal, r.status], [null, 1], r.stderr);
  assert.strictEqual(fs.existsSync(path.join(fx.root, 'planted')), true, 'ENTER: the runner planted at the staging name');
  assert.match(r.stderr, /0\/1 green, 1 failing/);
  assert.strictEqual(r.stderr.includes('test-failures'), false, r.stderr);
}

test('seat keep: a link planted at the staging name leaves its target unchanged and names no file', () => {
  const fx = plantedStaging("fs.symlinkSync(path.join(process.env.HOME, 'victim'), tmp);");
  put(fx.root, 'victim', 'untouched\n');
  stagingRun(fx, 30000);
  assert.strictEqual(fs.readFileSync(path.join(fx.root, 'victim'), 'utf8'), 'untouched\n');
});

test('seat keep: a FIFO planted at the staging name does not block the bin', (t) => {
  if (!mkfifoAt(path.join(mkTmpRoot('seat-keep-probe-'), 'probe'))) return t.skip('mkfifo is not installed on this host');
  stagingRun(plantedStaging("execFileSync('mkfifo', [tmp], { timeout: 4000, killSignal: 'SIGKILL' });"), 30000);
});

function runRunner(file, env, timeout = 120000, body = EMPTY_TEST) {
  const root = fs.realpathSync(mkTmpRoot('seat-ledger-run-'));
  for (const f of ['run-tests.js', 'test-escapes.js']) put(root, `scripts/${f}`, fs.readFileSync(path.join(ROOT, 'scripts', f)));
  put(root, 'one.test.js', body);
  const r = spawnSync(process.execPath, ['scripts/run-tests.js', '--reporter=dot', 'one.test.js'], {
    cwd: root, encoding: 'utf8', timeout, killSignal: 'SIGKILL', env: cleanEnv({ CLODEX_SUITE_LEDGER: file, ...env }),
  });
  assert.deepStrictEqual([r.signal, r.status], [null, 0], r.stderr);
  assert.match(r.stdout, /^TOTALS: 1 pass, 0 fail, 1 tests$/m, `ENTER: the run was green: ${r.stderr}`);
}

test('seat ledger: the runner marks its start and end rows sandboxed: true under the mark, writes no such key without it, and rotates a seat ledger over 5 MB', () => {
  const dir = mkTmpRoot('seat-ledger-rows-');
  const seat = path.join(dir, 'projects', 'suite-runs-seat.jsonl');
  put(dir, 'projects/suite-runs-seat.jsonl', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61));
  runRunner(seat, { CLODEX_SEAT_SANDBOXED: '1' });
  assert.deepStrictEqual(rows(seat).map((r) => [r.phase, r.sandboxed]), [['start', true], ['end', true]]);
  assert.strictEqual(fs.statSync(path.join(dir, 'projects', 'suite-runs-seat.jsonl.1')).size, 5 * 1024 * 1024 + 1);
  const home = path.join(dir, 'logs', 'suite-runs.jsonl');
  runRunner(home, {});
  assert.deepStrictEqual(rows(home).map((r) => [r.phase, 'sandboxed' in r]), [['start', false], ['end', false]]);
});

for (const [label, work, seatDir] of [
  ['unset', () => ({}), 'home/projects'],
  ['set to the projects folder of the data folder', (fx) => ({ CLODEX_SEAT_WORK: path.join(fx.root, 'home', 'projects') }), 'home/projects'],
  ['set to another folder', (fx) => ({ CLODEX_SEAT_WORK: path.join(fx.root, 'work') }), 'work'],
  ['set to a relative path', () => ({ CLODEX_SEAT_WORK: 'work' }), 'home/projects'],
]) {
  test(`CLODEX_SEAT_WORK ${label}: a sandboxed run records and keeps under ${seatDir}, an unwrapped one under the data folder`, () => {
    const fx = mkTree();
    const at = (...p) => path.join(fx.root, ...p);
    const handed = () => JSON.parse(fs.readFileSync(at('seen.json'), 'utf8')).ledger;
    const env = work(fx);
    runTests(fx, '{}', { ...env, CLODEX_SEAT_WRAP: PASS_THROUGH });
    assert.strictEqual(handed(), at(seatDir, 'suite-runs-seat.jsonl'));
    runTests(fx, '{"scope":"own"}', { ...env, CLODEX_SEAT_WRAP: PASS_THROUGH });
    assert.strictEqual(rows(at(seatDir, 'suite-runs-seat.jsonl')).length, 2);
    assert.strictEqual(fs.existsSync(at('home', 'logs')), false);
    runTests(fx, '{}', env);
    assert.strictEqual(handed(), at('home', 'logs', 'suite-runs.jsonl'));
    runTests(fx, '{"scope":"own"}', env);
    assert.strictEqual(rows(at('home', 'logs', 'suite-runs.jsonl')).length, 2);
    assert.strictEqual(rows(at(seatDir, 'suite-runs-seat.jsonl')).length, 2);

    const red = mkRedTree();
    const kept = (...p) => { try { return fs.readdirSync(path.join(red.root, ...p, 'seat-a')).length; } catch { return 0; } };
    const redEnv = { ...work(red), CLODEX_HOME: red.home, CLODEX_SEAT: 'seat-a' };
    const inside = redRun(red, { ...redEnv, CLODEX_SEAT_SANDBOXED: '1' });
    assert.ok(inside.includes(`(~/${seatDir}/test-failures-seat/seat-a/`), inside);
    assert.deepStrictEqual([kept(seatDir, 'test-failures-seat'), kept('home', 'test-failures')], [1, 0]);
    const outer = redRun(red, { ...redEnv, CLODEX_SEAT_WRAP: PASS_THROUGH });
    assert.ok(outer.includes('(~/home/test-failures/seat-a/'), outer);
    assert.deepStrictEqual([kept(seatDir, 'test-failures-seat'), kept('home', 'test-failures')], [1, 1]);
  });
}

test('the runner hands no CLODEX_SEAT_WORK to the tests, so a fixture never reaches the caller\'s folder', () => {
  const dir = mkTmpRoot('seat-work-scrub-');
  runRunner(path.join(dir, 'ledger.jsonl'), { CLODEX_SEAT_WORK: path.join(dir, 'work') }, 120000,
    "require('node:test').test('a', () => { if ('CLODEX_SEAT_WORK' in process.env) throw new Error('named'); });\n");
});

test('seat ledger: no tracked *.js at the repo root names the seat ledger', () => {
  const files = execFileSync('git', ['ls-files', '--', ':(glob)*.js'], { cwd: ROOT, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).split('\n').filter(Boolean);
  const naming = (s) => files.filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes(s));
  assert.ok(naming('suite-runs.jsonl').includes('team-tickets.js'), `ENTER: the scan reads the home ledger's readers among ${files.length} files`);
  assert.deepStrictEqual(naming('suite-runs-seat'), []);
});
