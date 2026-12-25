'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { psBlocked, probePs, skipWithoutPs, SANDBOX_SKIP_REASON, SEAT_SANDBOX_ENV, PROBE_TIMEOUT_MS } = require('./lib/seat-sandbox');
const wrapMod = require('../exec-seat-wrap');
const runner = require('../scripts/run-tests');
const { seatWrapped, omittedNote } = require('../scripts/clodex-run-tests');

const ROOT = path.join(__dirname, '..');
const REASON = 'seat sandbox: ps cannot start';
const SIGNAL = { [SEAT_SANDBOX_ENV]: '1' };
const eperm = () => ({ error: Object.assign(new Error('spawnSync /bin/ps EPERM'), { code: 'EPERM' }), status: null, stderr: '' });
const enoent = () => ({ error: Object.assign(new Error('spawnSync /bin/ps ENOENT'), { code: 'ENOENT' }), status: null, stderr: '' });
const shellDenied = () => ({ error: null, status: 126, stderr: "/bin/sh: /bin/ps: Operation not permitted\n" });
const works = () => ({ error: null, status: 0, stdout: '123\n', stderr: '' });

test('one reason string, shared by the wrap module, the runner and the helper', () => {
  assert.deepStrictEqual([wrapMod.SANDBOX_SKIP_REASON, runner.SANDBOX_SKIP_REASON, SANDBOX_SKIP_REASON], [REASON, REASON, REASON]);
  assert.strictEqual(SEAT_SANDBOX_ENV, 'CLODEX_SEAT_SANDBOXED');
});

test('psBlocked: only the signal AND a permission-denied probe together say ps cannot run here', () => {
  const calls = [];
  const spy = (impl) => (...a) => { calls.push(a); return impl(); };
  assert.strictEqual(psBlocked({ env: SIGNAL, run: spy(eperm) }), true, 'signal + EPERM');
  assert.strictEqual(psBlocked({ env: SIGNAL, run: spy(shellDenied) }), true, 'signal + "Operation not permitted" on stderr');
  assert.strictEqual(psBlocked({ env: SIGNAL, run: spy(works) }), false, 'signal present, ps works: no skip');
  assert.strictEqual(psBlocked({ env: SIGNAL, run: spy(enoent) }), false, 'signal present, another failure: not the sandbox');
  assert.strictEqual(psBlocked({ env: {}, run: spy(eperm) }), false, 'ps fails without the signal: the test fails as before');
  assert.strictEqual(psBlocked({ env: { [SEAT_SANDBOX_ENV]: 'yes' }, run: spy(eperm) }), false, 'the signal is the literal 1');
  assert.strictEqual(calls.length, 4, 'the probe runs only when the signal is present');
  for (const [file, args, opts] of calls) {
    assert.deepStrictEqual([file, args.slice(0, 3), opts.timeout, opts.killSignal], ['/bin/ps', ['-o', 'pid=', '-p'], PROBE_TIMEOUT_MS, 'SIGKILL']);
  }
});

test('probePs on this box: ps starts, so an unwrapped run never skips', (t) => {
  if (skipWithoutPs(t)) return;
  assert.strictEqual(probePs(), false);
  assert.strictEqual(psBlocked({ env: SIGNAL }), false, 'ENTER: the signal alone, on a box where ps runs, skips nothing');
});

test('seatWrapped: the wrapped child learns it is sandboxed, an unwrapped child does not', () => {
  const wrap = { argv: ['/usr/bin/sandbox-exec', '-p', '(version 1)'], env: ['SECRET'] };
  const wrapped = seatWrapped(['node', 'x.js'], { CLODEX_SEAT_WRAP: JSON.stringify(wrap), SECRET: 's', KEEP: 'k' });
  assert.deepStrictEqual(wrapped, { argv: ['/usr/bin/sandbox-exec', '-p', '(version 1)', 'node', 'x.js'], env: { KEEP: 'k', CLODEX_SEAT_SANDBOXED: '1' } });
  assert.deepStrictEqual(seatWrapped(['node', 'x.js'], { KEEP: 'k' }), { argv: ['node', 'x.js'], env: { KEEP: 'k' } });
});

