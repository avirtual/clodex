'use strict';
// clodex-run-tests-bin.test.js — the shipped digest bin (scripts/clodex-run-tests.js),
// exercised as the exec dispatcher exercises it: a real spawn, the payload on
// stdin, and the verdict read off the LAST stderr line, which is the only thing
// replyStderr hands back to the seat.
//
// The runner it drives is a STUB scripts/run-tests.js in a tmp dir, not this
// repo's: the whole point of the ticket is that the bin works against any
// project's runner, so a fixture that only runs ours would pin nothing.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests, spawnText } = require('./lib/run-ahead');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-run-tests.js');
const ahead = aheadTests(4);

// realpath because macOS /tmp is a symlink to /private/tmp: the script reads
// process.cwd(), which is already resolved, so an unresolved fixture path would
// mismatch both the leaf name and the lock dir it asserts.
function mkRoot() {
  return fs.realpathSync(mkTmpRoot('crt-'));
}

const ARGV_FILE = 'stub-argv.json';

// The stub records what it was invoked with BEFORE printing anything, so the
// refusal cases can assert the file's absence as "the runner never ran".
function writeStub(root, { body, exit }) {
  const dir = path.join(root, 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-tests.js'), [
    "'use strict';",
    "const fs = require('fs');",
    "const path = require('path');",
    `fs.writeFileSync(path.join(${JSON.stringify(root)}, ${JSON.stringify(ARGV_FILE)}), JSON.stringify({`,
    '  argv: process.argv.slice(2),',
    '  lockDir: process.env.CLODEX_TEST_LOCK_DIR || null,',
    '  lockWait: process.env.CLODEX_TEST_LOCK_WAIT_MS || null,',
    '  lock: process.env.CLODEX_TEST_LOCK || null,',
    '  noteFd: process.env.CLODEX_TEST_LOCK_NOTE_FD || null,',
    '  advisory: process.env.CLODEX_TEST_SLOW_ADVISORY || null,',
    '  reexec: process.env.CLODEX_RUN_TESTS_REEXEC || null,',
    '  asNode: process.env.ELECTRON_RUN_AS_NODE || null,',
    '  shim: process.env.CRT_SHIM || null,',
    '  cwd: process.cwd(),',
    '}));',
    body,
    `process.exitCode = ${exit};`,
  ].join('\n'));
}

