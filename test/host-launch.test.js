'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { REPO, hostRoots, launch, launchElectronChild, KILL_AFTER_MS } = require('./helpers/host-launch');
const { gpuSwitches, run } = require('./helpers/desktop-lock-child');
const { SEAT_SANDBOX_ENV } = require('./lib/seat-sandbox');
const { headlessSpec } = require('../scripts/scratch-host');
const { wirescopeEnvGate } = require('../wirescope-supervisor');

function recorder() {
  const calls = [];
  const spawn = (command, args, opts) => {
    calls.push({ command, args, env: opts.env });
    const proc = new EventEmitter();
    for (const k of ['stdin', 'stdout', 'stderr']) proc[k] = new EventEmitter();
    proc.kill = () => {};
    setImmediate(() => proc.emit('close', 0, null));
    return proc;
  };
  return { calls, spawn };
}

const start = (t, env, runnerEnv = {}) => {
  const { calls, spawn } = recorder();
  let error = null;
  try { launch(t, { command: 'host', args: ['a'], env, runnerEnv, spawn }); } catch (e) { error = e.message; }
  return { calls, error };
};

test('hostRoots makes fresh resolved folders, and a start on them is spawned with exactly that environment', (t) => {
  const { root, folders } = hostRoots('host-launch-');
  const a = folders();
  const b = folders();
  assert.strictEqual(new Set([a.data, a.home, b.data, b.home]).size, 4);
  for (const p of [root, a.data, a.home]) assert.strictEqual(p, fs.realpathSync(p));
  const env = { CLODEX_HOME: a.home, CLODEX_DATA_DIR: a.data };
  const r = start(t, env);
  assert.strictEqual(r.error, null);
  assert.deepStrictEqual(r.calls, [{ command: 'host', args: ['a'], env }]);
  assert.ok(KILL_AFTER_MS > 60000);
});

test('a root that is or lies inside a real Clodex folder throws and nothing is spawned', (t) => {
  const { root, folders } = hostRoots('host-launch-');
  const { data, home } = folders();
  const real = os.userInfo().homedir;
  const ownHome = path.join(root, 'runner-home');
  const ownData = path.join(root, 'runner-data');
  fs.mkdirSync(ownHome);
  fs.mkdirSync(ownData);
  const link = path.join(root, 'link');
  fs.symlinkSync(ownHome, link);
  const runner = { CLODEX_HOME: ownHome, CLODEX_DATA_DIR: ownData };
  const rows = [
    ['the real home', { CLODEX_HOME: path.join(real, '.clodex'), CLODEX_DATA_DIR: data }, {}, /^refusing to start a host: CLODEX_HOME=.*\/\.clodex is or lies inside the real folder /],
    ['inside the real home', { CLODEX_HOME: path.join(real, '.clodex', 'x', 'y'), CLODEX_DATA_DIR: data }, {}, /^refusing to start a host: CLODEX_HOME=/],
    ['data inside the real home', { CLODEX_HOME: home, CLODEX_DATA_DIR: path.join(real, '.clodex', 'data') }, {}, /^refusing to start a host: CLODEX_DATA_DIR=/],
    ['the dev data folder', { CLODEX_HOME: home, CLODEX_DATA_DIR: path.join(real, 'Library', 'Application Support', 'clodex') }, {}, /^refusing to start a host: CLODEX_DATA_DIR=/],
    ['the packaged data folder', { CLODEX_HOME: home, CLODEX_DATA_DIR: path.join(real, 'Library', 'Application Support', 'Clodex') }, {}, /^refusing to start a host: CLODEX_DATA_DIR=/],
    ['the Linux data folder', { CLODEX_HOME: home, CLODEX_DATA_DIR: path.join(real, '.config', 'clodex') }, {}, /^refusing to start a host: CLODEX_DATA_DIR=/],
    ['the runner\'s own CLODEX_HOME', { CLODEX_HOME: ownHome, CLODEX_DATA_DIR: data }, runner, /^refusing to start a host: CLODEX_HOME=/],
    ['a symlink to it', { CLODEX_HOME: link, CLODEX_DATA_DIR: data }, runner, /^refusing to start a host: CLODEX_HOME=/],
    ['the runner\'s own CLODEX_DATA_DIR', { CLODEX_HOME: home, CLODEX_DATA_DIR: ownData }, runner, /^refusing to start a host: CLODEX_DATA_DIR=/],
  ];
  for (const [label, env, runnerEnv, want] of rows) {
    const r = start(t, env, runnerEnv);
    assert.match(String(r.error), want, label);
    assert.deepStrictEqual(r.calls, [], `${label}: nothing was spawned`);
  }
  assert.strictEqual(start(t, { CLODEX_HOME: ownHome, CLODEX_DATA_DIR: ownData }).calls.length, 1, 'the same folders are fine when they are nobody\'s');
});