test('omittedNote: reads the OMIT lines into a count, the names and the no-runnable flag', () => {
  assert.deepStrictEqual(omittedNote('SKIPPED: 0\nTOTALS: 3 pass, 0 fail, 3 tests\n'), { count: 0, note: '', short: '', brief: '', names: '', none: false });
  const out = `OMITTED: 2 (${REASON})\nOMIT: test/a.test.js alpha one\nOMIT: test/b.test.js beta two\nTOTALS: 1 pass, 0 fail, 3 tests\n`;
  assert.deepStrictEqual(omittedNote(out), { count: 2, note: ', 2 omitted in the seat sandbox (ps cannot start): alpha one; beta two', short: ', 2 omitted in the seat sandbox', brief: ', 2 omitted (sandbox)', names: ' (ps cannot start): alpha one; beta two', none: false });
  assert.strictEqual(omittedNote(`${out}NO RUNNABLE TESTS: every selected test was omitted\n`).none, true);
});

test('test/skipped-tests.json never lists the sandbox reason', () => {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'skipped-tests.json'), 'utf8'));
  assert.ok(list.length > 0, 'ENTER: the list has entries');
  assert.deepStrictEqual(list.filter((e) => e.reason === REASON || /seat sandbox/.test(String(e.reason))), []);
});

const OMITS = `const { test } = require('node:test');
const fs = require('node:fs');
test('plain', () => { fs.writeFileSync('seen-env.txt', String(process.env.CLODEX_SEAT_SANDBOXED)); });
test('needs ps', (t) => { t.skip(${JSON.stringify(REASON)}); });
test('needs docker', (t) => { t.skip('needs docker'); });
`;
const ALL_OMITTED = `const { test } = require('node:test');
test('needs ps one', (t) => { t.skip(${JSON.stringify(REASON)}); });
test('needs ps two', (t) => { t.skip(${JSON.stringify(REASON)}); });
`;

