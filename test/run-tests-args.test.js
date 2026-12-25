// The suite runner's argument check: a named test path that does not exist must
// not produce a run at all.
//
// WHY THIS EXISTS. While debugging the v5.5.0 regression an agent ran the suite
// against two filenames that DO NOT EXIST. The run reported "7 pass, 0 fail" and
// exited zero, and that green was trusted at the moment trusting it mattered. It
// is the failure shape CLAUDE.md's Tests section names: a run that never reached
// the state it claims, reporting success.
//
// Node splits on the SHAPE of the bad argument, which is why the literal-path
// case alone is not enough to test. Measured on node 25:
//   - a literal missing path -> "Could not find 'x'", no tap written, exit 1
//   - a glob matching NOTHING -> zero tests, a valid tap summary, EXIT 0
// The second is the live false green: the wrapper prints "0 pass, 0 fail" and
// returns success. Unexpanded globs do reach the runner because sh without
// nullglob passes a pattern that matched nothing through literally.
//
// THE SAME FALSE GREEN THROUGH THE FLAG DOOR. A filter flag that matches
// NOTHING is invisible to every counter in the tap stream, so the obvious
// backstop (`if (tests === 0) die()`) does not fire. Measured on node 25.8.1 in
// a 3-file root, `--test-name-pattern=zzzznope` and `--test-name-pattern=alpha`
// produce BYTE-IDENTICAL summaries:
//   # tests 3 / # suites 0 / # pass 3 / # fail 0 / # skipped 0, exit 0
// Node promotes each file whose tests were all filtered out to a passing test
// point and counts it as a PASS, not a skip. `--test-skip-pattern` and
// `--test-only` produce the same shape. Do not "simplify" the guard below to a
// counter check: there is no counter that separates "ran and passed" from
// "filtered out and never executed".
// What separates them is the tap PLAN line: a container that executed zero
// children emits `1..0`, and every such container is itself counted in
// `# tests`, so `tests - (1..0 containers)` is zero exactly when nothing ran.
//
// FALSIFICATION (against the runner with the guard block deleted): the two
// refusal tests below fail — the glob case exits 0 with TOTALS, the literal case
// exits 1 for the wrong reason ("the tap stream is missing"), which the
// assertion on the message catches. The three acceptance tests (real file, flag,
// directory) PASS against the unguarded runner by construction: they assert the
// ABSENCE of a refusal only the new code can emit. They are regression guards on
// the flag/path rule, not evidence of the bug.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const STUB = "require('node:test').test('stub', () => {});\n";

