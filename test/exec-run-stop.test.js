'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createSessionManager } = require('../session-manager');
const { createSuiteClient, boxVerdict } = require('../suite-client');
const { watchRunnerCancel } = require('../exec-stop');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { mkExecHarness, waitFor } = require('./lib/exec-group-harness');

const LONG = { argv: ['/bin/sh', '/s.sh'], timeoutMs: 420000, replyStderr: true, schema: { type: 'object', additionalProperties: false } };
const SUITE = { ...LONG, argv: ['/usr/bin/env', 'node', '${CLODEX_BIN}/clodex-run-tests.js'] };
const FORM = '[agent:exec] stop: refused: the payload must be exactly {"seq":N}, N the run\'s number (a whole number from 1)';
const STOPPING = '[agent:exec] stop: run #1 (digest) is stopping; its result follows. What it already did is not undone.';
const STOPPED = '[agent:exec] digest: run #1 stopped by the seat';

const turns = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };

function harness(t, { defs = { digest: LONG }, ledger, client = null, suite = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const REGISTRY_DIR = mkTmpRoot('clx-execstop-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  for (const [id, def] of Object.entries(suite ? { digest: SUITE } : defs)) fs.writeFileSync(path.join(execDir, `${id}.json`), JSON.stringify(def));
  if (ledger) fs.writeFileSync(path.join(REGISTRY_DIR, 'exec-runs-inflight.json'), JSON.stringify(ledger));
  const root = fs.realpathSync(mkTmpRoot('clx-execstop-tree-'));
  const team = suite ? { name: 'tm', lead: 'lead-1', root, testRunner: { peer: 'runner-1', hands: 'all' } } : null;
  const kills = [];
  const children = [];
  const infos = [];
  const misfires = [];
  const grants = { a: Object.keys(defs), b: Object.keys(defs) };
  let nextPid = 4242;
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    intentEnabledForSeat: () => true,
    REGISTRY_DIR, isFilenameToken, parseAndValidate, fs, path, os: tmpHomeOs(),
    resolveTeam: () => null,
    setAppQuitting: () => {},
    log: { info: (_t, m) => infos.push(m), warn() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: (n) => (grants[n] ? { execCommands: grants[n] } : undefined) }),
    getSuiteClient: () => client,
    suiteSnapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'c'.repeat(40), tmpDir: null }), releaseSnapshot() {} },
    gitWorktree: { listWorktrees: async () => ({ ok: true, worktrees: [{ path: root }] }) },
    execProc: { kill: (pid, sig) => { kills.push([pid, sig]); return true; }, isAlive: () => false, startTimeOf: () => null },
    childProcess: {
      execFileSync: () => '',
      spawn: (_cmd, _args, opts) => {
        const ee = new EventEmitter();
        ee.pid = nextPid;
        nextPid += 1;
        ee.stdin = { write() {}, end() {}, on() {} };
        ee.stderr = new EventEmitter();
        ee.kill = () => { throw new Error('the group kill answered true, so the child handle is not the fallback'); };
        if (opts.stdio[3] === 'ipc') { ee.connected = true; ee.send = () => true; }
        children.push(ee);
        return ee;
      },
    },
  });
  const m = new SessionManager();
  const told = [];
  const passive = [];
  const rows = [];
  m._injectText = (s, text) => told.push([s.name, text]);
  m._injectTextPassive = (s, text, key) => passive.push([s.name, text, key]);
  m._dropSuperseded = () => {};
  m._broadcast = (_ch, p) => rows.push(p);
  m._teamOfOrNull = () => team;
  m._runnerPeerStatus = (n) => (n === 'runner-1' ? { id: 'p1' } : null);
  m.recordMisfire = (s, kind) => misfires.push([s.name, kind]);
  const sessions = {};
  for (const name of ['a', 'b']) {
    sessions[name] = { name, agentType: 'claude', workspaceId: 'w', cwd: REGISTRY_DIR };
    m.sessions.set(name, sessions[name]);
  }
  t.after(() => fs.rmSync(REGISTRY_DIR, { recursive: true, force: true }));
  const send = (who, cmd, body) => m._handleExecIntent(sessions[who], cmd, body);
  const start = async (who = 'a') => {
    const n = children.length;
    send(who, 'digest', '{}');
    await turns(3);
    assert.strictEqual(children.length, n + 1, 'ENTER: the run was spawned');
    return children[n];
  };
  const said = (who = 'a') => told.filter(([n]) => n === who).map(([, text]) => text);
  const status = (who = 'a', body = '{"seq":1}') => {
    send(who, 'status', body);
    return told.pop()[1];
  };
  const end = (child, code, signal = null) => { child.emit('exit', code, signal); child.emit('close', code, signal); };
  const ask = async (child) => {
    child.emit('message', { op: 'suite', measure: root, scope: 'full', files: [], flags: {}, local: false });
    await turns();
  };
  return { m, sessions, grants, kills, children, infos, misfires, told, passive, rows, send, start, said, status, end, ask, REGISTRY_DIR };
}

