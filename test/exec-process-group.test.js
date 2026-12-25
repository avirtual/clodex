'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const { killExecGroup } = require('../session-manager');
const { mkExecHarness, waitFor } = require('./lib/exec-group-harness');
const { skipWithoutPs } = require('./lib/seat-sandbox');

const pgidOf = (pid) => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();

const alive = (pid) => {
  if (!(Number.isInteger(pid) && pid > 1)) throw new Error(`refusing to probe pid ${pid}`);
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

test('the exec child runs in a process group other than the host\'s', async (t) => {
  if (skipWithoutPs(t)) return;
  const { run, replies } = mkExecHarness({
    argv: ['/bin/sh', '-c', 'cat >/dev/null; ps -o pgid= -p $$ >&2'],
    replyStderr: true,
  });
  run();
  assert.ok(await waitFor(() => replies.length > 0), 'the exec never replied');
  const m = /grp: (\d+)\s*$/.exec(replies[0]);
  assert.ok(m, `ENTER: the reply carries the child's pgid: ${replies[0]}`);
  const childPgid = m[1];
  const hostPgid = pgidOf(process.pid);
  assert.match(hostPgid, /^\d+$/);
  assert.notStrictEqual(childPgid, hostPgid,
    `exec child pgid ${childPgid} equals the host's ${hostPgid}: a kill(0) inside it signals the host`);
});

test('a timeout kills the exec child\'s grandchildren too', async () => {
  const { run, replies, REGISTRY_DIR } = mkExecHarness({
    argv: ['/bin/sh', '-c', 'cat >/dev/null; sleep 30 & echo $! > gc.tmp; mv gc.tmp gc; echo $$ > leader.tmp; mv leader.tmp leader; wait'],
    timeoutMs: 400,
  });
  const read = (f) => Number(fs.readFileSync(path.join(REGISTRY_DIR, f), 'utf8').trim());
  const ready = () => fs.existsSync(path.join(REGISTRY_DIR, 'gc')) && fs.existsSync(path.join(REGISTRY_DIR, 'leader'));
  run();
  assert.ok(await waitFor(ready), 'ENTER: the child never wrote its pids');
  const pids = [read('leader'), read('gc')];
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the ceiling: ${pids}`);
    assert.ok(await waitFor(() => replies.length > 0), 'the exec never replied');
    assert.match(replies[0], /TIMED OUT/);
    await waitFor(() => !pids.some(alive), 2000);
    assert.deepStrictEqual(pids.filter(alive), [],
      `still alive after the timeout (leader ${pids[0]}, grandchild ${pids[1]})`);
  } finally {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
});

test('a child that signals its own group leaves the host alive and is reported as failed', async () => {
  const harness = path.join(__dirname, 'lib', 'exec-group-harness.js');
  const inner = "process.kill(0, 'SIGTERM'); setInterval(() => {}, 1000)";
  const code = `
    const { mkExecHarness, waitFor } = require(${JSON.stringify(harness)});
    const { run, replies } = mkExecHarness({ argv: [process.execPath, '-e', ${JSON.stringify(inner)}], timeoutMs: 3000 });
    run();
    waitFor(() => replies.length > 0, 4000).then(() => {
      process.stdout.write(JSON.stringify(replies));
      process.exit(/killed \\(SIGTERM\\)/.test(replies[0] || '') ? 0 : 3);
    });
  `;
  const wrapper = spawn(process.execPath, ['-e', code], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  wrapper.stdout.on('data', (d) => { out += d; });
  wrapper.stderr.on('data', (d) => { out += d; });
  const [exitCode, signal] = await new Promise((r) => wrapper.on('close', (c, s) => r([c, s])));
  assert.deepStrictEqual({ exitCode, signal }, { exitCode: 0, signal: null },
    `the wrapper hosting the exec must survive its child's kill(0) and see it reported as killed: ${out.slice(-600)}`);
});

test('killExecGroup signals the group, falls back to the leader on ESRCH only, and refuses pids 1 and below', () => {
  const real = process.kill;
  const calls = [];
  let throwCode = null;
  process.kill = (pid, sig) => {
    calls.push([pid, sig]);
    if (pid < 0 && throwCode) { const e = new Error(throwCode); e.code = throwCode; throw e; }
    return true;
  };
  try {
    assert.strictEqual(killExecGroup(4242, 'SIGKILL'), true);
    assert.deepStrictEqual(calls.splice(0), [[-4242, 'SIGKILL']]);
    throwCode = 'ESRCH';
    assert.strictEqual(killExecGroup(4242, 'SIGKILL'), true);
    assert.deepStrictEqual(calls.splice(0), [[-4242, 'SIGKILL'], [4242, 'SIGKILL']]);
    throwCode = 'EPERM';
    assert.strictEqual(killExecGroup(4242, 'SIGKILL'), true);
    assert.deepStrictEqual(calls.splice(0), [[-4242, 'SIGKILL']]);
    for (const pid of [1, 0, -1, NaN, undefined, '4242', 2.5]) {
      assert.strictEqual(killExecGroup(pid, 'SIGKILL'), false, `pid ${String(pid)} must be refused`);
    }
    assert.deepStrictEqual(calls, []);
  } finally {
    process.kill = real;
  }
});