function listLogs(dir) {
  const out = {};
  const walk = (d, rel) => {
    let names = [];
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p, `${rel}${n}/`);
      else out[`${rel}${n}`] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

function namedKeep(digest, home) {
  const m = /\(~\/\.clodex\/(test-failures\/[^()\s]+\.txt)\)/.exec(String(digest));
  return m ? path.join(home, '.clodex', m[1]) : null;
}

async function run(root, payload, { home = path.join(root, 'home'), env = {}, seat = null } = {}) {
  const base = { ...process.env, HOME: home, CLODEX_HOME: path.join(home, '.clodex') };
  delete base.CLODEX_RUN_TESTS_REEXEC;
  delete base.CLODEX_NODE;
  delete base.CLODEX_TEST_SLOW_ADVISORY;
  delete base.CLODEX_SEAT;
  delete base.CLODEX_SEAT_WRAP;
  delete base.CLODEX_SEAT_SANDBOXED;
  if (seat !== null) base.CLODEX_SEAT = seat;
  const res = await spawnText(process.execPath, [SCRIPT], {
    cwd: root,
    input: payload,
    timeout: 60000,
    env: { ELECTRON_RUN_AS_NODE: '1', ...base, ...env },
  });
  const lines = String(res.stderr || '').split('\n').filter((l) => l.trim());
  const dir = path.join(home, '.clodex', 'test-failures');
  const digest = lines.length ? lines[lines.length - 1] : '';
  const keptPath = namedKeep(digest, home);
  return {
    code: res.status,
    digest,
    stderr: String(res.stderr || ''),
    stdout: res.stdout,
    keepDir: dir,
    keptPath,
    kept: keptPath && fs.existsSync(keptPath) ? fs.readFileSync(keptPath, 'utf8') : null,
    logs: listLogs(dir),
  };
}

const KEEP_SHOW = '<KEEP>';
const KEEP_RE = '~/\\.clodex/test-failures/@none/[0-9a-f-]{36}\\.txt';

function stubRecord(root) {
  const p = path.join(root, ARGV_FILE);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}

function keptIndices(kept, re) {
  return [...String(kept).matchAll(re)].map((m) => Number(m[1]));
}

// The digest carries the run's own wall time, which is elapsed real time and so
// cannot be a literal in a fixture. WALL stands in for it and expands to a
// SHAPE — everything else in the line is still matched byte for byte, anchored
// at both ends. Relaxing these subjects to a substring check instead would give
// up exactly what they exist to pin: a line that lost its counts, its tree
// marker or its failing names would still pass.
const WALL = '<WALL>';
const WALL_RE = '\\d+m \\d{2}s, [^)]+';

function assertDigest(actual, expected, message) {
  const pattern = expected
    .split(WALL)
    .map((w) => w.split(KEEP_SHOW).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(KEEP_RE))
    .join(WALL_RE);
  assert.match(String(actual), new RegExp(`^${pattern}$`), message);
}

test('no scripts/run-tests.js: refuses and names the file the merge gate needs', ahead(async () => {
  const root = mkRoot();
  try {
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 1, 'a project with no runner must not exit 0');
    assert.ok(r.digest.startsWith(`[${path.basename(root)}] no test runner`),
      `the last stderr line must open with the leaf and the reason, got: ${r.digest}`);
    assert.ok(r.digest.includes(path.join(root, 'scripts', 'run-tests.js')),
      'and it must name the path it looked for, or the operator cannot act on it');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a green run: the digest counts, exit 0, and --reporter=dot reached the runner', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 3 pass, 0 fail, 3 tests');", exit: 0 });
    const r = await run(root, '{}');
    assertDigest(r.digest, `[${path.basename(root)}] 3/3 green (${WALL})`);
    assert.strictEqual(r.code, 0);
    const rec = stubRecord(root);
    // ENTER: without the record the argv assertion below would pass vacuously
    // on a run that never reached the stub at all.
    assert.ok(rec, 'the stub must have run');
    assert.deepStrictEqual(rec.argv, ['--reporter=dot'],
      'the dot reporter is what keeps the runner\'s output bounded; a default reporter is a different run');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('runtime: the runner starts on the host\'s CLODEX_NODE binary with ELECTRON_RUN_AS_NODE=1 set by the bin, and the digest names it', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 3 pass, 0 fail, 3 tests');", exit: 0 });
    fs.mkdirSync(path.join(root, 'bin'));
    const shim = path.join(root, 'bin', 'altnode');
    fs.writeFileSync(shim, `#!/bin/sh\nCRT_SHIM="$0" exec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    const r = await run(root, '{}', { env: { CLODEX_NODE: shim, ELECTRON_RUN_AS_NODE: 'true' } });
    assert.match(r.digest, new RegExp(`^\\[${path.basename(root)}\\] 3/3 green \\(\\d+m \\d{2}s, altnode as node\\)$`),
      'the digest names the binary the runner ran on, as node');
    assert.strictEqual(r.code, 0);
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the stub ran');
    assert.deepStrictEqual([rec.shim, rec.asNode], [shim, '1'],
      'the runner was started through CLODEX_NODE, the binary the loop\'s own run uses on this host, with the flag the bin sets itself rather than the one it inherited');

    const plainNode = path.join(root, 'bin', 'node');
    fs.copyFileSync(shim, plainNode);
    const plain = await run(root, '{}', { env: { CLODEX_NODE: plainNode, ELECTRON_RUN_AS_NODE: 'true' } });
    assert.match(plain.digest, new RegExp(`^\\[${path.basename(root)}\\] 3/3 green \\(\\d+m \\d{2}s, node\\)$`),
      'a binary named node is named plainly, with no "as node"');
    assert.deepStrictEqual([stubRecord(root).shim, stubRecord(root).asNode], [plainNode, '1']);

    const own = await run(root, '{}', { env: { ELECTRON_RUN_AS_NODE: 'true' } });
    assert.deepStrictEqual([stubRecord(root).shim, stubRecord(root).asNode], [null, '1'],
      'without CLODEX_NODE the runner starts on the bin\'s own runtime, still with the flag the bin sets');
    assert.strictEqual(own.code, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const ADVISORY_BODY = [
  "console.log('SLOW (advisory, unlocked run): 9123ms alpha waits on a real timer');",
  "console.log('SLOW (advisory, unlocked run): this run took no suite lock, so a slow test and "
    + "a busy box look the same here; the locked full run still enforces the six-second bar');",
  "console.log('TOTALS: 1 pass, 0 fail, 1 tests');",
].join('\n');

test('a green run whose runner advised a slow test: the digest NAMES it', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: ADVISORY_BODY, exit: 0 });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 0, 'the advisory path is green by construction; a nonzero exit fails the hand');
    assertDigest(
      r.digest,
      `[${path.basename(root)}] 1/1 green (${WALL}) — SLOW(advisory): alpha waits on a real timer 9123ms`,
      'the hand reads only this line, so an advisory the runner printed and the digest dropped is invisible',
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('the advisory a green digest carries is never spelled with a ✖', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: ADVISORY_BODY, exit: 0 });
    const r = await run(root, '{}');
    assert.match(r.digest, /SLOW\(advisory\)/,
      'ENTER: no advisory reached the digest at all, so this pin proves nothing about its spelling');
    assert.ok(!r.digest.includes(' ✖ '),
      'this wrapper\'s own NAME_RE reads ✖ lines back as failing names, so a ✖ here reports a green run as red');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a red run: the failing NAMES ride the digest and the exit code survives', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log(' ✖ alpha (1.2ms)');",
        "console.log('TOTALS: 2 pass, 1 fail, 3 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assertDigest(r.digest, `[${path.basename(root)}] 2/3 green, 1 failing (${WALL}) (${KEEP_SHOW}): alpha`);
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('the digest carries the runner\'s skip count on a green and on a red run, and nothing when no test skipped', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('SKIPPED: 2');",
        "console.log('SKIP: test/a.test.js needs docker — docker is not installed');",
        "console.log('SKIP: test/b.test.js mac only — not darwin');",
        "console.log('TOTALS: 3 pass, 0 fail, 5 tests');",
      ].join('\n'),
      exit: 0,
    });
    const green = await run(root, '{}');
    assertDigest(green.digest, `[${path.basename(root)}] 3/5 green (${WALL}), 2 skipped`);
    assert.strictEqual(green.code, 0);
    writeStub(root, {
      body: [
        "console.log('SKIPPED: 1');",
        "console.log('SKIP: test/a.test.js needs docker — docker is not installed');",
        "console.log('UNLISTED SKIP: test/a.test.js needs docker');",
        "console.log('✖ test/a.test.js needs docker (0ms)');",
        "console.log('TOTALS: 3 pass, 1 fail, 5 tests');",
      ].join('\n'),
      exit: 1,
    });
    const red = await run(root, '{}');
    assertDigest(red.digest, `[${path.basename(root)}] 3/5 green, 1 failing (${WALL}), 1 skipped (${KEEP_SHOW}): test/a.test.js needs docker`);
    assert.strictEqual(red.code, 1);
    writeStub(root, { body: "console.log('SKIPPED: 0');\nconsole.log('TOTALS: 3 pass, 0 fail, 3 tests');", exit: 0 });
    const none = await run(root, '{}');
    assertDigest(none.digest, `[${path.basename(root)}] 3/3 green (${WALL})`, 'zero skips add nothing to the line');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const SLOW_GATE_BODY = [
  "console.log('SLOW: 7400ms alpha waits on a real timer');",
  "console.log('SLOW: inject the clock or constant through a seam, or list the test in "
    + "test/slow-tests.json with the mechanism it waits on');",
  "console.error(' ✖ alpha waits on a real timer (7400ms)');",
  "console.log('TOTALS: 3 pass, 0 fail, 3 tests');",
].join('\n');

test('exit 1 with nothing failing and SLOW lines is named a slow-gate trip, not a failure', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: SLOW_GATE_BODY, exit: 1 });
    const r = await run(root, '{}');
    assertDigest(
      r.digest,
      `[${path.basename(root)}] 3/3 green, 0 failing (${KEEP_SHOW}) — SLOW GATE (not a test failure): `
      + 'alpha waits on a real timer 7400ms — a test outside your diff tripping the bar is box load: '
      + 'do not re-run, name it in your report',
      'ENTER: read as "3/3 green, 0 failing" beside exit 1, a hand cannot tell what broke and re-runs '
      + 'the whole suite — three tickets paid for exactly that',
    );
    assert.strictEqual(r.code, 1, 'still red: the merge gate reads the exit code, not the wording');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('exit 1 with nothing failing and NO slow lines keeps the old wording', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.error(' ✖ alpha (1.2ms)');",
        "console.log('TOTALS: 3 pass, 0 fail, 3 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assertDigest(
      r.digest,
      `[${path.basename(root)}] 3/3 green, 0 failing (${WALL}) (${KEEP_SHOW}): alpha`,
    );
    assert.ok(!r.digest.includes('SLOW GATE'),
      'the slow-gate arm keys on the SLOW lines, not merely on exit != 0 with 0 failing');
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('an ESCAPE alongside a slow trip is never captioned "not a test failure"', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('SLOW: 7400ms alpha waits on a real timer');",
        "console.log('ESCAPES: 1 — counted PASS by the runner, listed here because they are not:');",
        "console.log('  ✖ ESCAPED \"beta\"');",
        "console.log('TOTALS: 3 pass, 0 fail, 3 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(!r.digest.includes('SLOW GATE'),
      'an escape is exit != 0 with 0 failing and no ✖ (Nms) line, so it lands in this same arm: telling '
      + 'a hand "not a test failure — do not re-run" over a genuine escape is the ticket\'s own lie in reverse');
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a stale-allowlist-only trip is named a slow-gate trip too, not left as bare "0 failing"', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('SLOW: stale allowlist entry gamma sleeps');",
        "console.error(' ✖ stale allowlist entry gamma sleeps (0ms)');",
        "console.log('TOTALS: 3 pass, 0 fail, 3 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assertDigest(
      r.digest,
      `[${path.basename(root)}] 3/3 green, 0 failing (${KEEP_SHOW}) — SLOW GATE (not a test failure): `
      + 'stale allowlist entry gamma sleeps — a test outside your diff tripping the bar is box load: '
      + 'do not re-run, name it in your report',
      'run-tests.js prints a stale entry with no <ms>ms, so a slow-gate regex keyed only on a duration '
      + 'drops it back into the "0 failing + exit 1" read this arm exists to kill',
    );
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('many offenders: the LIST is capped, so the do-not-re-run instruction always survives', ahead(async () => {
  const root = mkRoot();
  try {
    const names = ['alpha waits on a real timer', 'beta polls a lock', 'gamma sleeps',
      'delta drains a queue', 'epsilon waits on a socket'];
    writeStub(root, {
      body: [
        ...names.map((n) => `console.log('SLOW: 7400ms ${n}');`),
        "console.log('TOTALS: 9 pass, 0 fail, 9 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.digest.endsWith('do not re-run, name it in your report'),
      'the instruction is the TAIL, and a character cap slices the tail: many offenders is exactly the '
      + 'box-load case the sentence describes, so it may not be what falls off');
    assert.ok(r.digest.includes('; +2 more'), 'the overflow is counted rather than silently dropped');
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a slow-gate trip PRESERVES its run, so the offenders the digest cut are still readable', ahead(async () => {
  const root = mkRoot();
  try {
    const names = ['alpha waits on a real timer', 'beta polls a lock', 'gamma sleeps',
      'delta drains a queue'];
    writeStub(root, {
      body: [
        ...names.map((n) => `console.log('SLOW: 7400ms ${n}');`),
        "console.log('TOTALS: 9 pass, 0 fail, 9 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.digest.includes('; +1 more'),
      `ENTER: fewer than four offenders and the digest cuts nothing, so this pins no loss; got: ${r.digest}`);
    assert.match(r.digest, new RegExp(`\\(${KEEP_RE}\\)`),
      'the arm tells the hand to NAME the offenders while cutting them from its own line — without the '
      + `kept-at suffix the cut ones are readable nowhere; got: ${r.digest}`);
    assert.ok(r.kept, 'and the named file must actually exist: a path named for a file nobody wrote is worse than none');
    assert.ok(r.kept.includes(names[3]), 'the preserved body carries the offender the digest dropped');
    assert.strictEqual(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('an EMPTY tree is refused and the runner is never spawned', ahead(async () => {
  // The shape a caller produces by templating an unset variable, `{"tree":"$WT"}`.
  // Falling through to the root here would hand a caller who asked about a
  // worktree a real, current, green number about master.
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 3 pass, 0 fail, 3 tests');", exit: 0 });
    const r = await run(root, JSON.stringify({ tree: '' }));
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.digest, `[${path.basename(root)}] refused, nothing measured: not a worktree of this repo — (empty)`);
    assert.strictEqual(stubRecord(root), null, 'nothing may be measured on the refusal path');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a tree outside this repo is refused and the runner is never spawned', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 3 pass, 0 fail, 3 tests');", exit: 0 });
    const r = await run(root, JSON.stringify({ tree: '/nope' }));
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.digest, `[${path.basename(root)}] refused, nothing measured: not a worktree of this repo — /nope`);
    assert.strictEqual(stubRecord(root), null, 'nothing may be measured on the refusal path');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('the runner inherits the ROOT\'s lock dir, so every checkout shares one mutex', ahead(async () => {
  // A lock relative to the MEASURED tree gives each worktree its own mutex,
  // which excludes nothing: two suites then reach the port-binding tests
  // together and deadlock at 0% CPU.
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 0, `ENTER: the run must have succeeded, got: ${r.digest}`);
    const rec = stubRecord(root);
    assert.ok(rec, 'the stub must have run');
    assert.strictEqual(rec.lockDir, path.join(root, '.test-digest.lock'));
    assert.strictEqual(rec.lockWait, String(90 * 60 * 1000),
      'the runner queues behind a holder for 90 minutes, as long as the ticket loop does');
    assert.strictEqual(rec.noteFd, '3', 'and writes its queue notes to the fd the wrapper forwards live');
    assert.strictEqual(rec.cwd, root, 'the runner runs in the measured tree');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a queue note the runner writes to its note fd reaches the wrapper\'s stderr ahead of the digest', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: "fs.writeSync(Number(process.env.CLODEX_TEST_LOCK_NOTE_FD), 'run-tests: queued behind pid 77 (running 0:05)\\n');"
        + " console.log('TOTALS: 1 pass, 0 fail, 1 tests');",
      exit: 0,
    });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 0, `ENTER: the run must have succeeded, got: ${r.stderr}`);
    const lines = r.stderr.split('\n').filter((l) => l.trim());
    assert.deepStrictEqual(lines.slice(0, -1), ['run-tests: queued behind pid 77 (running 0:05)'],
      `the queued line must reach the dispatcher's stderr pipe, where the status ping reads it; got ${JSON.stringify(r.stderr)}`);
    assert.match(r.digest, /green/, 'and the digest is still the last line');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a runner that prints no TOTALS is reported as "nothing measured", never as green', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.error('boom: cannot start');", exit: 7 });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 7, 'the runner\'s own exit code is the verdict');
    assert.ok(r.digest.startsWith(`[${path.basename(root)}] no "TOTALS:`), r.digest);
    assert.match(r.digest, new RegExp(`\\(${KEEP_RE}\\)`),
      `the arm with the least information most needs the dump named; got ${r.digest}`);
    assert.ok(r.digest.includes('boom: cannot start'),
      'the runner\'s last line is the only diagnosis the seat gets');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a lock refusal reaches the seat WHOLE — the order is what the exec exists to deliver', ahead(async () => {
  const root = mkRoot();
  try {
    const refusal = 'run-tests: another suite run is already going (pid 1234567, running 12:05 of a'
      + ' ~9 min suite) - waited 90 min; re-emit the command, it queues behind the holder. Parts of this'
      + ' suite bind real ports, so a second run deadlocks both; if it is wedged: kill 1234567 && rm -rf /x/y';
    writeStub(root, { body: `console.error(${JSON.stringify(refusal)});`, exit: 1 });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 1, 'a refusal is not a green');
    assert.ok(r.digest.startsWith('another suite run is already going (pid 1234567, running 12:05 of a ~9 min suite)'
      + ' - waited 90 min; re-emit the command, it queues behind the holder.'),
      `the holder, the wait and the instruction to re-emit have to survive; got ${JSON.stringify(r.digest)}`);
    assert.ok(!/remind in|END YOUR TURN/.test(r.digest),
      `the caller is never asked to schedule its own retry; got ${JSON.stringify(r.digest)}`);
    assert.ok(r.digest.length <= 200,
      `the dispatcher delivers 200 chars of the last stderr line, so anything past that never `
      + `arrives; got ${r.digest.length}`);
    assert.ok(!r.digest.startsWith(`[${path.basename(root)}] no "TOTALS:`),
      `the refusal must not be wrapped as an unexplained failure; got ${JSON.stringify(r.digest)}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a runner that executed ZERO tests is a failure, not a 0/0 green', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 0 pass, 0 fail, 0 tests');", exit: 0 });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 1, 'exit 0 here would report a green over a run that verified nothing');
    assertDigest(r.digest,
      `[${path.basename(root)}] runner executed ZERO tests (exit 0) (${KEEP_SHOW})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('a long failing list is CUT, so the digest fits what the dispatcher returns', ahead(async () => {
  // replyStderr hands back a bounded slice of the last stderr line. An uncut
  // list would be truncated by the dispatcher instead, past the point where the
  // counts at the head are still readable.
  const root = mkRoot();
  try {
    const names = Array.from({ length: 40 }, (_, i) => `console.log(' ✖ failing-test-name-${i} (1.0ms)');`);
    writeStub(root, {
      body: [...names, "console.log('TOTALS: 0 pass, 40 fail, 40 tests');"].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.digest.length, 180, `the failing line is cut to 180, got ${r.digest.length}`);
    assert.ok(new RegExp(`^\\[${path.basename(root)}\\] 0/40 green, 40 failing \\(${WALL_RE}\\) `
      + `\\(${KEEP_RE}\\): failing-test-name-0`).test(r.digest),
    'the counts, the duration and the preserved PATH survive the cut — a truncated name is still '
      + 'recoverable from the file, a truncated path from nothing');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const DOT_RED = [
  "console.log('.....X');",
  "console.log('');",
  "console.log('Failed tests:');",
  "console.log('');",
  "console.log(' ✖ the failing subtest (1.3ms)');",
  "console.log('  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:');",
  "console.log('  + actual - expected');",
  "console.log('  +   b: 2');",
  "console.log('  -   b: 3');",
  "console.log('      at TestContext.<anonymous> (/x/a.test.js:4:44)');",
  "console.log('TOTALS: 5 pass, 1 fail, 6 tests');",
].join('\n');

test('keep: a failing run preserves the assertion text, diff and stack it produced', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: DOT_RED, exit: 1 });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'a red run preserved nothing: the shipped grant emits 180 chars and '
      + 'the evidence behind them exists nowhere else');
    assert.match(r.kept, /^ *✖ the failing subtest \(1\.3ms\)$/m, 'the failing row is not in the file');
    assert.match(r.kept, /Expected values to be strictly deep-equal/,
      'the assertion text did not survive — it is the half the digest line cannot carry');
    assert.match(r.kept, /\+ {3}b: 2/, 'the diff did not survive');
    assert.match(r.kept, /at TestContext\.<anonymous> \(\/x\/a\.test\.js:4:44\)/,
      'the stack did not survive');
    assert.match(r.kept, /^# tree: {2}/m, 'the dump does not name the tree it measured');
    assert.match(r.kept, /^# count: 5\/6 green, 1 failing \(exit 1\)$/m,
      'the dump does not carry the verdict it is evidence for');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: the dump lands outside the measured tree, under CLODEX_HOME', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: DOT_RED, exit: 1 });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved, so there is no location to judge');
    assert.ok(!fs.existsSync(path.join(root, 'test-failures')),
      'the dump landed INSIDE the measured tree, which is a worktree the loop removes under it');
    assert.match(r.digest, new RegExp(`\\(${KEEP_RE}\\)`),
      `the digest must name the file or nobody can find it; got ${r.digest}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: a green run leaves the red it followed in place and names no file', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: DOT_RED, exit: 1 });
    const red = await run(root, '{}');
    assert.ok(red.kept !== null, 'ENTER: the red run preserved nothing, so the green arm below '
      + 'has no evidence to keep');

    writeStub(root, { body: "console.log('TOTALS: 6 pass, 0 fail, 6 tests');", exit: 0 });
    const green = await run(root, '{}');
    assertDigest(green.digest, `[${path.basename(root)}] 6/6 green (${WALL})`,
      'the green line gained a path: it would point at evidence about a DIFFERENT run');
    assert.strictEqual(fs.readFileSync(red.keptPath, 'utf8'), red.kept,
      'the green run moved or rewrote the log the red run named');
    assert.deepStrictEqual(green.logs, red.logs, 'the green run touched the failure logs');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

function redBody(name) {
  return [
    "console.log('Failed tests:');",
    `console.log(' ✖ ${name} (1.0ms)');`,
    "console.log('TOTALS: 5 pass, 1 fail, 6 tests');",
  ].join('\n');
}

test('keep: two seats\' failing runs each keep their own log, at the path each reply names', ahead(async () => {
  const root = mkRoot();
  const home = path.join(root, 'shared-home');
  try {
    writeStub(root, { body: redBody('ALPHA seat-a own failure'), exit: 1 });
    const a = await run(root, '{}', { home, seat: 'seat-a' });
    writeStub(root, { body: redBody('BRAVO seat-b own failure'), exit: 1 });
    const b = await run(root, '{}', { home, seat: 'seat-b' });
    assert.ok(a.keptPath && b.keptPath, `ENTER: a reply named no file: ${a.digest} / ${b.digest}`);
    assert.notStrictEqual(a.keptPath, b.keptPath, 'both replies named the same file');
    assert.match(a.keptPath, /\/test-failures\/seat-a\/[0-9a-f-]{36}\.txt$/);
    assert.match(b.keptPath, /\/test-failures\/seat-b\/[0-9a-f-]{36}\.txt$/);
    const aNow = fs.readFileSync(a.keptPath, 'utf8');
    assert.match(aNow, /ALPHA seat-a own failure/, 'seat A\'s named file lost its own failure');
    assert.doesNotMatch(aNow, /BRAVO/, 'seat B\'s run replaced seat A\'s log');
    assert.match(aNow, /^# seat: {2}seat-a$/m);
    assert.match(fs.readFileSync(b.keptPath, 'utf8'), /BRAVO seat-b own failure/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: a green run by seat B leaves seat A\'s log where A\'s reply named it', ahead(async () => {
  const root = mkRoot();
  const home = path.join(root, 'shared-home');
  try {
    writeStub(root, { body: redBody('ALPHA seat-a own failure'), exit: 1 });
    const a = await run(root, '{}', { home, seat: 'seat-a' });
    assert.ok(a.kept !== null, `ENTER: seat A preserved nothing: ${a.digest}`);
    writeStub(root, { body: "console.log('TOTALS: 6 pass, 0 fail, 6 tests');", exit: 0 });
    const b = await run(root, '{}', { home, seat: 'seat-b' });
    assert.match(b.digest, /6\/6 green/, 'ENTER: seat B\'s run was not green');
    assert.ok(fs.existsSync(a.keptPath), 'seat B\'s green run removed seat A\'s log');
    assert.strictEqual(fs.readFileSync(a.keptPath, 'utf8'), a.kept, 'seat B\'s green run rewrote seat A\'s log');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

for (const seat of ['../escape', '..', '.', 'a/b', 'x'.repeat(65), 'sp ace']) {
  test(`keep: an unsafe seat name ${JSON.stringify(seat.slice(0, 12))} lands in the @none folder, never joined raw`, ahead(async () => {
    const root = mkRoot();
    const home = path.join(root, 'shared-home');
    try {
      writeStub(root, { body: DOT_RED, exit: 1 });
      const r = await run(root, '{}', { home, seat });
      assert.ok(r.keptPath, `ENTER: nothing named: ${r.digest}`);
      assert.strictEqual(path.dirname(r.keptPath), path.join(home, '.clodex', 'test-failures', '@none'));
      assert.deepStrictEqual(fs.readdirSync(path.join(home, '.clodex')).filter((n) => n !== 'logs'), ['test-failures'],
        'a file landed outside test-failures');
      assert.deepStrictEqual(fs.readdirSync(r.keepDir), ['@none']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

test('keep: a failing run prunes its own seat folder to the newest 5, keeping the file it wrote', ahead(async () => {
  const root = mkRoot();
  const home = path.join(root, 'shared-home');
  try {
    const fails = path.join(home, '.clodex', 'test-failures');
    const future = Date.now() / 1000 + 3600;
    for (const s of ['seat-a', 'seat-b']) {
      fs.mkdirSync(path.join(fails, s), { recursive: true });
      for (let i = 0; i < 6; i += 1) {
        const p = path.join(fails, s, `old-${i}.txt`);
        fs.writeFileSync(p, `old ${i}\n`);
        fs.utimesSync(p, future + i, future + i);
      }
    }
    fs.writeFileSync(path.join(fails, 'seat-a', 'notes.md'), 'not a log\n');
    writeStub(root, { body: DOT_RED, exit: 1 });
    const r = await run(root, '{}', { home, seat: 'seat-a' });
    assert.ok(r.kept !== null, `ENTER: nothing preserved: ${r.digest}`);
    assert.deepStrictEqual(fs.readdirSync(path.join(fails, 'seat-a')).sort(),
      [path.basename(r.keptPath), 'notes.md', 'old-2.txt', 'old-3.txt', 'old-4.txt', 'old-5.txt'].sort(),
      'seat A\'s folder is not its newest four plus the file just written, older by mtime than all of them');
    assert.strictEqual(fs.readdirSync(path.join(fails, 'seat-b')).length, 6, 'the prune reached another seat\'s folder');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: a lock refusal preserves nothing and destroys nothing — it measured nothing', ahead(async () => {
  const root = mkRoot();
  const home = path.join(root, 'shared-home');
  try {
    writeStub(root, { body: DOT_RED, exit: 1 });
    const red = await run(root, '{}', { home });
    assert.ok(red.kept !== null, 'ENTER: nothing was preserved for the refusal to threaten');

    const refusal = 'run-tests: another suite run is already going (pid 1234567, running 2:05) -'
      + ' waited 90 min; re-emit the command, it queues behind the holder.';
    writeStub(root, { body: `console.error(${JSON.stringify(refusal)});`, exit: 1 });
    const r = await run(root, '{}', { home });
    assert.ok(r.digest.includes('it queues behind the holder'), 'ENTER: this is not the refusal arm');
    assert.deepStrictEqual(r.logs, red.logs,
      'a refused run rewrote the logs: it ran no tests, so anything it writes replaces real '
      + 'evidence with the text of a run that never started');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: output with no `Failed tests:` block falls back to a raw tail, never to empty', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('some reporter this bin has never seen');",
        "console.log('with a failure described in its own words');",
        "console.log('TOTALS: 5 pass, 1 fail, 6 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'an unrecognised reporter cost the evidence entirely');
    assert.match(r.kept, /a failure described in its own words/,
      'the raw tail did not survive, so the file is a confident silence');
    assert.match(r.kept, /raw tail follows/, 'and it does not say that it is a fallback');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

function rawTailOf(kept) {
  const at = kept.indexOf('raw tail follows');
  assert.ok(at !== -1, 'ENTER: this is not the raw-fallback arm');
  return kept.slice(at);
}

test('keep: a FAIL row far above the raw tail survives, with its indented continuation', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "for (let i = 0; i < 1200; i += 1) console.log('ok ' + i);",
        "console.log('FAIL test/a.test.js :: volume path');",
        "console.log('     -> 10k inserts took 1014 ms');",
        "for (let i = 1200; i < 2400; i += 1) console.log('ok ' + i);",
        "console.log('TOTALS: 2400 pass, 1 fail, 2401 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved');
    const tail = rawTailOf(r.kept);
    assert.ok(!tail.includes('FAIL test/a.test.js'), 'ENTER: the row sits inside the tail window');
    assert.match(r.kept, /^FAIL test\/a\.test\.js :: volume path$/m,
      'the FAIL row was lost: a failing digest that names no failure is a confident silence');
    assert.match(r.kept, /^ {5}-> 10k inserts took 1014 ms$/m,
      'the continuation line carrying the failure detail was dropped');
    assert.match(tail, /^TOTALS: 2400 pass, 1 fail, 2401 tests$/m, 'the raw tail lost its TOTALS line');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('keep: a `not ok` row 1000 lines above the raw tail survives in the failing-rows section', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('not ok 7 - name');",
        "for (let i = 0; i < 1400; i += 1) console.log('ok ' + i);",
        "console.log('TOTALS: 1400 pass, 1 fail, 1401 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved');
    const tail = rawTailOf(r.kept);
    assert.ok(!tail.includes('not ok 7 - name'), 'ENTER: the row sits inside the tail window');
    assert.match(r.kept, /^not ok 7 - name$/m, 'the `not ok` row far above the tail was lost');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('failureRows: a row keeps its indented continuation, stops at the next flush line', () => {
  const { failureRows } = require(SCRIPT);
  assert.deepStrictEqual(
    failureRows(['ok 1', 'FAIL test/a.test.js :: x', '  -> one', '\tthen two', 'ok 2', '  stray']),
    ['FAIL test/a.test.js :: x', '  -> one', '\tthen two'],
  );
  assert.deepStrictEqual(failureRows(['ok 1', 'ok 2']), []);
  assert.deepStrictEqual(failureRows(['ok 1', '  -> orphan continuation', 'ok 2']), []);
});

const OVER_CAP_FAILS = 2100;

test('keep: an over-cap failing section is CUT, and what survives is its EARLIEST rows', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('Failed tests:');",
        `for (let i = 0; i < ${OVER_CAP_FAILS}; i += 1) console.log(' ✖ fail-row-' + i + ' (1.0ms)');`,
        `console.log('TOTALS: 5 pass, ${OVER_CAP_FAILS} fail, ${OVER_CAP_FAILS + 5} tests');`,
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved, so there is no reduction to judge');
    const rows = keptIndices(r.kept, /^ *✖ fail-row-(\d+) \(/gm);
    assert.strictEqual(rows.length, 1999,
      `nothing but this cap bounds the dump an agent reads after a red: ${OVER_CAP_FAILS} failing `
      + 'rows must come out at the 2000-line cap less the `Failed tests:` header that shares it, '
      + `got ${rows.length}`);
    assert.strictEqual(rows[0], 0,
      'the first failing row was cut away: the head is the half a reader opens the file for');
    assert.strictEqual(rows[rows.length - 1], 1998,
      'the surviving rows are not the LEADING ones, so this reduction is a tail or a middle');
    assert.match(r.kept, /^## \(\d+ further failure lines dropped\)$/m,
      'the section was cut without saying so, which reads as a complete failure list');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const OVER_CAP_DIAG = 500;

test('keep: an over-cap diagnostics section keeps BOTH ends and drops its middle', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        `for (let i = 0; i < ${OVER_CAP_DIAG}; i += 1) console.log('diag-' + i + '-end');`,
        "console.log('Failed tests:');",
        "console.log(' ✖ the failing subtest (1.3ms)');",
        "console.log('TOTALS: 5 pass, 1 fail, 6 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved, so there is no reduction to judge');
    const diag = keptIndices(r.kept, /^diag-(\d+)-end$/gm);
    assert.strictEqual(diag.length, 400,
      `${OVER_CAP_DIAG} diagnostic lines must come out at the 400-line cap, got ${diag.length}`);
    assert.strictEqual(diag[0], 0,
      'the opening diagnostics were cut, where the run announces what it is doing');
    assert.strictEqual(diag[199], 199, 'the kept head is not the first half of the cap');
    assert.strictEqual(diag[200], 300,
      'the drop did not land in the MIDDLE: this reduction kept a contiguous run, not both ends');
    assert.strictEqual(diag[399], 499,
      'the closing diagnostics were cut, which is where the summary and the escapes sit');
    assert.match(r.kept, /^## \(100 diagnostic lines dropped\)$/m,
      'the section was cut without saying so, or it said the wrong count');
    assert.match(r.kept, /^ *✖ the failing subtest \(1\.3ms\)$/m,
      'the diagnostics cap reached the failing rows, which are buffered apart from it');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const OVER_CAP_RAW = 500;

test('keep: an over-cap raw fallback keeps the LATEST lines, never the opening ones', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        `for (let i = 0; i < ${OVER_CAP_RAW}; i += 1) console.log('raw-' + i + '-end');`,
        "console.log('TOTALS: 5 pass, 1 fail, 6 tests');",
      ].join('\n'),
      exit: 1,
    });
    const r = await run(root, '{}');
    assert.ok(r.kept !== null, 'ENTER: nothing was preserved, so there is no reduction to judge');
    assert.match(r.kept, /raw tail follows/, 'ENTER: this is not the raw-fallback arm');
    const raw = keptIndices(r.kept, /^raw-(\d+)-end$/gm);
    assert.ok(raw.length <= 400,
      `${OVER_CAP_RAW} unrecognised lines must come out at or under the 400-line cap, got ${raw.length}`);
    assert.strictEqual(raw[raw.length - 1], OVER_CAP_RAW - 1,
      'the final lines were cut: an unrecognised reporter describes its failure at the END');
    assert.ok(raw[0] >= 100,
      `the EARLIEST lines were the ones kept, so this is a head cut: kept from raw-${raw[0]}-end`);
    assert.strictEqual(raw[raw.length - 1] - raw[0], raw.length - 1,
      'the kept lines are not one contiguous run, so this reduction dropped a middle');
    assert.match(r.kept, /^## \(\d+ earlier lines dropped\)$/m,
      'the tail was cut without saying so, which reads as the whole of the run');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('the runner\'s stdout is never forwarded — the seat gets one stderr line', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, {
      body: [
        "console.log('a'.repeat(500));",
        "console.log('TOTALS: 2 pass, 0 fail, 2 tests');",
      ].join('\n'),
      exit: 0,
    });
    const r = await run(root, '{}');
    assert.strictEqual(r.stdout, '', 'forwarding the runner\'s stdout would blow the def\'s maxBytes');
    assertDigest(r.digest, `[${path.basename(root)}] 2/2 green (${WALL})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const SCRIPT_TEXT = fs.readFileSync(SCRIPT, 'utf8');

function listFromScript(name) {
  const m = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(SCRIPT_TEXT);
  assert.ok(m, `${name} is not a literal array in the shipped bin — the fixture cannot read it`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

const OWN_SCANNERS = listFromScript('OWN_SCANNERS');
const LOCK_BOUND = listFromScript('LOCK_BOUND');

test('own scope runs the CHANGELOG section ratchet', () => {
  assert.ok(OWN_SCANNERS.includes('test/changelog-section-ratchet.test.js'),
    'every branch edits CHANGELOG.md, so the section ratchet must run in own scope');
});

function git(root, ...args) {
  execFileSync('git', [
    '-C', root,
    '-c', 'user.email=t@t', '-c', 'user.name=t',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
}

function put(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

const EMPTY_TEST = "require('node:test').test('x', () => {});\n";

test('a HEAD that moves while the runner queues is named on the digest', ahead(async () => {
  const root = mkRoot();
  try {
    const commit = "require('child_process').execFileSync('git', ['-C', process.cwd(), '-c', 'user.email=t@t',"
      + " '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'moved'],"
      + " { stdio: 'ignore' });";
    writeStub(root, { body: `${commit} console.log('TOTALS: 1 pass, 0 fail, 1 tests');`, exit: 0 });
    git(root, 'init', '-q', '-b', 'master');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    const r = await run(root, '{}');
    const moved = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
    assert.strictEqual(r.code, 0, `ENTER: the run must have succeeded, got: ${r.digest}`);
    assertDigest(r.digest, `[${path.basename(root)}] 1/1 green (${WALL}) (HEAD moved to ${moved.slice(0, 9)}`
      + ' during the queue; the suite measured the tree at its start)',
      'a digest read against a HEAD that moved under it must say so');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

function mkBranchRepo(root, { extraOnMaster = {}, onBranch = () => {}, stub = {} } = {}) {
  writeStub(root, { body: stub.body || "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: stub.exit ?? 0 });
  git(root, 'init', '-q', '-b', 'master');
  for (const s of OWN_SCANNERS) put(root, s, EMPTY_TEST);
  for (const [rel, body] of Object.entries(extraOnMaster)) put(root, rel, body);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-q', '-b', 'feature');
  onBranch({ put: (rel, body) => put(root, rel, body), git: (...a) => git(root, ...a) });
}

test('scope: the default passes NO positional args — today\'s full run, byte for byte', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, { onBranch: ({ put: p }) => p('test/alpha.test.js', `${EMPTY_TEST}// edited\n`) });
    await run(root, '{}');
    const rec = stubRecord(root);
    assert.deepStrictEqual(rec.argv, ['--reporter=dot'],
      'a default-scope run must still sweep: one positional arg turns off the suite lock');
    assert.strictEqual(rec.lock, null, 'and it must not set the force-lock override');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: the argv is exactly changed ∪ by-subject ∪ scanners, and nothing else', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'test/alpha.test.js': EMPTY_TEST,
        'test/deleted.test.js': EMPTY_TEST,
        'test/unrelated.test.js': EMPTY_TEST,
        'test/widget-require.test.js': `${EMPTY_TEST}require('../lib/widget');\n`,
        'cli/test/nested.test.js': `${EMPTY_TEST}require('../src/nested');\n`,
        'cli/src/nested.js': 'module.exports = 5;\n',
        'test/shape.test.js': `${EMPTY_TEST}const SUBJECT = 'renderer/renderer.js';\n`,
        'test/fixtures/decoy.test.js': `${EMPTY_TEST}require('../../lib/widget');\n`,
        'lib/widget.js': 'module.exports = 1;\n',
        'renderer/renderer.js': 'module.exports = 2;\n',
      },
      onBranch: ({ put: p, git: g }) => {
        p('test/alpha.test.js', `${EMPTY_TEST}// edited on the branch\n`);
        p('lib/widget.js', 'module.exports = 3;\n');
        p('cli/src/nested.js', 'module.exports = 6;\n');
        p('renderer/renderer.js', 'module.exports = 4;\n');
        g('rm', '-q', 'test/deleted.test.js');
        g('add', '-A');
        g('commit', '-qm', 'branch work');
        p('test/untracked.test.js', EMPTY_TEST);
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(rec.argv.includes('test/widget-require.test.js'),
      'ENTER: the by-subject row is empty, so this asserts nothing about subject selection');
    assert.ok(rec.argv.includes('test/shape.test.js'),
      'ENTER: the literal-path row is empty, so the source-shape tests would go unrun');
    assert.ok(rec.argv.includes('cli/test/nested.test.js'),
      'a require target resolves against the TEST\'s own directory: every cli test reaches its '
      + 'subject as `../src/x`, so a repo-relative stem match selects none of them');
    assert.deepStrictEqual(rec.argv, [
      '--reporter=dot',
      'test/alpha.test.js',
      'test/untracked.test.js',
      'cli/test/nested.test.js',
      'test/shape.test.js',
      'test/widget-require.test.js',
      ...OWN_SCANNERS,
    ], 'the selected set is the union in changed → by-subject → scanners order, with no duplicates');
    assert.ok(!rec.argv.includes('test/unrelated.test.js'),
      'a test that names neither a changed module nor the tree is not the branch\'s to run');
    assert.ok(!rec.argv.includes('test/fixtures/decoy.test.js'),
      'a hit inside a fixture directory is a fixture, not a test file');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 5} files: `
      + '2 changed, 3 by subject, ' + `${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a test file the branch DELETED is not handed to the runner', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: { 'test/deleted.test.js': EMPTY_TEST },
      onBranch: ({ git: g }) => {
        g('rm', '-q', 'test/deleted.test.js');
        g('commit', '-qm', 'drop a test');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.ok(!rec.argv.includes('test/deleted.test.js'),
      'the deletion is in the branch diff, but run-tests.js refuses a whole run over a missing path');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length} files: `
      + `0 changed, 0 by subject, ${OWN_SCANNERS.length} scanners`,
      'a branch with changes but an empty computed set still reports the scanner floor it ran');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a fixture test file the branch ADDS is a subject, never a test to run', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      onBranch: ({ put: p, git: g }) => {
        p('test/fixtures/x/bad.test.js', "throw new Error('fixture ran');\n");
        p('test/reads-fixture.test.js',
          `${EMPTY_TEST}fs.readFileSync(path.join(__dirname, './fixtures/x/bad.test.js'), 'utf8');\n`);
        g('add', '-A');
        g('commit', '-qm', 'add a fixture and its reader');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.deepStrictEqual(rec.argv, [
      '--reporter=dot',
      'test/reads-fixture.test.js',
      ...OWN_SCANNERS,
    ], 'the reader is selected and the fixture it reads is not handed to the runner');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
      + `1 changed, 0 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a fixture test file the branch EDITS selects its reader by subject', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'test/fixtures/x/bad.test.js': "throw new Error('fixture ran');\n",
        'test/reads-fixture.test.js':
          `${EMPTY_TEST}fs.readFileSync(path.join(__dirname, './fixtures/x/bad.test.js'), 'utf8');\n`,
      },
      onBranch: ({ put: p, git: g }) => {
        p('test/fixtures/x/bad.test.js', "throw new Error('fixture ran, edited');\n");
        g('commit', '-aqm', 'edit the fixture');
      },
    });
    await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'test/reads-fixture.test.js', ...OWN_SCANNERS],
      'the edited fixture is the reader\'s subject, not a test of its own');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: twelve long slow advisories keep the digest head and a bounded length', ahead(async () => {
  const root = mkRoot();
  try {
    const advisories = Array.from({ length: 12 }, (_, i) => `console.log(${JSON.stringify(
      `SLOW (advisory, unlocked run): ${9000 + i}ms ${`t${i} `.padEnd(150, 'x')}`)});`);
    mkBranchRepo(root, {
      stub: { body: [...advisories, "console.log('TOTALS: 12 pass, 0 fail, 12 tests');"].join('\n') },
      onBranch: ({ put: p, git: g }) => {
        p('test/alpha.test.js', EMPTY_TEST);
        g('add', '-A');
        g('commit', '-qm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    assert.strictEqual(r.code, 0);
    assert.ok(r.digest.startsWith(`[${path.basename(root)}] own: 12/12 green (`), r.digest.slice(0, 120));
    const i = r.digest.indexOf('SLOW(advisory)');
    assert.ok(i >= 0, r.digest.slice(0, 120));
    const advisory = r.digest.slice(i);
    assert.ok(advisory.length <= 300, `${advisory.length}: ${advisory}`);
    assert.strictEqual(r.digest.split('SLOW(advisory)').length - 1, 3);
    assert.ok(r.digest.endsWith('9002ms; +9 more'), r.digest.slice(-80));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const NON_JS_CASES = [
  {
    what: 'an exec definition',
    subject: 'resources/library/exec/x.json',
    master: '{"type":"shell"}\n',
    branch: '{"type":"shell","timeout_ms":1}\n',
    picks: 'test/names-exec.test.js',
    picksBody: `${EMPTY_TEST}const DEF = 'resources/library/exec/x.json';\n`,
    decoy: 'test/decoy-exec.test.js',
    decoyBody: `${EMPTY_TEST}require('../resources/library/exec/x');\n`,
  },
  {
    what: 'a prompt',
    subject: 'resources/library/prompts/system/x.md',
    master: '# one\n',
    branch: '# two\n',
    picks: 'test/names-prompt.test.js',
    picksBody: `${EMPTY_TEST}const P = 'resources/library/prompts/system/x.md';\n`,
    decoy: 'test/decoy-prompt.test.js',
    decoyBody: `${EMPTY_TEST}require('../resources/library/prompts/system/x');\n`,
  },
  {
    what: 'a JSON reached only by a relative require',
    subject: 'cli/src/data.json',
    master: '{"n":1}\n',
    branch: '{"n":2}\n',
    picks: 'cli/test/requires-json.test.js',
    picksBody: `${EMPTY_TEST}require('../src/data.json');\n`,
    decoy: 'cli/test/decoy-json.test.js',
    decoyBody: `${EMPTY_TEST}require('../src/data');\n`,
  },
];

for (const c of NON_JS_CASES) {
  test(`scope own: a branch changing only ${c.what} selects the test that names it`, ahead(async () => {
    const root = mkRoot();
    try {
      mkBranchRepo(root, {
        extraOnMaster: {
          [c.subject]: c.master,
          [c.picks]: c.picksBody,
          [c.decoy]: c.decoyBody,
          'test/unrelated.test.js': EMPTY_TEST,
        },
        onBranch: ({ put: p, git: g }) => {
          p(c.subject, c.branch);
          g('commit', '-aqm', 'branch work');
        },
      });
      const r = await run(root, '{"scope":"own"}');
      const rec = stubRecord(root);
      assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
      assert.ok(rec.argv.includes(c.picks),
        `${c.subject} is the only thing the branch changed and ${c.picks} names it: a subject set `
        + 'filtered to .js selects nothing here but scanners');
      assert.ok(!rec.argv.includes(c.decoy),
        `${c.decoy} reaches ${c.subject} only with the extension stripped, which is not a path: a `
        + 'non-.js subject carries no stem, so only its full rel may match');
      assert.ok(!rec.argv.includes('test/unrelated.test.js'),
        'a test that names neither the changed resource nor the tree is not the branch\'s to run');
      assertDigest(r.digest,
        `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
        + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

test('scope own: a root-level policy file is no subject — every branch edits CHANGELOG.md', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'CHANGELOG.md': '## Unreleased\n',
        'test/mentions-changelog.test.js':
          `${EMPTY_TEST}const F = 'CHANGELOG.md';\n`,
        'docs/guide.md': '# guide\n',
        'test/mentions-guide.test.js': `${EMPTY_TEST}const G = 'docs/guide.md';\n`,
      },
      onBranch: ({ put: p, git: g }) => {
        p('CHANGELOG.md', '## Unreleased\n- a bullet\n');
        p('docs/guide.md', '# guide\n\nmore\n');
        g('commit', '-aqm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(!rec.argv.includes('test/mentions-changelog.test.js'),
      'this repo\'s ticket flow REQUIRES a CHANGELOG.md edit, so a bare root-level name matched '
      + 'literally puts every test that mentions it — two of them heavy real-git suites — into '
      + 'every scoped run, which is the cost the scope exists to avoid');
    assert.ok(rec.argv.includes('test/mentions-guide.test.js'),
      'a non-.js subject inside a directory is still selected by its literal path: the exclusion '
      + 'is root-level bare names, not every non-.js file');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
      + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a test reading a changed source through path.join segments is selected by subject', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'renderer/app.js': 'module.exports = 1;\n',
        'test/joins-app.test.js': `${EMPTY_TEST}const P = path.join(ROOT, 'renderer',\n  "app.js");\n`,
        'test/joins-other.test.js': `${EMPTY_TEST}const P = path.join(ROOT, 'renderer', 'other.js');\n`,
      },
      onBranch: ({ put: p, git: g }) => {
        p('renderer/app.js', 'module.exports = 2;\n');
        g('commit', '-aqm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(rec.argv.includes('test/joins-app.test.js'),
      'the test names renderer/app.js only as consecutive path.join segments, and it is the test '
      + 'that reads the changed source');
    assert.ok(!rec.argv.includes('test/joins-other.test.js'),
      'a shared directory segment alone is not the changed file');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
      + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

for (const [changed, quoterSelected] of [['web-dist/index.html', false], ['renderer/index.html', true]]) {
  test(`scope own: ${changed} ${quoterSelected ? 'selects' : 'does not select'} a test quoting its bare basename`, ahead(async () => {
    const root = mkRoot();
    try {
      mkBranchRepo(root, {
        extraOnMaster: {
          'web-dist/index.html': '<p>built</p>\n',
          'renderer/index.html': '<p>source</p>\n',
          'test/quotes-index.test.js': `${EMPTY_TEST}const F = 'index.html';\n`,
          'test/names-changed.test.js': `${EMPTY_TEST}const P = '${changed}';\n`,
          'test/unrelated.test.js': EMPTY_TEST,
        },
        onBranch: ({ put: p, git: g }) => {
          p(changed, '<p>changed</p>\n');
          g('commit', '-aqm', 'branch work');
        },
      });
      const r = await run(root, '{"scope":"own"}');
      const rec = stubRecord(root);
      assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
      assert.ok(rec.argv.includes('test/names-changed.test.js'),
        `ENTER: a test naming ${changed} literally must be selected whatever the basename rule says`);
      assert.strictEqual(rec.argv.includes('test/quotes-index.test.js'), quoterSelected,
        quoterSelected
          ? 'renderer/index.html is a source file: a test quoting \'index.html\' may pin it through path.join'
          : 'web-dist/index.html is the build output and shares its basename with renderer/index.html: '
            + 'every build:web would pull each \'index.html\'-quoting test into own scope');
      assert.ok(!rec.argv.includes('test/unrelated.test.js'),
        'ENTER: the by-subject row would be non-empty for the wrong reason');
      const bySubject = quoterSelected ? 2 : 1;
      assertDigest(r.digest,
        `[${path.basename(root)}] own: 1/1 green (${WALL}) — `
        + `${OWN_SCANNERS.length + bySubject} files: 0 changed, ${bySubject} by subject, `
        + `${OWN_SCANNERS.length} scanners`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

test('scope own: a non-.js subject pinned through path.join segments is selected by its quoted file name', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'resources/x/thing.md': '# one\n',
        'test/pins-thing.test.js':
          `${EMPTY_TEST}const P = require('path').join(__dirname, '..', 'resources', 'x', 'thing.md');\n`,
        'test/bare-stem.test.js': `${EMPTY_TEST}const S = 'thing';\n`,
        'test/unrelated.test.js': EMPTY_TEST,
      },
      onBranch: ({ put: p, git: g }) => {
        p('resources/x/thing.md', '# two\n');
        g('commit', '-aqm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(rec.argv.includes('test/pins-thing.test.js'),
      'the test pins resources/x/thing.md through path.join segments, so the literal rel never '
      + 'appears in it: without the quoted-basename match the merge gate is the first run to see it');
    assert.ok(!rec.argv.includes('test/bare-stem.test.js'),
      'a bare stem is not a file name: only the quoted basename with its extension may match');
    assert.ok(!rec.argv.includes('test/unrelated.test.js'),
      'ENTER: the by-subject row would be non-empty for the wrong reason');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
      + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

for (const [changed, readers] of [
  ['docs/architecture.md', ['test/help-corpus.test.js', 'test/help-panel.test.js']],
  ['docs/recipes/r.md', ['test/help-corpus.test.js', 'test/help-panel.test.js']],
  ['docs/map/m.md', ['test/help-corpus.test.js', 'test/module-map-fresh.test.js']],
  ['docs/notes/n.md', ['test/help-corpus.test.js']],
  ['resources/x/thing.md', []],
]) {
  test(`scope own: a changed ${changed} selects the docs corpus tests that read its directory`, ahead(async () => {
    const root = mkRoot();
    try {
      mkBranchRepo(root, {
        extraOnMaster: {
          [changed]: '# one\n',
          'test/help-corpus.test.js': EMPTY_TEST,
          'test/help-panel.test.js': EMPTY_TEST,
          'test/module-map-fresh.test.js': EMPTY_TEST,
          'test/unrelated.test.js': EMPTY_TEST,
        },
        onBranch: ({ put: p, git: g }) => {
          p(changed, '# two\n');
          g('commit', '-aqm', 'branch work');
        },
      });
      const r = await run(root, '{"scope":"own"}');
      const rec = stubRecord(root);
      assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
      const corpus = ['test/help-corpus.test.js', 'test/help-panel.test.js', 'test/module-map-fresh.test.js'];
      assert.deepStrictEqual(corpus.filter((t) => rec.argv.includes(t)), readers);
      assert.ok(!rec.argv.includes('test/unrelated.test.js'));
      assertDigest(r.digest,
        `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + readers.length} files: `
        + `0 changed, ${readers.length} by subject, ${OWN_SCANNERS.length} scanners`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

test('scope own: a deleted docs/x.md still selects the docs corpus tests that read its directory', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'docs/x.md': '# one\n',
        'test/help-corpus.test.js': EMPTY_TEST,
        'test/help-panel.test.js': EMPTY_TEST,
        'test/module-map-fresh.test.js': EMPTY_TEST,
      },
      onBranch: ({ git: g }) => { g('rm', '-q', 'docs/x.md'); g('commit', '-qm', 'delete'); },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    const corpus = ['test/help-corpus.test.js', 'test/help-panel.test.js', 'test/module-map-fresh.test.js'];
    assert.deepStrictEqual(corpus.filter((t) => rec.argv.includes(t)), ['test/help-corpus.test.js', 'test/help-panel.test.js']);
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 2} files: `
      + `0 changed, 2 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

for (const [tree, changed, reader] of [
  ['test/', 'test/x.test.js', 'test/engine-isolation.test.js'],
  ['test/ and cli/test *.test.mjs, *.test.cjs', 'cli/test/x.test.mjs', 'test/clodex-run-tests-bin.test.js'],
  ['test/fixtures/', 'test/fixtures/new-dir/eval.js', 'test/fixtures-shape.test.js'],
  ['test/fixtures/', 'test/fixtures/top.json', 'test/fixtures-shape.test.js'],
  ['test/fixtures/assistant-feed', 'test/fixtures/assistant-feed/slugs/records/r.md', 'test/assistant-feed.test.js'],
  ['test/fixtures/assistant-records', 'test/fixtures/assistant-records/owed/records/r.md', 'test/assistant-card-owed.test.js'],
  ['test/fixtures/assistant-records', 'test/fixtures/assistant-records/avh/records/r.md', 'test/assistant-chat.test.js'],
  ['test/fixtures/assistant-records', 'test/fixtures/assistant-records/avh/records/s.md', 'test/assistant-context.test.js'],
  ['test/fixtures/task-ledger', 'test/fixtures/task-ledger/transcripts/t.jsonl', 'test/task-ledger.test.js'],
  ['test/fixtures/transcript-stats', 'test/fixtures/transcript-stats/t.jsonl', 'test/transcript-stats.test.js'],
  ['tracked *.js outside test/', 'renderer/lib/x.js', 'test/dm-store.test.js'],
  ['tracked *.js outside test/', 'plugins/p/engine.js', 'test/messages-live.test.js'],
  ['plugins/', 'plugins/p/manifest.json', 'test/plugin-loader.test.js'],
  ['plugins/', 'plugins/p/engine.js', 'test/plugin-kill-switch.test.js'],
  ['test/fixtures/split-states', 'test/fixtures/split-states/a.screen.txt', 'test/live-split.test.js'],
  ['test/fixtures/menu-states', 'test/fixtures/menu-states/a.screen.txt', 'test/menu-rows.test.js'],
  ['test/fixtures/status-states', 'test/fixtures/status-states/a.screen.txt', 'test/status-rows.test.js'],
  ['root *.js', 'skills-off.js', 'test/mcp-operator-only.test.js'],
  ['tracked *.js outside test/', 'cli/src/x.js', 'test/record-dropper-census.test.js'],
  ['tracked *.html, *.css, *.json, *.md, *.txt outside test/ and docs/', 'renderer/styles.css', 'test/plugin-core-innocence.test.js'],
  ['cli/', 'cli/bin/x.js', 'test/box-offer-ipc.test.js'],
  ['cli/', 'cli/src/x.js', 'cli/test/load-smoke.test.js'],
  ['renderer/', 'renderer/lib/x.js', 'test/renderer-event-arity.test.js'],
  ['plugins/', 'plugins/browser/manifest.json', 'test/plugin-style.test.js'],
  ['resources/library/agents', 'resources/library/agents/a.md', 'test/library-agents-seed.test.js'],
  ['resources/library/kits', 'resources/library/kits/k/kit.json', 'test/team-kits.test.js'],
  ['resources/library/templates', 'resources/library/templates/t.json', 'test/shipped-templates-model.test.js'],
  ['docs/ *.md', 'docs/notes/n.md', 'test/help-corpus.test.js'],
  ['docs/ and docs/recipes *.md', 'docs/recipes/r.md', 'test/help-panel.test.js'],
  ['docs/map *.md', 'docs/map/m.md', 'test/module-map-fresh.test.js'],
]) {
  test(`ownTreeReaders: a changed ${changed} under ${tree} selects ${reader}`, () => {
    const { OWN_TREE_READERS, ownTreeReaders } = require(SCRIPT);
    const row = OWN_TREE_READERS.find(([t]) => t === tree);
    assert.ok(row, `ENTER: no ${tree} row in OWN_TREE_READERS`);
    assert.ok(row[1](changed), `${changed} must be under ${tree}`);
    assert.ok(ownTreeReaders(changed).includes(reader));
  });
}

test('ownTreeReaders: a file outside every tree selects none of them, and a scanner is never repeated', () => {
  const { ownTreeReaders } = require(SCRIPT);
  for (const rel of ['CHANGELOG.md', 'build/icon.png', 'docs/img/a.png', 'lib/notes.bin']) {
    assert.deepStrictEqual(ownTreeReaders(rel), [], rel);
  }
  assert.ok(ownTreeReaders('cli/src/x.js').length > 0, 'ENTER: a tracked .js outside test/ selects tree readers');
  assert.ok(ownTreeReaders('test/x.test.mjs').includes('test/clodex-run-tests-bin.test.js'), 'ENTER: a pool .test.mjs selects the bin test');
  assert.ok(!ownTreeReaders('test/fixtures/x.test.mjs').includes('test/clodex-run-tests-bin.test.js'),
    'a fixture .test.mjs is not in the pool the bin test checks');
  assert.deepStrictEqual(ownTreeReaders('resources/library/kits/k/kit.json').filter((t) => OWN_SCANNERS.includes(t)), [],
    'test/prompt-ratchet.test.js scans the kits and already runs as a scanner');
});

for (const [label, change] of [
  ['edited', ({ put: p, git: g }) => { p('test/x.test.js', `${EMPTY_TEST}// edited\n`); g('commit', '-aqm', 'edit'); }],
  ['deleted', ({ git: g }) => { g('rm', '-q', 'test/x.test.js'); g('commit', '-qm', 'delete'); }],
]) {
  test(`scope own: a ${label} test/x.test.js selects test/engine-isolation.test.js, which scans every test file`, ahead(async () => {
    const root = mkRoot();
    try {
      mkBranchRepo(root, {
        extraOnMaster: {
          'test/x.test.js': EMPTY_TEST,
          'test/engine-isolation.test.js': EMPTY_TEST,
          'test/unrelated.test.js': EMPTY_TEST,
        },
        onBranch: change,
      });
      const r = await run(root, '{"scope":"own"}');
      const rec = stubRecord(root);
      assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
      const own = label === 'edited' ? ['test/x.test.js'] : [];
      assert.deepStrictEqual(rec.argv, ['--reporter=dot', ...own, 'test/engine-isolation.test.js', ...OWN_SCANNERS]);
      assertDigest(r.digest,
        `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + own.length + 1} files: `
        + `${own.length} changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

const LOOP_VERIFY_SPLIT = [
  'test/ticket-loop-verify-box-bypass.test.js',
  'test/ticket-loop-verify-box-cancel.test.js',
  'test/ticket-loop-verify-box-gate.test.js',
  'test/ticket-loop-verify-box-queue.test.js',
  'test/ticket-loop-verify-box-retry.test.js',
  'test/ticket-loop-verify-close-out.test.js',
  'test/ticket-loop-verify-escalation.test.js',
  'test/ticket-loop-verify-rejection.test.js',
  'test/ticket-loop-verify-review-diff.test.js',
  'test/ticket-loop-verify-staging-spawn.test.js',
  'test/ticket-loop-verify-stall-hold.test.js',
  'test/ticket-loop-verify-suite-runner.test.js',
  'test/ticket-loop-verify-suite-verdict.test.js',
];

for (const changed of ['team-tickets.js', 'session-manager.js', 'suite-client.js']) {
  test(`scope own: a changed ${changed} selects all 13 ticket-loop-verify files, whose requires sit in a helper the pool never reads`, ahead(async () => {
    const root = mkRoot();
    try {
      mkBranchRepo(root, {
        extraOnMaster: {
          [changed]: 'module.exports = 1;\n',
          ...Object.fromEntries([...LOOP_VERIFY_SPLIT, 'test/unrelated.test.js'].map((t) => [t, EMPTY_TEST])),
        },
        onBranch: ({ put: p, git: g }) => { p(changed, 'module.exports = 2;\n'); g('commit', '-aqm', 'edit'); },
      });
      await run(root, '{"scope":"own"}');
      const rec = stubRecord(root);
      assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
      assert.deepStrictEqual(rec.argv, ['--reporter=dot', ...LOOP_VERIFY_SPLIT, ...OWN_SCANNERS]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }));
}

test('scope own: a file moved from renderer/ to plugins/ selects the readers of both trees', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'renderer/a.js': 'module.exports = 1;\n',
        'test/renderer-event-arity.test.js': EMPTY_TEST,
        'test/plugin-style.test.js': EMPTY_TEST,
      },
      onBranch: ({ put: p, git: g }) => {
        p('plugins/x/a.js', 'module.exports = 1;\n');
        g('rm', '-q', 'renderer/a.js');
        g('add', '-A');
        g('commit', '-qm', 'move');
      },
    });
    await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(rec.argv.includes('test/plugin-style.test.js'), 'ENTER: the new path selected its tree');
    assert.ok(rec.argv.includes('test/renderer-event-arity.test.js'),
      'a rename lists only the new path unless --no-renames, so the tree the file left would select nothing');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a changed file outside every tree selects no tree reader', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'build/icon.png': 'a\n',
        'test/engine-isolation.test.js': EMPTY_TEST,
        'test/help-corpus.test.js': EMPTY_TEST,
        'test/mcp-operator-only.test.js': EMPTY_TEST,
      },
      onBranch: ({ put: p, git: g }) => { p('build/icon.png', 'b\n'); g('commit', '-aqm', 'edit'); },
    });
    await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.deepStrictEqual(rec.argv, ['--reporter=dot', ...OWN_SCANNERS]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a subject reached only through a quoted relative path outside require()', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'cli/src/tool.js': 'module.exports = 1;\n',
        'cli/test/spawns-tool.test.js':
          `${EMPTY_TEST}spawnSync(process.execPath, ['../src/tool.js']);\n`,
        'test/unrelated.test.js': EMPTY_TEST,
      },
      onBranch: ({ put: p, git: g }) => {
        p('cli/src/tool.js', 'module.exports = 2;\n');
        g('commit', '-aqm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran, so there is no selection to judge');
    assert.ok(rec.argv.includes('cli/test/spawns-tool.test.js'),
      'the test names its subject in a spawn argv, not a require, and `cli/src/tool.js` never '
      + 'appears literally in it: anchoring the relative-path rule to `require(` loses this row');
    assert.ok(!rec.argv.includes('test/unrelated.test.js'),
      'ENTER: the by-subject row would be non-empty for the wrong reason');
    assertDigest(r.digest,
      `[${path.basename(root)}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
      + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: no `master` branch refuses by name, runner never spawned', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    git(root, 'init', '-q', '-b', 'main');
    put(root, 'lib/widget.js', 'module.exports = 1;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    const r = await run(root, '{"scope":"own"}');
    assert.strictEqual(r.code, 1, 'nothing was measured, so this is not a green');
    assert.strictEqual(
      r.digest,
      `[${path.basename(root)}] own: nothing measured — \`master\` does not resolve in ${root}`,
    );
    assert.strictEqual(stubRecord(root), null,
      'with no base to diff against, a run would select the scanner floor and report a green');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a branch sharing no history with master refuses, runner never spawned', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    git(root, 'init', '-q', '-b', 'master');
    put(root, 'lib/widget.js', 'module.exports = 1;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    git(root, 'checkout', '-q', '--orphan', 'feature');
    put(root, 'lib/widget.js', 'module.exports = 2;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'unrelated root');
    const shared = (() => {
      try {
        return execFileSync('git', ['-C', root, 'merge-base', 'master', 'HEAD'],
          { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch { return ''; }
    })();
    assert.strictEqual(shared, '',
      'ENTER: the two histories DO share a commit, so this fixture is not the no-merge-base case');
    const r = await run(root, '{"scope":"own"}');
    assert.strictEqual(r.code, 1, 'nothing was measured, so this is not a green');
    assert.strictEqual(
      r.digest,
      `[${path.basename(root)}] own: nothing measured — no merge base between \`master\` and HEAD`,
    );
    assert.strictEqual(stubRecord(root), null,
      'without a merge base the branch diff is the whole history, which is not this branch\'s work');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a branch equal to master with a clean tree refuses, runner never spawned', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root);
    const r = await run(root, '{"scope":"own"}');
    assert.strictEqual(r.code, 1, 'nothing was measured, so this is not a green');
    assert.strictEqual(
      r.digest,
      `[${path.basename(root)}] own: nothing to compare — branch equals master and the tree is clean`,
    );
    assert.strictEqual(stubRecord(root), null,
      'the runner must not run at all: a scoped run over an empty set would report a green');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: CLODEX_TEST_LOCK is set only when the set reaches a port-binding file', ahead(async () => {
  const portBound = LOCK_BOUND[0];
  const clean = mkRoot();
  try {
    mkBranchRepo(clean, {
      extraOnMaster: { 'test/alpha.test.js': EMPTY_TEST },
      onBranch: ({ put: p, git: g }) => {
        p('test/alpha.test.js', `${EMPTY_TEST}// edited\n`);
        g('commit', '-aqm', 'branch work');
      },
    });
    await run(clean, '{"scope":"own"}');
    const rec = stubRecord(clean);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.strictEqual(rec.lock, null,
      'a set that binds no real port must skip the box-wide mutex — that is the whole point of own');
  } finally { fs.rmSync(clean, { recursive: true, force: true }); }

  const bound = mkRoot();
  try {
    mkBranchRepo(bound, {
      extraOnMaster: { [portBound]: EMPTY_TEST },
      onBranch: ({ put: p, git: g }) => {
        p(portBound, `${EMPTY_TEST}// edited\n`);
        g('commit', '-aqm', 'branch work');
      },
    });
    await run(bound, '{"scope":"own"}');
    const rec = stubRecord(bound);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.ok(rec.argv.includes(portBound), `ENTER: ${portBound} was not selected at all`);
    assert.strictEqual(rec.lock, '1',
      `${portBound} binds a real port, so this run must serialize like a full one or both deadlock`);
  } finally { fs.rmSync(bound, { recursive: true, force: true }); }
}));

test('scope own: the slow gate is advisory only for an own run that took no lock', ahead(async () => {
  const unlocked = mkRoot();
  try {
    mkBranchRepo(unlocked, {
      extraOnMaster: { 'test/alpha.test.js': EMPTY_TEST },
      onBranch: ({ put: p, git: g }) => {
        p('test/alpha.test.js', `${EMPTY_TEST}// edited\n`);
        g('commit', '-aqm', 'branch work');
      },
    });
    await run(unlocked, '{"scope":"own"}');
    const rec = stubRecord(unlocked);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.strictEqual(rec.advisory, '1',
      'an own run takes no suite lock, so it overlaps the merge gate and an in-memory test can '
      + 'balloon past six seconds on load — failing the hand over a green suite');
  } finally { fs.rmSync(unlocked, { recursive: true, force: true }); }

  const locked = mkRoot();
  try {
    const portBound = LOCK_BOUND[0];
    mkBranchRepo(locked, {
      extraOnMaster: { [portBound]: EMPTY_TEST },
      onBranch: ({ put: p, git: g }) => {
        p(portBound, `${EMPTY_TEST}// edited\n`);
        g('commit', '-aqm', 'branch work');
      },
    });
    await run(locked, '{"scope":"own"}', { env: { CLODEX_TEST_SLOW_ADVISORY: '1' } });
    const rec = stubRecord(locked);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.strictEqual(rec.lock, '1', 'ENTER: this set must have taken the lock');
    assert.strictEqual(rec.advisory, null,
      'a locked own run has the box to itself, so its timings are real and an inherited value must '
      + 'not soften the bar');
  } finally { fs.rmSync(locked, { recursive: true, force: true }); }

  const full = mkRoot();
  try {
    writeStub(full, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    await run(full, '{}', { env: { CLODEX_TEST_SLOW_ADVISORY: '1' } });
    const rec = stubRecord(full);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.strictEqual(rec.advisory, null,
      'the full run IS the merge gate; an inherited value reaching it disarms the six-second bar '
      + 'for the only run that enforces it');
  } finally { fs.rmSync(full, { recursive: true, force: true }); }
}));

const MARKER = 'MEASURED-COPY-RAN';

function writeMeasuredWrapper(root, bytes) {
  const dir = path.join(root, 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'clodex-run-tests.js'), bytes);
}

const DIFFERING_WRAPPER = [
  "'use strict';",
  "const fs = require('fs');",
  "let raw = '';",
  'try { raw = fs.readFileSync(0, \'utf8\'); } catch {}',
  "let scope = '(none)';",
  'try { scope = JSON.parse(raw).scope; } catch {}',
  `process.stderr.write('${MARKER} scope=' + scope + '\\n');`,
  'process.exit(3);',
  '',
].join('\n');

test('re-exec: a measured tree whose wrapper differs produces the digest itself', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    writeMeasuredWrapper(root, DIFFERING_WRAPPER);
    const r = await run(root, '{}');
    assert.ok(r.stderr.includes(MARKER),
      'the measured tree\'s own wrapper must be the one that emits the digest, or a branch that '
      + 'changes the wrapper is measured by the copy it replaced');
    assert.strictEqual(r.code, 3, 'the child\'s exit status is the run\'s status');
    assert.strictEqual(stubRecord(root), null,
      'the outer wrapper must hand the run over, not spawn the runner itself as well');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('re-exec: a byte-identical measured wrapper costs no extra process', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    writeMeasuredWrapper(root, fs.readFileSync(SCRIPT));
    const r = await run(root, '{}');
    assertDigest(r.digest, `[${path.basename(root)}] 1/1 green (${WALL})`);
    assert.strictEqual(r.code, 0);
    const rec = stubRecord(root);
    assert.ok(rec, 'ENTER: the runner never ran');
    assert.strictEqual(rec.reexec, null,
      'every ticket that does not touch the wrapper hits this path — spawning a second node here '
      + 'would tax every scoped run for nothing');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('re-exec: CLODEX_RUN_TESTS_REEXEC=1 stops the handover, so a child never recurses', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    writeMeasuredWrapper(root, DIFFERING_WRAPPER);
    const r = await run(root, '{}', { env: { CLODEX_RUN_TESTS_REEXEC: '1' } });
    assert.ok(!r.stderr.includes(MARKER),
      'a child that re-execs again is an unbounded chain of node processes');
    assertDigest(r.digest, `[${path.basename(root)}] 1/1 green (${WALL})`);
    assert.strictEqual(r.code, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('re-exec: a SIGNAL-KILLED measured wrapper still produces a digest line', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    writeMeasuredWrapper(root, "'use strict';\nprocess.kill(process.pid, 'SIGKILL');\n");
    const r = await run(root, '{}');
    assert.strictEqual(r.code, 1, 'a handover that died is a failed run, not a green one');
    assert.strictEqual(r.digest,
      `[${path.basename(root)}] own: re-exec of ${path.join(root, 'scripts', 'clodex-run-tests.js')}`
      + ' failed: killed by SIGKILL',
      'the seat reads the LAST stderr line as its whole result, and a killed child wrote none of '
      + 'its own — exiting on a null status without a line leaves the run reporting nothing at all');
    assert.strictEqual(stubRecord(root), null, 'and the outer wrapper did not run the runner either');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('re-exec: the stdin payload reaches the measured wrapper intact', ahead(async () => {
  const root = mkRoot();
  try {
    writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
    writeMeasuredWrapper(root, DIFFERING_WRAPPER);
    const r = await run(root, '{"scope":"own"}');
    assert.ok(r.stderr.includes(`${MARKER} scope=own`),
      'stdin is read once and consumed — the child gets no payload at all unless the bytes already '
      + `read are handed to it, got: ${r.stderr.trim()}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('OWN_SCANNERS and LOCK_BOUND name files that exist in THIS repo', () => {
  const repo = path.join(__dirname, '..');
  assert.ok(OWN_SCANNERS.length >= 12, `the scanner list collapsed to ${OWN_SCANNERS.length}`);
  assert.ok(LOCK_BOUND.length >= 1, 'the port-binding list is empty, so no scoped run ever locks');
  for (const rel of [...OWN_SCANNERS, ...LOCK_BOUND]) {
    assert.ok(fs.existsSync(path.join(repo, rel)),
      `${rel} is listed in the shipped bin but no longer exists — every own run would refuse`);
  }
});

test('files: the argv is exactly the named files in order, duplicates collapsed, no subjects and no scanners', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: {
        'test/b.test.js': EMPTY_TEST,
        'test/a.test.js': `${EMPTY_TEST}require('../lib/widget');\n`,
        'lib/widget.js': 'module.exports = 1;\n',
        'pkg/test/c.test.cjs': EMPTY_TEST,
      },
      onBranch: ({ put: p }) => p('lib/widget.js', 'module.exports = 2;\n'),
    });
    const r = await run(root, JSON.stringify({ files: ['test/b.test.js', 'pkg/test/c.test.cjs', 'test/b.test.js'] }));
    const rec = stubRecord(root);
    assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
    assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'test/b.test.js', 'pkg/test/c.test.cjs']);
    assert.strictEqual(rec.lock, null);
    assert.strictEqual(rec.advisory, '1');
    assertDigest(r.digest, `[${path.basename(root)}] named: 2 files: 1/1 green (${WALL})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('files: a named LOCK_BOUND file takes the suite lock, as an own run reaching it does', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, { extraOnMaster: { [LOCK_BOUND[0]]: EMPTY_TEST } });
    const r = await run(root, JSON.stringify({ files: [LOCK_BOUND[0]] }));
    const rec = stubRecord(root);
    assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
    assert.deepStrictEqual([rec.argv, rec.lock, rec.advisory], [['--reporter=dot', LOCK_BOUND[0]], '1', null]);
    assertDigest(r.digest, `[${path.basename(root)}] named: 1 file: 1/1 green (${WALL})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

const NAMED_REFUSALS = [
  ['files with scope', { files: ['test/a.test.js'], scope: 'own' }, 'files replaces scope — drop "scope" "own"'],
  ['not an array', { files: 'test/a.test.js' }, 'files must be an array of test file paths — "test/a.test.js"'],
  ['an empty array', { files: [] }, 'files takes 1 to 20 paths — got 0'],
  ['21 paths', { files: Array.from({ length: 21 }, () => 'test/a.test.js') }, 'files takes 1 to 20 paths — got 21'],
  ['a non-string', { files: [7] }, 'files entries must be strings — 7'],
  ['an empty string', { files: [''] }, 'files entry must be 1 to 300 characters — ""'],
  ['301 characters', { files: [`test/${'x'.repeat(288)}.test.js`] }, `files entry must be 1 to 300 characters — "test/${'x'.repeat(75)}"`],
  ['a space', { files: ['test/a b.test.js'] }, 'files entry has whitespace or a control character — "test/a b.test.js"'],
  ['a control character', { files: ['test/a\u0007.test.js'] }, 'files entry has whitespace or a control character — "test/a\\u0007.test.js"'],
  ['a leading /', { files: ['/etc/a.test.js'] }, 'files entry must be repo-relative, not starting with / or - — "/etc/a.test.js"'],
  ['a leading -', { files: ['--require=x.test.js'] }, 'files entry must be repo-relative, not starting with / or - — "--require=x.test.js"'],
  ['a .. segment', { files: ['test/../a.test.js'] }, 'files entry has a .. segment — "test/../a.test.js"'],
  ['not a test file', { files: ['lib/widget.js'] }, 'files entry is not a test file (*.test.js, *.test.mjs, *.test.cjs outside fixture, dot and node_modules dirs) — "lib/widget.js"'],
  ['a fixture test file', { files: ['test/fixtures/f.test.js'] }, 'files entry is not a test file (*.test.js, *.test.mjs, *.test.cjs outside fixture, dot and node_modules dirs) — "test/fixtures/f.test.js"'],
];

test('files: each bad payload is a one-line refusal naming the value, and the runner never spawns', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, { extraOnMaster: { 'test/a.test.js': EMPTY_TEST, 'test/fixtures/f.test.js': EMPTY_TEST, 'lib/widget.js': '1;\n' } });
    for (const [name, payload, why] of NAMED_REFUSALS) {
      const r = await run(root, JSON.stringify(payload));
      assert.deepStrictEqual([r.code, r.digest, stubRecord(root)],
        [1, `[${path.basename(root)}] refused, nothing measured: ${why}`, null], name);
    }
    const missing = await run(root, JSON.stringify({ files: ['test/gone.test.js'] }));
    assert.deepStrictEqual([missing.code, missing.digest, stubRecord(root)],
      [1, `[${path.basename(root)}] refused, nothing measured: files entry does not exist in ${root} — "test/gone.test.js"`, null]);
    const ok = await run(root, JSON.stringify({ files: ['test/a.test.js'] }));
    assert.strictEqual(ok.code, 0, `ENTER: a good named payload on the same tree runs: ${ok.digest}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope own: a changed *.test.mjs in a nested test directory is in the changed set', ahead(async () => {
  const root = mkRoot();
  try {
    mkBranchRepo(root, {
      extraOnMaster: { 'a/b/test/x.test.mjs': 'export {};\n' },
      onBranch: ({ put: p, git: g }) => {
        p('a/b/test/x.test.mjs', 'export const edited = 1;\n');
        g('commit', '-aqm', 'branch work');
      },
    });
    const r = await run(root, '{"scope":"own"}');
    const rec = stubRecord(root);
    assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
    assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'a/b/test/x.test.mjs', ...OWN_SCANNERS]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('isPoolPath takes .test.js, .test.mjs and .test.cjs, and this repo\'s pool is unchanged by the two new ones', () => {
  const { isPoolPath, testPool, TEST_ROOTS } = require(SCRIPT);
  assert.deepStrictEqual(
    ['t/x.test.js', 't/x.test.mjs', 't/x.test.cjs', 't/x.test.ts', 't/x.mjs', 't/fixtures/x.test.mjs'].map(isPoolPath),
    [true, true, true, false, false, false],
  );
  const repo = path.join(__dirname, '..');
  const pool = testPool(repo);
  assert.ok(pool.includes('test/clodex-run-tests-bin.test.js'), 'ENTER: the pool walked this repo');
  const tracked = execFileSync('git', ['-C', repo, 'ls-files', '--', ...TEST_ROOTS], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' })
    .split('\n').filter((f) => /\.test\.[cm]js$/.test(f));
  assert.deepStrictEqual(tracked, [], 'a tracked .test.mjs/.test.cjs here would grow every own run\'s by-subject pool');
  assert.deepStrictEqual(pool.filter((f) => !f.endsWith('.test.js')), []);
});

const NESTED_ROOTS = JSON.stringify(['test', 'app/web/workshop/test']);

async function nestedOwn(tests, { changed = 'app/web/world/thing.mjs', roots = NESTED_ROOTS } = {}) {
  const root = mkRoot();
  mkBranchRepo(root, {
    extraOnMaster: {
      'app/web/world/thing.mjs': 'export const v = 1;\n',
      'app/web/world/thing.cjs': 'module.exports = 1;\n',
      'thing.mjs': 'export const r = 1;\n',
      'app/web/workshop/test/unrelated.test.mjs': 'export {};\n',
      ...tests,
    },
    onBranch: ({ put: p, git: g }) => {
      p(changed, '// edited on the branch\n');
      g('commit', '-aqm', 'branch work');
    },
  });
  const r = await run(root, '{"scope":"own"}', { env: { CLODEX_SUITE_TEST_ROOTS: roots } });
  const rec = stubRecord(root);
  fs.rmSync(root, { recursive: true, force: true });
  return { r, rec, leaf: path.basename(root) };
}

test('scope own: host roots reach a nested test root — the importing test is selected, its unrelated sibling is not', ahead(async () => {
  const { r, rec, leaf } = await nestedOwn({
    'app/web/workshop/test/thing.test.mjs': "import { v } from '../../world/thing.mjs';\nexport { v };\n",
  });
  assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
  assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'app/web/workshop/test/thing.test.mjs', ...OWN_SCANNERS]);
  assertDigest(r.digest,
    `[${leaf}] own: 1/1 green (${WALL}) — ${OWN_SCANNERS.length + 1} files: `
    + `0 changed, 1 by subject, ${OWN_SCANNERS.length} scanners`);
}));

test('scope own: with no host roots the same nested test is out of the pool, as before', ahead(async () => {
  const { rec } = await nestedOwn({
    'app/web/workshop/test/thing.test.mjs': "import { v } from '../../world/thing.mjs';\nexport { v };\n",
  }, { roots: '' });
  assert.ok(rec, 'ENTER: the runner never ran');
  assert.deepStrictEqual(rec.argv, ['--reporter=dot', ...OWN_SCANNERS]);
}));

for (const [form, changed, body] of [
  ['static import … from', 'app/web/world/thing.mjs', "import { v } from '../../world/thing.mjs';\n"],
  ['static import with double quotes', 'app/web/world/thing.mjs', 'import * as t from "../../world/thing.mjs";\n'],
  ['side-effect import', 'app/web/world/thing.mjs', "import '../../world/thing.mjs';\n"],
  ['dynamic import()', 'app/web/world/thing.mjs', "const t = await import('../../world/thing.mjs');\n"],
  ['require of a .cjs subject', 'app/web/world/thing.cjs', "const t = require('../../world/thing.cjs');\n"],
  ['root-level .mjs subject named literally', 'thing.mjs', "const p = new URL('thing.mjs', import.meta.url);\n"],
]) {
  test(`scope own: a nested-root test reaching its subject through ${form} is selected`, ahead(async () => {
    const { r, rec } = await nestedOwn({ 'app/web/workshop/test/reader.test.mjs': `${body}export {};\n` }, { changed });
    assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
    assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'app/web/workshop/test/reader.test.mjs', ...OWN_SCANNERS]);
  }));
}

test('scope own: a configured root missing from the measured tree is skipped silently', ahead(async () => {
  const { r, rec } = await nestedOwn({
    'app/web/workshop/test/thing.test.mjs': "import { v } from '../../world/thing.mjs';\nexport { v };\n",
  }, { roots: JSON.stringify(['nowhere/test', 'app/web/workshop/test']) });
  assert.ok(rec, `ENTER: the runner never ran: ${r.digest}`);
  assert.deepStrictEqual(rec.argv, ['--reporter=dot', 'app/web/workshop/test/thing.test.mjs', ...OWN_SCANNERS]);
}));

test('hostTestRoots: a host value is taken only when well formed, else the default roots', () => {
  const { hostTestRoots, TEST_ROOTS } = require(SCRIPT);
  assert.deepStrictEqual(TEST_ROOTS, ['test', 'cli/test']);
  for (const [raw, want] of [
    ['["app/web/test"]', ['app/web/test']],
    ['["test","cli/test","web/test"]', ['test', 'cli/test', 'web/test']],
    [undefined, ['test', 'cli/test']],
    ['', ['test', 'cli/test']],
    ['not json', ['test', 'cli/test']],
    ['"test"', ['test', 'cli/test']],
    ['[]', ['test', 'cli/test']],
    ['["../up"]', ['test', 'cli/test']],
    ['["/abs"]', ['test', 'cli/test']],
    ['["-x"]', ['test', 'cli/test']],
    ['[".git"]', ['test', 'cli/test']],
    ['["a b"]', ['test', 'cli/test']],
    ['[1]', ['test', 'cli/test']],
    ['["a","b","c","d","e","f","g","h","i"]', ['test', 'cli/test']],
  ]) assert.deepStrictEqual(hostTestRoots(raw), want, String(raw));
});

test('testPool: this repo\'s pool under explicit default roots equals its pool under no roots argument', () => {
  const { testPool } = require(SCRIPT);
  const repo = path.join(__dirname, '..');
  const pool = testPool(repo);
  assert.ok(pool.includes('test/clodex-run-tests-bin.test.js'), 'ENTER: the pool walked this repo');
  assert.deepStrictEqual(testPool(repo, ['test', 'cli/test']), pool);
});

function bareRepo(root, { withTest = false, extraOnMaster = {} } = {}) {
  writeStub(root, { body: "console.log('TOTALS: 1 pass, 0 fail, 1 tests');", exit: 0 });
  git(root, 'init', '-q', '-b', 'master');
  put(root, 'CONTRACT.md', 'v1\n');
  put(root, 'test/alpha.test.js', EMPTY_TEST);
  for (const [rel, body] of Object.entries(extraOnMaster)) put(root, rel, body);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-q', '-b', 'feature');
  put(root, 'CONTRACT.md', 'v2\n');
  if (withTest) put(root, 'test/alpha.test.js', `${EMPTY_TEST}// edited\n`);
  git(root, 'commit', '-aqm', 'branch work');
}

function ledgerRows(root) {
  const p = path.join(root, 'home', '.clodex', 'logs', 'suite-runs.jsonl');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

for (const [label, roots] of [['no team test roots', ''], ['team test roots set', '["test","app/test"]']]) {
  test(`scope own, ${label}: a branch selecting no test file spawns no runner and says so`, ahead(async () => {
    const hit = mkRoot();
    const empty = mkRoot();
    try {
      bareRepo(hit, { withTest: true });
      const h = await run(hit, '{"scope":"own"}', { env: { CLODEX_SUITE_TEST_ROOTS: roots } });
      assert.deepStrictEqual(stubRecord(hit) && stubRecord(hit).argv, ['--reporter=dot', 'test/alpha.test.js'],
        `ENTER: the same fixture with a changed test file runs exactly that file: ${h.digest}`);

      bareRepo(empty);
      const r = await run(empty, '{"scope":"own"}', { env: { CLODEX_SUITE_TEST_ROOTS: roots } });
      assert.strictEqual(stubRecord(empty), null, 'an empty own selection must never start the runner');
      assert.strictEqual(r.digest, `[${path.basename(empty)}] own: 0 test files selected for this branch (nothing run)`);
      assert.strictEqual(r.code, 0);
      const rows = ledgerRows(empty);
      assert.strictEqual(rows.length, 2, `one start and one end row: ${JSON.stringify(rows)}`);
      assert.deepStrictEqual(
        { phase: rows[0].phase, kind: rows[0].kind, scope: rows[0].scope, named: rows[0].named, where: rows[0].where, tree: rows[0].tree },
        { phase: 'start', kind: 'hand', scope: 'own', named: 0, where: 'none', tree: empty },
      );
      assert.deepStrictEqual(
        { phase: rows[1].phase, outcome: rows[1].outcome, pass: rows[1].pass, fail: rows[1].fail, tests: rows[1].tests, id: rows[1].id },
        { phase: 'end', outcome: 'pass', pass: 0, fail: 0, tests: 0, id: rows[0].id },
      );
    } finally {
      fs.rmSync(hit, { recursive: true, force: true });
      fs.rmSync(empty, { recursive: true, force: true });
    }
  }));
}

test('scope own: a branch selecting only a shape check runs that check and nothing else', ahead(async () => {
  const root = mkRoot();
  try {
    bareRepo(root, { extraOnMaster: { 'test/comment-ratchet.test.js': EMPTY_TEST } });
    const r = await run(root, '{"scope":"own"}');
    assert.deepStrictEqual(stubRecord(root) && stubRecord(root).argv, ['--reporter=dot', 'test/comment-ratchet.test.js'], r.digest);
    assertDigest(r.digest, `[${path.basename(root)}] own: 1/1 green (${WALL}) — 1 files: 0 changed, 0 by subject, 1 scanners`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

test('scope full: the branch that selects no own test still runs the whole suite', ahead(async () => {
  const root = mkRoot();
  try {
    bareRepo(root);
    const r = await run(root, '{"scope":"full"}');
    assert.deepStrictEqual(stubRecord(root) && stubRecord(root).argv, ['--reporter=dot'], r.digest);
    assertDigest(r.digest, `[${path.basename(root)}] 1/1 green (${WALL})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));

function runChannel(root, payload, reply = { run: 'refused', why: 'stub host' }) {
  const { spawn } = require('node:child_process');
  const home = path.join(root, 'home');
  const env = { ...process.env, HOME: home, CLODEX_HOME: path.join(home, '.clodex') };
  delete env.CLODEX_RUN_TESTS_REEXEC;
  delete env.CLODEX_SEAT_WRAP;
  delete env.CLODEX_SEAT_SANDBOXED;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    const asked = [];
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('message', (m) => {
      asked.push(m);
      child.send(reply);
    });
    child.on('close', (code) => {
      const lines = stderr.split('\n').filter((l) => l.trim());
      resolve({ code, asked, digest: lines.length ? lines[lines.length - 1] : '' });
    });
    child.stdin.end(payload);
  });
}

test('scope own on the runner path: an empty selection submits nothing to the host', ahead(async () => {
  const hit = mkRoot();
  const empty = mkRoot();
  try {
    bareRepo(hit, { withTest: true });
    const h = await runChannel(hit, '{"scope":"own"}');
    assert.deepStrictEqual(h.asked.map((m) => [m.op, m.scope, m.files]), [['suite', 'own', ['test/alpha.test.js']]],
      `ENTER: with a changed test file the bin asks the host for exactly that file: ${h.digest}`);

    bareRepo(empty);
    const r = await runChannel(empty, '{"scope":"own"}');
    assert.deepStrictEqual(r.asked, [], 'an empty own selection must never ask the host for a job');
    assert.strictEqual(r.digest, `[${path.basename(empty)}] own: 0 test files selected for this branch (nothing run)`);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(ledgerRows(empty)[0].named, 0);
  } finally {
    fs.rmSync(hit, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
}));

test('t2596: a run the host refuses for a waiting restart says it was not started and that the seat will be told', ahead(async () => {
  const root = mkRoot();
  try {
    bareRepo(root);
    const r = await runChannel(root, '{"scope":"full"}', { run: 'held' });
    assert.strictEqual(r.asked.length, 1, `ENTER: the bin asked the host: ${r.digest}`);
    assert.deepStrictEqual([r.code, r.digest],
      [1, `[${path.basename(root)}] not started, nothing measured: a restart is waiting on this host; you will be told when to run it again`]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}));