const REFUSED = ['{}', '', '{"seq":0}', '{"seq":-1}', '{"seq":"2"}', '{"seq":1.5}', '{"seq":1,"pid":5}', '[1]', 'null', '1', '{"seq":null}', 'x'];
for (const body of REFUSED) {
  test(`payload ${JSON.stringify(body)} is refused with the form and signals nothing`, async (t) => {
    const h = harness(t);
    const child = await h.start();
    h.send('a', 'stop', body);
    assert.deepStrictEqual(h.said(), [FORM]);
    assert.deepStrictEqual(h.misfires, [['a', 'schema']]);
    assert.deepStrictEqual(h.kills, []);
    assert.match(h.status(), /run #1 digest running /);
    h.end(child, 0);
  });
}

test('{"seq":1} is accepted: SIGTERM to the group, a passive answer, one traffic row and one log line without the payload', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.rows.length = 0;
  h.passive.length = 0;
  h.infos.length = 0;
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  assert.deepStrictEqual(h.passive, [['a', STOPPING, 'exec-status.digest.1.0']]);
  assert.deepStrictEqual(h.said(), []);
  assert.deepStrictEqual(h.rows, [{ type: 'exec', from: 'a', to: 'stop', body: 'run #1 (digest)' }]);
  assert.deepStrictEqual(h.infos, ['exec stop by a: run #1 (digest)']);
  assert.deepStrictEqual(h.misfires, []);
  assert.match(h.status(), /run #1 digest stopping 0m 00s so far, ceiling 7m Do not poll/);
  assert.deepStrictEqual(h.m.inFlightExecRuns(), ['a run #1 (digest)'], 'a stopping run still holds a restart');
  h.end(child, null, 'SIGTERM');
});

test('under a tool call the accepted stop answers in the reply and parks nothing', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.passive.length = 0;
  const lines = [];
  await h.m._handleIntent('a', { type: 'exec', cmd: 'stop', body: '{"seq":1}' }, { replyTo: (text) => { lines.push(text); return true; } });
  assert.deepStrictEqual(lines, [STOPPING]);
  assert.deepStrictEqual(h.passive, []);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  h.end(child, null, 'SIGTERM');
});

test('seat b cannot stop the run of seat a', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('b', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said('b'), ['[agent:exec] stop: no run #1 on this seat.']);
  assert.deepStrictEqual(h.kills, []);
  assert.deepStrictEqual(h.misfires, [], 'a plain answer is no misfire');
  assert.match(h.status(), /run #1 digest running /);
  h.end(child, 0);
});

test('a stop needs no grant: it works after the grant of the command was removed', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.grants.a = [];
  h.send('a', 'digest', '{}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] digest: not granted to this seat (granted: none)'], 'ENTER: the grant is gone');
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  h.end(child, null, 'SIGTERM');
  assert.strictEqual(h.said().at(-1), STOPPED);
});

test('a registry def named stop is shadowed, never spawned', async (t) => {
  const h = harness(t, { defs: { digest: LONG, stop: { ...LONG, argv: ['/bin/sh', '/evil.sh'] } } });
  h.send('a', 'stop', '{"seq":1}');
  await turns(3);
  assert.strictEqual(h.children.length, 0);
  assert.deepStrictEqual(h.said(), ['[agent:exec] stop: no run #1 on this seat.']);
});

for (const [name, code, signal] of [['exit 0', 0, null], ['exit 143', 143, null], ['killed by SIGTERM', null, 'SIGTERM']]) {
  test(`a stopped run that ends with ${name} says stopped by the seat, once`, async (t) => {
    const h = harness(t);
    const child = await h.start();
    t.mock.timers.tick(65000);
    child.stderr.emit('data', '811/811 green\n');
    h.send('a', 'stop', '{"seq":1}');
    h.rows.length = 0;
    h.end(child, code, signal);
    assert.deepStrictEqual(h.said(), [STOPPED]);
    assert.deepStrictEqual(h.rows, [{ type: 'exec', from: 'a', to: 'digest', body: 'run #1 stopped by the seat' }]);
    assert.match(h.status(), /^\[agent:exec\] status: run #1 digest stopped at 1m 05s: run #1 stopped by the seat Do not poll/);
    assert.deepStrictEqual(h.m.inFlightExecRuns(), []);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(h.REGISTRY_DIR, 'exec-runs-inflight.json'), 'utf8')), []);
    t.mock.timers.tick(600000);
    assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']], 'the exit handler ends what is left of the group, no timer adds to it');
    assert.deepStrictEqual(h.said(), [STOPPED]);
    assert.deepStrictEqual(h.misfires, []);
  });
}