// A throwaway root, as in test-digest-lock.test.js: the runner locates its lock
// and resolves relative arguments against ITS OWN root, and this file usually
// runs inside a sweep that already holds the real lock.
function runRunner(argsFor, extraFiles = {}, spawnCwd = null) {
  const root = fs.realpathSync(mkTmpRoot('clx-t279-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'stub.test.js'), STUB);
  for (const [rel, body] of Object.entries(extraFiles)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  // NODE_TEST_CONTEXT must not reach the child: node --test sees it, decides it
  // is already inside a test run and skips every file, so the run produces no
  // tap and reads as a refusal that never happened.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'run-tests.js'), ...argsFor(root)],
      { encoding: 'utf-8', cwd: spawnCwd || root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    return { out: `${res.stdout || ''}${res.stderr || ''}`, code: res.status, root };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('args: a missing file is refused by name, and nothing is run', () => {
  const r = runRunner(() => ['test/files-popover.test.js', 'test/report-panel.test.js']);
  assert.notStrictEqual(r.code, 0, 'a run over files that do not exist must not exit zero');
  assert.match(r.out, /does not exist/,
    'the refusal must say what is wrong; blaming the tap stream sends the reader to the wrapper '
    + 'instead of to their own argument');
  // EVERY missing path, not just the first: fixing one and re-running to
  // discover the next is how a typo'd list gets half-corrected and re-trusted.
  assert.match(r.out, /test\/files-popover\.test\.js/, 'the first missing path is named');
  assert.match(r.out, /test\/report-panel\.test\.js/, 'the second missing path is named too');
  assert.ok(!/TOTALS:/.test(r.out), 'and the suite must not have run at all');
});

test('args: a glob matching nothing is refused — the case that exited ZERO', () => {
  // The only shape here that node itself reports as success. Without the guard
  // this run prints "TOTALS: 0 pass, 0 fail, 0 tests" and exits 0.
  const r = runRunner(() => ['nope-*.test.js']);
  assert.notStrictEqual(r.code, 0,
    'an unmatched glob ran zero tests; reporting that as success is the false green this guards');
  assert.match(r.out, /nope-\*\.test\.js/, 'and the pattern that matched nothing is named');
  assert.ok(!/TOTALS:/.test(r.out), 'a refused run reports no totals');
});

test('args: a real file still runs', () => {
  const r = runRunner((root) => [path.join(root, 'stub.test.js')]);
  assert.match(r.out, /TOTALS:/,
    'ENTER: the runner produced no totals, so every assertion below is about a run that '
    + 'never happened');
  assert.strictEqual(r.code, 0, 'a passing named file exits zero');
  assert.ok(!/does not exist/.test(r.out), 'and is not mistaken for a missing path');
});

test('args: a glob that matches is accepted and runs the files it matched', () => {
  const r = runRunner(() => ['stub*.test.js']);
  assert.match(r.out, /TOTALS:/, 'ENTER: the runner produced no totals');
  assert.match(r.out, /TOTALS: 1 pass/,
    'the matched file actually ran — a guard that resolved the glob to nothing here would refuse '
    + 'valid usage, and one that ran nothing would be the bug wearing a green hat');
  assert.strictEqual(r.code, 0);
});

test('args: a flag is not mistaken for a path', () => {
  // Passthrough legitimately carries node --test flags. A naive existsSync over
  // every argument rejects all of them.
  const r = runRunner((root) => ['--test-concurrency=1', path.join(root, 'stub.test.js')]);
  assert.match(r.out, /TOTALS:/, 'ENTER: the runner produced no totals');
  assert.ok(!/does not exist/.test(r.out),
    '--test-concurrency=1 is a flag, not a path — refusing it would make the guard unusable');
  assert.strictEqual(r.code, 0);
});

// A 2-test file, so a filter can match SOME tests and leave others behind —
// the shape that must stay green.
const PAIR = "require('node:test').test('kept one', () => {});\n"
  + "require('node:test').test('other one', () => {});\n";

test('filters: a name pattern that matches nothing is refused', () => {
  const r = runRunner(() => ['--test-name-pattern=zzzznope']);
  assert.notStrictEqual(r.code, 0,
    'a filtered run that executed no test verified nothing; node still exits 0 over it');
  assert.match(r.out, /executed zero tests/, 'the refusal says the run executed nothing');
  assert.match(r.out, /--test-name-pattern=zzzznope/,
    'and names the filter that matched nothing — the counters cannot, so the message must');
  assert.ok(!/TOTALS:/.test(r.out),
    'no totals: the numbers here describe files that were opened and skipped, and printing '
    + 'them next to a refusal is how the next reader re-learns to trust them');
});

test('filters: a skip pattern that skips everything is refused (space-separated form)', () => {
  // Two things at once: a second filter flag, and the `--flag value` spelling.
  // Node accepts both spellings and produces the same false green from each, so
  // a guard that only knows `--flag=value` closes half the door.
  const r = runRunner(() => ['--test-skip-pattern', '.']);
  assert.notStrictEqual(r.code, 0, 'skipping every test is a run that verified nothing');
  assert.match(r.out, /executed zero tests/);
  assert.match(r.out, /--test-skip-pattern/, 'the flag is named even when its value is a separate argv');
  assert.ok(!/TOTALS:/.test(r.out));
});

test('filters: --test-only with no `only` test anywhere is refused', () => {
  const r = runRunner(() => ['--test-only']);
  assert.notStrictEqual(r.code, 0,
    '--test-only over a suite with no only-marked test runs nothing and exits 0');
  assert.match(r.out, /executed zero tests/);
  assert.match(r.out, /--test-only/, 'a valueless filter flag is named too');
  assert.ok(!/TOTALS:/.test(r.out));
});

test('filters: a pattern that matches SOME tests still runs, and is not refused', () => {
  // The mutation control for the three refusals above: same guard, same flag,
  // pattern changed to one that hits. If this goes red the guard is refusing
  // legitimate narrowing, which is the failure direction that gets a guard
  // deleted rather than fixed.
  const r = runRunner(() => ['--test-name-pattern=kept one'], { 'pair.test.js': PAIR });
  assert.match(r.out, /TOTALS:/,
    'ENTER: the runner produced no totals, so it refused or never reached node and the '
    + 'assertions below are about a run that never happened');
  assert.ok(!/executed zero tests/.test(r.out),
    'one test matched and ran — refusing here would make the guard unusable for narrowing');
  assert.strictEqual(r.code, 0, 'a filtered run that executed something exits zero');
});

test('filters: a pattern matching only tests in ONE file, other files empty, still runs', () => {
  // The realistic shape: the pattern hits inside pair.test.js while stub.test.js
  // matches nothing and is reported as a passing empty container. The guard must
  // subtract those containers, not count them as evidence something ran, and
  // must not treat their presence as evidence nothing did.
  const r = runRunner(() => ['--test-name-pattern=other one'], { 'pair.test.js': PAIR });
  assert.match(r.out, /TOTALS:/, 'ENTER: the runner produced no totals');
  assert.ok(!/executed zero tests/.test(r.out),
    'stub.test.js contributed an empty container and pair.test.js contributed a real test; '
    + 'a guard that cannot tell them apart refuses this');
  assert.strictEqual(r.code, 0);
});

test('args: a relative path resolves against the RUNNER root, not the caller cwd', () => {
  // Every other test here spawns with cwd === the runner's own root, so the
  // guard's `path.resolve(ROOT, a)` and the child's `cwd: ROOT` are never
  // differentially exercised: process.cwd() would give the same answer. Spawn
  // from somewhere else and they separate — this is the only case that catches a
  // future process.cwd() regression in either place.
  const r = runRunner(() => ['stub.test.js'], {}, os.tmpdir());
  assert.match(r.out, /TOTALS:/,
    'ENTER: the runner produced no totals — it refused the path or never reached node');
  assert.ok(!/does not exist/.test(r.out),
    'stub.test.js exists at the runner root; resolving it against the caller cwd refuses a valid path');
  assert.match(r.out, /TOTALS: 1 pass/,
    'and the child found it too — a runner that spawned node with the caller cwd would sweep '
    + 'the wrong tree from here');
  assert.strictEqual(r.code, 0);
});

test('args: a directory is passed through, never refused as missing', () => {
  // The guard decides EXISTS, not what node does with it. Measured on node 25: a
  // bare directory is loaded as a module and fails, with or without a trailing
  // slash; only a glob beneath it sweeps. That is node's contract and it has
  // moved before, so the assertion here is that the argument reaches node —
  // an is-a-file check would refuse directories outright and could not be
  // undone by a node version that sweeps them again.
  const r = runRunner((root) => [path.join(root, 'sub')], { 'sub/inner.test.js': STUB });
  assert.match(r.out, /TOTALS:/,
    'ENTER: the runner produced no totals, so it never reached node and this proves nothing');
  assert.ok(!/does not exist/.test(r.out),
    'a directory exists; refusing it would make the guard stricter than node');
});

function runNamedWithLock(env) {
  const root = fs.realpathSync(mkTmpRoot('clx-t952-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'stub.test.js'), STUB);
  const lock = path.join(root, 'held.lock');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  const childEnv = { ...process.env, CLODEX_TEST_LOCK_DIR: lock, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'run-tests.js'), 'stub.test.js'],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env: childEnv },
    );
    return { out: `${res.stdout || ''}${res.stderr || ''}`, code: res.status };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('lock: a named-file run takes the suite lock under CLODEX_TEST_LOCK=1', () => {
  const r = runNamedWithLock({ CLODEX_TEST_LOCK: '1' });
  assert.match(r.out, /another suite run is already going/,
    'the declared run walked past a live holder, so a port-binding file can meet a second run');
  assert.notStrictEqual(r.code, 0, 'a refused run is not a green');
  assert.ok(!/TOTALS:/.test(r.out), 'and it must not have run the file it was refused for');
});

test('lock: the same run WITHOUT the variable skips the lock, as every named run does', () => {
  const r = runNamedWithLock({});
  assert.match(r.out, /TOTALS: 1 pass/,
    'ENTER: the control run produced no totals, so the pin above proves nothing about the variable');
  assert.strictEqual(r.code, 0,
    'a scoped run that waits on the box-wide mutex serializes every hand — the cost own exists to avoid');
});

test('lock: neither the lock nor the slow-advisory declaration reaches the child, so a nested runner is its own run', () => {
  const root = fs.realpathSync(mkTmpRoot('clx-t952-env-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  const seen = path.join(root, 'seen.json');
  fs.writeFileSync(path.join(root, 'probe.test.js'), [
    "require('node:test').test('probe', () => {",
    `  require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({`,
    '    lock: process.env.CLODEX_TEST_LOCK ?? null,',
    '    dir: process.env.CLODEX_TEST_LOCK_DIR ?? null,',
    '    advisory: process.env.CLODEX_TEST_SLOW_ADVISORY ?? null,',
    '  }));',
    '});',
  ].join('\n'));
  const env = {
    ...process.env,
    CLODEX_TEST_LOCK: '1',
    CLODEX_TEST_LOCK_DIR: path.join(root, 'own.lock'),
    CLODEX_TEST_SLOW_ADVISORY: '1',
  };
  delete env.NODE_TEST_CONTEXT;
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'run-tests.js'), 'probe.test.js'],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    assert.strictEqual(res.status, 0, `${res.stdout || ''}${res.stderr || ''}`);
    assert.ok(fs.existsSync(seen), 'ENTER: the probe never ran, so it observed no environment at all');
    const got = JSON.parse(fs.readFileSync(seen, 'utf-8'));
    assert.strictEqual(got.lock, null,
      'a nested runner that inherits the declaration blocks on the lock its parent already holds');
    assert.strictEqual(got.dir, null, 'the same contract the other two lock variables already have');
    assert.strictEqual(got.advisory, null,
      'the softened bar is a decision about the OUTER run\'s timings; a nested runner that inherits it '
      + 'stops enforcing six seconds on tests nobody measured under a lock');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('timeout: a run that wedges is cut off with a TIMEOUT line naming the file it was in', () => {
  const root = fs.realpathSync(mkTmpRoot('clx-t279-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'wedge.test.js'), [
    "require('node:test').test('wedges', () => {",
    '  let n = 0;',
    '  const iv = setInterval(() => { if (++n > 60) clearInterval(iv); }, 500);',
    '});',
  ].join('\n'));
  const env = { ...process.env, CLODEX_TEST_RUN_TIMEOUT_MS: '1000' };
  delete env.NODE_TEST_CONTEXT;
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'run-tests.js'), 'wedge.test.js'],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.match(out, /TIMEOUT after/, `ENTER: the runner never cut the wedged run off:\n${out.slice(-600)}`);
    assert.match(out, /TIMEOUT after 0\.02m in wedge\.test\.js/, out.slice(-600));
    assert.ok(!/TOTALS:/.test(out), 'a wedged run must not report totals');
    assert.ok(!/another suite run is already going/.test(out), 'a wedge must not read as a lock refusal');
    assert.notStrictEqual(res.status, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function runKilledAtCeiling(fileArgs, partialTap, extraFiles = []) {
  const root = fs.realpathSync(mkTmpRoot('clx-t279-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'a.test.js'), STUB);
  fs.writeFileSync(path.join(root, 'b.test.js'), STUB);
  for (const f of extraFiles) fs.writeFileSync(path.join(root, f), STUB);
  const probe = path.join(root, 'ceiling-probe.js');
  fs.writeFileSync(probe, [
    "const cp = require('node:child_process');",
    'const real = cp.spawnSync;',
    'cp.spawnSync = function (cmd, args, ...rest) {',
    "  if (cmd === process.execPath && Array.isArray(args) && args.includes('--test')) {",
    "    const dest = args.filter((a) => a.startsWith('--test-reporter-destination=') && !a.endsWith('=stdout'))[0];",
    `    if (${JSON.stringify(partialTap)} !== null) require('node:fs').writeFileSync(dest.slice(dest.indexOf('=') + 1), ${JSON.stringify(partialTap)});`,
    "    return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) };",
    '  }',
    '  return real.call(this, cmd, args, ...rest);',
    '};',
  ].join('\n'));
  const env = { ...process.env, CLODEX_TEST_RUN_TIMEOUT_MS: '1000' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  try {
    const res = spawnSync(
      process.execPath,
      ['--require', probe, path.join(root, 'scripts', 'run-tests.js'), ...fileArgs],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    return { out: `${res.stdout || ''}${res.stderr || ''}`, status: res.status };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('timeout: node\'s interrupted line names the in-flight file, over the file the run was given', () => {
  const { out, status } = runKilledAtCeiling(['a.test.js'],
    'TAP version 13\n# Interrupted while running: b.test.js at /x/b.test.js:1:1\n');
  assert.match(out, /TIMEOUT after 0\.02m in b\.test\.js$/m, out.slice(-600));
  assert.notStrictEqual(status, 0);
});

test('timeout: a one-file run killed before node wrote its interrupted line still names that file', () => {
  for (const tap of ['', 'TAP version 13\n', null]) {
    const { out, status } = runKilledAtCeiling(['a.test.js'], tap);
    assert.match(out, /TIMEOUT after 0\.02m in a\.test\.js$/m, `${JSON.stringify(tap)}:\n${out.slice(-600)}`);
    assert.ok(!/TOTALS:/.test(out), out.slice(-600));
    assert.notStrictEqual(status, 0);
  }
});

test('timeout: a one-arg run killed before node named a file never names a quoted glob or a directory', () => {
  for (const arg of ['*.test.js', 'scripts', '[ab].test.js']) {
    const { out, status } = runKilledAtCeiling([arg], 'TAP version 13\n', ['[ab].test.js']);
    assert.match(out, /TIMEOUT after 0\.02m in an unnamed file$/m, `${arg}:\n${out.slice(-600)}`);
    assert.ok(!out.includes(`in ${arg}`), `${arg}:\n${out.slice(-600)}`);
    assert.notStrictEqual(status, 0);
  }
});

test('timeout: a many-file run killed before node named a file stays unnamed rather than guess', () => {
  const { out } = runKilledAtCeiling(['a.test.js', 'b.test.js'], 'TAP version 13\n');
  assert.match(out, /TIMEOUT after 0\.02m in an unnamed file$/m, out.slice(-600));
});

function runWithArgvProbe(extraEnv) {
  const root = fs.realpathSync(mkTmpRoot('clx-t279-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'stub.test.js'), STUB);
  const seen = path.join(root, 'argv.json');
  const probe = path.join(root, 'argv-probe.js');
  fs.writeFileSync(probe, [
    "const cp = require('node:child_process');",
    'const real = cp.spawnSync;',
    'cp.spawnSync = function (cmd, args, ...rest) {',
    "  if (cmd === process.execPath && Array.isArray(args) && args.includes('--test')) {",
    `    require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(args.slice(args.indexOf('--test'))));`,
    '  }',
    '  return real.call(this, cmd, args, ...rest);',
    '};',
  ].join('\n'));
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  if (!('CLODEX_TEST_PER_TEST_MS' in extraEnv)) delete env.CLODEX_TEST_PER_TEST_MS;
  try {
    const res = spawnSync(
      process.execPath,
      ['--require', probe, path.join(root, 'scripts', 'run-tests.js'), 'stub.test.js'],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.ok(fs.existsSync(seen), `ENTER: the probe never saw the node --test spawn:\n${out.slice(-600)}`);
    return JSON.parse(fs.readFileSync(seen, 'utf-8'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('per-test timeout: the node --test argv carries --test-timeout=120000 by default', () => {
  const argv = runWithArgvProbe({});
  assert.ok(argv.includes('--test-timeout=120000'),
    `a hung test must fail by name inside the run, not stall it to the 20-minute ceiling: ${JSON.stringify(argv)}`);
  assert.strictEqual(argv.filter((a) => a.startsWith('--test-timeout')).length, 1);
});

test('per-test timeout: CLODEX_TEST_PER_TEST_MS overrides the default in the argv', () => {
  const argv = runWithArgvProbe({ CLODEX_TEST_PER_TEST_MS: '4321' });
  assert.ok(argv.includes('--test-timeout=4321'), JSON.stringify(argv));
  assert.ok(!argv.includes('--test-timeout=120000'), JSON.stringify(argv));
});

test('per-test timeout: a test that never finishes (its fixture releases its timer when cancelled) fails by name, counts as a fail, and is not called slow', () => {
  const root = fs.realpathSync(mkTmpRoot('clx-t279-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  fs.writeFileSync(path.join(root, 'hang.test.js'), [
    "const { test } = require('node:test');",
    "test('polls a predicate that never turns true', (t) => new Promise(() => {",
    '  const iv = setInterval(() => {}, 10);',
    "  t.signal.addEventListener('abort', () => clearInterval(iv));",
    '}));',
    "test('a neighbour still runs', () => {});",
  ].join('\n'));
  const env = { ...process.env, CLODEX_TEST_PER_TEST_MS: '1500', CLODEX_TEST_RUN_TIMEOUT_MS: '10000', CLODEX_TEST_SLOW_MS: '100' };
  delete env.NODE_TEST_CONTEXT;
  delete env.CLODEX_TEST_SLOW_ADVISORY;
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'run-tests.js'), 'hang.test.js'],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    );
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.ok(!/TIMEOUT after/.test(out), `the hang reached the run ceiling instead of failing by name:\n${out.slice(-600)}`);
    assert.match(out, /TOTALS: 1 pass, 1 fail, 2 tests/, out.slice(-600));
    assert.match(out, /^✖ polls a predicate that never turns true \([\d.]+ms\)$/m, 'the hung test is named in the shape the failure collectors parse');
    assert.ok(!/SLOW.*polls a predicate/.test(out), `a timed-out test is not a slow test to allowlist:\n${out.slice(-600)}`);
    assert.notStrictEqual(res.status, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
