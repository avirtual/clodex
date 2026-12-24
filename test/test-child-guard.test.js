'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { scanChildren } = require('./lib/child-scan');
const { scratchNodeEnv } = require('./lib/node-env');

const ROOT = path.join(__dirname, '..');
const NO_TIMEOUT_ALLOWED = { 'test/ticket-auto-merge-undecided.test.js': 1 };
const EXIT_ALLOWED = { 'test/suite-box-live.test.js': 1 };

function testFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (entry.name.endsWith('.js')) out.push(path.relative(ROOT, full).split(path.sep).join('/'));
  }
  return out;
}

const scanned = testFiles(path.join(ROOT, 'test'))
  .map((file) => ({ file, ...scanChildren(fs.readFileSync(path.join(ROOT, file), 'utf8')) }));

test('every blocking child call in a test file carries a timeout', () => {
  for (const f of ['test/node-secrets.test.js', 'test/lib/hook-run.js']) {
    assert.ok(scanned.some((s) => s.file === f), `ENTER: the scan covered ${f}`);
  }
  const over = scanned.filter((s) => s.noTimeout.length > (NO_TIMEOUT_ALLOWED[s.file] || 0))
    .map((s) => `${s.file}: ${s.noTimeout.map((h) => h.line)}`);
  assert.deepStrictEqual(over, [], 'give spawnSync/execFileSync/execSync a timeout with killSignal \'SIGKILL\'');
});

test('every blocking child call in a test file is killed with SIGKILL when it times out', () => {
  const offenders = scanned.flatMap((s) => s.noKill.map((h) => `${s.file}:${h.line}`));
  assert.deepStrictEqual(offenders, [], 'add killSignal: \'SIGKILL\' beside the timeout');
});

test('a test child run on process.execPath with its own env keeps the runtime acting as node', () => {
  const offenders = scanned.flatMap((s) => s.bareEnv.map((h) => `${s.file}:${h.line}`));
  assert.deepStrictEqual(offenders, [], 'spread process.env, build the env with scratchNodeEnv from test/lib/node-env.js, or pass the options as an object literal');
});

const lines = (hits) => hits.map((h) => h.line);

test('no test file ends its own process, which would drop results still queued on its stdout', () => {
  const own = scanned.filter((s) => !s.file.startsWith('test/fixtures/'));
  for (const f of ['test/ticket-replay.test.js', 'test/lib/unref-timers.js']) {
    assert.ok(own.some((s) => s.file === f), `ENTER: the scan covered ${f}`);
  }
  const over = own.filter((s) => s.exits.length > (EXIT_ALLOWED[s.file] || 0)).map((s) => `${s.file}: ${lines(s.exits)}`);
  assert.deepStrictEqual(over, [], 'let the file end on its own; over timers left running, with unrefTimersAtEnd from test/lib/unref-timers.js');
});

test('the scanner flags process.exit called or passed on, in a hook or at the top level, and not in a string', () => {
  const found = scanChildren([
    'after(() => { setImmediate(() => process.exit(0)); });',
    'process.exit();',
    'after(process.exit);',
    'process.reallyExit(0);',
    "const child = 'process.exit(0)';",
    'process.exitCode = 1; other.exit(0);',
  ].join('\n'));
  assert.deepStrictEqual(lines(found.exits), [1, 2, 3, 4]);
});