function run(files, args = [], extra = {}) {
  const root = fs.realpathSync(mkTmpRoot('clx-sbx-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test'));
  for (const f of ['run-tests.js', 'test-escapes.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE|SEAT)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), ...args],
    { encoding: 'utf8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...extra } });
  const totalsLines = r.stdout.split('\n').filter((l) => /^TOTALS: /.test(l));
  const totals = totalsLines.length ? /^TOTALS: (\d+) pass, (\d+) fail, (\d+) tests$/.exec(totalsLines[totalsLines.length - 1]) : null;
  const seen = fs.existsSync(path.join(root, 'seen-env.txt')) ? fs.readFileSync(path.join(root, 'seen-env.txt'), 'utf8') : null;
  return { code: r.status, out: r.stdout, err: r.stderr, root, totals: totals ? totals.slice(1).map(Number) : null, seen };
}
const omitLines = (out) => out.split('\n').filter((l) => /^OMIT: /.test(l));

test('a named-file run under the signal passes it to its tests, names the omitted tests and stays green', () => {
  const r = run({ 'omits.test.js': OMITS }, ['omits.test.js'], SIGNAL);
  assert.strictEqual(r.seen, '1', 'ENTER: the test child saw the signal');
  assert.match(r.out, new RegExp(`^OMITTED: 1 \\(${REASON}\\)$`, 'm'));
  assert.deepStrictEqual(omitLines(r.out), ['OMIT: omits.test.js needs ps']);
  assert.match(r.out, /^SKIPPED: 2$/m, 'the plain skip count still counts every skip');
  assert.doesNotMatch(r.out, /NO RUNNABLE TESTS|SANDBOX SKIP —/);
  assert.deepStrictEqual([r.code, r.totals], [0, [1, 0, 3]]);
  assert.ok(r.out.indexOf('OMIT: ') < r.out.indexOf('TOTALS: '), 'the OMIT lines come before TOTALS');
});

test('a named-file run whose every test is omitted ends as no runnable tests, non-zero', () => {
  const r = run({ 'all.test.js': ALL_OMITTED }, ['all.test.js'], SIGNAL);
  assert.deepStrictEqual(omitLines(r.out), ['OMIT: all.test.js needs ps one', 'OMIT: all.test.js needs ps two']);
  assert.match(r.out, new RegExp(`^NO RUNNABLE TESTS: every selected test was omitted \\(${REASON}\\)`, 'm'));
  assert.deepStrictEqual([r.totals, r.code !== 0], [[0, 0, 2], true]);
});

test('a full run clears the signal for its children and fails on a sandbox-reason skip even when the list allows it', () => {
  const r = run({
    'omits.test.js': OMITS,
    'test/skipped-tests.json': [
      { file: 'omits.test.js', name: 'needs docker', reason: 'needs docker', when: 'a box with docker' },
      { file: 'omits.test.js', name: 'needs ps', reason: 'listed under another reason', when: 'a list entry by name cannot launder the sandbox skip' },
    ],
  }, [], SIGNAL);
  assert.strictEqual(r.seen, 'undefined', 'the sweep\'s test child did not see the signal');
  assert.deepStrictEqual(omitLines(r.out), ['OMIT: omits.test.js needs ps']);
  assert.match(r.out, /^SANDBOX SKIP — a full run never accepts/m);
  assert.match(r.out, /^UNLISTED SKIP: omits\.test\.js needs ps$/m);
  assert.match(r.out, /^✖ omits\.test\.js needs ps \(0ms\)$/m);
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(r.totals, [2, 1, 5], 'plain + the test-escapes.js container pass; 4 points + 1 unlisted; the docker skip is allowed, the sandbox skip is not even when listed by name');
});

test('a skipped-tests.json that lists the sandbox reason refuses the run', () => {
  const r = run({
    'omits.test.js': OMITS,
    'test/skipped-tests.json': [{ file: 'omits.test.js', name: 'needs ps', reason: REASON, when: 'never' }],
  }, ['omits.test.js']);
  assert.strictEqual(r.totals, null, 'no TOTALS line');
  assert.notStrictEqual(r.code, 0);
  assert.match(r.err, /skipped-tests\.json may not list "seat sandbox: ps cannot start"/);
});

const FAKE_SANDBOX = `const { spawnSync } = require('node:child_process');
const r = spawnSync(process.argv[2], process.argv.slice(3), { stdio: 'inherit', timeout: 30000, killSignal: 'SIGKILL' });
process.exit(r.status === null ? 1 : r.status);
`;

function runDigest(stubRunner, wrapped, payload = {}) {
  const root = fs.realpathSync(mkTmpRoot('clx-sbx-digest-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'stub.test.js'), '');
  fs.writeFileSync(path.join(root, 'fake-sandbox.js'), FAKE_SANDBOX);
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), stubRunner);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: path.join(root, 'home') };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE|SEAT)_/.test(k) || k === 'CLODEX_RUN_TESTS_REEXEC') delete env[k];
  if (wrapped) env.CLODEX_SEAT_WRAP = JSON.stringify({ argv: [process.execPath, path.join(root, 'fake-sandbox.js')], env: ['SECRET_TOKEN'] });
  env.SECRET_TOKEN = 'fake-secret';
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'clodex-run-tests.js')],
    { encoding: 'utf8', cwd: root, input: JSON.stringify({ files: ['test/stub.test.js'], ...payload }), timeout: 60000, killSignal: 'SIGKILL', env });
  const lines = String(r.stderr || '').split('\n').filter((l) => l.trim());
  const seen = fs.existsSync(path.join(root, 'stub-saw.json')) ? JSON.parse(fs.readFileSync(path.join(root, 'stub-saw.json'), 'utf8')) : null;
  return { status: r.status, digest: lines[lines.length - 1] || '', seen };
}

const stub = (lines) => [
  "const fs = require('node:fs');",
  "fs.writeFileSync('stub-saw.json', JSON.stringify({ sandboxed: process.env.CLODEX_SEAT_SANDBOXED || null, wrap: process.env.CLODEX_SEAT_WRAP || null, secret: process.env.SECRET_TOKEN || null }));",
  ...lines.map((l) => `console.log(${JSON.stringify(l)});`),
].join('\n');

test('clodex-run-tests: the wrapped runner carries the signal and the digest names the omitted tests', () => {
  const r = runDigest(stub([`OMITTED: 2 (${REASON})`, 'OMIT: test/a.test.js alpha one', 'OMIT: test/b.test.js beta two', 'SKIPPED: 2', 'TOTALS: 5 pass, 0 fail, 7 tests']), true);
  assert.deepStrictEqual(r.seen, { sandboxed: '1', wrap: null, secret: null });
  assert.strictEqual(r.status, 0);
  assert.match(r.digest, /5\/7 green \([^)]*\), 2 omitted in the seat sandbox \(ps cannot start\): alpha one; beta two/);
  assert.doesNotMatch(r.digest, /skipped/, 'the omitted tests are not counted a second time as plain skips');
});

