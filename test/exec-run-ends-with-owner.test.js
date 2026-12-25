'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createSessionManager } = require('../session-manager');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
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

function realHarness(timeoutMs) {
  const h = mkExecHarness({ argv: ['/bin/sh', '-c', GROUP_SCRIPT], timeoutMs });
  h.m._injectTextPassive = () => {};
  h.m._dropSuperseded = () => {};
  const read = (f) => Number(fs.readFileSync(path.join(h.REGISTRY_DIR, f), 'utf8').trim());
  const ready = () => fs.existsSync(path.join(h.REGISTRY_DIR, 'gc')) && fs.existsSync(path.join(h.REGISTRY_DIR, 'leader'));
  const cleanup = (pids) => {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(h.REGISTRY_DIR, { recursive: true, force: true });
  };
  return { ...h, read, ready, cleanup };
}

function fakeHarness({ ledger, isAlive, startTimeOf, execProc = true } = {}) {
  const REGISTRY_DIR = mkTmpRoot('clx-execend-fake-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'digest.json'), JSON.stringify({
    argv: ['/bin/sh', '/s.sh'], timeoutMs: 420000, replyStderr: true, schema: { type: 'object', additionalProperties: false },
  }));
  if (ledger !== undefined) fs.writeFileSync(path.join(REGISTRY_DIR, LEDGER), JSON.stringify(ledger));
  const events = [];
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
    ...(execProc ? {
      execProc: {
        kill: (pid, sig) => { events.push(['kill', pid, sig]); return true; },
        isAlive: isAlive || (() => true),
        startTimeOf: startTimeOf || (() => 1000),
      },
    } : {}),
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
  m._injectText = (s, text) => { if (/lost to a host restart/.test(text)) events.push(['told', s.name, text]); };
  m._injectTextPassive = () => {};
  m._dropSuperseded = () => {};
  m._broadcast = () => {};
  const sessions = { a: { name: 'a', agentType: 'claude', cwd: '/proj/alpha' }, b: { name: 'b', agentType: 'claude', cwd: '/proj/alpha' } };
  m.sessions.set('a', sessions.a);
  m.sessions.set('b', sessions.b);
  const kills = () => events.filter((e) => e[0] === 'kill').map((e) => e.slice(1));
  const cleanup = () => fs.rmSync(REGISTRY_DIR, { recursive: true, force: true });
  return { m, sessions, events, kills, children, cleanup };
}

test('wrapper killed by a signal: a grandchild in its group is gone within 5 seconds', async () => {
  const h = realHarness(20000);
  h.run();
  assert.ok(await waitFor(h.ready), 'ENTER: the child never wrote its pids');
  const pids = [h.read('leader'), h.read('gc')];
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the wrapper is killed: ${pids}`);
    process.kill(pids[0], 'SIGTERM');
    await waitFor(() => !pids.some(alive), 5000);
    assert.deepStrictEqual(pids.filter(alive), [],
      `still alive after the wrapper died (leader ${pids[0]}, grandchild ${pids[1]})`);
  } finally { h.cleanup(pids); }
});

test('a seat dropped while its exec command runs: the command\'s group is gone', async () => {
  const h = realHarness(120000);
  h.run();
  assert.ok(await waitFor(h.ready), 'ENTER: the child never wrote its pids');
  const pids = [h.read('leader'), h.read('gc')];
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the seat is dropped: ${pids}`);
    assert.deepStrictEqual(h.m.inFlightExecRuns(), ['seat run #1 (grp)'], 'ENTER: the run is tracked');
    h.m._dropExecRuns('seat');
    await waitFor(() => !pids.some(alive), 5000);
    assert.deepStrictEqual(pids.filter(alive), [],
      `still alive after the seat was dropped (leader ${pids[0]}, grandchild ${pids[1]})`);
    assert.deepStrictEqual(h.m.inFlightExecRuns(), []);
  } finally { h.cleanup(pids); }
});

test('boot: a ledger pid alive with the recorded start time is ended before its seat is told, one with another start time is not signalled', () => {
  const rows = [
    { name: 'a', seq: 3, cmd: 'digest', pid: 5001, startedAt: 1000, startTime: 1000 },
    { name: 'a', seq: 4, cmd: 'digest', pid: 5002, startedAt: 1000, startTime: 1000 },
    { name: 'b', seq: 1, cmd: 'digest', pid: 5003, startedAt: 1000 },
    { name: 'gone', seq: 1, cmd: 'digest', pid: 5004, startedAt: 1000, startTime: 1000 },
    { name: 'a', seq: 5, cmd: 'digest', pid: 5005, startedAt: 1000, startTime: 1000 },
  ];
  const startTimes = { 5001: 1000, 5002: 999000, 5003: 1000, 5004: 1500 };
  const probed = [];
  const { m, events, cleanup } = fakeHarness({
    ledger: rows,
    isAlive: (pid) => pid !== 5005,
    startTimeOf: (pid) => { probed.push(pid); return startTimes[pid]; },
  });
  try {
    assert.strictEqual(m.deliverLostExecRuns(), 4);
    assert.deepStrictEqual(events, [
      ['kill', 5001, 'SIGKILL'],
      ['told', 'a', '[agent:exec] run #3 (digest) lost to a host restart; re-emit it'],
      ['told', 'a', '[agent:exec] run #4 (digest) lost to a host restart; re-emit it'],
      ['told', 'b', '[agent:exec] run #1 (digest) lost to a host restart; re-emit it'],
      ['kill', 5004, 'SIGKILL'],
      ['told', 'a', '[agent:exec] run #5 (digest) lost to a host restart; re-emit it'],
    ]);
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
    assert.deepStrictEqual(kills(), [], 'ENTER: nothing was signalled before the quit');
    m.sessions.clear();
    await m.killAll();
    assert.deepStrictEqual(kills(), [[4244, 'SIGKILL'], [4243, 'SIGKILL']]);
  } finally { cleanup(); }
});

test('the default exec kill signals only the group: an empty group (ESRCH) never falls back to the leader pid', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const real = process.kill;
  const calls = [];
  process.kill = (pid, sig) => {
    calls.push([pid, sig]);
    if (pid < 0) { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e; }
    return true;
  };
  const { m, sessions, children, cleanup } = fakeHarness({ execProc: false });
  try {
    m._handleExecIntent(sessions.a, 'digest', '{}');
    await settle();
    assert.deepStrictEqual(m.inFlightExecRuns(), ['a run #1 (digest)'], 'ENTER: the run is tracked');
    children[0].emit('exit', null, 'SIGTERM');
    assert.deepStrictEqual(calls, [[-4242, 'SIGKILL']], 'ENTER: the wrapper\'s death signalled the group');
    assert.deepStrictEqual(m.inFlightExecRuns(), ['a run #1 (digest)'], 'ENTER: exited, not closed, so still running');
    m._dropExecRuns('a');
    assert.deepStrictEqual(calls, [[-4242, 'SIGKILL'], [-4242, 'SIGKILL']]);
    assert.deepStrictEqual(calls.filter(([pid]) => pid > 0), []);
  } finally {
    process.kill = real;
    cleanup();
  }
});