test('an environment without CLODEX_HOME or CLODEX_DATA_DIR throws and nothing is spawned', (t) => {
  const { data, home } = hostRoots('host-launch-').folders();
  const rows = [
    [{ CLODEX_DATA_DIR: data }, 'refusing to start a host: its environment has no absolute CLODEX_HOME'],
    [{ CLODEX_HOME: '', CLODEX_DATA_DIR: data }, 'refusing to start a host: its environment has no absolute CLODEX_HOME'],
    [{ CLODEX_HOME: home }, 'refusing to start a host: its environment has no absolute CLODEX_DATA_DIR'],
    [{ CLODEX_HOME: home, CLODEX_DATA_DIR: 'rel' }, 'refusing to start a host: its environment has no absolute CLODEX_DATA_DIR'],
    [undefined, 'refusing to start a host: its environment has no absolute CLODEX_HOME'],
  ];
  for (const [env, want] of rows) assert.deepStrictEqual(start(t, env), { calls: [], error: want });
});

test('a scratch host starts with the proxy off, and extra can replace that', () => {
  const { root, folders } = hostRoots('host-launch-');
  const { env } = headlessSpec(root, folders());
  assert.strictEqual(env.CLODEX_WIRESCOPE, 'off');
  assert.strictEqual(wirescopeEnvGate(env), 'disabled by CLODEX_WIRESCOPE');
  assert.strictEqual(headlessSpec(root, { ...folders(), extra: { CLODEX_WIRESCOPE: 'on' } }).env.CLODEX_WIRESCOPE, 'on');
});

test('the Electron test child switches to the in-process GPU only under the seat sandbox', () => {
  const rows = [
    [{ CLODEX_SEAT_SANDBOXED: '1' }, ['in-process-gpu']],
    [{}, []],
    [{ CLODEX_SEAT_SANDBOXED: '0' }, []],
    [{ CLODEX_SEAT_SANDBOXED: '' }, []],
  ];
  for (const [env, want] of rows) assert.deepStrictEqual(gpuSwitches(env), want);
});

test('the Electron test child is handed the seat-sandbox variable exactly when its parent has it', (t) => {
  const childEnv = (parentEnv) => {
    let env = null;
    launchElectronChild(t, { data: '/d', home: '/h', script: '/s.js', parentEnv, start: (_t, spec) => { env = spec.env; } });
    return env;
  };
  assert.strictEqual(childEnv({ [SEAT_SANDBOX_ENV]: '1' })[SEAT_SANDBOX_ENV], '1');
  assert.strictEqual(Object.hasOwn(childEnv({}), SEAT_SANDBOX_ENV), false);
});

test('the Electron test child takes PATH and TMPDIR from the environment it is given', (t) => {
  const envFrom = (parentEnv) => {
    let env = null;
    launchElectronChild(t, { data: '/d', home: '/h', script: '/s.js', parentEnv, start: (_t, spec) => { env = spec.env; } });
    return env;
  };
  const picked = ({ PATH, TMPDIR }) => ({ PATH, TMPDIR });
  assert.deepStrictEqual(picked(envFrom({ PATH: '/p', TMPDIR: '/t' })), { PATH: '/p', TMPDIR: '/t' });
  assert.deepStrictEqual(picked(envFrom({})), { PATH: undefined, TMPDIR: '/tmp' });
});

test('the Electron test child appends the in-process GPU switch at start-up only when its environment asks for it', () => {
  const { data, home } = hostRoots('host-launch-').folders();
  const switches = (seat) => {
    const saved = { ...process.env };
    const seen = [];
    const sentinel = new Error('sentinel');
    const app = {
      setPath: () => {}, commandLine: { appendSwitch: (...args) => { seen.push(...args); } },
      requestSingleInstanceLock: () => { throw sentinel; },
    };
    try {
      Object.assign(process.env, { CLODEX_TEST_APP: REPO, CLODEX_DATA_DIR: data, CLODEX_HOME: home });
      delete process.env[SEAT_SANDBOX_ENV];
      if (seat !== undefined) process.env[SEAT_SANDBOX_ENV] = seat;
      assert.throws(() => run({ app, BrowserWindow: null }), (e) => e === sentinel);
    } finally {
      for (const k of Object.keys(process.env)) if (!Object.hasOwn(saved, k)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    return seen;
  };
  assert.deepStrictEqual(switches(undefined), []);
  assert.deepStrictEqual(switches('1'), ['in-process-gpu']);
});