test('clodex-run-tests: an unwrapped runner sees no signal and a plain digest', () => {
  const r = runDigest(stub(['SKIPPED: 0', 'TOTALS: 5 pass, 0 fail, 5 tests']), false);
  assert.deepStrictEqual(r.seen, { sandboxed: null, wrap: null, secret: 'fake-secret' });
  assert.deepStrictEqual([r.status, /5\/5 green/.test(r.digest), /omitted/.test(r.digest)], [0, true, false]);
});

test('clodex-run-tests: a run of only omitted tests is "no runnable tests", non-zero, never green', () => {
  const r = runDigest(stub([`OMITTED: 1 (${REASON})`, 'OMIT: test/a.test.js alpha one', 'SKIPPED: 1', `NO RUNNABLE TESTS: every selected test was omitted (${REASON}); this run proves nothing`, 'TOTALS: 0 pass, 0 fail, 1 tests']), true);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.digest, /no runnable tests: every selected test is omitted in the seat sandbox \(exit 0\).*1 omitted in the seat sandbox \(ps cannot start\): alpha one/);
  assert.doesNotMatch(r.digest, /green/);
});

test('clodex-run-tests: a red wrapped run still names the omitted tests beside the failures', () => {
  const r = runDigest([
    stub([`OMITTED: 1 (${REASON})`, 'OMIT: test/a.test.js alpha one', 'SKIPPED: 1', '✖ beta two (3ms)', 'TOTALS: 1 pass, 1 fail, 3 tests']),
    'process.exit(1);',
  ].join('\n'), true);
  assert.strictEqual(r.status, 1);
  assert.match(r.digest, /1\/3 green, 1 failing \([^)]*\) \(\//, 'the kept path comes first on the 180-char red line');
  assert.doesNotMatch(r.digest, /alpha one/, 'the red line never spends its room on omitted names');
  if (r.digest.length < 180) assert.match(r.digest, /\), 1 omitted \(sandbox\): beta two$/);
});

test('clodex-run-tests: with output asked for, a green run keeps the omitted count and the output note; the names give way first', () => {
  const omits = Array.from({ length: 12 }, (_, i) => `OMIT: test/a.test.js omitted test number ${i + 1} with a name long enough to matter`);
  const r = runDigest(stub([`OMITTED: 12 (${REASON})`, ...omits, 'SKIPPED: 12', 'TOTALS: 30 pass, 0 fail, 42 tests']), true, { output: 'out/digest.txt' });
  assert.strictEqual(r.status, 0);
  assert.match(r.digest, /30\/42 green \([^)]*\), 12 omitted in the seat sandbox/);
  assert.match(r.digest, / \(output out\/digest\.txt, \d+ B\)$/, 'the output note survives the omitted names');
  assert.ok(r.digest.length <= 200 + 60, `the reply line stays near REPLY_LINE_MAX: ${r.digest.length}`);
  const bare = runDigest(stub([`OMITTED: 12 (${REASON})`, ...omits, 'SKIPPED: 12', 'TOTALS: 30 pass, 0 fail, 42 tests']), true);
  assert.match(bare.digest, /12 omitted in the seat sandbox \(ps cannot start\): omitted test number 1 with a name long enough to matter; .*omitted test number 12 with a name long enough to matter$/, 'with nothing competing every name is shown');
});

test('omittedNote: past 900 characters of names the rest are counted, never silently dropped', () => {
  const names = Array.from({ length: 40 }, (_, i) => `OMIT: test/a.test.js test number ${i + 1} padded to about forty characters.`);
  const note = omittedNote(`${names.join('\n')}\nTOTALS: 1 pass, 0 fail, 41 tests\n`);
  assert.strictEqual(note.count, 40);
  const more = /; \+(\d+) more$/.exec(note.note);
  assert.ok(more, `ENTER: the note ends with a +N more: ${note.note.slice(-60)}`);
  const shown = note.names.replace(/; \+\d+ more$/, '').split('; ').length;
  assert.deepStrictEqual([shown + Number(more[1]), shown < 40], [40, true]);
});
