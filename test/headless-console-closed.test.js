'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { maskSecrets } = require('../log-mask');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until } = require('./lib/poll');
const { HEADLESS, hostRoots, launchHeadless } = require('./helpers/host-launch');

const closedRe = (name) => new RegExp(` {2}WARN {2}\\[log\\] {2}console stream ${name} closed \\(\\w+\\): logging to the file only$`);

async function startGated(t) {
  const { root, folders } = hostRoots('console-closed-host-');
  const F = folders();
  const gate = path.join(root, 'gate');
  const shell = path.join(root, 'gated-shell');
  fs.writeFileSync(shell, '#!/bin/sh\nwhile [ ! -e "$CLODEX_TEST_GATE" ] && [ -d "${CLODEX_TEST_GATE%/*}" ]; do sleep 0.02; done\nprintf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\n', { mode: 0o755 });
  const preload = path.join(root, 'preload.js');
  fs.writeFileSync(preload, "const cp = require('node:child_process'); const real = cp.execSync; cp.execSync = (cmd, opts) => real(cmd, opts && String(cmd).includes('__CLODEX_PATH__') ? { ...opts, timeout: 0 } : opts);\nif (require('node:worker_threads').isMainThread && String(process.argv[1]).endsWith('headless-main.js')) Promise.reject(new Error('probe-rejection'));\n");
  const host = launchHeadless(t, root, { ...F, extra: { SHELL: shell, CLODEX_TEST_GATE: gate, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` } });
  await host.waitFor(/ownership held/);
  const logFile = path.join(F.home, 'clodex.log');
  const lines = () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  const release = () => fs.writeFileSync(gate, '');
  const logged = async (re) => {
    await until(() => lines().some((l) => re.test(l)) || host.out.closed, 60000);
    assert.ok(lines().some((l) => re.test(l)), `expected ${re} in clodex.log ${host.dump()}\n${lines().join('\n')}`);
  };
  return { host, lines, release, logged };
}

async function stillAlive(host) {
  let timer;
  await Promise.race([host.exited, new Promise((r) => { timer = setTimeout(r, 2000); })]);
  clearTimeout(timer);
  assert.strictEqual(host.out.closed, false, `the node died ${host.dump()}`);
}

test('a real headless node whose stdout and stderr readers are gone stays up and logs to the file', async (t) => {
  const { host, lines, release, logged } = await startGated(t);
  host.proc.stdout.destroy();
  host.proc.stderr.destroy();
  release();
  await logged(/\[crash\] {2}unhandledRejection: Error: probe-rejection/);
  await logged(/restored workspace default: /);
  await stillAlive(host);
  assert.ok(lines().some((l) => /restart capability: /.test(l)), 'ENTER: a line written after the close is in the file');
  assert.strictEqual(lines().filter((l) => closedRe('stdout').test(l)).length, 1, lines().join('\n'));
  assert.strictEqual(lines().filter((l) => closedRe('stderr').test(l)).length, 1, lines().join('\n'));
  assert.deepStrictEqual(lines().filter((l) => /uncaughtException/.test(l)), []);
});

test('a real headless node with only stdout closed still writes an ERROR line to stderr', async (t) => {
  const { host, lines, release, logged } = await startGated(t);
  host.proc.stdout.destroy();
  release();
  await logged(/restored workspace default: /);
  await host.waitFor(/ERROR {2}\[crash\] {2}unhandledRejection: Error: probe-rejection/);
  await stillAlive(host);
  assert.match(host.out.stderr, /probe-rejection/);
  assert.strictEqual(lines().filter((l) => closedRe('stdout').test(l)).length, 1, lines().join('\n'));
  assert.deepStrictEqual(lines().filter((l) => /console stream stderr/.test(l)), []);
});

function functionSource(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notStrictEqual(start, -1, `no \`function ${name}(\` found`);
  const end = src.indexOf('\n}\n', start);
  assert.notStrictEqual(end, -1, `unterminated ${name}`);
  return src.slice(start, end + 3);
}

function loadWriter() {
  const src = fs.readFileSync(HEADLESS, 'utf8');
  const dir = mkTmpRoot('console-closed-fn-');
  const logFile = path.join(dir, 'clodex.log');
  const stream = () => Object.assign(new EventEmitter(), { writes: [], write(s) { this.writes.push(s); } });
  const proc = { stdout: stream(), stderr: stream() };
  const api = new Function(
    'fs', 'LOG_FILE', 'REGISTRY_DIR', 'ensureDir', 'maskSecrets', 'process', 'logRotation',
    `${functionSource(src, 'writeLog')}${functionSource(src, 'guardConsole')}return { writeLog, guardConsole };`,
  )(fs, logFile, dir, () => {}, maskSecrets, proc, { wrote() {} });
  api.guardConsole('stdout', proc.stdout);
  api.guardConsole('stderr', proc.stderr);
  const lines = () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  return { ...api, ...proc, lines };
}

const epipe = () => Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });

test('a stream that emitted error gets no further write, is noted once, and the other stream keeps working', () => {
  const { writeLog, stdout, stderr, lines } = loadWriter();
  writeLog('INFO', 'probe', 'one');
  stdout.emit('error', epipe());
  stdout.emit('error', epipe());
  writeLog('INFO', 'probe', 'two token=abc123');
  writeLog('ERROR', 'probe', 'three');
  assert.strictEqual(stdout.writes.length, 1);
  assert.strictEqual(stderr.writes.length, 1);
  assert.deepStrictEqual(lines().map((l) => l.replace(/^\S+ {2}/, '')), [
    'INFO  [probe]  one',
    'WARN  [log]  console stream stdout closed (EPIPE): logging to the file only',
    'INFO  [probe]  two token=[redacted]',
    'ERROR  [probe]  three',
  ]);
});

test('a stream whose write throws is treated as closed and the line is still in the file', () => {
  const { writeLog, stdout, stderr, lines } = loadWriter();
  let calls = 0;
  stderr.write = () => { calls += 1; throw epipe(); };
  writeLog('ERROR', 'probe', 'one');
  writeLog('ERROR', 'probe', 'two');
  writeLog('INFO', 'probe', 'three');
  assert.strictEqual(calls, 1);
  assert.strictEqual(stdout.writes.length, 1, 'the WARN note is not mirrored to the other stream');
  assert.deepStrictEqual(lines().map((l) => l.replace(/^\S+ {2}/, '')), [
    'ERROR  [probe]  one',
    'WARN  [log]  console stream stderr closed (EPIPE): logging to the file only',
    'ERROR  [probe]  two',
    'INFO  [probe]  three',
  ]);
});