test('the scanner flags a blocking call without a timeout and passes one with it', () => {
  const found = scanChildren([
    "execFileSync('git', ['status']);",
    "spawnSync('git', [], { encoding: 'utf8' });",
    "cp.execSync('ls', { ...UNKNOWN });",
    "execFileSync('git', [], { timeout: 5 });",
    "const LIMIT = { timeout: 5 };",
    "spawnSync('git', [], { ...LIMIT });",
    "execSync('ls', LIMIT);",
    "spawn('git', []);",
    "const { HOOK_SPAWN } = require('./lib/hook-run'); spawnSync('bash', [], { ...HOOK_SPAWN });",
    "function r(spawn = spawnSync) { spawn('helm', []); }",
    "const sh = cp.execFileSync; sh('git', []);",
    "function d({ spawn = spawnSync } = {}) { spawn('helm', []); }",
    "const { spawnSync: run } = require('node:child_process'); run('git', []);",
    "function e({ exec: go = execFileSync }) { go('git', []); }",
    "execSync('ls', { timeout: 0, killSignal: 'SIGKILL' });",
    "execSync('ls', { timeout: undefined, killSignal: 'SIGKILL' });",
    "execSync('ls', { ...LIMIT, timeout: 0 });",
  ].join('\n'));
  assert.deepStrictEqual(lines(found.noTimeout), [1, 2, 3, 10, 11, 12, 13, 14, 15, 16, 17]);
});

test('the scanner flags a timed blocking call that is not killed with SIGKILL', () => {
  const found = scanChildren([
    "execSync('ls', { timeout: 5 });",
    "execSync('ls', { timeout: 5, killSignal: 'SIGTERM' });",
    "execSync('ls', { timeout: 5, killSignal: undefined });",
    "execSync('ls', { timeout: 5, killSignal: 'SIGKILL' });",
    "const LIMIT = { timeout: 5, killSignal: 'SIGKILL' }; execSync('ls', { ...LIMIT });",
    "execSync('ls', { timeout: 5, killSignal: 9 });",
  ].join('\n'));
  assert.deepStrictEqual(lines(found.noKill), [1, 2, 3]);
});

test('the scanner flags a process.execPath child with a from-scratch env and passes inherited or helper envs', () => {
  const found = scanChildren([
    "spawn(process.execPath, [s], { env: { PATH: process.env.PATH } });",
    "const NODE = process.execPath; const bare = { HOME: h };",
    "execFile(NODE, [s], { env: bare });",
    "execFileSync('/bin/sh', [w, process.execPath], { env: { HOME: h }, timeout: 5 });",
    "function f(env) { spawn(process.execPath, [s], { env }); }",
    "spawn(process.execPath, [s], { env: { ...process.env, A: '1' } });",
    "spawn(process.execPath, [s], { env: scratchNodeEnv({ A: '1' }) });",
    "function base() { const env = { ...process.env }; return env; }",
    "spawn(process.execPath, [s], { env: base() });",
    "const { X, ...rest } = process.env; spawn(process.execPath, [s], { env: rest });",
    "spawn(process.execPath, [s]);",
    "spawn('git', [], { env: { HOME: h } });",
    "spawnText(process.execPath, [s], { env: { PATH: p } });",
    "function run(args, opts) { spawnSync(process.execPath, args, { timeout: 5, ...opts }); }",
    "spawn(process.execPath, [s], { ...(x ? { env: { PATH: p } } : {}) });",
    "function g(opts) { spawn(process.execPath, [s], opts); }",
    "function h(opts) { spawn(process.execPath, [s], { ...opts, env: process.env }); }",
    "spawn(process.execPath, [s], { ...(x ? { cwd: d } : {}) });",
    "fork(s, [], { env: { HOME: h } });",
    "fork(s, { env: { ...process.env } });",
    "function i(opts) { execFile(process.execPath, opts, (e) => e); }",
    "function j(opts) { const done = () => {}; execFile(process.execPath, opts, done); }",
    "execFile(process.execPath, [s], (e) => e);",
  ].join('\n'));
  assert.deepStrictEqual(lines(found.bareEnv), [1, 3, 4, 5, 13, 14, 15, 16, 19, 21, 22]);
});

test('scratchNodeEnv carries the parent\'s run-as-node variable and nothing else of it', () => {
  assert.deepStrictEqual([
    scratchNodeEnv({ A: '1' }, { ELECTRON_RUN_AS_NODE: '1', HOME: '/h' }),
    scratchNodeEnv({ A: '1' }, { HOME: '/h' }),
  ], [{ ELECTRON_RUN_AS_NODE: '1', A: '1' }, { A: '1' }]);
});