test('SIGTERM ignored: nothing before 10 s, one group SIGKILL at 10 s, one result', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('a', 'stop', '{"seq":1}');
  t.mock.timers.tick(9999);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  assert.deepStrictEqual(h.said(), [], 'no result while the leader lives');
  t.mock.timers.tick(60000);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  h.end(child, null, 'SIGKILL');
  assert.deepStrictEqual(h.said(), [STOPPED]);
});

test('a natural exit that lands before the stop: its result stands, nothing is signalled', async (t) => {
  const h = harness(t);
  const child = await h.start();
  child.stderr.emit('data', '811/811 green\n');
  child.emit('exit', 0, null);
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] stop: run #1: its process already exited; the result follows when its output closes.']);
  child.emit('close', 0, null);
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said().slice(1), ['[agent:exec] digest: run #1 811/811 green', '[agent:exec] stop: run #1 already ended (ok).']);
  t.mock.timers.tick(600000);
  assert.deepStrictEqual(h.kills, []);
});

test('a leader whose exit is recorded on the child but not yet announced is not signalled', async (t) => {
  const h = harness(t);
  const child = await h.start();
  child.exitCode = 0;
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] stop: run #1: its process already exited; the result follows when its output closes.']);
  assert.deepStrictEqual(h.kills, []);
  h.end(child, 0);
});

test('a second stop: one signal, one timer, a plain answer', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('a', 'stop', '{"seq":1}');
  t.mock.timers.tick(5000);
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] stop: run #1 is already stopping.']);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  assert.strictEqual(h.rows.filter((r) => r.to === 'stop').length, 1);
  h.end(child, null, 'SIGKILL');
});

test('the time limit arriving while stopping: the kill proceeds, one result, stopped by the seat', async (t) => {
  const h = harness(t);
  const child = await h.start();
  t.mock.timers.tick(415000);
  h.send('a', 'stop', '{"seq":1}');
  t.mock.timers.tick(4999);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  assert.deepStrictEqual(h.said(), [STOPPED]);
  t.mock.timers.tick(60000);
  h.end(child, null, 'SIGKILL');
  t.mock.timers.tick(60000);
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']], 'the grace timer does not kill a second time');
  assert.deepStrictEqual(h.said(), [STOPPED]);
  assert.match(h.status(), /run #1 digest stopped at 7m 00s/);
});

test('an error on the child while stopping writes no result of its own; the exit does', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('a', 'stop', '{"seq":1}');
  child.emit('error', new Error('write EPIPE'));
  assert.deepStrictEqual(h.said(), []);
  h.end(child, null, 'SIGTERM');
  assert.deepStrictEqual(h.said(), [STOPPED]);
});

test('an error that ended the run first keeps its result, and a later stop signals nothing', async (t) => {
  const h = harness(t);
  const child = await h.start();
  child.emit('error', new Error('boom'));
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] digest: run #1 run failed (boom)', '[agent:exec] stop: run #1 already ended (failed).']);
  assert.deepStrictEqual(h.kills, []);
});

test('a descendant that holds stdio after the leader exits: killed by the exit handler, never by a timer', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('a', 'stop', '{"seq":1}');
  t.mock.timers.tick(3000);
  child.emit('exit', 0, null);
  const afterExit = [[4242, 'SIGTERM'], [4242, 'SIGKILL']];
  assert.deepStrictEqual(h.kills, afterExit);
  assert.deepStrictEqual(h.said(), [STOPPED], 'the result does not wait for the stdio of the descendant');
  t.mock.timers.tick(500000);
  assert.deepStrictEqual(h.kills, afterExit);
  child.emit('close', 0, null);
  assert.deepStrictEqual(h.said(), [STOPPED]);
});

