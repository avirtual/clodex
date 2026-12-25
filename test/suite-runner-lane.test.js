'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { snapshotTree, releaseSnapshot, buildPack } = require('../suite-snapshot');
const { createSuiteRunner, noneIsolation, jobPaths } = require('../suite-runner');

const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z', GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' };
const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false'];
const MIN = 60 * 1000;
const RELEASE = { name: 'release', argv: ['--lane=release', '--shard=1/2'] };

const g = (dir, ...args) => execFileSync('git', ['-C', dir, ...IDENT, ...args], { timeout: 30000, killSignal: 'SIGKILL', env: ENV, encoding: 'utf8' });
const drain = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

async function fixture(t, { runnerOver = {}, now } = {}) {
  const root = mkTmpRoot('suite-lane-');
  const repo = path.join(root, 'near');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'master');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'alpha\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'one');
  const snap = await snapshotTree(repo);
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const ids = new Map();
  const calls = [];
  const held = new Map();
  const waiting = new Map();
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h; },
    clearTimeout: (h) => { const i = pending.indexOf(h); if (i >= 0) pending.splice(i, 1); },
    setInterval: () => ({}),
    clearInterval: () => {},
  };
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 5000 + calls.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.finish = (code) => {
      child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code, null));
    };
    const job = ids.get(path.basename(path.dirname(opts.cwd))) || path.basename(path.dirname(opts.cwd));
    calls.push({ cmd, args, job });
    held.set(job, child);
    if (waiting.has(job)) waiting.get(job)();
    return child;
  };
  const isolation = noneIsolation({ user: 'suite-test', kill: () => {} });
  const runner = createSuiteRunner({ root, work, isolation, spawn, timers, now, platform: 'linux', arch: 'x64', ...runnerOver });
  t.after(() => {
    runner.close();
    releaseSnapshot(snap);
    spawnSync('chmod', ['-R', 'u+w', root], { timeout: 30000, killSignal: 'SIGKILL' });
  });
  const body = (id, extra = {}) => (ids.set(path.basename(jobPaths(work, id).dir), id), {
    id, attempt: 1, repoKey: snap.repoKey, kind: 'hand', scope: 'full', snap: snap.snap, treeHash: snap.treeHash,
    indexTree: snap.indexTree, sha: snap.head, branch: snap.branch, trunk: snap.trunk, refs: snap.refs,
    candidates: snap.candidates, files: [], flags: {}, ...extra,
  });
  const upload = async (b, origin = null) => {
    const r = await runner.submit(b, { origin });
    if (r.state !== 'awaiting-pack') return r;
    const pack = fs.readFileSync((await buildPack(snap, { have: r.have })).file);
    assert.strictEqual((await runner.putPack(b.id, 0, pack)).ok, true);
    return runner.commit(b.id, { bytes: pack.length, sha256: crypto.createHash('sha256').update(pack).digest('hex') });
  };
  const spawned = (list) => Promise.all(list.map((id) => (held.has(id) ? Promise.resolve() : new Promise((r) => waiting.set(id, r)))));
  return { root, runner, calls, held, pending, body, upload, spawned };
}

async function waitState(runner, id, state) {
  for (;;) {
    const r = await runner.poll([id], { wait: 1 });
    if (r.jobs[0].state === state) return r.jobs[0];
  }
}

test('lane argv reaches the spawned command in order, after --reporter=dot and before the files, with the asked time limit', async (t) => {
  const f = await fixture(t);
  await f.upload(f.body('lj', { lane: RELEASE, files: ['test/a.test.js'], timeoutMs: 80 * MIN }));
  await f.spawned(['lj']);
  const call = f.calls.find((c) => c.job === 'lj');
  assert.deepStrictEqual([call.cmd, ...call.args], [process.execPath, 'scripts/run-tests.js', '--reporter=dot', '--lane=release', '--shard=1/2', 'test/a.test.js']);
  assert.ok(f.pending.some((h) => h.ms === 4800000), 'the run timer is the lane job timeoutMs, not clamped to 36 minutes');
  f.held.get('lj').finish(0);
  await waitState(f.runner, 'lj', 'done');
});

