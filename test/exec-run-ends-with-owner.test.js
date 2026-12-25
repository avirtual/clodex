'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');

const { createSessionManager } = require('../session-manager');
const { isFilenameToken, parseAndValidate, clampReplyBody } = require('../exec-schema');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { mkExecHarness, waitFor } = require('./lib/exec-group-harness');

const LEDGER = 'exec-runs-inflight.json';
const GROUP_SCRIPT = 'cat >/dev/null; sleep 30 & echo $! > gc.tmp; mv gc.tmp gc; echo $$ > leader.tmp; mv leader.tmp leader; wait';

const alive = (pid) => {
  if (!(Number.isInteger(pid) && pid > 1)) throw new Error(`refusing to probe pid ${pid}`);
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

const settle = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

function pidsOf(REGISTRY_DIR) {
  const read = (f) => Number(fs.readFileSync(path.join(REGISTRY_DIR, f), 'utf8').trim());
  const ready = () => fs.existsSync(path.join(REGISTRY_DIR, 'gc')) && fs.existsSync(path.join(REGISTRY_DIR, 'leader'));
  return { read, ready };
}

function realHarness(entry) {
  const REGISTRY_DIR = mkTmpRoot('clx-execend-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'grp.json'), JSON.stringify({ schema: { type: 'object' }, ...entry }));
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR,
    isFilenameToken,
    parseAndValidate,
    clampReplyBody,
    resolveTeam: () => null,
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: (n) => (n === 'seat' ? { execCommands: ['grp'] } : null) }),
    childProcess,
  });
  const m = new SessionManager();
  m._injectText = () => {};
  m._injectTextPassive = () => {};
  m._dropSuperseded = () => {};
  m._broadcast = () => {};
  const session = { name: 'seat', agentType: 'claude', cwd: REGISTRY_DIR };
  return { m, session, REGISTRY_DIR };
}

function fakeHarness({ ledger, isAlive, startTimeOf } = {}) {
  const REGISTRY_DIR = mkTmpRoot('clx-execend-fake-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'digest.json'), JSON.stringify({
    argv: ['/bin/sh', '/s.sh'], timeoutMs: 420000, replyStderr: true, schema: { type: 'object', additionalProperties: false },
  }));
  if (ledger !== undefined) fs.writeFileSync(path.join(REGISTRY_DIR, LEDGER), JSON.stringify(ledger));
  const kills = [];
  const children = [];
  let nextPid = 4242;
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR,
    isFilenameToken,
    parseAndValidate,
    resolveTeam: () => ({ name: 't', root: '/proj/alpha' }),
    setAppQuitting: () => {},
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: (n) => (['a', 'b'].includes(n) ? { execCommands: ['digest'] } : undefined) }),
    execProc: {
      kill: (pid, sig) => { kills.push([pid, sig]); return true; },
      isAlive: isAlive || (() => true),
      startTimeOf: startTimeOf || (() => 1000),
    },
    childProcess: {
      execFileSync: () => '',
      spawn: () => {
        const ee = new EventEmitter();
        ee.pid = nextPid;
        nextPid += 1;
        ee.stdin = { write() {}, end() {} };
        ee.stderr = new EventEmitter();
        ee.kill = () => {};
        children.push(ee);
        return ee;
      },
    },
  });
  const m = new SessionManager();
  m._injectText = () => {};
  m._injectTextPassive = () => {};
  m._dropSuperseded = () => {};
  m._broadcast = () => {};
  const sessions = { a: { name: 'a', agentType: 'claude', cwd: '/proj/alpha' }, b: { name: 'b', agentType: 'claude', cwd: '/proj/alpha' } };
  m.sessions.set('a', sessions.a);
  m.sessions.set('b', sessions.b);
  const cleanup = () => fs.rmSync(REGISTRY_DIR, { recursive: true, force: true });
  return { m, sessions, kills, children, cleanup };
}

