'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('node:child_process');
const { createSessionManager } = require('../session-manager');
const { spawnStreamSeat } = require('../stream-seat');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { skipWithoutPs } = require('./lib/seat-sandbox');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (cond, ms, what) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${what} within ${ms}ms`);
    await new Promise((r) => setImmediate(r));
  }
};

const STAND_IN = `
const { spawn } = require('child_process');
const idle = ['-e', 'setInterval(() => {}, 1000)'];
const own = spawn(process.execPath, idle, { stdio: 'ignore' });
const other = spawn(process.execPath, idle, { stdio: 'ignore', detached: true });
process.stdout.write(JSON.stringify({ own: own.pid, other: other.pid }) + '\\n');
setInterval(() => {}, 1000);
`;

function mkManager() {
  const persistence = { list: () => [], get: () => null, remove: () => {}, setArchived: () => {}, upsert: () => {} };
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    notifyOS: () => {},
    fs,
    childProcess,
    setAppQuitting: () => {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  const m = new SessionManager();
  m._notifyComposition = () => {};
  m.killVoiceEngine = () => {};
  return m;
}

const STOPS = [
  ['kill', (m) => m.kill('h')],
  ['archive', (m) => m.archive('h')],
  ['_stopForRespawn', (m) => m._stopForRespawn(m.sessions.get('h'), 'h')],
  ['killAll', (m) => m.killAll()],
];

for (const [how, stop] of STOPS) {
  test(`_stopStream / ${how} on a headless seat ends children in its own group and in another`, async (t) => {
    if (skipWithoutPs(t)) return;
    const script = path.join(mkTmpRoot('clodex-stream-reap-'), 'cli.js');
    fs.writeFileSync(script, STAND_IN);
    let pids = null;
    const stream = spawnStreamSeat({
      cmd: process.execPath,
      args: [script],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      onLine: (o) => { pids = o; },
    });
    try {
      await until(() => pids, 3000, 'ENTER: the stand-in never reported its children');
      assert.ok(alive(pids.own) && alive(pids.other), 'ENTER: both children are running');
      const m = mkManager();
      m.sessions.set('h', { name: 'h', agentType: 'claude', io: 'stream', stream, cwd: '/tmp' });
      await stop(m);
      await until(() => !alive(pids.own) && !alive(pids.other) && !alive(stream.pid), 5000,
        `survivors own=${alive(pids.own)} other=${alive(pids.other)}`);
    } finally {
      for (const pid of [stream.pid, pids && pids.own, pids && pids.other]) {
        if (pid > 1) { try { process.kill(pid, 'SIGKILL'); } catch {} }
      }
    }
  });
}