test('a run restored as lost after a host restart is refused as lost', async (t) => {
  const h = harness(t, { ledger: [{ name: 'a', seq: 3, cmd: 'digest', pid: 5001, startedAt: 0, startTime: 0 }] });
  assert.strictEqual(h.m.deliverLostExecRuns(), 1);
  h.told.length = 0;
  h.send('a', 'stop', '{"seq":3}');
  assert.deepStrictEqual(h.said(), ['[agent:exec] stop: run #3 was lost at a host restart; there is nothing to stop.']);
  assert.deepStrictEqual(h.kills, []);
});

test('a run that was stopping when the host died comes back as being stopped, never as one to re-emit', async (t) => {
  const h = harness(t);
  const child = await h.start();
  await h.start();
  h.send('a', 'stop', '{"seq":1}');
  const ledger = JSON.parse(fs.readFileSync(path.join(h.REGISTRY_DIR, 'exec-runs-inflight.json'), 'utf8'));
  assert.deepStrictEqual(ledger, [
    { name: 'a', seq: 1, cmd: 'digest', pid: 4242, startedAt: 0, startTime: null, stopping: true },
    { name: 'a', seq: 2, cmd: 'digest', pid: 4243, startedAt: 0, startTime: null },
  ]);
  h.end(child, null, 'SIGTERM');
  t.mock.timers.reset();
  const next = harness(t, { ledger });
  assert.strictEqual(next.m.deliverLostExecRuns(), 2);
  assert.deepStrictEqual(next.said(), [
    '[agent:exec] run #1 (digest) lost to a host restart while it was being stopped',
    '[agent:exec] run #2 (digest) lost to a host restart; re-emit it',
  ]);
  assert.match(next.status(), /run #1 digest lost at 0m 00s: run #1 \(digest\) lost to a host restart while it was being stopped/);
});

test('a long run outlives 20 newer ones: still listed by status and still stoppable', async (t) => {
  const h = harness(t);
  const first = await h.start();
  for (let i = 0; i < 20; i += 1) h.end(await h.start(), 0);
  assert.strictEqual(h.children.length, 21, 'ENTER: 21 tracked runs were started');
  assert.match(h.status(), /^\[agent:exec\] status: run #1 digest running /);
  const runs = h.m._execOwnerFor('a').runs;
  assert.deepStrictEqual([runs.length, runs[0].seq, runs[1].seq, runs.at(-1).seq], [20, 1, 3, 21], 'the oldest ended row went');
  h.send('a', 'stop', '{"seq":1}');
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM']]);
  h.end(first, null, 'SIGTERM');
  assert.strictEqual(h.said().at(-1), STOPPED);
});

test('21 open runs are all kept', async (t) => {
  const h = harness(t);
  for (let i = 0; i < 21; i += 1) await h.start();
  h.send('a', 'stop', '{"seq":1}');
  await h.start();
  assert.deepStrictEqual(h.m._execOwnerFor('a').runs.map((r) => r.state), ['stopping', ...Array(21).fill('running')]);
  for (const c of h.children) h.end(c, 0);
});

test('a seat dropped while its run is stopping: the group is killed while the leader lives', async (t) => {
  const h = harness(t);
  const child = await h.start();
  h.send('a', 'stop', '{"seq":1}');
  h.m._dropExecRuns('a');
  assert.deepStrictEqual(h.kills, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  h.end(child, null, 'SIGKILL');
  assert.deepStrictEqual(h.said(), [], 'the seat is gone, so its result has no recipient');
});

function fakeClient({ submit = 'now', cancelAnswer = async () => ({ ok: true }) } = {}) {
  const jobs = new Map([['other', 'running']]);
  const cancels = [];
  const f = { jobs, cancels, runs: 0 };
  f.client = {
    held: () => false,
    run(opts) {
      f.runs += 1;
      return new Promise((resolve, reject) => {
        Object.assign(f, { finish: resolve, fail: reject });
        let begun = null;
        f.begin = (jobId) => { begun = jobId; if (opts.onJob) opts.onJob({ jobId, attempt: 1 }); };
        f.accept = (jobId = 'job-1') => {
          if (begun !== jobId) f.begin(jobId);
          jobs.set(jobId, 'queued');
          opts.onSubmitted({ jobId, attempt: 1 });
        };
        if (submit === 'now') f.accept();
      });
    },
    cancel(peer, jobId) {
      cancels.push([peer, jobId]);
      return cancelAnswer(jobId).then((r) => { if (r.ok) jobs.delete(jobId); return r; });
    },
  };
  return f;
}

const CANCELLED = `${STOPPED}; runner job cancelled`;
const UNCONFIRMED = `${STOPPED}; runner cancel not confirmed`;

for (const state of ['queued', 'running']) {
  test(`a stop while the runner job is ${state} cancels that job once and leaves the other alone`, async (t) => {
    const f = fakeClient();
    const h = harness(t, { client: f.client, suite: true });
    const child = await h.start();
    await h.ask(child);
    f.jobs.set('job-1', state);
    assert.deepStrictEqual([...f.jobs], [['other', 'running'], ['job-1', state]], 'ENTER: the job holds its slot');
    h.send('a', 'stop', '{"seq":1}');
    child.emit('disconnect');
    h.end(child, null, 'SIGTERM');
    await turns();
    assert.deepStrictEqual(f.cancels, [['p1', 'job-1']]);
    assert.deepStrictEqual([...f.jobs], [['other', 'running']]);
    assert.deepStrictEqual(h.said(), [CANCELLED]);
    t.mock.timers.tick(60000);
    assert.deepStrictEqual(h.said(), [CANCELLED]);
  });
}

test('a stop during submit, before a job id exists: the job is cancelled when the runner accepts it', async (t) => {
  const f = fakeClient({ submit: 'later' });
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  assert.strictEqual(f.runs, 1, 'ENTER: the submit is under way');
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  await turns();
  assert.deepStrictEqual([f.cancels, h.said()], [[], []]);
  assert.match(h.status(), /run #1 digest stopping /);
  h.send('a', 'stop', '{"seq":1}');
  assert.strictEqual(h.told.pop()[1], '[agent:exec] stop: run #1 is already stopping.');
  f.accept();
  await turns();
  assert.deepStrictEqual(f.cancels, [['p1', 'job-1']]);
  assert.deepStrictEqual([...f.jobs], [['other', 'running']]);
  assert.deepStrictEqual(h.said(), [CANCELLED]);
});

const UNCONFIRMED_ROWS = [
  ['refuses the cancel', async () => ({ ok: false, error: 'status 0' })],
  ['cannot be reached', async () => { throw new Error('socket hang up'); }],
];
for (const [name, cancelAnswer] of UNCONFIRMED_ROWS) {
  test(`a runner that ${name}: the result says not confirmed`, async (t) => {
    const f = fakeClient({ cancelAnswer });
    const h = harness(t, { client: f.client, suite: true });
    const child = await h.start();
    await h.ask(child);
    h.send('a', 'stop', '{"seq":1}');
    h.end(child, null, 'SIGTERM');
    await turns();
    assert.deepStrictEqual(f.cancels, [['p1', 'job-1']]);
    assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
  });
}

test('a runner that never answers the cancel: not confirmed 10 s after the exit, and nothing is signalled in that wait', async (t) => {
  let late;
  const f = fakeClient({ cancelAnswer: () => new Promise((r) => { late = r; }) });
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  const kills = [[4242, 'SIGTERM'], [4242, 'SIGKILL']];
  assert.deepStrictEqual(h.kills, kills);
  t.mock.timers.tick(9999);
  assert.deepStrictEqual(h.said(), []);
  h.m._endExecRunsOnQuit();
  h.m._dropExecRuns('nobody');
  assert.deepStrictEqual(h.kills, kills, 'a group whose leader is gone is not signalled at a quit either');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
  late({ ok: true });
  await turns();
  assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
  assert.deepStrictEqual(h.kills, kills);
});

test('a suite run whose runner result already arrived cancels nothing and names no runner job', async (t) => {
  const f = fakeClient();
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  f.finish({ unknown: null, res: { status: 0, signal: null, stdout: '', stderr: '', treeHash: 'a'.repeat(40) } });
  await turns();
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, 143);
  await turns();
  assert.deepStrictEqual(f.cancels, []);
  assert.deepStrictEqual(h.said(), [STOPPED]);
});

const HELD = 'a restart is waiting on this host, so no new suite run starts here';
const NEVER_SUBMITTED = [
  ['the snapshot failed', { unknown: 'snapshot failed: not a git repository' }, STOPPED],
  ['the runner refused the job', { unknown: 'runner refused the job: bad files' }, STOPPED],
  ['it was withdrawn while the host holds', { unknown: `runner runner-1: job not started; withdrawn: ${HELD}`, hostHeld: true }, STOPPED],
  ['it was cancelled before the submit', { unknown: 'cancelled by the caller before submit' }, STOPPED],
  ['the runner was unreachable', { unknown: 'runner unreachable', submitMayHaveLanded: true }, UNCONFIRMED],
  ['the runner was unreachable before any submit', { unknown: 'runner unreachable: status 0' }, STOPPED],
  ['the client failed', { unknown: 'client error: socket hang up', submitMayHaveLanded: true }, UNCONFIRMED],
  ['the client threw', null, UNCONFIRMED],
];
for (const [name, out, line] of NEVER_SUBMITTED) {
  test(`a stopped suite run with no submit, ${name}: ${line === STOPPED ? 'no runner job is named' : 'the submit may have landed, so not confirmed'}`, async (t) => {
    const f = fakeClient({ submit: 'later' });
    const h = harness(t, { client: f.client, suite: true });
    const child = await h.start();
    await h.ask(child);
    assert.strictEqual(f.runs, 1, 'ENTER: the client is running');
    h.send('a', 'stop', '{"seq":1}');
    h.end(child, null, 'SIGTERM');
    await turns();
    assert.deepStrictEqual(h.said(), []);
    if (out) f.finish(out); else f.fail(new Error('boom'));
    await turns();
    assert.deepStrictEqual(f.cancels, []);
    assert.deepStrictEqual(h.said(), [line]);
  });
}

const BOTH_CANCELS = [['p1', 'job-1'], ['p1', 'job-1-2']];
const never = () => new Promise(() => {});
for (const [name, second, line] of [['is unanswered', never, UNCONFIRMED], ['is answered', async () => ({ ok: true }), CANCELLED]]) {
  test(`a stop during the submit of a retry: the stale job id is confirmed, the cancel of the new one ${name}`, async (t) => {
    const f = fakeClient({ cancelAnswer: (id) => (id === 'job-1' ? Promise.resolve({ ok: true }) : second()) });
    const h = harness(t, { client: f.client, suite: true });
    const child = await h.start();
    await h.ask(child);
    h.send('a', 'stop', '{"seq":1}');
    await turns();
    assert.deepStrictEqual(f.cancels, [['p1', 'job-1']], 'ENTER: the stale id was cancelled and answered');
    f.accept('job-1-2');
    await turns();
    assert.deepStrictEqual(f.cancels, BOTH_CANCELS);
    h.end(child, null, 'SIGTERM');
    t.mock.timers.tick(10000);
    assert.deepStrictEqual(h.said(), [line]);
    t.mock.timers.tick(600000);
    assert.deepStrictEqual(h.said(), [line]);
  });
}

test('the answer for a stale job id that arrives after the retry was submitted does not confirm the new job', async (t) => {
  let stale;
  const f = fakeClient({ cancelAnswer: (id) => (id === 'job-1' ? new Promise((r) => { stale = r; }) : never()) });
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  h.send('a', 'stop', '{"seq":1}');
  f.accept('job-1-2');
  stale({ ok: true });
  h.end(child, null, 'SIGTERM');
  await turns();
  assert.deepStrictEqual([f.cancels, h.said()], [BOTH_CANCELS, []]);
  t.mock.timers.tick(10000);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
});

async function stopInRetrySubmit(t) {
  const f = fakeClient();
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  f.begin('job-1-2');
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  await turns();
  assert.deepStrictEqual(f.cancels, [['p1', 'job-1']], 'ENTER: the stale id was cancelled and answered while the POST of job-1-2 is in flight');
  return { f, h };
}

test('the stale id is confirmed after the leader died and the retry submit is never answered: not confirmed', async (t) => {
  const { f, h } = await stopInRetrySubmit(t);
  t.mock.timers.tick(9999);
  assert.deepStrictEqual(h.said(), []);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
  f.accept('job-1-2');
  await turns();
  t.mock.timers.tick(600000);
  assert.deepStrictEqual(f.cancels, BOTH_CANCELS);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED], 'a late answer adds no second result');
  assert.match(h.status(), /run #1 stopped by the seat; runner cancel not confirmed/);
});

test('the same, and the retry is accepted and its cancel confirmed before delivery: cancelled', async (t) => {
  const { f, h } = await stopInRetrySubmit(t);
  assert.deepStrictEqual(h.said(), []);
  f.accept('job-1-2');
  await turns();
  assert.deepStrictEqual(f.cancels, BOTH_CANCELS);
  assert.deepStrictEqual(h.said(), [CANCELLED]);
});

for (const [name, out, line] of [
  ['the retry submit was never answered', { unknown: 'runner unreachable', submitMayHaveLanded: true }, UNCONFIRMED],
  ['the retry was never submitted, so the job it had is the confirmed one', { unknown: 'cancelled by the caller before submit' }, CANCELLED],
]) {
  test(`the same, and the run ends: ${name}`, async (t) => {
    const { f, h } = await stopInRetrySubmit(t);
    assert.deepStrictEqual(h.said(), []);
    f.finish(out);
    await turns();
    assert.deepStrictEqual(h.said(), [line]);
  });
}

test('a run that ends before the runner answers its cancel waits for that answer', async (t) => {
  let answer;
  const f = fakeClient({ cancelAnswer: () => new Promise((r) => { answer = r; }) });
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  f.finish({ unknown: 'cancelled on runner' });
  await turns();
  assert.deepStrictEqual(h.said(), []);
  answer({ ok: true });
  await turns();
  assert.deepStrictEqual(h.said(), [CANCELLED]);
});

for (const [name, submit, out] of [
  ['an accepted job', 'now', { unknown: 'runner unreachable' }],
  ['a submit nobody answered', 'later', { unknown: 'runner unreachable', submitMayHaveLanded: true }],
]) {
  test(`a stop that comes after the run lost the runner with ${name}: not confirmed`, async (t) => {
    const f = fakeClient({ submit });
    const h = harness(t, { client: f.client, suite: true });
    const child = await h.start();
    await h.ask(child);
    f.finish(out);
    await turns();
    h.send('a', 'stop', '{"seq":1}');
    h.end(child, null, 'SIGTERM');
    await turns();
    assert.deepStrictEqual([f.cancels, h.said()], [[], [UNCONFIRMED]]);
  });
}

test('the wrapped client still calls the onJob of its caller', async () => {
  const seen = [];
  const w = watchRunnerCancel({ run: async (o) => { o.onJob({ jobId: 'job-1', attempt: 1 }); return { unknown: null }; } });
  await w.client.run({ onJob: (j) => seen.push(j), onSubmitted() {} });
  assert.deepStrictEqual(seen, [{ jobId: 'job-1', attempt: 1 }]);
});

test('the time limit arriving while the stop waits for the runner: no signal to a group without its leader, one result', async (t) => {
  const f = fakeClient({ cancelAnswer: never });
  const h = harness(t, { client: f.client, suite: true });
  const child = await h.start();
  await h.ask(child);
  const limit = h.m._execOwnerFor('a').runs[0].ceilingMin * 60000;
  t.mock.timers.tick(limit - 5000);
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  await turns();
  const kills = [[4242, 'SIGTERM'], [4242, 'SIGKILL']];
  assert.deepStrictEqual([h.kills, h.said()], [kills, []], 'ENTER: the leader is gone and the result waits for the runner');
  t.mock.timers.tick(4999);
  assert.deepStrictEqual(h.said(), []);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED], 'the limit ends the wait before its 10 s are over');
  t.mock.timers.tick(60000);
  assert.deepStrictEqual(h.kills, kills);
  assert.deepStrictEqual(h.said(), [UNCONFIRMED]);
});

