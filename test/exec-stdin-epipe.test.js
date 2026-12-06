'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const { createSessionManager } = require('../session-manager');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
const { parkDelivery } = require('../pending-store');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { sshRun } = require('../ssh-run');

const QUIET = { info() {}, warn() {}, error() {}, debug() {} };
const BLOB = 'x'.repeat(1024 * 1024);
const EXIT_AT_ONCE = [process.execPath, '-e', 'process.exit(0)'];

const closed = (stream) => new Promise((resolve) => {
  if (stream.closed || stream.destroyed) resolve();
  else stream.once('close', resolve);
});

test('exec: a command that exits without reading a payload larger than the pipe does not raise an unhandled stdin error', async () => {
  const REGISTRY_DIR = mkTmpRoot('clx-epipe-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'quick.json'), JSON.stringify({
    argv: EXIT_AT_ONCE, timeoutMs: 10000, maxBytes: 4 * 1024 * 1024, schema: { type: 'object' },
  }));
  const children = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR,
    PENDING_DIR: path.join(REGISTRY_DIR, 'pending'),
    parkDelivery,
    isFilenameToken,
    parseAndValidate,
    resolveTeam: () => null,
    os: tmpHomeOs(),
    fs,
    path,
    log: QUIET,
    getPersistence: () => ({ list: () => [], get: () => ({ execCommands: ['quick'] }) }),
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    childProcess: {
      ...childProcess,
      spawn: (...a) => {
        const child = childProcess.spawn(...a);
        children.push(child);
        return child;
      },
    },
  });
  const m = new SessionManager();
  const injected = [];
  m._injectText = (_s, t) => injected.push(t);
  m._injectTextPassive = (_s, t) => injected.push(t);
  m._broadcast = () => {};
  const session = { name: 'a', agentType: 'claude', cwd: REGISTRY_DIR };
  m.sessions.set('a', session);
  try {
    m._handleExecIntent(session, 'quick', JSON.stringify({ blob: BLOB }));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(children.length, 1);
    const [child] = children;
    await Promise.all([closed(child.stdin), new Promise((r) => child.once('close', r))]);
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(child.exitCode, 0);
  } finally {
    fs.rmSync(REGISTRY_DIR, { recursive: true, force: true });
  }
});

test('sshRun: a remote that exits without reading the script does not raise an unhandled stdin error', async () => {
  let child;
  const spawnFn = (_cmd, _args, opts) => {
    child = childProcess.spawn(EXIT_AT_ONCE[0], EXIT_AT_ONCE.slice(1), opts);
    return child;
  };
  const res = await sshRun('user@box', BLOB, { spawnFn });
  await closed(child.stdin);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(res.code, 0);
});