const REFUSALS = [
  ['a bad name', { lane: { name: 'Release_1', argv: [] } }, 'bad lane'],
  ['a non-array argv', { lane: { name: 'release', argv: '--lane=release' } }, 'bad lane'],
  ['17 argv items', { lane: { name: 'release', argv: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q'] } }, 'bad lane'],
  ['an item with a space', { lane: { name: 'release', argv: ['--lane release'] } }, 'bad lane'],
  ['an item with ;', { lane: { name: 'release', argv: ['a;rm'] } }, 'bad lane'],
  ['an item with $(', { lane: { name: 'release', argv: ['$(id)'] } }, 'bad lane'],
  ['a 129-character item', { lane: { name: 'release', argv: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] } }, 'bad lane'],
  ['a timeoutMs over the 90-minute ceiling', { lane: { name: 'release', argv: [] }, timeoutMs: 5400001 }, 'bad timeoutMs'],
];

for (const [label, extra, error] of REFUSALS) {
  test(`a lane job with ${label} is refused at submit with ${error}`, async (t) => {
    const f = await fixture(t);
    assert.deepStrictEqual(await f.runner.submit(f.body('bad', extra)), { ok: false, status: 400, error });
  });
}

test('a 128-character item, 16 items and a job at exactly the ceiling are accepted', async (t) => {
  const f = await fixture(t);
  const long = 'a'.repeat(128);
  const r = await f.runner.submit(f.body('edge', { lane: { name: 'r', argv: [long, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p'] }, timeoutMs: 5400000 }));
  assert.deepStrictEqual([r.ok, r.state], [true, 'awaiting-pack']);
});

test('a job without a lane at 91 minutes is refused, and at 90 its command is the plain one', async (t) => {
  const f = await fixture(t);
  assert.deepStrictEqual(await f.runner.submit(f.body('p91', { timeoutMs: 91 * MIN })), { ok: false, status: 400, error: 'bad timeoutMs' });
  const up = await f.upload(f.body('p90', { files: ['test/a.test.js'], timeoutMs: 90 * MIN }));
  assert.strictEqual(up.ok, true, `ENTER: the 90-minute job was accepted (${JSON.stringify(up)})`);
  await f.spawned(['p90']);
  const call = f.calls.find((c) => c.job === 'p90');
  assert.deepStrictEqual([call.cmd, ...call.args], [process.execPath, 'scripts/run-tests.js', '--reporter=dot', 'test/a.test.js']);
  assert.ok(f.pending.some((h) => h.ms === 5400000));
  f.held.get('p90').finish(0);
  const done = await waitState(f.runner, 'p90', 'done');
  assert.strictEqual('lane' in done.record, false);
});

test('t3127: an 80-minute job without a lane keeps its 80-minute kill timer, is not extended, and info advertises the 90-minute maximum', async (t) => {
  const f = await fixture(t, { runnerOver: { slots: 2 } });
  assert.strictEqual((await f.runner.info()).limits.maxTimeoutMs, 5400000);
  await f.upload(f.body('o1'));
  await f.spawned(['o1']);
  assert.strictEqual((await f.upload(f.body('g80', { files: ['test/a.test.js'], timeoutMs: 80 * MIN, exclusive: true }))).state, 'queued');
  assert.strictEqual((await f.runner.poll(['g80'])).jobs[0].state, 'queued', 'an exclusive no-lane job waits for the slot: it is not extended');
  f.held.get('o1').finish(0);
  await f.spawned(['g80']);
  assert.ok(f.pending.some((h) => h.ms === 4800000), 'the run timer is the job timeoutMs, not clamped to 36 minutes');
  assert.strictEqual(f.pending.some((h) => h.ms === 2160000), false);
  f.held.get('g80').finish(0);
  await waitState(f.runner, 'g80', 'done');
});

test('a ceiling of 0 refuses lane jobs with lanes off and advertises no lanes; the default advertises 90 minutes', async (t) => {
  const off = await fixture(t, { runnerOver: { laneMaxMinutes: 0 } });
  assert.deepStrictEqual(await off.runner.submit(off.body('l0', { lane: RELEASE })), { ok: false, status: 400, error: 'lanes off' });
  assert.strictEqual('lanes' in await off.runner.info(), false);
  assert.strictEqual(off.runner.lanes(), null);
  const on = await fixture(t);
  assert.deepStrictEqual((await on.runner.info()).lanes, { maxMs: 5400000 });
  assert.deepStrictEqual(on.runner.lanes(), { maxMs: 5400000 });
});

test('a second extended job from the same home is refused 429 lane busy while one from another home is accepted', async (t) => {
  const f = await fixture(t);
  const first = await f.runner.submit(f.body('ext-a1', { lane: RELEASE, timeoutMs: 50 * MIN }), { origin: 'home-a' });
  assert.deepStrictEqual([first.ok, first.state], [true, 'awaiting-pack']);
  assert.deepStrictEqual(await f.runner.submit(f.body('ext-a2', { lane: RELEASE, timeoutMs: 50 * MIN }), { origin: 'home-a' }), { ok: false, status: 429, error: 'lane busy' });
  const other = await f.runner.submit(f.body('ext-b1', { lane: RELEASE, timeoutMs: 50 * MIN }), { origin: 'home-b' });
  assert.deepStrictEqual([other.ok, other.state], [true, 'awaiting-pack']);
  const short = await f.runner.submit(f.body('lane-a-short', { lane: RELEASE, timeoutMs: 36 * MIN }), { origin: 'home-a' });
  assert.deepStrictEqual([short.ok, short.state], [true, 'awaiting-pack']);
});

test('an ordinary job submitted after an extended one starts first when the slot frees', async (t) => {
  const f = await fixture(t);
  await f.upload(f.body('blocker'));
  await f.spawned(['blocker']);
  assert.strictEqual((await f.upload(f.body('long', { lane: RELEASE, timeoutMs: 60 * MIN }))).state, 'queued');
  assert.strictEqual((await f.upload(f.body('short'))).state, 'queued');
  assert.deepStrictEqual((await f.runner.activity()).waiting.map((j) => [j.id, j.lane || null]), [['short', null], ['long', 'release']]);
  f.held.get('blocker').finish(0);
  await f.spawned(['short']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['blocker', 'short']);
  f.held.get('short').finish(0);
  await f.spawned(['long']);
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['blocker', 'short', 'long']);
  f.held.get('long').finish(0);
  await waitState(f.runner, 'long', 'done');
});

test('an extended exclusive job runs beside another job on an honouring runner and is reported ignored', async (t) => {
  const f = await fixture(t, { runnerOver: { slots: 2 } });
  await f.upload(f.body('o1'));
  await f.spawned(['o1']);
  assert.strictEqual((await f.upload(f.body('lx', { lane: RELEASE, timeoutMs: 60 * MIN, exclusive: true }))).state, 'queued');
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 2, inUse: 2 }, 'the extended job took the second slot at once');
  await f.spawned(['lx']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['o1', 'lx']);
  const a = await f.runner.activity();
  assert.deepStrictEqual(a.running.map((j) => [j.id, j.exclusive || null, j.lane || null]), [['o1', null, null], ['lx', 'ignored', 'release']]);
  const info = await f.runner.info();
  assert.deepStrictEqual([info.exclusive, info.slots], ['honour', { total: 2, inUse: 2 }]);
  const [polled] = (await f.runner.poll(['lx'])).jobs;
  assert.deepStrictEqual([polled.exclusive, polled.exclusiveReason], ['ignored', 'lane']);
  assert.deepStrictEqual(a.running.map((j) => j.exclusiveReason || null), [null, 'lane']);
  for (const id of ['o1', 'lx']) f.held.get(id).finish(0);
  await waitState(f.runner, 'lx', 'done');
});

test('an extended exclusive job on a runner set to ignore is reported ignored by mode', async (t) => {
  const f = await fixture(t, { runnerOver: { slots: 2, exclusive: 'ignore' } });
  await f.upload(f.body('o1'));
  await f.spawned(['o1']);
  assert.strictEqual((await f.upload(f.body('lx', { lane: RELEASE, timeoutMs: 60 * MIN, exclusive: true }))).state, 'queued');
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 2, inUse: 2 }, 'the extended job took the second slot at once');
  await f.spawned(['lx']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['o1', 'lx']);
  const a = await f.runner.activity();
  assert.deepStrictEqual(a.running.map((j) => [j.id, j.exclusive || null, j.lane || null]), [['o1', null, null], ['lx', 'ignored', 'release']]);
  const info = await f.runner.info();
  assert.deepStrictEqual([info.exclusive, info.slots], ['ignore', { total: 2, inUse: 2 }]);
  const [polled] = (await f.runner.poll(['lx'])).jobs;
  assert.deepStrictEqual([polled.exclusive, polled.exclusiveReason], ['ignored', 'mode']);
  assert.deepStrictEqual(a.running.map((j) => j.exclusiveReason || null), [null, 'mode']);
  for (const id of ['o1', 'lx']) f.held.get(id).finish(0);
  await waitState(f.runner, 'lx', 'done');
});

test('a lane job polled every minute for 50 simulated minutes under a 90-minute ceiling finishes done, not lease-expired or timeout', async (t) => {
  let clock = 1000;
  const f = await fixture(t, { now: () => clock, runnerOver: { laneMaxMinutes: 90 } });
  await f.upload(f.body('fifty', { lane: RELEASE, timeoutMs: 80 * MIN }), 'home-a');
  await f.spawned(['fifty']);
  const end = clock + 50 * MIN;
  while (clock < end) {
    clock += MIN;
    await f.runner.poll(['fifty']);
    await f.runner.tick();
  }
  assert.deepStrictEqual((await f.runner.poll(['fifty'])).jobs.map((j) => [j.state, j.reason]), [['running', null]]);
  assert.ok(f.pending.some((h) => h.ms === 4800000), 'ENTER: the run timer allows 80 minutes');
  f.held.get('fifty').finish(0);
  const done = await waitState(f.runner, 'fifty', 'done');
  assert.deepStrictEqual([done.reason, done.exit, done.record.outcome, done.record.lane], [null, { code: 0, signal: null }, 'pass', 'release']);
  const ledger = fs.readFileSync(path.join(f.root, 'suite-runner', 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(ledger.map((r) => [r.id, r.lane]), [['fifty', 'release']]);
  assert.deepStrictEqual((await f.runner.activity()).recent.map((j) => [j.id, j.lane, j.outcome]), [['fifty', 'release', 'pass']]);
});