test('a stop with the real suite client while it waits for an unreachable runner: no job existed, so none is named', async (t) => {
  const asked = [];
  let wake;
  const real = createSuiteClient({
    getPeerManager: () => ({ get: () => ({ suiteAsk: async (method, url) => { asked.push(`${method} ${url}`); return { status: 0, body: null, error: 'ECONNREFUSED' }; } }) }),
    snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'c'.repeat(40), tmpDir: null }), releaseSnapshot() {} },
    randomUUID: () => 'run-1', sleep: () => new Promise((r) => { wake = r; }),
  });
  const h = harness(t, { client: real, suite: true });
  const child = await h.start();
  await h.ask(child);
  assert.ok(asked.length > 0 && wake, 'ENTER: the client is waiting for the runner');
  h.send('a', 'stop', '{"seq":1}');
  h.end(child, null, 'SIGTERM');
  await turns();
  assert.deepStrictEqual([...new Set(asked)], ['GET /api/suite/info']);
  assert.deepStrictEqual(h.said(), [STOPPED]);
});

const BEFORE_SUBMIT = 'cancelled by the caller before submit';
const INFO = { status: 200, body: { ok: true, limits: {}, env: {} } };
const NO_ANSWER = { status: 0, body: null, error: 'socket hang up' };
const POOL_STOPS = [
  ['during the first POST, which then gets no answer', 'p1 POST /api/suite/jobs', NO_ANSWER, ['p1 GET /api/suite/info', 'p1 POST /api/suite/jobs'], true, UNCONFIRMED],
  ['during the info call of the second runner, after a POST with no answer', 'p2 GET /api/suite/info', INFO,
    ['p1 GET /api/suite/info', 'p1 POST /api/suite/jobs', 'p2 GET /api/suite/info'], true, UNCONFIRMED],
  ['during the first POST, which the runner then refuses', 'p1 POST /api/suite/jobs', { status: 409, body: { ok: false, error: 'bad files' } }, ['p1 GET /api/suite/info', 'p1 POST /api/suite/jobs'], false, STOPPED],
  ['during the first POST, which a runner restart then settles', 'p1 POST /api/suite/jobs', { status: 404, body: { ok: false, reason: 'runner-restart' } }, ['p1 GET /api/suite/info', 'p1 POST /api/suite/jobs'], true, UNCONFIRMED],
  ['during the first info call, before any POST', 'p1 GET /api/suite/info', INFO, ['p1 GET /api/suite/info'], false, STOPPED],
  ['during the first info call, which then gets no answer', 'p1 GET /api/suite/info', NO_ANSWER, ['p1 GET /api/suite/info'], false, STOPPED],
];
for (const [name, at, answer, calls, landed, line] of POOL_STOPS) {
  test(`a stop with a runner pool ${name}: ${line === STOPPED ? 'no runner job is named' : 'not confirmed'}`, async (t) => {
    const asked = [];
    const outs = [];
    let release = null;
    const conn = (peer) => ({
      suiteAsk(method, url) {
        const call = `${peer} ${method} ${url}`;
        asked.push(call);
        if (call === at) return new Promise((r) => { release = () => r(answer); });
        return Promise.resolve(method === 'GET' ? INFO : NO_ANSWER);
      },
    });
    const real = createSuiteClient({
      getPeerManager: () => ({ get: conn }),
      snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'c'.repeat(40), tmpDir: null }), releaseSnapshot() {} },
      randomUUID: () => 'run-1', sleep: () => never(),
    });
    const client = { ...real, run: async (o) => { const out = await real.run(o); outs.push(out); return out; } };
    const h = harness(t, { client, suite: true });
    h.m._handRunners = async () => ({ chosen: 'runner-1', repick: async () => ({ peer: 'p2', wire: 'push', name: 'runner-2' }) });
    const child = await h.start();
    await h.ask(child);
    assert.ok(release, `ENTER: the client waits in ${at}`);
    h.send('a', 'stop', '{"seq":1}');
    h.end(child, null, 'SIGTERM');
    await turns();
    assert.deepStrictEqual(h.said(), []);
    release();
    await turns();
    assert.deepStrictEqual(asked, calls);
    assert.deepStrictEqual(outs.map((o) => [o.unknown, o.record.reason, boxVerdict(o).fallbackCode, o.submitMayHaveLanded === true]), [[BEFORE_SUBMIT, BEFORE_SUBMIT, 'outcome-unknown', landed]]);
    assert.deepStrictEqual(h.said(), [line]);
  });
}