test('wrapper killed by a signal: a grandchild in its group is gone within 5 seconds', async () => {
  const { run, REGISTRY_DIR } = mkExecHarness({ argv: ['/bin/sh', '-c', GROUP_SCRIPT], timeoutMs: 20000 });
  const { read, ready } = pidsOf(REGISTRY_DIR);
  run();
  assert.ok(await waitFor(ready), 'ENTER: the child never wrote its pids');
  const pids = [read('leader'), read('gc')];
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the wrapper is killed: ${pids}`);
    process.kill(pids[0], 'SIGTERM');
    await waitFor(() => !pids.some(alive), 5000);
    assert.deepStrictEqual(pids.filter(alive), [],
      `still alive after the wrapper died (leader ${pids[0]}, grandchild ${pids[1]})`);
  } finally {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
});

test('a seat dropped while its exec command runs: the command\'s group is gone', async () => {
  const { m, session, REGISTRY_DIR } = realHarness({ argv: ['/bin/sh', '-c', GROUP_SCRIPT], timeoutMs: 120000 });
  const { read, ready } = pidsOf(REGISTRY_DIR);
  m._handleExecIntent(session, 'grp', '{}');
  assert.ok(await waitFor(ready), 'ENTER: the child never wrote its pids');
  const pids = [read('leader'), read('gc')];
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the seat is dropped: ${pids}`);
    assert.deepStrictEqual(m.inFlightExecRuns(), ['seat run #1 (grp)'], 'ENTER: the run is tracked');
    m._dropExecRuns('seat');
    await waitFor(() => !pids.some(alive), 5000);
    assert.deepStrictEqual(pids.filter(alive), [],
      `still alive after the seat was dropped (leader ${pids[0]}, grandchild ${pids[1]})`);
    assert.deepStrictEqual(m.inFlightExecRuns(), []);
  } finally {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(REGISTRY_DIR, { recursive: true, force: true });
  }
});

test('boot: a ledger pid alive with the recorded start time is ended, one with another start time is not signalled', () => {
  const rows = [
    { name: 'a', seq: 3, cmd: 'digest', pid: 5001, startedAt: 1000, startTime: 1000 },
    { name: 'a', seq: 4, cmd: 'digest', pid: 5002, startedAt: 1000, startTime: 1000 },
    { name: 'b', seq: 1, cmd: 'digest', pid: 5003, startedAt: 1000 },
    { name: 'gone', seq: 1, cmd: 'digest', pid: 5004, startedAt: 1000, startTime: 1000 },
    { name: 'a', seq: 5, cmd: 'digest', pid: 5005, startedAt: 1000, startTime: 1000 },
  ];
  const startTimes = { 5001: 1000, 5002: 999000, 5003: 1000, 5004: 1500 };
  const probed = [];
  const { m, kills, cleanup } = fakeHarness({
    ledger: rows,
    isAlive: (pid) => pid !== 5005,
    startTimeOf: (pid) => { probed.push(pid); return startTimes[pid]; },
  });
  try {
    assert.strictEqual(m.deliverLostExecRuns(), 4);
    assert.deepStrictEqual(kills, [[5001, 'SIGKILL'], [5004, 'SIGKILL']]);
    assert.deepStrictEqual(probed, [5001, 5002, 5003, 5004], 'a dead pid is never probed for a start time');
  } finally { cleanup(); }
});

test('killAll ends the group of every recorded running exec run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, sessions, kills, children, cleanup } = fakeHarness();
  try {
    m._handleExecIntent(sessions.a, 'digest', '{}');
    m._handleExecIntent(sessions.b, 'digest', '{}');
    await settle();
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);
    m._handleExecIntent(sessions.a, 'digest', '{}');
    await settle();
    assert.deepStrictEqual(m.inFlightExecRuns(), ['a run #2 (digest)', 'b run #1 (digest)'], 'ENTER: two runs are recorded running');
    assert.deepStrictEqual(kills, [], 'ENTER: nothing was signalled before the quit');
    m.sessions.clear();
    await m.killAll();
    assert.deepStrictEqual(kills, [[4244, 'SIGKILL'], [4243, 'SIGKILL']]);
  } finally { cleanup(); }
});