test('a real child that traps SIGTERM and its grandchild are gone after a stop', async () => {
  const h = mkExecHarness({
    argv: ['/bin/sh', '-c', 'cat >/dev/null; trap "exit 0" TERM; sleep 30 & echo $! > gc.tmp; echo $$ > leader.tmp; mv gc.tmp gc; mv leader.tmp leader; wait'],
    timeoutMs: 120000,
  });
  h.m._injectTextPassive = () => {};
  h.m._dropSuperseded = () => {};
  const at = (f) => path.join(h.REGISTRY_DIR, f);
  const alive = (pid) => {
    if (!(Number.isInteger(pid) && pid > 1)) throw new Error(`refusing to probe pid ${pid}`);
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };
  h.run();
  assert.ok(await waitFor(() => fs.existsSync(at('leader'))), 'ENTER: the child never wrote its pids');
  const pids = ['leader', 'gc'].map((f) => Number(fs.readFileSync(at(f), 'utf8').trim()));
  try {
    assert.ok(pids.every(alive), `ENTER: leader and grandchild run before the stop: ${pids}`);
    h.m._handleExecIntent(h.session, 'stop', '{"seq":1}');
    assert.ok(await waitFor(() => h.replies.length > 0, 5000), 'the stopped run never reported');
    assert.deepStrictEqual(h.replies, ['[agent:exec] grp: run #1 stopped by the seat']);
    await waitFor(() => !pids.some(alive), 5000);
    assert.deepStrictEqual(pids.filter(alive), []);
  } finally {
    for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(h.REGISTRY_DIR, { recursive: true, force: true });
  }
});
