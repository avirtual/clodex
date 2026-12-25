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
const { aheadTests } = require('./lib/run-ahead');
const { snapshotTree, releaseSnapshot, buildPack } = require('../suite-snapshot');
const { createSuiteRunner, noneIsolation, resolveFs, userIsolation, envIdentity, jobPaths, jobPath, jobLang } = require('../suite-runner');

const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z', GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' };
const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false'];
const HELPER = path.join(__dirname, '..', 'docker', 'web', 'clodex-suite-exec');
const SOURCE = path.join(__dirname, '..', 'suite-runner.js');

function g(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...IDENT, ...args], { timeout: 30000, killSignal: 'SIGKILL', env: ENV, encoding: 'utf8' });
}

const ahead = aheadTests(4);
const SLOTS = new Map();
const jobOf = (dir) => SLOTS.get(path.basename(dir)) || path.basename(dir);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function buildNear() {
  const repo = path.join(mkTmpRoot('suite-runner-near-'), 'near');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'master');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"x"}\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'one');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'alpha dirty\n');
  return { repo, snap: await snapshotTree(repo), packs: new Map() };
}

let near = null;
const nearOnce = () => (near ||= buildNear());
test.after(async () => { if (near) releaseSnapshot((await near).snap); });

async function buildLinkedNear() {
  const root = mkTmpRoot('suite-runner-linked-');
  const outside = path.join(root, 'home');
  fs.mkdirSync(path.join(outside, 'keys'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'keys', 'id'), 'secret\n');
  const repo = path.join(root, 'near');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'master');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"linked"}\n');
  fs.symlinkSync(outside, path.join(repo, 'link'));
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'one');
  return { repo, outside, snap: await snapshotTree(repo), packs: new Map() };
}

let linkedNear = null;
const linkedNearOnce = () => (linkedNear ||= buildLinkedNear());
test.after(async () => { if (linkedNear) releaseSnapshot((await linkedNear).snap); });

async function packOnce({ snap, packs }, have) {
  const key = [...have].sort().join(' ');
  if (!packs.has(key)) packs.set(key, buildPack(snap, { have }).then((p) => fs.readFileSync(p.file)));
  return packs.get(key);
}

async function fixture(t, { onSpawn, now, limits, kill, wrap, runnerOver, near: nearIn } = {}) {
  const root = mkTmpRoot('suite-runner-');
  const nearObj = await (nearIn || nearOnce());
  const { repo, snap: built } = nearObj;
  const snap = structuredClone(built);
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const calls = [];
  const kills = [];
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h; },
    clearTimeout: (h) => { const i = pending.indexOf(h); if (i >= 0) pending.splice(i, 1); },
    setInterval: () => ({}),
    clearInterval: () => {},
  };
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 4000 + calls.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.finish = (code, signal = null) => {
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code, signal));
    };
    const call = { cmd, args, opts, child, job: jobOf(opts.cwd ? path.dirname(opts.cwd) : args[3]), parentEnv: { ...process.env } };
    calls.push(call);
    (onSpawn || ((c) => { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); }))(call);
    return child;
  };
  const base = noneIsolation({ user: 'suite-test', kill: kill || ((pid, sig) => kills.push([pid, sig])) });
  const isolation = wrap ? wrap(base) : base;
  const make = (over = {}) => createSuiteRunner({ root, work, isolation, limits, spawn, now, timers, platform: 'linux', arch: 'x64', ...over });
  const runner = make(runnerOver);
  t.after(() => {
    runner.close();
    spawnSync('chmod', ['-R', 'u+w', root], { timeout: 30000, killSignal: 'SIGKILL' });
  });
  const body = (id, kind = 'hand', extra = {}) => (SLOTS.set(path.basename(jobPaths(work, id).dir), id), {
    id, attempt: 1, repoKey: snap.repoKey, kind, scope: 'full', snap: snap.snap, treeHash: snap.treeHash,
    indexTree: snap.indexTree, sha: snap.head, branch: snap.branch, trunk: snap.trunk, refs: snap.refs,
    candidates: snap.candidates, files: [], flags: {}, ...extra,
  });
  const upload = async (b) => {
    const r = await runner.submit(b);
    if (r.state !== 'awaiting-pack') return r;
    const pack = await packOnce(nearObj, r.have);
    assert.strictEqual((await runner.putPack(b.id, 0, pack)).ok, true);
    return runner.commit(b.id, { bytes: pack.length, sha256: sha256(pack) });
  };
  return { root, repo, work: fs.realpathSync(work), snap, runner, calls, kills, pending, body, upload, make, timers };
}

async function waitState(runner, id, state) {
  for (;;) {
    const r = await runner.poll([id], { wait: 1 });
    if (r.jobs[0].state === state) return r.jobs[0];
  }
}

test('the queue runs post-merge, then verify, then hand, whatever the submit order', ahead(async (t) => {
  const order = [];
  let blocker = null;
  const f = await fixture(t, {
    onSpawn: (c) => {
      order.push(c.job);
      if (c.job === 'blocker') blocker = c.child;
      else c.child.finish(0);
    },
  });
  assert.strictEqual((await f.upload(f.body('blocker', 'hand'))).state, 'queued');
  await waitState(f.runner, 'blocker', 'running');
  for (const [id, kind] of [['a-hand', 'hand'], ['b-verify', 'verify'], ['c-post', 'post-merge']]) {
    assert.strictEqual((await f.runner.submit(f.body(id, kind))).state, 'queued');
  }
  const positions = (await f.runner.poll(['a-hand', 'b-verify', 'c-post'])).jobs.map((j) => [j.id, j.position]);
  assert.deepStrictEqual(positions, [['a-hand', 3], ['b-verify', 2], ['c-post', 1]]);
  blocker.finish(0);
  await waitState(f.runner, 'a-hand', 'done');
  assert.deepStrictEqual(order, ['blocker', 'c-post', 'b-verify', 'a-hand']);
}));

test('t2461: a shadow job waits behind every deciding and hand job whatever its kind, shadow jobs keep kind order, and the listing marks them', ahead(async (t) => {
  const order = [];
  let blocker = null;
  const f = await fixture(t, {
    onSpawn: (c) => {
      order.push(c.job);
      if (c.job === 'blocker') blocker = c.child;
      else c.child.finish(0);
    },
  });
  assert.strictEqual((await f.upload(f.body('blocker', 'hand'))).state, 'queued');
  await waitState(f.runner, 'blocker', 'running');
  for (const [id, kind, extra] of [['s-post', 'post-merge', { shadow: true }], ['a-hand', 'hand', {}], ['b-verify', 'verify', {}], ['s-verify', 'verify', { shadow: true }]]) {
    assert.strictEqual((await f.runner.submit(f.body(id, kind, extra))).state, 'queued');
  }
  const waiting = (await f.runner.activity()).waiting.map((j) => [j.id, j.kind, j.shadow === true]);
  assert.deepStrictEqual(waiting, [['b-verify', 'verify', false], ['a-hand', 'hand', false], ['s-post', 'post-merge', true], ['s-verify', 'verify', true]]);
  blocker.finish(0);
  for (const id of ['b-verify', 'a-hand', 's-post', 's-verify']) await waitState(f.runner, id, 'done');
  assert.deepStrictEqual(order, ['blocker', 'b-verify', 'a-hand', 's-post', 's-verify']);
}));

const LONG_LANE = { lane: { name: 'release', argv: ['--lane=release'] }, timeoutMs: 60 * 60000 };
for (const [what, queued, expected] of [
  ['a hand job queued 31 min ago runs before a verify queued 1 min ago',
    [['hand-31', 'hand', 31], ['verify-1', 'verify', 1]], ['hand-31', 'verify-1']],
  ['a hand job queued 29 min ago still runs after a verify queued 1 min ago',
    [['hand-29', 'hand', 29], ['verify-1', 'verify', 1]], ['verify-1', 'hand-29']],
  ['two aged jobs keep arrival order and a young post-merge follows them',
    [['hand-40', 'hand', 40], ['verify-35', 'verify', 35], ['post-1', 'post-merge', 1]], ['hand-40', 'verify-35', 'post-1']],
  ['an aged post-merge older than an aged hand job goes first',
    [['post-40', 'post-merge', 40], ['hand-35', 'hand', 35], ['verify-1', 'verify', 1]], ['post-40', 'hand-35', 'verify-1']],
  ['an aged shadow job runs before a younger shadow job and behind every other job',
    [['s-verify-40', 'verify', 40, { shadow: true }], ['s-post-5', 'post-merge', 5, { shadow: true }], ['hand-1', 'hand', 1]], ['hand-1', 's-verify-40', 's-post-5']],
  ['an extended lane job queued 31 min ago runs before the ordinary jobs that arrived after it',
    [['long-31', 'hand', 31, LONG_LANE], ['hand-2', 'hand', 2], ['verify-1', 'verify', 1]], ['long-31', 'verify-1', 'hand-2']],
  ['an extended lane job queued 29 min ago still runs after the ordinary jobs that arrived after it',
    [['long-29', 'hand', 29, LONG_LANE], ['hand-2', 'hand', 2], ['verify-1', 'verify', 1]], ['verify-1', 'hand-2', 'long-29']],
  ['an aged extended lane job keeps arrival order among aged ordinary jobs',
    [['hand-45', 'hand', 45], ['long-40', 'hand', 40, LONG_LANE], ['verify-35', 'verify', 35]], ['hand-45', 'long-40', 'verify-35']],
]) {
  test(`t3017: ${what}, and the positions and the listing say so`, ahead(async (t) => {
    const end = 1800000000000;
    let clock = end - 60 * 60000;
    const f = await holdingFixture(t, { now: () => clock });
    await f.upload(f.body('blocker'));
    await f.spawned(['blocker']);
    for (const [id, kind, minutes, extra] of queued) {
      clock = end - minutes * 60000;
      assert.strictEqual((await f.runner.submit(f.body(id, kind, extra))).state, 'queued');
    }
    clock = end;
    const positions = (await f.runner.poll(expected)).jobs.map((j) => [j.id, j.position]);
    assert.deepStrictEqual(positions, expected.map((id, i) => [id, i + 1]));
    assert.deepStrictEqual((await f.runner.activity()).waiting.map((j) => j.id), expected);
    for (const id of ['blocker', ...expected]) {
      await f.spawned([id]);
      f.held.get(id).finish(0);
    }
    await waitState(f.runner, expected[expected.length - 1], 'done');
    assert.deepStrictEqual(f.calls.map((c) => c.job), ['blocker', ...expected]);
  }));
}

test('t2461: a submit whose shadow is not a boolean is refused', ahead(async (t) => {
  const f = await fixture(t);
  const res = await f.runner.submit(f.body('bad-shadow', 'verify', { shadow: 'yes' }));
  assert.deepStrictEqual(res, { ok: false, status: 400, error: 'bad shadow' });
}));

test('t2461: a submit carrying a field this runner does not know is accepted, so a client may send shadow to a runner older than it', ahead(async (t) => {
  const f = await fixture(t);
  const res = await f.runner.submit(f.body('future', 'verify', { notYetKnown: true }));
  assert.strictEqual(res.state, 'awaiting-pack');
}));

test('submit is idempotent on id and refuses the same id with another treeHash', ahead(async (t) => {
  const f = await fixture(t);
  const first = await f.runner.submit(f.body('j1'));
  assert.strictEqual(first.state, 'awaiting-pack');
  const again = await f.runner.submit(f.body('j1'));
  assert.deepStrictEqual(again, { ok: true, id: 'j1', state: 'awaiting-pack', position: null, have: first.have });
  const other = await f.runner.submit(f.body('j1', 'hand', { treeHash: 'e'.repeat(40) }));
  assert.deepStrictEqual(other, { ok: false, status: 409, error: 'job id already submitted with a different treeHash' });
}));

test('a long-poll on a finished or unknown job answers at once and arms no wait', ahead(async (t) => {
  const f = await fixture(t);
  assert.strictEqual((await f.upload(f.body('j1'))).state, 'queued');
  await waitState(f.runner, 'j1', 'done');
  const armed = f.pending.length;
  const rows = [[['j1'], ['done']], [['nope'], ['gone']], [['j1', 'nope'], ['done', 'gone']]];
  const got = [];
  for (const [ids] of rows) got.push([ids, (await f.runner.poll(ids, { wait: 25000 })).jobs.map((j) => j.state)]);
  assert.deepStrictEqual(got, rows);
  assert.strictEqual(f.pending.length, armed);
}));

test('a pack upload at the wrong offset answers 409 with the size held', ahead(async (t) => {
  const f = await fixture(t);
  await f.runner.submit(f.body('j1'));
  assert.deepStrictEqual(await f.runner.putPack('j1', 5, Buffer.from('abc')), { ok: false, status: 409, error: 'offset is not the current size', have: 0 });
  assert.deepStrictEqual(await f.runner.putPack('j1', 0, Buffer.from('abc')), { ok: true, size: 3 });
  assert.deepStrictEqual(await f.runner.putPack('j1', 0, Buffer.from('abc')), { ok: false, status: 409, error: 'offset is not the current size', have: 3 });
}));

test('commit hashes and ingests the pack from its file in readChunk slices, never reading it whole', ahead.alone(async (t) => {
  const f = await fixture(t, { limits: { readChunk: 64 } });
  const read = [];
  const real = fs.readFileSync;
  fs.readFileSync = function spy(p, ...rest) { read.push(String(p)); return real.call(this, p, ...rest); };
  t.after(() => { fs.readFileSync = real; });
  const sub = await f.runner.submit(f.body('j1'));
  assert.strictEqual(sub.state, 'awaiting-pack');
  const pack = real((await buildPack(f.snap, { have: sub.have })).file);
  assert.ok(pack.length > 4 * 64, `ENTER: the pack spans several read chunks (${pack.length} bytes)`);
  assert.strictEqual((await f.runner.putPack('j1', 0, pack)).ok, true);
  const committed = await f.runner.commit('j1', { bytes: pack.length, sha256: sha256(pack) });
  fs.readFileSync = real;
  assert.strictEqual(committed.state, 'queued', JSON.stringify(committed));
  assert.deepStrictEqual(read.filter((p) => path.basename(p) === 'pack'), []);
  await waitState(f.runner, 'j1', 'done');
  assert.strictEqual((await f.runner.poll(['j1'])).jobs[0].reason, null);
}));

test('a commit whose sha256 does not match the uploaded pack is refused', ahead(async (t) => {
  const f = await fixture(t);
  await f.runner.submit(f.body('j1'));
  await f.runner.putPack('j1', 0, Buffer.from('abc'));
  assert.deepStrictEqual(await f.runner.commit('j1', { bytes: 3, sha256: sha256(Buffer.from('abd')) }), { ok: false, status: 400, error: 'pack hash mismatch' });
  assert.strictEqual((await f.runner.poll(['j1'])).jobs[0].state, 'awaiting-pack');
}));

test('a job not polled for longer than the lease is cancelled as lease-expired', ahead(async (t) => {
  let clock = 1000;
  const f = await fixture(t, { now: () => clock });
  await f.runner.submit(f.body('j1'));
  const rows = [];
  for (const at of [121000, 121001]) {
    clock = at;
    await f.runner.tick();
    const snapshot = JSON.parse(fs.readFileSync(path.join(f.root, 'suite-runner', 'jobs', 'j1', 'job.json'), 'utf8'));
    rows.push([at, snapshot.state, snapshot.reason]);
  }
  assert.deepStrictEqual(rows, [[121000, 'awaiting-pack', null], [121001, 'done', 'lease-expired']]);
}));

test('t2425: a queued job polled every 25 s for 40 min behind a running job keeps its lease and then starts', ahead(async (t) => {
  let clock = 1000;
  let blocker = null;
  const order = [];
  const f = await fixture(t, {
    now: () => clock,
    onSpawn: (c) => {
      order.push(c.job);
      if (c.job === 'blocker') blocker = c.child;
      else { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); }
    },
  });
  await f.upload(f.body('blocker', 'hand'));
  await waitState(f.runner, 'blocker', 'running');
  assert.strictEqual((await f.runner.submit(f.body('waiting', 'hand'))).state, 'queued');
  const end = clock + 40 * 60 * 1000;
  while (clock < end) {
    clock += 25000;
    await f.runner.poll(['blocker', 'waiting']);
    await f.runner.tick();
  }
  const held = (await f.runner.poll(['blocker', 'waiting'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(held, [['blocker', 'running', null], ['waiting', 'queued', null]]);
  blocker.finish(0);
  const done = await waitState(f.runner, 'waiting', 'done');
  assert.deepStrictEqual([order, done.reason, done.exit], [['blocker', 'waiting'], null, { code: 0, signal: null }]);
}));

test('a restarted runner recovers each state as the table says', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const store = path.join(f.root, 'suite-runner', 'jobs');
  const rows = [
    { id: 'r-await', state: 'awaiting-pack', want: ['gone', undefined] },
    { id: 'r-queued', state: 'queued', want: ['queued', null] },
    { id: 'r-setup', state: 'setup', want: ['done', 'runner-restart'] },
    { id: 'r-running', state: 'running', want: ['done', 'runner-restart'] },
    { id: 'r-done', state: 'done', want: ['done', null] },
  ];
  rows.forEach((row, i) => {
    fs.mkdirSync(path.join(store, row.id), { recursive: true });
    const job = { ...f.body(row.id), state: row.state, reason: null, exit: null, seq: i + 1, queuedAt: 1, startedAt: null, endedAt: Date.now(), out: { stdoutBytes: 0, stderrBytes: 0, truncated: false } };
    fs.writeFileSync(path.join(store, row.id, 'job.json'), JSON.stringify(job));
  });
  fs.writeFileSync(path.join(store, 'r-done', 'stdout'), 'TOTALS: 3 pass, 1 fail, 4 tests\n');
  const runner = f.make();
  t.after(() => runner.close());
  const got = (await runner.poll(rows.map((r) => r.id))).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(got, rows.map((r) => [r.id, ...r.want]));
  assert.strictEqual(fs.existsSync(path.join(store, 'r-await')), false);
  assert.deepStrictEqual(await runner.output('r-done'), { ok: true, total: 32, offset: 0, text: 'TOTALS: 3 pass, 1 fail, 4 tests\n' });
}));

test('cancelling a queued job reaps and kills nothing while another job runs', ahead(async (t) => {
  const seen = [];
  let blocker = null;
  const f = await fixture(t, {
    onSpawn: (c) => { if (c.job === 'blocker') blocker = c.child; else c.child.finish(0); },
    wrap: (base) => ({
      ...base,
      kill: (child, jobDir) => { seen.push(['kill', jobOf(jobDir)]); return base.kill(child, jobDir); },
      reap: (jobDir) => { seen.push(['reap', jobOf(jobDir)]); return base.reap(jobDir); },
    }),
  });
  await f.upload(f.body('blocker', 'hand'));
  await waitState(f.runner, 'blocker', 'running');
  assert.strictEqual((await f.runner.submit(f.body('waiting', 'hand'))).state, 'queued');
  await f.runner.cancel('waiting');
  const states = (await f.runner.poll(['blocker', 'waiting'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(states, [['blocker', 'running', null], ['waiting', 'done', 'cancelled']]);
  assert.deepStrictEqual(seen, []);
  blocker.finish(0);
  await waitState(f.runner, 'blocker', 'done');
}));

test('a cancel that lands while submit or commit keeps the mirror refs leaves the job cancelled and unrun', ahead(async (t) => {
  let armed = null;
  let runner = null;
  const f = await fixture(t, {
    now: () => {
      if (armed && /\bat keep \(/.test(new Error().stack)) { const id = armed; armed = null; runner.cancel(id); }
      return Date.now();
    },
  });
  runner = f.runner;
  const viaCommit = await f.runner.submit(f.body('via-commit'));
  assert.strictEqual(viaCommit.state, 'awaiting-pack', 'ENTER: the first job needs a pack');
  const pack = fs.readFileSync((await buildPack(f.snap, { have: viaCommit.have })).file);
  assert.strictEqual((await f.runner.putPack('via-commit', 0, pack)).ok, true);
  armed = 'via-commit';
  const committed = await f.runner.commit('via-commit', { bytes: pack.length, sha256: sha256(pack) });
  armed = 'via-submit';
  const submitted = await f.runner.submit(f.body('via-submit'));
  assert.deepStrictEqual([committed, submitted], [
    { ok: false, status: 409, error: 'job is done', state: 'done' },
    { ok: false, status: 409, error: 'job is done', state: 'done' },
  ]);
  const states = (await f.runner.poll(['via-commit', 'via-submit'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(states, [['via-commit', 'done', 'cancelled'], ['via-submit', 'done', 'cancelled']]);
  assert.deepStrictEqual(f.calls.map((c) => c.job), []);
}));

test('start() runs nothing until the restart reaps have finished', ahead(async (t) => {
  const reaps = [];
  let gate = null;
  const f = await fixture(t, {
    wrap: (base) => ({ ...base, reap: (jobDir) => { reaps.push(jobOf(jobDir)); return gate ? gate.then(() => base.reap(jobDir)) : base.reap(jobDir); } }),
  });
  await f.upload(f.body('first'));
  await waitState(f.runner, 'first', 'done');
  f.runner.close();
  const store = path.join(f.root, 'suite-runner', 'jobs');
  const stored = (id, state, seq) => {
    fs.mkdirSync(path.join(store, id), { recursive: true });
    fs.writeFileSync(path.join(store, id, 'job.json'), JSON.stringify({ ...f.body(id), state, reason: null, exit: null, seq, queuedAt: 1, startedAt: state === 'running' ? 2 : null, endedAt: null, lastSeen: Date.now(), out: { stdoutBytes: 0, stderrBytes: 0, truncated: false } }));
  };
  stored('was-running', 'running', 50);
  stored('next', 'queued', 51);
  let release;
  gate = new Promise((r) => { release = r; });
  reaps.length = 0;
  const runner = f.make();
  t.after(() => runner.close());
  runner.start();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(reaps, ['was-running'], 'ENTER: the restart reap is in flight');
  const held = (await runner.poll(['was-running', 'next'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(held, [['was-running', 'done', 'runner-restart'], ['next', 'queued', null]]);
  release();
  await waitState(runner, 'next', 'done');
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['first', 'next']);
}));

test('a job past its timeout has its process group killed and ends as timeout', ahead(async (t) => {
  let child = null;
  const f = await fixture(t, {
    onSpawn: (c) => { child = c.child; },
    kill: (pid, sig) => { f.kills.push([pid, sig]); child.finish(null, 'SIGKILL'); },
  });
  await f.upload(f.body('slow', 'hand', { timeoutMs: 5000 }));
  await waitState(f.runner, 'slow', 'running');
  const timer = f.pending.find((h) => h.ms === 5000);
  assert.ok(timer, 'ENTER: the run armed its 5000 ms timer');
  assert.deepStrictEqual(f.kills, []);
  timer.fn();
  assert.deepStrictEqual(f.kills, [[-4000, 'SIGKILL']]);
  const done = await waitState(f.runner, 'slow', 'done');
  assert.deepStrictEqual([done.reason, done.exit, done.record.outcome], ['timeout', { code: null, signal: 'SIGKILL' }, 'unknown']);
}));

test('a cancel kill still in flight holds the next job until it lands', ahead(async (t) => {
  const seen = [];
  const children = {};
  let release = null;
  const f = await fixture(t, {
    onSpawn: (c) => { seen.push(['spawn', c.job]); children[c.job] = c.child; if (c.job !== 'first') c.child.finish(0); },
    wrap: (base) => ({
      ...base,
      kill: (child, jobDir) => {
        seen.push(['kill', jobOf(jobDir)]);
        return new Promise((resolve) => { release = () => { seen.push(['kill-landed', jobOf(jobDir)]); resolve(); }; });
      },
      reap: (jobDir) => { seen.push(['reap', jobOf(jobDir)]); return base.reap(jobDir); },
    }),
  });
  await f.upload(f.body('first', 'hand'));
  await waitState(f.runner, 'first', 'running');
  assert.strictEqual((await f.runner.submit(f.body('next', 'hand'))).state, 'queued');
  await f.runner.cancel('first');
  children.first.finish(null, 'SIGKILL');
  const first = await waitState(f.runner, 'first', 'done');
  assert.strictEqual(first.reason, 'cancelled', 'ENTER: the first job ended cancelled');
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(seen, [['spawn', 'first'], ['kill', 'first']]);
  assert.strictEqual((await f.runner.poll(['next'])).jobs[0].state, 'queued');
  release();
  await waitState(f.runner, 'next', 'done');
  assert.deepStrictEqual(seen, [['spawn', 'first'], ['kill', 'first'], ['kill-landed', 'first'], ['reap', 'first'], ['spawn', 'next'], ['reap', 'next']]);
}));

test('a cancel after the timeout kill sends no second kill and the next job waits for the first one to land', ahead(async (t) => {
  const seen = [];
  const children = {};
  let release = null;
  const f = await fixture(t, {
    onSpawn: (c) => { seen.push(['spawn', c.job]); children[c.job] = c.child; if (c.job !== 'first') c.child.finish(0); },
    wrap: (base) => ({
      ...base,
      kill: (child, jobDir) => {
        const n = seen.filter((s) => s[0] === 'kill').length + 1;
        seen.push(['kill', jobOf(jobDir)]);
        return new Promise((resolve) => { if (n === 1) release = () => { seen.push(['kill-landed', jobOf(jobDir)]); resolve(); }; else resolve(); });
      },
      reap: (jobDir) => { seen.push(['reap', jobOf(jobDir)]); return base.reap(jobDir); },
    }),
  });
  await f.upload(f.body('first', 'hand', { timeoutMs: 5000 }));
  await waitState(f.runner, 'first', 'running');
  assert.strictEqual((await f.runner.submit(f.body('next', 'hand'))).state, 'queued');
  const timer = f.pending.find((h) => h.ms === 5000);
  assert.ok(timer, 'ENTER: the run armed its 5000 ms timer');
  timer.fn();
  await f.runner.cancel('first');
  children.first.finish(null, 'SIGKILL');
  await waitState(f.runner, 'first', 'done');
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(seen, [['spawn', 'first'], ['kill', 'first']]);
  release();
  await waitState(f.runner, 'next', 'done');
  assert.deepStrictEqual(seen, [['spawn', 'first'], ['kill', 'first'], ['kill-landed', 'first'], ['reap', 'first'], ['spawn', 'next'], ['reap', 'next']]);
}));

test('the test process gets an environment built from empty: no parent token reaches it', ahead.alone(async (t) => {
  const planted = { CLODEX_SUITE_TOKEN: 'planted-suite', CLAUDE_CODE_OAUTH_TOKEN: 'planted-oauth', CLODEX_REMOTE_TOKEN: 'planted-remote' };
  const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
  Object.assign(process.env, planted);
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const f = await fixture(t);
  await f.upload(f.body('envjob', 'hand', { flags: { CLODEX_TEST_LOCK: '0' }, env: { TEAM_VAR: 'team value' }, files: ['test/a.test.js'] }));
  await waitState(f.runner, 'envjob', 'done');
  const call = f.calls.find((c) => c.job === 'envjob');
  assert.strictEqual(call.parentEnv.CLODEX_SUITE_TOKEN, 'planted-suite', 'ENTER: the token was in the parent env at spawn');
  const jobDir = jobPaths(f.work, 'envjob').dir;
  assert.deepStrictEqual(call.opts.env, {
    TEAM_VAR: 'team value',
    CLODEX_TEST_LOCK: '0',
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: path.join(jobDir, 'home'),
    TMPDIR: path.join(jobDir, 'tmp'),
    GIT_CEILING_DIRECTORIES: jobDir,
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    USER: 'suite-test',
    LOGNAME: 'suite-test',
    SHELL: '/bin/sh',
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  });
  assert.deepStrictEqual([call.cmd, ...call.args], [process.execPath, 'scripts/run-tests.js', '--reporter=dot', 'test/a.test.js']);
}));

test('the job PATH and LANG are fixed per platform and arch', () => {
  assert.deepStrictEqual([
    ['linux', 'x64', jobPath('linux', 'x64'), jobLang('linux')],
    ['linux', 'arm64', jobPath('linux', 'arm64'), jobLang('linux')],
    ['darwin', 'arm64', jobPath('darwin', 'arm64'), jobLang('darwin')],
    ['darwin', 'x64', jobPath('darwin', 'x64'), jobLang('darwin')],
  ], [
    ['linux', 'x64', '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'C.UTF-8'],
    ['linux', 'arm64', '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'C.UTF-8'],
    ['darwin', 'arm64', '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'en_US.UTF-8'],
    ['darwin', 'x64', '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'en_US.UTF-8'],
  ]);
});

test('a darwin arm64 runner hands the test process the Homebrew PATH and en_US.UTF-8', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { platform: 'darwin', arch: 'arm64' } });
  await f.upload(f.body('macjob', 'hand', { files: ['test/a.test.js'] }));
  await waitState(f.runner, 'macjob', 'done');
  const call = f.calls.find((c) => c.job === 'macjob');
  assert.ok(call, 'ENTER: the job spawned');
  assert.deepStrictEqual([call.opts.env.PATH, call.opts.env.LANG], [
    '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'en_US.UTF-8',
  ]);
}));

function gitProbe(jobDir, env, tag) {
  const run = (rel, ...args) => {
    const r = spawnSync('git', ['-C', path.join(jobDir, rel), ...args], { timeout: 30000, killSignal: 'SIGKILL', env: { ...env, PATH: ENV.PATH }, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : `fail: ${/not a git repository/.test(r.stderr) ? 'not a git repository' : r.stderr.trim()}`;
  };
  for (const d of [`fresh-${tag}`, `sub-${tag}`]) fs.mkdirSync(path.join(jobDir, 'tmp', d));
  return {
    tmp: run('tmp', 'rev-parse', '--show-toplevel'),
    fresh: run(path.join('tmp', `fresh-${tag}`), 'rev-parse', '--show-toplevel'),
    tree: run('tree', 'rev-parse', '--show-toplevel'),
    init: run(path.join('tmp', `sub-${tag}`), 'init', '-q'),
    subRepo: fs.existsSync(path.join(jobDir, 'tmp', `sub-${tag}`, '.git')),
  };
}

test('with the job env git finds the job tree but no repository above the job dir, even when the work root parent is a repository; without the ceiling it walks up', ahead(async (t) => {
  const seen = {};
  const f = await fixture(t, {
    onSpawn: (c) => {
      const jobDir = path.dirname(c.opts.cwd);
      const { GIT_CEILING_DIRECTORIES, ...bare } = c.opts.env;
      seen.jobDir = jobDir;
      seen.ceiling = GIT_CEILING_DIRECTORIES;
      seen.without = gitProbe(jobDir, bare, 'without');
      seen.withJobEnv = gitProbe(jobDir, c.opts.env, 'with');
      c.child.finish(0);
    },
  });
  g(f.root, 'init', '-q', '-b', 'master');
  g(f.root, 'commit', '-q', '--allow-empty', '-m', 'outer');
  const refs = () => g(f.root, 'for-each-ref') + g(f.root, 'worktree', 'list', '--porcelain');
  const before = refs();
  await f.upload(f.body('ceil', 'hand'));
  await waitState(f.runner, 'ceil', 'done');
  const outer = fs.realpathSync(f.root);
  const jobDir = jobPaths(f.work, 'ceil').dir;
  assert.strictEqual(seen.jobDir, jobDir, 'ENTER: the job spawned in its job dir');
  assert.deepStrictEqual(seen.without, {
    tmp: outer, fresh: outer, tree: path.join(jobDir, 'tree'), init: '', subRepo: true,
  });
  assert.deepStrictEqual(seen.withJobEnv, {
    tmp: 'fail: not a git repository', fresh: 'fail: not a git repository', tree: path.join(jobDir, 'tree'), init: '', subRepo: true,
  });
  assert.strictEqual(refs(), before);
  assert.strictEqual(seen.ceiling, jobDir);
}));

test('the setup step env carries GIT_CEILING_DIRECTORIES set to the job dir under both isolation modes', ahead(async (t) => {
  const seen = {};
  const want = {};
  for (const mode of ['none', 'user']) {
    const f = await fixture(t, {
      onSpawn: (c) => c.child.finish(1),
      wrap: mode === 'user' ? (base) => ({ ...base, mode: 'user', spawn: userIsolation({ user: 'suite-test' }).spawn }) : undefined,
    });
    const id = `ceil-setup-${mode}`;
    await f.upload(f.body(id, 'hand', { setup: { run: 'npm ci', key: ['package.json'], paths: ['node_modules'] } }));
    await waitState(f.runner, id, 'done');
    assert.strictEqual(f.calls.length, 1, 'ENTER: only the setup step ran');
    const c = f.calls[0];
    const env = mode === 'user'
      ? Object.fromEntries(c.args.slice(4, c.args.indexOf('--')).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]))
      : c.opts.env;
    seen[mode] = [mode === 'user' ? c.args[c.args.indexOf('--') + 1] : c.cmd, Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('GIT_')))];
    want[mode] = ['/bin/sh', { GIT_CEILING_DIRECTORIES: jobPaths(f.work, id).dir }];
  }
  assert.deepStrictEqual(seen, want);
}));

test('a submit may not set GIT_CEILING_DIRECTORIES', ahead(async (t) => {
  const f = await fixture(t);
  const r = await f.runner.submit(f.body('ceil-env', 'hand', { env: { GIT_CEILING_DIRECTORIES: '/' } }));
  assert.deepStrictEqual([r.ok, r.error], [false, 'env key not allowed: GIT_CEILING_DIRECTORIES']);
}));

test('t3018: a merge job may name its merge and base by full commit id, and no other job, value or CLODEX_ name gets in', ahead(async (t) => {
  const f = await fixture(t);
  const [sha, base] = ['a'.repeat(40), 'b'.repeat(40)];
  const env = { CLODEX_MERGE_SHA: sha, CLODEX_MERGE_BASE: base };
  assert.deepStrictEqual((await f.runner.info()).jobEnv, ['CLODEX_MERGE_SHA', 'CLODEX_MERGE_BASE']);
  await f.upload(f.body('merge-env', 'post-merge', { env }));
  await waitState(f.runner, 'merge-env', 'done');
  assert.deepStrictEqual([f.calls[0].opts.env.CLODEX_MERGE_SHA, f.calls[0].opts.env.CLODEX_MERGE_BASE], [sha, base]);
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`K${i}`, 'v']));
  assert.strictEqual((await f.runner.submit(f.body('merge-env-32', 'post-merge', { env: { ...full, ...env } }))).ok, true);
  for (const [kind, over, error] of [
    ['post-merge', { CLODEX_MERGE_SHA: 'master' }, 'bad env value: CLODEX_MERGE_SHA'],
    ['post-merge', { CLODEX_MERGE_BASE: `${base}\n` }, 'bad env value: CLODEX_MERGE_BASE'],
    ['post-merge', { CLODEX_MERGE_BASE: [base] }, 'bad env value: CLODEX_MERGE_BASE'],
    ['post-merge', { CLODEX_MERGE_TREE: sha }, 'env key not allowed: CLODEX_MERGE_TREE'],
    ['post-merge', { ...full, K32: 'v' }, 'bad env'],
    ['verify', {}, 'env key not allowed: CLODEX_MERGE_SHA'],
    ['hand', {}, 'env key not allowed: CLODEX_MERGE_SHA'],
  ]) {
    const r = await f.runner.submit(f.body(`merge-env-${kind}-${error.length}`, kind, { env: { ...env, ...over } }));
    assert.deepStrictEqual([r.ok, r.error], [false, error]);
  }
}));

test('envIdentity stamps the job locale of the platform, not the node process LANG', async () => {
  const env = { LANG: 'de_DE.ISO8859-1' };
  const ids = {};
  for (const platform of ['linux', 'darwin']) ids[platform] = await envIdentity({ isolation: 'user', env, imageFile: '/nonexistent/image.json', platform });
  assert.deepStrictEqual([ids.linux.lang, ids.darwin.lang], ['C.UTF-8', 'en_US.UTF-8']);
  assert.notStrictEqual(ids.linux.envKey, ids.darwin.envKey);
});

const LONG_ID = 't2267-runner-fixes-from-the-first-real-run-hand-attempt-0001-abc';
const LONG_ID_2 = 't2267-runner-fixes-from-the-first-real-run-hand-attempt-0002-abc';

test('under the default work root a 64-character job id gets a tree, home and temp dir of at most 40 bytes each, distinct per id', () => {
  assert.strictEqual(LONG_ID.length, 64);
  const a = jobPaths('/var/lib/clodex-suite', LONG_ID);
  const b = jobPaths('/var/lib/clodex-suite', LONG_ID_2);
  const lengths = [a.tree, a.home, a.tmp, b.tree, b.home, b.tmp].map((p) => Buffer.byteLength(p));
  assert.deepStrictEqual(lengths.map((n) => n <= 40), [true, true, true, true, true, true], `lengths ${lengths}`);
  assert.strictEqual(new Set([a.tree, a.home, a.tmp, b.tree, b.home, b.tmp]).size, 6);
  for (const p of [a.tree, a.home, a.tmp]) assert.ok(p.startsWith('/var/lib/clodex-suite/jobs/'), p);
});

test('a job runs in its short paths, the record keeps the full id, and prepare opens only its own mirror', ahead(async (t) => {
  const prepared = [];
  const f = await fixture(t, { wrap: (base) => ({ ...base, async prepare(jobDir, mirror) { prepared.push([jobDir, mirror]); } }) });
  await f.upload(f.body(LONG_ID));
  const done = await waitState(f.runner, LONG_ID, 'done');
  const short = jobPaths(f.work, LONG_ID);
  const call = f.calls.find((c) => c.job === LONG_ID);
  assert.ok(call, 'ENTER: the long-id job spawned');
  assert.deepStrictEqual([call.opts.cwd, call.opts.env.HOME, call.opts.env.TMPDIR], [short.tree, short.home, short.tmp]);
  assert.strictEqual(done.record.id, LONG_ID);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'suite-runner', 'jobs', LONG_ID, 'job.json'), 'utf8')).id, LONG_ID);
  const mirror = path.join(f.work, 'mirrors', `${f.snap.repoKey}.git`);
  assert.deepStrictEqual(prepared, [[short.dir, mirror]]);
  const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
  assert.deepStrictEqual([mode(path.join(f.work, 'mirrors')), mode(mirror), mode(path.join(f.work, 'deps'))], ['711', '700', '711']);
  await f.runner.tick();
  assert.deepStrictEqual([fs.existsSync(path.join(f.root, 'suite-runner', 'cache.json')), fs.existsSync(path.join(f.work, 'cache.json'))], [true, false], 'the cache index names every repo\'s deps, so it stays out of the work root');
}));

test('a runner moves a cache index left in the work root into its data root', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  fs.writeFileSync(path.join(f.work, 'cache.json'), JSON.stringify({ 'deps/x/y': 7 }));
  fs.mkdirSync(path.join(f.work, 'deps', 'x', 'y'), { recursive: true });
  fs.writeFileSync(path.join(f.work, 'deps', 'x', 'y.json'), '{}');
  const runner = f.make();
  t.after(() => runner.close());
  assert.strictEqual(fs.existsSync(path.join(f.work, 'cache.json')), false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'suite-runner', 'cache.json'), 'utf8')), { 'deps/x/y': 7 });
}));

test('a runner chmods every mirror it finds at start to 0700', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const stale = path.join(f.work, 'mirrors', `${'c'.repeat(40)}.git`);
  fs.mkdirSync(stale, { mode: 0o755 });
  fs.chmodSync(stale, 0o755);
  const runner = f.make();
  t.after(() => runner.close());
  assert.strictEqual((fs.statSync(stale).mode & 0o777).toString(8), '700');
}));

test('the environment key changes with the image version and with the image revision', async (t) => {
  const root = mkTmpRoot('suite-image-');
  const keyOf = async (image) => {
    const file = path.join(root, `${crypto.randomUUID()}.json`);
    fs.writeFileSync(file, JSON.stringify(image));
    return envIdentity({ isolation: 'user', env: {}, imageFile: file });
  };
  const base = await keyOf({ version: '5.175.0', rev: '924a9e23d4a1f0c2b3e4f5a6b7c8d9e0f1a2b3c4' });
  const rev = await keyOf({ version: '5.175.0', rev: '0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c' });
  const ver = await keyOf({ version: '5.176.0', rev: '924a9e23d4a1f0c2b3e4f5a6b7c8d9e0f1a2b3c4' });
  assert.deepStrictEqual([base.imageVersion, base.imageRev], ['5.175.0', '924a9e23d4a1f0c2b3e4f5a6b7c8d9e0f1a2b3c4']);
  assert.strictEqual(new Set([base.envKey, rev.envKey, ver.envKey]).size, 3);
  assert.ok(fs.readFileSync(SOURCE, 'utf8').includes("imageFile = '/etc/clodex/image.json'"), 'the default is the file the Dockerfile writes');
});

function listing(dir) {
  const out = {};
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isDirectory()) { out[r] = { type: 'dir', mode: st.mode & 0o777 }; walk(r); } else out[r] = { type: 'file', mode: st.mode & 0o777, text: fs.readFileSync(path.join(dir, r), 'utf8') };
    }
  };
  walk('');
  return out;
}

test('deps cache: a miss runs setup once and seals the entry, a hit links it and runs no setup', ahead(async (t) => {
  const links = [];
  const iso = [];
  const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
  const f = await fixture(t, {
    wrap: (base) => ({
      ...base,
      async prepare(jobDir, mirror, ...rest) {
        const entry = rest[0];
        iso.push(['prepare', jobOf(jobDir), rest, [path.dirname(path.dirname(entry)), path.dirname(entry), entry].map(mode)]);
        fs.chmodSync(entry, 0o750);
      },
      reap: (jobDir, ...rest) => { iso.push(['reap', jobOf(jobDir), rest]); return base.reap(jobDir); },
    }),
    onSpawn: (c) => {
      if (c.cmd === '/bin/sh') {
        fs.mkdirSync(path.join(c.opts.cwd, 'node_modules'));
        fs.writeFileSync(path.join(c.opts.cwd, 'node_modules', 'x.txt'), 'built\n');
      } else {
        const p = path.join(c.opts.cwd, 'node_modules');
        links.push([c.job, fs.lstatSync(p).isSymbolicLink(), fs.readlinkSync(p)]);
      }
      c.child.finish(0);
    },
  });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await f.upload(f.body('d1', 'hand', { setup }));
  await waitState(f.runner, 'd1', 'done');
  await f.runner.submit(f.body('d2', 'hand', { setup }));
  await waitState(f.runner, 'd2', 'done');
  const setupRuns = f.calls.map((c) => [c.job, c.cmd === '/bin/sh' ? 'setup' : 'test']);
  assert.deepStrictEqual(setupRuns, [['d1', 'setup'], ['d1', 'test'], ['d2', 'test']]);
  const repoDeps = path.join(f.work, 'deps', f.snap.repoKey);
  const entries = fs.readdirSync(repoDeps).filter((n) => !n.endsWith('.json'));
  assert.strictEqual((fs.statSync(repoDeps).mode & 0o777).toString(8), '711', 'a job cannot list the repo\'s deps entries');
  assert.strictEqual(entries.length, 1);
  const entry = path.join(repoDeps, entries[0]);
  assert.deepStrictEqual(listing(entry), {
    node_modules: { type: 'dir', mode: 0o555 },
    'node_modules/x.txt': { type: 'file', mode: 0o444, text: 'built\n' },
  });
  const target = path.join(entry, 'node_modules');
  assert.deepStrictEqual(links, [['d1', true, target], ['d2', true, target]]);
  assert.deepStrictEqual(iso, [
    ['prepare', 'd1', [entry], ['711', '711', '700']],
    ['reap', 'd1', [entry]],
    ['prepare', 'd2', [entry], ['711', '711', '700']],
    ['reap', 'd2', [entry]],
  ]);
  assert.strictEqual(mode(`${entry}.json`), '600');
}));

const REFUSED_LINK = (rel, part) => `suite-runner: setup path ${JSON.stringify(rel)} refused: ${JSON.stringify(part)} is a symbolic link\n`;
const LINKED_SETUP = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };

async function linkedFixture(t, onSetup = () => {}) {
  const near = await linkedNearOnce();
  const restored = [];
  const f = await fixture(t, {
    near,
    onSpawn: (c) => {
      if (c.cmd === '/bin/sh') {
        fs.mkdirSync(path.join(c.opts.cwd, 'node_modules'));
        fs.writeFileSync(path.join(c.opts.cwd, 'node_modules', 'x.txt'), 'built\n');
        onSetup(c);
      } else {
        const p = path.join(c.opts.cwd, 'node_modules');
        restored.push([c.job, fs.lstatSync(p).isSymbolicLink(), fs.readFileSync(path.join(p, 'x.txt'), 'utf8')]);
      }
      c.child.finish(0);
    },
  });
  const stderrOf = async (id) => (await f.runner.output(id, { stream: 'stderr' })).text;
  const run = async (id, setup) => {
    await (id === 'first' ? f.upload(f.body(id, 'hand', { setup })) : f.runner.submit(f.body(id, 'hand', { setup })));
    const job = await waitState(f.runner, id, 'done');
    return [job.reason, job.exit, await stderrOf(id)];
  };
  const calls = () => f.calls.map((c) => [c.job, c.cmd === '/bin/sh' ? 'setup' : 'test']);
  return { f, near, restored, run, calls, outside: listing(near.outside) };
}

test('t3131 native miss: a setup path through a symlink in the uploaded tree, or through a link the setup step made, fails setup and moves nothing from behind the link', ahead(async (t) => {
  const { near, run, calls, outside } = await linkedFixture(t, (c) => {
    if (c.job === 'made') fs.symlinkSync(near.outside, path.join(c.opts.cwd, 'made'));
  });
  assert.strictEqual(outside['keys/id'].text, 'secret\n', 'ENTER: the folder behind the link holds the file');
  assert.deepStrictEqual(await run('first', { ...LINKED_SETUP, paths: ['link/keys'] }), ['setup-failed', null, REFUSED_LINK('link/keys', 'link')]);
  assert.deepStrictEqual(await run('made', { ...LINKED_SETUP, run: 'npm ci --made', paths: ['made/keys'] }), ['setup-failed', null, REFUSED_LINK('made/keys', 'made')]);
  assert.deepStrictEqual(calls(), [['first', 'setup'], ['made', 'setup']]);
  assert.deepStrictEqual(fs.readdirSync(path.join(near.outside, 'keys')), ['id']);
  assert.deepStrictEqual(listing(near.outside), outside);
}));

test('t3131 native hit: a cached entry restored through a symlink in the tree is refused before anything is removed, while an honest node_modules entry caches and restores', ahead(async (t) => {
  const { f, near, restored, run, calls, outside } = await linkedFixture(t);
  assert.deepStrictEqual(await run('first', LINKED_SETUP), [null, { code: 0, signal: null }, ''], 'ENTER: an honest node_modules entry seals on a miss');
  const repoDeps = path.join(f.work, 'deps', f.snap.repoKey);
  const markers = fs.readdirSync(repoDeps).filter((n) => n.endsWith('.json'));
  assert.strictEqual(markers.length, 1);
  fs.mkdirSync(path.join(repoDeps, markers[0].slice(0, -'.json'.length), 'link', 'keys'), { recursive: true });
  assert.deepStrictEqual(await run('hit', { ...LINKED_SETUP, paths: ['link/keys'] }), ['setup-failed', null, REFUSED_LINK('link/keys', 'link')]);
  assert.deepStrictEqual(await run('again', LINKED_SETUP), [null, { code: 0, signal: null }, '']);
  assert.deepStrictEqual(calls(), [['first', 'setup'], ['first', 'test'], ['again', 'test']]);
  assert.deepStrictEqual(restored, [['first', true, 'built\n'], ['again', true, 'built\n']]);
  assert.deepStrictEqual(listing(near.outside), outside);
}));

test('a runner closes every deps entry and marker it finds at start', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const repo = path.join(f.work, 'deps', 'c'.repeat(40));
  const entry = path.join(repo, 'e'.repeat(64));
  fs.mkdirSync(entry, { recursive: true });
  fs.writeFileSync(`${entry}.json`, '{}');
  for (const [p, m] of [[path.join(f.work, 'deps'), 0o755], [repo, 0o755], [entry, 0o755], [`${entry}.json`, 0o644]]) fs.chmodSync(p, m);
  const runner = f.make();
  t.after(() => runner.close());
  const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
  assert.deepStrictEqual([path.join(f.work, 'deps'), repo, entry, `${entry}.json`].map(mode), ['711', '711', '700', '600']);
}));

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

test('a runner chmods its work root to 0711 at start', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  fs.chmodSync(f.work, 0o755);
  const runner = f.make();
  t.after(() => runner.close());
  assert.strictEqual((fs.statSync(f.work).mode & 0o777).toString(8), '711');
}));

test('at start the runner reconciles the cache index with the disk as the table says', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const repo = 'c'.repeat(40);
  const rows = [
    { name: 'a'.repeat(64), index: 11, dir: true, marker: true, want: 'kept' },
    { name: 'b'.repeat(64), index: 12, dir: false, marker: false, want: 'dropped' },
    { name: 'd'.repeat(64), index: null, dir: true, marker: true, want: 'removed' },
    { name: 'e'.repeat(64), index: 13, dir: true, marker: false, want: 'removed' },
  ];
  const cache = {};
  for (const row of rows) {
    const entry = path.join(f.work, 'deps', repo, row.name);
    if (row.dir) fs.mkdirSync(path.join(entry, 'node_modules'), { recursive: true });
    if (row.marker) fs.writeFileSync(`${entry}.json`, '{}');
    if (row.index != null) cache[path.join('deps', repo, row.name)] = row.index;
  }
  fs.mkdirSync(path.join(f.work, 'mirrors', `${'f'.repeat(40)}.git`));
  cache[path.join('mirrors', `${'9'.repeat(40)}.git`)] = 14;
  const cacheFile = path.join(f.root, 'suite-runner', 'cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  const runner = f.make();
  t.after(() => runner.close());
  await settle();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cacheFile, 'utf8')), { [`deps/${repo}/${'a'.repeat(64)}`]: 11 });
  assert.deepStrictEqual(listing(path.join(f.work, 'deps')), {
    [repo]: { type: 'dir', mode: 0o711 },
    [`${repo}/${'a'.repeat(64)}`]: { type: 'dir', mode: 0o700 },
    [`${repo}/${'a'.repeat(64)}/node_modules`]: { type: 'dir', mode: 0o755 },
    [`${repo}/${'a'.repeat(64)}.json`]: { type: 'file', mode: 0o600, text: '{}' },
  }, 'ENTER: the kept row survives on disk');
  assert.deepStrictEqual(fs.readdirSync(path.join(f.work, 'mirrors')), [`${'f'.repeat(40)}.git`]);
}));

test('reconciliation finishes before the first job runs, and a later start with a live job does not run it', ahead(async (t) => {
  let gate = null;
  const seen = [];
  const repo = 'c'.repeat(40);
  const orphan = (name) => { const p = path.join(f.work, 'deps', repo, name); fs.mkdirSync(p, { recursive: true }); return p; };
  let f = null;
  f = await fixture(t, {
    now: () => 1000,
    wrap: (base) => ({
      ...base,
      reap: (jobDir, ...rest) => (gate ? gate.then(() => base.reap(jobDir, ...rest)) : base.reap(jobDir, ...rest)),
      prepare: (jobDir, ...rest) => { seen.push([jobOf(jobDir), fs.existsSync(path.join(f.work, 'deps', repo, 'a'.repeat(64)))]); return base.prepare(jobDir, ...rest); },
    }),
    onSpawn: (c) => { if (c.job !== 'held') { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); } },
  });
  await f.upload(f.body('first'));
  await waitState(f.runner, 'first', 'done');
  f.runner.close();
  const store = path.join(f.root, 'suite-runner', 'jobs');
  const stored = (id, state, seq) => {
    fs.mkdirSync(path.join(store, id), { recursive: true });
    fs.writeFileSync(path.join(store, id, 'job.json'), JSON.stringify({ ...f.body(id), state, reason: null, exit: null, seq, queuedAt: 1, startedAt: state === 'running' ? 2 : null, endedAt: null, lastSeen: Date.now(), out: { stdoutBytes: 0, stderrBytes: 0, truncated: false } }));
  };
  stored('was-running', 'running', 50);
  stored('next', 'queued', 51);
  const stale = orphan('a'.repeat(64));
  let release;
  gate = new Promise((r) => { release = r; });
  seen.length = 0;
  const runner = f.make();
  t.after(() => runner.close());
  runner.start();
  await settle();
  assert.deepStrictEqual((await runner.poll(['next'])).jobs.map((j) => [j.id, j.state]), [['next', 'queued']]);
  assert.deepStrictEqual([seen, fs.existsSync(stale)], [[], true], 'ENTER: reconciliation is held and no job has started');
  release();
  gate = null;
  await waitState(runner, 'next', 'done');
  assert.deepStrictEqual(seen, [['next', false]]);
  await runner.submit(f.body('held'));
  await waitState(runner, 'held', 'running');
  const later = orphan('b'.repeat(64));
  runner.start();
  await settle();
  assert.strictEqual(fs.existsSync(later), true);
}));

test('a job whose cache entry was dropped at start is a plain miss: setup runs once and the job passes', ahead(async (t) => {
  const onSpawn = (c) => {
    if (c.cmd === '/bin/sh') {
      fs.mkdirSync(path.join(c.opts.cwd, 'node_modules'));
      fs.writeFileSync(path.join(c.opts.cwd, 'node_modules', 'x.txt'), 'built\n');
    } else c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
    c.child.finish(0);
  };
  const f = await fixture(t, { onSpawn });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await f.upload(f.body('d1', 'hand', { setup }));
  await waitState(f.runner, 'd1', 'done');
  f.runner.close();
  const repoDeps = path.join(f.work, 'deps', f.snap.repoKey);
  const [name] = fs.readdirSync(repoDeps).filter((n) => !n.endsWith('.json'));
  fs.chmodSync(path.join(repoDeps, name), 0o700);
  spawnSync('chmod', ['-R', 'u+w', path.join(repoDeps, name)], { timeout: 30000, killSignal: 'SIGKILL' });
  fs.rmSync(path.join(repoDeps, name), { recursive: true });
  assert.strictEqual(fs.existsSync(path.join(repoDeps, `${name}.json`)), true, 'ENTER: the marker outlived its entry');
  f.calls.length = 0;
  const runner = f.make();
  t.after(() => runner.close());
  await runner.submit(f.body('d2', 'hand', { setup }));
  const done = await waitState(runner, 'd2', 'done');
  assert.deepStrictEqual(f.calls.map((c) => [c.job, c.cmd === '/bin/sh' ? 'setup' : 'test']), [['d2', 'setup'], ['d2', 'test']]);
  assert.deepStrictEqual([done.reason, done.exit], [null, { code: 0, signal: null }]);
  assert.deepStrictEqual(listing(path.join(repoDeps, name)), {
    node_modules: { type: 'dir', mode: 0o555 },
    'node_modules/x.txt': { type: 'file', mode: 0o444, text: 'built\n' },
  });
}));

test('a runner moves its state from the old root into its data root, and a fresh start leaves the old root empty', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const data = path.join(f.root, 'data');
  const old = path.join(f.root, 'home');
  const oldState = path.join(old, 'suite-runner');
  fs.mkdirSync(path.join(oldState, 'jobs', 'm1'), { recursive: true });
  fs.writeFileSync(path.join(oldState, 'jobs', 'm1', 'job.json'), JSON.stringify({ ...f.body('m1'), state: 'done', reason: null, exit: null, seq: 4, queuedAt: 1, endedAt: Date.now(), out: { stdoutBytes: 0, stderrBytes: 0, truncated: false } }));
  fs.writeFileSync(path.join(oldState, 'cache.json'), '{"deps/x/y":7}');
  fs.mkdirSync(path.join(f.work, 'deps', 'x', 'y'), { recursive: true });
  fs.writeFileSync(path.join(f.work, 'deps', 'x', 'y.json'), '{}');
  fs.writeFileSync(path.join(oldState, 'ledger.jsonl'), '{"id":"m1"}\n');
  const moved = f.make({ root: data, oldRoot: old });
  t.after(() => moved.close());
  assert.deepStrictEqual((await moved.poll(['m1'])).jobs.map((j) => [j.id, j.state]), [['m1', 'done']]);
  assert.deepStrictEqual([
    fs.readFileSync(path.join(data, 'suite-runner', 'cache.json'), 'utf8'),
    fs.readFileSync(path.join(data, 'suite-runner', 'ledger.jsonl'), 'utf8'),
    (fs.statSync(path.join(data, 'suite-runner')).mode & 0o777).toString(8),
    fs.readdirSync(old),
  ], ['{"deps/x/y":7}', '{"id":"m1"}\n', '700', []]);
  const freshOld = path.join(f.root, 'fresh-home');
  fs.mkdirSync(freshOld);
  const fresh = f.make({ root: path.join(f.root, 'fresh-data'), oldRoot: freshOld });
  t.after(() => fresh.close());
  assert.deepStrictEqual([fs.readdirSync(freshOld), fs.existsSync(path.join(f.root, 'fresh-data', 'suite-runner', 'jobs'))], [[], true]);
}));

test('a failing setup ends the job setup-failed with the setup output and runs no tests', ahead(async (t) => {
  const f = await fixture(t, {
    onSpawn: (c) => { c.child.stderr.write('npm ERR! boom\n'); c.child.finish(1); },
  });
  await f.upload(f.body('sf', 'hand', { setup: { run: 'npm ci', key: ['package.json'], paths: ['node_modules'] } }));
  const done = await waitState(f.runner, 'sf', 'done');
  assert.deepStrictEqual([done.reason, done.exit], ['setup-failed', { code: 1, signal: null }]);
  assert.strictEqual((await f.runner.output('sf', { stream: 'stderr' })).text, 'npm ERR! boom\n');
  assert.deepStrictEqual(f.calls.map((c) => c.cmd), ['/bin/sh']);
}));

test('cache eviction never runs while a job is live', ahead(async (t) => {
  const clock = 30 * 24 * 3600 * 1000;
  const f = await fixture(t, { now: () => clock });
  const rel = path.join('deps', f.snap.repoKey, 'a'.repeat(64));
  fs.mkdirSync(path.join(f.work, rel), { recursive: true });
  fs.writeFileSync(path.join(f.work, `${rel}.json`), '{}');
  fs.writeFileSync(path.join(f.root, 'suite-runner', 'cache.json'), JSON.stringify({ [rel]: 0 }));
  await f.runner.submit(f.body('live'));
  assert.strictEqual((await f.runner.poll(['live'])).jobs[0].state, 'awaiting-pack', 'ENTER: a live job');
  await f.runner.tick();
  assert.strictEqual(fs.existsSync(path.join(f.work, rel)), true);
  await f.runner.cancel('live');
  await f.runner.tick();
  assert.strictEqual(fs.existsSync(path.join(f.work, rel)), false);
}));

test('t2480: eviction sets a cache entry aside as a .gone~ sibling before removing it, and a boot after a quit mid-removal unindexes it and sweeps the sibling', ahead(async (t) => {
  const clock = 30 * 24 * 3600 * 1000;
  const removals = [];
  const f = await fixture(t, {
    now: () => clock,
    runnerOver: { removeTree: (p) => new Promise((resolve) => { removals.push({ p, resolve }); }) },
  });
  await drain();
  const repoDir = path.join(f.work, 'deps', f.snap.repoKey);
  const rel = path.join('deps', f.snap.repoKey, 'a'.repeat(64));
  fs.mkdirSync(path.join(f.work, rel, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(f.work, rel, 'node_modules', 'x.js'), 'x\n');
  fs.writeFileSync(path.join(f.work, `${rel}.json`), '{}');
  const cacheFile = path.join(f.root, 'suite-runner', 'cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ [rel]: 0 }));
  const result = await f.runner.tick();
  await drain();
  assert.deepStrictEqual([result.ran, result.removed, removals.length], [true, [rel], 2], 'the tick ends while both removals are still pending');
  const [goneDir, goneMarker] = removals.map((r) => r.p);
  assert.deepStrictEqual([path.dirname(goneDir), path.basename(goneDir).startsWith('.gone~'), fs.existsSync(path.join(goneDir, 'node_modules', 'x.js')), fs.existsSync(path.join(f.work, rel))],
    [repoDir, true, true, false]);
  assert.deepStrictEqual([path.dirname(goneMarker), fs.existsSync(path.join(f.work, `${rel}.json`)), JSON.parse(fs.readFileSync(cacheFile, 'utf8'))], [repoDir, false, {}]);
  f.runner.close();
  const goneMirror = path.join(f.work, 'mirrors', '.gone~0123456789ab');
  fs.mkdirSync(goneMirror);
  const runner = f.make({ removeTree: (p) => { removals.push({ p }); return Promise.resolve(); } });
  t.after(() => runner.close());
  await drain();
  assert.deepStrictEqual(removals.slice(2).map((r) => r.p).sort(), [goneMirror, goneDir, goneMarker].sort());
  for (const r of removals.slice(0, 2)) r.resolve();
}));

test('t2480: an entry whose eviction rename fails is logged and stays indexed; the next entry is still evicted and the index written', ahead(async (t) => {
  const clock = 30 * 24 * 3600 * 1000;
  const logged = [];
  const f = await fixture(t, { now: () => clock, runnerOver: { removeTree: () => Promise.resolve(), log: (m) => logged.push(m) } });
  await drain();
  const locked = path.join('deps', 'locked', 'a'.repeat(64));
  const open = path.join('deps', f.snap.repoKey, 'b'.repeat(64));
  for (const rel of [locked, open]) {
    fs.mkdirSync(path.join(f.work, rel), { recursive: true });
    fs.writeFileSync(path.join(f.work, `${rel}.json`), '{}');
  }
  const cacheFile = path.join(f.root, 'suite-runner', 'cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ [locked]: 0, [open]: 1 }));
  fs.chmodSync(path.join(f.work, 'deps', 'locked'), 0o555);
  t.after(() => fs.chmodSync(path.join(f.work, 'deps', 'locked'), 0o755));
  const result = await f.runner.tick();
  assert.deepStrictEqual([result.ran, result.removed], [true, [open]]);
  assert.deepStrictEqual([fs.existsSync(path.join(f.work, locked)), fs.existsSync(path.join(f.work, open)), JSON.parse(fs.readFileSync(cacheFile, 'utf8'))], [true, false, { [locked]: 0 }]);
  assert.ok(logged.some((m) => m.startsWith(`suite-runner: evicting ${path.join(f.work, locked)} failed: `)), logged.join('\n'));
}));

test('t2480: a job submitted while the cache size walk is in flight stops eviction before any entry goes', ahead(async (t) => {
  const clock = 30 * 24 * 3600 * 1000;
  let release = null;
  let entered = null;
  const walking = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture(t, { now: () => clock, runnerOver: { sizeOf: () => { entered(); return gate.then(() => 0); } } });
  await drain();
  await f.runner.submit(f.body('warm'));
  await f.runner.cancel('warm');
  assert.strictEqual((await f.runner.poll(['warm'])).jobs[0].state, 'done', 'ENTER: nothing is live before the tick');
  const cacheFile = path.join(f.root, 'suite-runner', 'cache.json');
  const rels = ['a', 'b'].map((c) => path.join('deps', f.snap.repoKey, c.repeat(64)));
  for (const rel of rels) {
    fs.mkdirSync(path.join(f.work, rel), { recursive: true });
    fs.writeFileSync(path.join(f.work, `${rel}.json`), '{}');
  }
  fs.writeFileSync(cacheFile, JSON.stringify({ [rels[0]]: 0, [rels[1]]: 1 }));
  const ticking = f.runner.tick();
  await walking;
  const submitted = await f.runner.submit(f.body('mid-walk'));
  assert.strictEqual(submitted.state, 'awaiting-pack', 'ENTER: the job went live during the walk');
  release();
  assert.deepStrictEqual(await ticking, { ran: false });
  assert.deepStrictEqual([rels.map((rel) => fs.existsSync(path.join(f.work, rel))), Object.keys(JSON.parse(fs.readFileSync(cacheFile, 'utf8')))], [[true, true], rels]);
}));

test('t2480: the cache size walk does no synchronous filesystem call', () => {
  const src = fs.readFileSync(SOURCE, 'utf8');
  const start = src.indexOf('async function bytesOf(');
  assert.ok(start >= 0, 'ENTER: bytesOf is found and async');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.ok(body.includes('fs.promises.readdir'), `ENTER: the body is the walk; got ${body}`);
  assert.doesNotMatch(body, /Sync\(/);
});

test('runJob makes no git call after isolation.prepare', () => {
  const src = fs.readFileSync(SOURCE, 'utf8');
  const start = src.indexOf('async function runJob(');
  const end = src.indexOf('\n  }\n', start);
  const body = src.slice(start, end);
  const cut = body.indexOf('await isolation.prepare(');
  assert.ok(start >= 0 && cut > 0, 'ENTER: runJob calls isolation.prepare');
  assert.match(body.slice(0, cut), /snapshot\.materialize\(/);
  assert.doesNotMatch(body.slice(cut), /snapshot\.|\bgit\(|treeHashOf|materialize/);
});

test('clodex-suite-exec refuses every path outside its work root', (t) => {
  const root = mkTmpRoot('suite-exec-');
  const work = path.join(fs.realpathSync(root), 'work');
  const inside = path.join(work, 'jobs', 'job1');
  const linked = path.join(work, 'jobs', 'job2');
  const entry = path.join(work, 'deps', 'a'.repeat(40), 'b'.repeat(64));
  for (const d of ['tree', 'home', 'tmp']) fs.mkdirSync(path.join(inside, d), { recursive: true });
  fs.mkdirSync(linked, { recursive: true });
  fs.mkdirSync(entry, { recursive: true });
  const outside = path.join(fs.realpathSync(root), 'elsewhere');
  fs.mkdirSync(path.join(outside, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'node_modules', 'keep.txt'), 'kept\n');
  fs.symlinkSync(outside, path.join(linked, 'tree'));
  const mirrors = path.join(work, 'mirrors');
  const own = path.join(mirrors, `${'a'.repeat(40)}.git`);
  const other = path.join(mirrors, `${'b'.repeat(64)}.git`);
  for (const m of [own, other]) { fs.mkdirSync(m, { recursive: true }); fs.chmodSync(m, 0o750); }
  fs.symlinkSync(outside, path.join(mirrors, `${'d'.repeat(40)}.git`));
  fs.mkdirSync(path.join(mirrors, 'not-a-mirror.git'));
  const env = { PATH: process.env.PATH, CLODEX_SUITE_WORK: work, CLODEX_SUITE_USER: 'clodex-suite-test-nouser' };
  const run = (...args) => spawnSync('bash', [HELPER, ...args], { timeout: 30000, killSignal: 'SIGKILL', env, encoding: 'utf8' });
  const rows = [
    ['prepare', outside],
    ['prepare', `${work}/jobs/../../elsewhere`],
    ['prepare', inside],
    ['prepare', inside, outside],
    ['prepare', inside, `${mirrors}/../elsewhere`],
    ['prepare', inside, path.join(mirrors, 'not-a-mirror.git')],
    ['prepare', inside, path.join(mirrors, `${'d'.repeat(40)}.git`)],
    ['run', outside, '--', '/bin/echo', 'hi'],
    ['seal', outside, entry, 'node_modules'],
    ['seal', inside, outside, 'node_modules'],
    ['seal', inside, entry, '../escape'],
    ['seal', linked, entry, 'node_modules'],
    ['reap', outside],
    ['reap', path.join(work, 'jobs')],
    ['prepare', inside, own, outside],
    ['prepare', inside, own, path.join(work, 'deps', 'a'.repeat(40))],
    ['prepare', inside, own, `${work}/deps/../elsewhere`],
    ['reap', inside, outside],
    ['reap', inside, path.join(work, 'deps', 'a'.repeat(40))],
  ];
  const got = rows.map((args) => { const r = run(...args); return [args[0], r.status, /refusing/.test(r.stderr)]; });
  assert.deepStrictEqual(got, rows.map((args) => [args[0], 2, true]));
  assert.strictEqual(fs.existsSync(outside), true);
  assert.strictEqual(fs.lstatSync(path.join(outside, 'node_modules')).isDirectory(), true);
  assert.deepStrictEqual(fs.readdirSync(entry), []);
  assert.strictEqual(fs.existsSync(inside), true, 'a refused reap removes nothing');
  const sibling = path.join(work, 'deps', 'a'.repeat(40), 'c'.repeat(64));
  fs.mkdirSync(sibling);
  for (const e of [entry, sibling]) fs.chmodSync(e, 0o750);
  const enter = run('reap', inside, entry);
  assert.strictEqual(enter.status, 0, `ENTER: an inside job is reaped (${enter.stderr})`);
  assert.strictEqual(fs.existsSync(inside), false);
  assert.deepStrictEqual([own, other].map((m) => (fs.statSync(m).mode & 0o777).toString(8)), ['700', '700'], 'reap closes every mirror');
  assert.deepStrictEqual([entry, sibling].map((e) => (fs.statSync(e).mode & 0o777).toString(8)), ['700', '750'], 'reap closes exactly the named deps entry');
});

test('clodex-suite-exec seal and reap kill the suite user with one kill -1 issued as that user, never pkill', () => {
  const src = fs.readFileSync(HELPER, 'utf8');
  const fn = /^kill_suite\(\) \{\n([^}]*)\n\}$/m.exec(src);
  assert.ok(fn, 'ENTER: the helper defines kill_suite');
  assert.strictEqual(fn[1].trim(), 'setpriv --reuid="$SUITE_USER" --regid="$SUITE_USER" --clear-groups kill -KILL -1 || true');
  const arm = (verb) => new RegExp(`^  ${verb}\\)\\n([\\s\\S]*?)\\n    ;;$`, 'm').exec(src)[1];
  const kills = ['seal', 'reap'].map((verb) => [verb, arm(verb).split('\n').map((l) => l.trim()).filter((l) => /kill/.test(l))]);
  assert.deepStrictEqual(kills, [['seal', ['kill_suite']], ['reap', ['kill_suite']]]);
  assert.strictEqual(/\bpkill\b/.test(src), false);
});

test('clodex-suite-exec prepare closes every mirror before it opens the job\'s own one to the suite group, read-only', () => {
  const src = fs.readFileSync(HELPER, 'utf8');
  const arm = /^ {2}prepare\)\n([\s\S]*?)\n {4};;$/m.exec(src);
  assert.ok(arm, 'ENTER: the helper has a prepare arm');
  const lines = arm[1].split('\n').map((l) => l.trim()).filter((l) => /mirror/.test(l));
  assert.deepStrictEqual(lines, [
    '[ $# -ge 1 ] || die "refusing prepare without the job\'s mirror"',
    'mirror="$(mirror_path "$1")"',
    'close_mirrors',
    'chgrp "$SUITE_USER" "$mirror"',
    'chmod 0750 "$mirror"',
  ]);
});

test('clodex-suite-exec prepare closes every deps entry before it opens only the named one, and seal leaves the sealed entry open to the suite group alone', () => {
  const src = fs.readFileSync(HELPER, 'utf8');
  const arm = (verb) => new RegExp(`^  ${verb}\\)\\n([\\s\\S]*?)\\n    ;;$`, 'm').exec(src)[1].split('\n').map((l) => l.trim());
  assert.deepStrictEqual(arm('prepare').filter((l) => /entry|deps/.test(l)), [
    'entry=""',
    'if [ $# -ge 1 ]; then entry="$(entry_path "$1")"; fi',
    'close_deps',
    'if [ -n "$entry" ]; then',
    'chgrp "$SUITE_USER" "$entry"',
    'chmod 0750 "$entry"',
  ]);
  assert.deepStrictEqual(arm('seal').slice(-4), [
    'chown -R "$owner" "$entry"',
    'chmod -R a-w,a+rX "$entry"',
    'chgrp "$SUITE_USER" "$entry"',
    'chmod 0750 "$entry"',
  ]);
  const fn = /^close_deps\(\) \{\n([^}]*)\n\}$/m.exec(src);
  assert.ok(fn, 'ENTER: the helper defines close_deps');
  assert.deepStrictEqual(fn[1].split('\n').map((l) => l.trim()), [
    'local e',
    'for e in "$WORK"/deps/*/*; do',
    '[ -d "$e" ] && [ ! -L "$e" ] || continue',
    'chmod 0700 "$e"',
    'done',
  ]);
});

test('suite-runner.js and suite-box.js take their fs only through resolve-fs.js', () => {
  for (const file of [SOURCE, path.join(__dirname, '..', 'suite-box.js')]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /^const \{ resolveFs \} = require\('\.\/resolve-fs'\);$/m, file);
    assert.match(src, /^const fs = resolveFs\(\);$/m, file);
    assert.deepStrictEqual(src.match(/require\(\s*['"](?:node:)?(?:original-)?fs(?:\/promises)?['"]\s*\)/g), null, file);
  }
  const helper = fs.readFileSync(path.join(__dirname, '..', 'resolve-fs.js'), 'utf8');
  assert.deepStrictEqual(helper.match(/load\(\s*['"][^'"]+['"]\s*\)/g), ["load('original-fs')", "load('fs')"]);
});

test('resolveFs falls back to fs when original-fs does not resolve', () => {
  const plain = { name: 'fs' };
  const load = (id) => { if (id === 'fs') return plain; throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' }); };
  assert.strictEqual(resolveFs(load), plain);
});

test('sealing deps holding an Electron archive chmods the archive itself, not its members', async (t) => {
  const realFs = resolveFs();
  const root = mkTmpRoot('suite-asar-');
  t.after(() => { spawnSync('chmod', ['-R', 'u+w', root], { timeout: 30000, killSignal: 'SIGKILL' }); realFs.rmSync(root, { recursive: true, force: true }); });
  const jobDir = path.join(root, 'job');
  const entry = path.join(root, 'entry');
  const app = path.join(jobDir, 'tree', 'node_modules', 'electron');
  realFs.mkdirSync(app, { recursive: true });
  realFs.writeFileSync(path.join(app, 'default_app.asar'), 'archive');
  const isArchive = (p) => p.endsWith('.asar');
  const inArchive = (p) => p.includes('.asar/');
  const electronFs = {
    ...realFs,
    lstatSync: (p) => {
      if (inArchive(p)) return { mode: 0o644, isDirectory: () => false, isSymbolicLink: () => false, isFile: () => true };
      if (isArchive(p)) return { mode: realFs.lstatSync(p).mode, isDirectory: () => true, isSymbolicLink: () => false, isFile: () => false };
      return realFs.lstatSync(p);
    },
    readdirSync: (p, ...rest) => (isArchive(p) ? ['default_app.js'] : realFs.readdirSync(p, ...rest)),
    chmodSync: (p, mode) => {
      if (inArchive(p)) throw Object.assign(new Error(`ENOTDIR: not a directory, chmod '${p}'`), { code: 'ENOTDIR' });
      realFs.chmodSync(p, mode);
    },
  };
  const chmods = [];
  const originalFs = { ...realFs, chmodSync: (p, mode) => { chmods.push(p); realFs.chmodSync(p, mode); } };
  const io = resolveFs((id) => ({ 'original-fs': originalFs, fs: electronFs })[id]);
  await noneIsolation({ user: 'suite-test', fs: io }).seal(jobDir, entry, ['node_modules']);
  const archive = path.join(entry, 'node_modules', 'electron', 'default_app.asar');
  assert.ok(chmods.includes(archive), `ENTER: ${chmods.join(', ')}`);
  assert.deepStrictEqual(chmods.filter(inArchive), []);
  assert.strictEqual(realFs.statSync(archive).mode & 0o222, 0);
  assert.strictEqual(realFs.readlinkSync(path.join(jobDir, 'tree', 'node_modules')), path.join(entry, 'node_modules'));
});

const { runArgv, boxIsolation } = require('../suite-box');
const { imagesDocker } = require('./lib/box-images');
const BOX_IMAGE = `sha256:${'b'.repeat(64)}`;
const BOX_IDENTITY = { runner: 'box-host', platform: 'linux', arch: 'arm64', isolation: 'container', box: { imageId: BOX_IMAGE }, envKey: 'b0b0b0b0b0b0' };
const BOX_FIXED_ENV = { HOME: '/tmp/home', TMPDIR: '/tmp', GIT_CEILING_DIRECTORIES: '/job', LANG: 'C.UTF-8', TZ: 'UTC', USER: 'box', LOGNAME: 'box', SHELL: '/bin/sh' };
const drain = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

function fakeBox(opts = {}) {
  const calls = [];
  const box = {
    mode: 'container', user: 'box', node: 'node', detach: true,
    async probe() { return opts.probe ? opts.probe() : { state: 'ready', env: BOX_IDENTITY }; },
    async sweep(keep) { calls.push(['sweep']); if (opts.sweep) await opts.sweep(keep); },
    env() { return { ...BOX_FIXED_ENV }; },
    async prepare(jobDir, mirror, entry) { calls.push(['prepare', jobOf(jobDir), entry ? 'entry' : null]); },
    spawn({ jobDir, cwd, argv, env, spawn: sp, job }) {
      runArgv({ image: BOX_IMAGE, runnerKey: 'k', n: 1, uid: 501, gid: 20, jobDir, job, argv, env });
      calls.push(['spawn', job.id, argv[0], env]);
      return sp(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    },
    async kill(child, jobDir, job) { calls.push(['kill', job.id]); },
    attach(deps, tree, rels) {
      calls.push(['attach', ...rels]);
      for (const rel of rels) {
        if (!fs.existsSync(path.join(deps.entry, rel))) continue;
        fs.rmSync(path.join(tree, rel), { recursive: true, force: true });
        fs.mkdirSync(path.join(tree, rel), { recursive: true });
      }
    },
    async seal(jobDir, entry, rels) {
      calls.push(['seal', jobOf(jobDir), ...rels]);
      for (const rel of rels) {
        const from = path.join(jobDir, 'tree', rel);
        if (!fs.existsSync(from)) continue;
        fs.renameSync(from, path.join(entry, rel));
        fs.mkdirSync(from);
      }
    },
    async reap(jobDir, entry, job) {
      calls.push(['reap', jobOf(jobDir), job.id]);
      if (opts.reap) await opts.reap(job);
      fs.rmSync(jobDir, { recursive: true, force: true });
    },
  };
  return { box, calls };
}

function storeJob(f, id, state, extra = {}) {
  const store = path.join(f.root, 'suite-runner', 'jobs');
  fs.mkdirSync(path.join(store, id), { recursive: true });
  fs.writeFileSync(path.join(store, id, 'job.json'), JSON.stringify({
    ...f.body(id), state, reason: null, exit: null, seq: 90, queuedAt: 1, startedAt: state === 'queued' ? null : 2,
    endedAt: null, lastSeen: Date.now(), out: { stdoutBytes: 0, stderrBytes: 0, truncated: false }, ...extra,
  }));
}

test('one engine runs a native job then a box job, each stamped with its own identity and reaped by its own adapter', ahead(async (t) => {
  const native = [];
  const fb = fakeBox();
  const f = await fixture(t, {
    wrap: (base) => ({ ...base, reap: (jobDir, ...rest) => { native.push(['reap', jobOf(jobDir), rest]); return base.reap(jobDir, ...rest); } }),
    runnerOver: { box: fb.box },
  });
  await f.upload(f.body('nat'));
  const nat = await waitState(f.runner, 'nat', 'done');
  assert.strictEqual((await f.runner.submit(f.body('boxed', 'hand', { isolation: 'container' }))).state, 'queued');
  const boxed = await waitState(f.runner, 'boxed', 'done');
  assert.deepStrictEqual([nat.env.isolation, nat.reason, nat.exit], ['none', null, { code: 0, signal: null }]);
  assert.deepStrictEqual([boxed.env, boxed.reason, boxed.exit], [BOX_IDENTITY, null, { code: 0, signal: null }]);
  assert.deepStrictEqual(native, [['reap', 'nat', [null]]]);
  assert.deepStrictEqual(fb.calls, [
    ['sweep'],
    ['prepare', 'boxed', null],
    ['spawn', 'boxed', 'node', BOX_FIXED_ENV],
    ['reap', 'boxed', 'boxed'],
  ]);
  assert.deepStrictEqual(f.calls.map((c) => [c.job, c.cmd]), [['nat', process.execPath], ['boxed', 'node']]);
  assert.strictEqual(fs.existsSync(jobPaths(f.work, 'boxed').dir), false);
}));

test('a detached box tree answers git status, log and rev-parse with its mirror gone; a native tree does not', ahead(async (t) => {
  const seen = [];
  let f = null;
  const fb = fakeBox();
  f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => {
      const mirror = path.join(f.work, 'mirrors', `${f.snap.repoKey}.git`);
      fs.renameSync(mirror, `${mirror}.away`);
      const run = (...args) => {
        const r = spawnSync('git', ['-C', c.opts.cwd, ...args], { timeout: 30000, killSignal: 'SIGKILL', env: ENV, encoding: 'utf8' });
        return [r.status, r.status === 0 ? r.stdout : ''];
      };
      seen.push([c.job, run('status', '--porcelain'), run('log', '-1', '--format=%H'), run('rev-parse', 'HEAD')]);
      fs.renameSync(`${mirror}.away`, mirror);
      c.child.finish(0);
    },
  });
  await f.upload(f.body('nat'));
  await waitState(f.runner, 'nat', 'done');
  await f.runner.submit(f.body('boxed', 'hand', { isolation: 'container' }));
  await waitState(f.runner, 'boxed', 'done');
  const head = g(f.repo, 'rev-parse', 'HEAD').trim();
  assert.deepStrictEqual(seen.map(([job, st, lg, rp]) => [job, st[0], lg[0], rp[0]]), [['nat', 128, 128, 0], ['boxed', 0, 0, 0]], 'ENTER: the native tree needs its mirror');
  assert.deepStrictEqual(seen[1], ['boxed', [0, ' M a.txt\n'], [0, `${head}\n`], [0, `${head}\n`]]);
}));

test('a box submit is 409 with no box, 503 with the box unavailable, and info.box says which', ahead(async (t) => {
  const plain = await fixture(t);
  assert.strictEqual((await plain.upload(plain.body('native-ok'))).ok, true, 'ENTER: a native submit is accepted');
  assert.deepStrictEqual(await plain.runner.submit(plain.body('want-box', 'hand', { isolation: 'container' })), { ok: false, status: 409, error: 'this runner has no box image configured' });
  assert.deepStrictEqual(await plain.runner.submit(plain.body('want-vm', 'hand', { isolation: 'vm' })), { ok: false, status: 400, error: 'bad isolation' });
  assert.strictEqual((await plain.runner.info()).box, null);
  let answer = { state: 'ready', env: BOX_IDENTITY };
  const fb = fakeBox({ probe: () => answer });
  const f = await fixture(t, { runnerOver: { box: fb.box } });
  assert.deepStrictEqual((await f.runner.info()).box, { state: 'ready', env: BOX_IDENTITY });
  assert.strictEqual((await f.runner.submit(f.body('box-ok', 'hand', { isolation: 'container' }))).ok, true, 'ENTER: a box submit is accepted while ready');
  answer = { state: 'unavailable', why: 'docker daemon not reachable: boom' };
  assert.deepStrictEqual(await f.runner.submit(f.body('box-down', 'hand', { isolation: 'container' })), { ok: false, status: 503, error: 'box unavailable: docker daemon not reachable: boom' });
  assert.deepStrictEqual((await f.runner.info()).box, { state: 'unavailable', why: 'docker daemon not reachable: boom' });
}));

test('a box reap that throws holds box jobs and keeps the dir while a native job runs; a tick with a passing sweep removes the dir and runs the box job', ahead(async (t) => {
  let b1 = null;
  let sweepFails = false;
  const fb = fakeBox({
    reap: (job) => { if (job.id === 'b1') throw new Error('box cleanup not confirmed: c0ffee'); },
    sweep: () => { if (sweepFails) throw new Error('docker ps failed: down'); },
  });
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => { if (c.job === 'b1') b1 = c.child; else { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); } },
  });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  await waitState(f.runner, 'b1', 'running');
  assert.strictEqual((await f.runner.submit(f.body('b2', 'hand', { isolation: 'container' }))).state, 'queued');
  b1.finish(0);
  await waitState(f.runner, 'b1', 'done');
  await drain();
  const b1Dir = jobPaths(f.work, 'b1').dir;
  assert.strictEqual(fs.existsSync(b1Dir), true);
  assert.deepStrictEqual((await f.runner.info()).box, { state: 'unavailable', why: 'cleanup not confirmed: box cleanup not confirmed: c0ffee' });
  assert.deepStrictEqual(await f.runner.submit(f.body('b3', 'hand', { isolation: 'container' })), { ok: false, status: 503, error: 'box unavailable: cleanup not confirmed: box cleanup not confirmed: c0ffee' });
  assert.strictEqual((await f.runner.submit(f.body('n1'))).state, 'queued');
  const n1 = await waitState(f.runner, 'n1', 'done');
  assert.deepStrictEqual([n1.reason, n1.exit], [null, { code: 0, signal: null }]);
  assert.strictEqual((await f.runner.poll(['b2'])).jobs[0].state, 'queued');
  sweepFails = true;
  await f.runner.tick();
  await drain();
  assert.deepStrictEqual([fs.existsSync(b1Dir), (await f.runner.poll(['b2'])).jobs[0].state], [true, 'queued']);
  assert.deepStrictEqual((await f.runner.info()).box, { state: 'unavailable', why: 'cleanup not confirmed: docker ps failed: down' });
  sweepFails = false;
  await f.runner.tick();
  const b2 = await waitState(f.runner, 'b2', 'done');
  assert.deepStrictEqual([fs.existsSync(b1Dir), b2.reason, (await f.runner.info()).box.state], [false, null, 'ready']);
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['b1', 'n1', 'b2']);
  assert.deepStrictEqual(fb.calls.filter(([verb]) => verb !== 'spawn' && verb !== 'prepare'), [
    ['sweep'], ['reap', 'b1', 'b1'], ['sweep'], ['sweep'], ['reap', 'b2', 'b2'],
  ]);
}));

test('no box job reaches setup before the boot sweep resolves', ahead(async (t) => {
  let release = null;
  const fb = fakeBox({ sweep: () => (release ? new Promise((r) => { release = r; }) : null) });
  const f = await fixture(t, { runnerOver: { box: fb.box } });
  await f.upload(f.body('warm', 'hand', { isolation: 'container' }));
  await waitState(f.runner, 'warm', 'done');
  f.runner.close();
  storeJob(f, 'waits', 'queued', { isolation: 'container', identity: BOX_IDENTITY });
  release = true;
  const runner = f.make({ box: fb.box });
  t.after(() => runner.close());
  runner.start();
  await drain();
  assert.strictEqual(typeof release, 'function', 'ENTER: the boot sweep is in flight');
  assert.deepStrictEqual([(await runner.poll(['waits'])).jobs[0].state, f.calls.map((c) => c.job)], ['queued', ['warm']]);
  release();
  await waitState(runner, 'waits', 'done');
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['warm', 'waits']);
}));

test('recovery with the box removed keeps an interrupted box job dir until a sweep confirms; a failed sweep is not empty', ahead(async (t) => {
  const fb = fakeBox();
  const f = await fixture(t, { runnerOver: { box: fb.box } });
  await f.upload(f.body('first-box', 'hand', { isolation: 'container' }));
  await waitState(f.runner, 'first-box', 'done');
  assert.strictEqual(fs.existsSync(jobPaths(f.work, 'first-box').dir), false, 'ENTER: a normal box job is reaped and its dir removed');
  f.runner.close();
  storeJob(f, 'cut-box', 'running', { isolation: 'container', identity: BOX_IDENTITY });
  storeJob(f, 'queued-box', 'queued', { isolation: 'container', identity: BOX_IDENTITY });
  const cutDir = jobPaths(f.work, 'cut-box').dir;
  fs.mkdirSync(path.join(cutDir, 'tree'), { recursive: true });
  const holdFile = path.join(f.root, 'suite-runner', 'box-hold.json');
  const boot = async (over) => {
    const runner = f.make(over);
    t.after(() => runner.close());
    await drain();
    return runner;
  };
  const r1 = await boot({ box: null });
  const states = (await r1.poll(['cut-box', 'queued-box'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(states, [['cut-box', 'done', 'runner-restart'], ['queued-box', 'done', 'box-unavailable']]);
  assert.strictEqual(fs.existsSync(cutDir), true);
  assert.strictEqual((await r1.submit(f.body('nat-held'))).state, 'queued');
  r1.start();
  const nat = await waitState(r1, 'nat-held', 'done');
  assert.deepStrictEqual([nat.reason, nat.exit, fs.existsSync(cutDir)], [null, { code: 0, signal: null }, true]);
  r1.close();
  const sweeps = [];
  const r2 = await boot({ box: null, boxSweep: async () => { sweeps.push('fail'); throw new Error('docker ps failed: down'); } });
  await r2.tick();
  assert.deepStrictEqual([sweeps, fs.existsSync(cutDir), JSON.parse(fs.readFileSync(holdFile, 'utf8'))], [['fail', 'fail'], true, { why: 'docker ps failed: down', dirs: [cutDir] }]);
  r2.close();
  await boot({ box: null, boxSweep: async () => { sweeps.push('pass'); } });
  assert.deepStrictEqual([sweeps, fs.existsSync(cutDir), fs.existsSync(holdFile)], [['fail', 'fail', 'pass'], false, false]);
}));

test('t2480: recovery reaps a job work dir no stored job maps to through the isolation, and keeps a retained job\'s dir', ahead(async (t) => {
  const reaped = [];
  let onReaped = null;
  const reapedOnce = new Promise((r) => { onReaped = r; });
  const f = await fixture(t, { wrap: (base) => ({ ...base, reap: async (jobDir, ...rest) => { await base.reap(jobDir, ...rest); reaped.push(path.basename(jobDir)); onReaped(); } }) });
  f.runner.close();
  storeJob(f, 'kept-done', 'done', { endedAt: Date.now(), exit: { code: 0, signal: null } });
  const keptDir = jobPaths(f.work, 'kept-done').dir;
  fs.mkdirSync(path.join(keptDir, 'tree'), { recursive: true });
  const orphan = path.join(f.work, 'jobs', 'deadbeef');
  fs.mkdirSync(path.join(orphan, 'tree', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(orphan, 'tree', 'sub', 'x.txt'), 'x\n');
  fs.chmodSync(path.join(orphan, 'tree', 'sub'), 0o500);
  const runner = f.make();
  t.after(() => runner.close());
  let bound = null;
  const outOfTime = new Promise((_, reject) => { bound = setTimeout(() => reject(new Error('the orphan reap did not finish within 30 s')), 30000); });
  try { await Promise.race([reapedOnce, outOfTime]); } finally { clearTimeout(bound); }
  assert.deepStrictEqual((await runner.poll(['kept-done'])).jobs.map((j) => [j.id, j.state]), [['kept-done', 'done']]);
  assert.deepStrictEqual([reaped, fs.existsSync(orphan), fs.existsSync(keptDir)], [['deadbeef'], false, true]);
}));

test('t2480: an orphan job work dir found while a box hold is in force joins the hold and goes when a sweep confirms', ahead(async (t) => {
  const fb = fakeBox();
  const f = await fixture(t, { runnerOver: { box: fb.box } });
  f.runner.close();
  storeJob(f, 'cut-box', 'running', { isolation: 'container', identity: BOX_IDENTITY });
  const cutDir = jobPaths(f.work, 'cut-box').dir;
  fs.mkdirSync(path.join(cutDir, 'tree'), { recursive: true });
  const orphan = path.join(f.work, 'jobs', 'deadbeef');
  fs.mkdirSync(path.join(orphan, 'tree'), { recursive: true });
  const holdFile = path.join(f.root, 'suite-runner', 'box-hold.json');
  const r1 = f.make({ box: null });
  await drain();
  r1.close();
  assert.deepStrictEqual([fs.existsSync(orphan), JSON.parse(fs.readFileSync(holdFile, 'utf8'))],
    [true, { why: 'no box is configured to confirm cleanup', dirs: [cutDir, orphan] }]);
  const r2 = f.make({ box: null, boxSweep: async () => {} });
  t.after(() => r2.close());
  await drain();
  assert.deepStrictEqual([fs.existsSync(orphan), fs.existsSync(cutDir), fs.existsSync(holdFile)], [false, false, false]);
}));

test('a box test exec whose setup path cannot be mounted ends setup-failed with the reason, at setup or at the test exec, and exit 125 or a CLI error ends box-failed', ahead(async (t) => {
  const fb = fakeBox();
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => {
      if (c.cmd === '/bin/sh') {
        fs.mkdirSync(path.join(c.opts.cwd, 'node_modules'));
        fs.writeFileSync(path.join(c.opts.cwd, 'node_modules', 'x.txt'), 'built\n');
      }
      if (c.job === 'b-err') setImmediate(() => c.child.emit('error', new Error('spawn docker ENOENT')));
      else c.child.finish(c.job === 'b-125' ? 125 : 0);
    },
  });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await f.upload(f.body('b-ok', 'hand', { isolation: 'container', setup }));
  const ok = await waitState(f.runner, 'b-ok', 'done');
  assert.deepStrictEqual([ok.reason, ok.exit], [null, { code: 0, signal: null }], 'ENTER: a box job with mountable setup paths passes');
  await f.runner.submit(f.body('b-bad', 'hand', { isolation: 'container', setup: { ...setup, paths: ['node_modules', 'dep,x'] } }));
  const bad = await waitState(f.runner, 'b-bad', 'done');
  assert.deepStrictEqual([bad.reason, bad.exit], ['setup-failed', null]);
  assert.strictEqual((await f.runner.output('b-bad', { stream: 'stderr' })).text, 'suite-runner: spawn failed: setup path not mountable: "dep,x"\n');
  await f.runner.submit(f.body('b-125', 'hand', { isolation: 'container' }));
  const failed = await waitState(f.runner, 'b-125', 'done');
  assert.deepStrictEqual([failed.reason, failed.exit], ['box-failed', { code: 125, signal: null }]);
  await f.runner.submit(f.body('b-miss', 'hand', { isolation: 'container', setup: { ...setup, run: 'npm ci --fresh', paths: ['dep,x'] } }));
  const miss = await waitState(f.runner, 'b-miss', 'done');
  assert.deepStrictEqual([miss.reason, miss.exit], ['setup-failed', null]);
  await f.runner.submit(f.body('b-err', 'hand', { isolation: 'container' }));
  const errored = await waitState(f.runner, 'b-err', 'done');
  assert.deepStrictEqual([errored.reason, errored.exit], ['box-failed', { code: null, signal: null }]);
  assert.deepStrictEqual(fb.calls.filter(([verb]) => verb === 'seal' || verb === 'attach'), [['seal', 'b-ok', 'node_modules'], ['attach', 'node_modules', 'dep,x']]);
}));

test('native and box jobs on the same tree and setup get different deps entries', ahead(async (t) => {
  const fb = fakeBox();
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => {
      if (c.cmd === '/bin/sh') {
        fs.mkdirSync(path.join(c.opts.cwd, 'node_modules'));
        fs.writeFileSync(path.join(c.opts.cwd, 'node_modules', 'x.txt'), 'built\n');
      }
      c.child.finish(0);
    },
  });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await f.upload(f.body('d-nat', 'hand', { setup }));
  await waitState(f.runner, 'd-nat', 'done');
  await f.runner.submit(f.body('d-box', 'hand', { isolation: 'container', setup }));
  await waitState(f.runner, 'd-box', 'done');
  assert.deepStrictEqual(f.calls.map((c) => [c.job, c.cmd === '/bin/sh' ? 'setup' : 'test']), [['d-nat', 'setup'], ['d-nat', 'test'], ['d-box', 'setup'], ['d-box', 'test']]);
  const entries = fs.readdirSync(path.join(f.work, 'deps', f.snap.repoKey)).filter((n) => !n.endsWith('.json'));
  assert.strictEqual(entries.length, 2);
}));

test('two ticks share one release sweep: a stale failure cannot rewrite a cleared hold or sweep under the next box job', ahead(async (t) => {
  const pending = [];
  let held = false;
  const fb = fakeBox({
    reap: (job) => { if (job.id === 'b1') throw new Error('box cleanup not confirmed: c0ffee'); },
    sweep: () => (held ? new Promise((resolve, reject) => { pending.push({ resolve, reject }); }) : null),
  });
  let b1 = null;
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => { if (c.job === 'b1') b1 = c.child; else { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); } },
  });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  await waitState(f.runner, 'b1', 'running');
  assert.strictEqual((await f.runner.submit(f.body('b2', 'hand', { isolation: 'container' }))).state, 'queued');
  b1.finish(0);
  await waitState(f.runner, 'b1', 'done');
  await drain();
  const holdFile = path.join(f.root, 'suite-runner', 'box-hold.json');
  assert.strictEqual(fs.existsSync(holdFile), true, 'ENTER: the failed reap holds the box');
  held = true;
  const ticks = [f.runner.tick(), f.runner.tick()];
  await drain();
  for (let i = pending.length - 1; i >= 1; i--) pending[i].resolve();
  await drain();
  if (pending.length > 1) pending[0].reject(new Error('box cleanup not confirmed: c0ffee'));
  else pending[0].resolve();
  await Promise.all(ticks);
  const b2 = await waitState(f.runner, 'b2', 'done');
  await drain();
  assert.deepStrictEqual([b2.reason, fs.existsSync(holdFile), (await f.runner.info()).box.state], [null, false, 'ready']);
  const tail = fb.calls.slice(fb.calls.findIndex(([verb, id]) => verb === 'reap' && id === 'b1'));
  assert.deepStrictEqual(tail.map(([verb, id]) => [verb, id || null]), [['reap', 'b1'], ['sweep', null], ['prepare', 'b2'], ['spawn', 'b2'], ['reap', 'b2']]);
}));

const HASH_A = 'a'.repeat(64);
const HASH_B = 'c'.repeat(64);
const HASH_DUP = 'd'.repeat(64);
const HASH_NONE = 'e'.repeat(64);
const IMG_A = `sha256:${'1'.repeat(64)}`;
const IMG_B = `sha256:${'2'.repeat(64)}`;
const IMG_DUP1 = `sha256:${'3'.repeat(64)}`;
const IMG_DUP2 = `sha256:${'4'.repeat(64)}`;
const LABELLED = [
  { id: BOX_IMAGE, labels: [] },
  { id: IMG_A, labels: [`clodex.box=${HASH_A}`] },
  { id: IMG_B, labels: [`clodex.box=${HASH_B}`] },
  { id: IMG_DUP1, labels: [`clodex.box=${HASH_DUP}`] },
  { id: IMG_DUP2, labels: [`clodex.box=${HASH_DUP}`] },
];
const NAMED = (definitionHash, rev = 1) => ({ isolation: 'container', box: { definitionHash, rev, definition: 'FROM scratch\n' } });
const imageOf = (c) => c.args[c.args.indexOf('-c') - 1];

function labelledBox(over = {}) {
  const docker = imagesDocker(LABELLED);
  return { docker, box: boxIsolation({ image: BOX_IMAGE, work: '/w', stateDir: '/state/suite-runner', docker, uid: 501, gid: 20, env: { CLODEX_NODE_NAME: 'box-host' }, ...over }) };
}

test('one engine runs a job per named box and one naming nothing, each stamped with and run in its own image id', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { box: labelledBox().box } });
  assert.strictEqual((await f.upload(f.body('job-a', 'hand', NAMED(HASH_A)))).ok, true);
  const a = await waitState(f.runner, 'job-a', 'done');
  assert.strictEqual((await f.runner.submit(f.body('job-b', 'hand', NAMED(HASH_B, 2)))).state, 'queued');
  const b = await waitState(f.runner, 'job-b', 'done');
  assert.strictEqual((await f.runner.submit(f.body('job-d', 'hand', { isolation: 'container' }))).state, 'queued');
  const d = await waitState(f.runner, 'job-d', 'done');
  assert.deepStrictEqual([a, b, d].map((j) => [j.reason, j.env.box]), [
    [null, { imageId: IMG_A, definitionHash: HASH_A, rev: 1 }],
    [null, { imageId: IMG_B, definitionHash: HASH_B, rev: 2 }],
    [null, { imageId: BOX_IMAGE, definitionHash: null, rev: null }],
  ]);
  assert.deepStrictEqual(f.calls.map((c) => [c.cmd, c.args[0], imageOf(c)]), [['docker', 'run', IMG_A], ['docker', 'run', IMG_B], ['docker', 'run', BOX_IMAGE]]);
}));

test('a named box with no image or two images is refused 409 with zero executions while a valid boxImage exists', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { box: labelledBox().box } });
  assert.strictEqual((await f.upload(f.body('job-a', 'hand', NAMED(HASH_A)))).ok, true);
  assert.strictEqual((await waitState(f.runner, 'job-a', 'done')).reason, null, 'ENTER: a named box with one image is accepted and runs');
  assert.strictEqual((await f.runner.info()).box.state, 'ready', 'ENTER: the default boxImage is valid');
  assert.deepStrictEqual(await f.runner.submit(f.body('job-none', 'hand', NAMED(HASH_NONE))), {
    ok: false, status: 409, error: 'no image for box eeeeeeeeeeee on this runner', code: 'no-image',
  });
  assert.deepStrictEqual(await f.runner.submit(f.body('job-dup', 'hand', NAMED(HASH_DUP))), {
    ok: false, status: 409, error: `more than one image carries box dddddddddddd on this runner: ${IMG_DUP1}, ${IMG_DUP2}`, code: 'ambiguous-image',
  });
  await drain();
  assert.deepStrictEqual(f.calls.map(imageOf), [IMG_A]);
}));

for (const [name, image, refusal] of [
  ['absent', null, { ok: false, status: 409, error: 'this runner has no box image configured' }],
  ['stale', `sha256:${'9'.repeat(64)}`, { ok: false, status: 503, error: 'box unavailable: image 999999999999 is not present on this runner' }],
]) {
  test(`a named box runs in its labelled image with the boxImage ${name}; a job naming nothing is refused`, ahead(async (t) => {
    const f = await fixture(t, { runnerOver: { box: labelledBox({ image }).box } });
    assert.strictEqual((await f.upload(f.body('job-a', 'hand', NAMED(HASH_A)))).ok, true);
    const a = await waitState(f.runner, 'job-a', 'done');
    assert.deepStrictEqual([a.reason, a.env.box.imageId], [null, IMG_A]);
    assert.deepStrictEqual(await f.runner.submit(f.body('job-d', 'hand', { isolation: 'container' })), refusal);
    assert.deepStrictEqual(f.calls.map(imageOf), [IMG_A]);
  }));
}

for (const [phase, extra, firstExec] of [
  ['test', {}, 'test'],
  ['setup', { setup: { run: 'npm ci', key: ['package.json'], paths: ['node_modules'] } }, 'npm ci'],
]) test(`an image pruned after the job was accepted ends that job box-failed at its ${phase} exec and the next job runs`, async (t) => {
  const f = await fixture(t, {
    runnerOver: { box: labelledBox().box },
    onSpawn: (c) => {
      if (imageOf(c) === IMG_A) {
        c.child.stderr.write(`Unable to find image '${IMG_A}' locally\n`);
        c.child.finish(125);
      } else {
        c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
        c.child.finish(0);
      }
    },
  });
  assert.strictEqual((await f.upload(f.body('job-a', 'hand', { ...NAMED(HASH_A), ...extra }))).ok, true);
  const a = await waitState(f.runner, 'job-a', 'done');
  assert.deepStrictEqual([a.reason, a.exit, a.env.box.imageId], ['box-failed', { code: 125, signal: null }, IMG_A]);
  const aExecs = f.calls.filter((c) => imageOf(c) === IMG_A).map((c) => (c.args.includes('npm ci') ? 'npm ci' : 'test'));
  assert.deepStrictEqual(aExecs, [firstExec]);
  assert.strictEqual((await f.runner.submit(f.body('job-b', 'hand', { ...NAMED(HASH_B), ...extra }))).state, 'queued');
  const b = await waitState(f.runner, 'job-b', 'done');
  assert.deepStrictEqual([b.reason, b.exit], [null, { code: 0, signal: null }]);
  const deadline = Date.now() + 30000;
  let info = await f.runner.info();
  while (info.queue.running && Date.now() < deadline) {
    await new Promise((r) => setImmediate(r));
    info = await f.runner.info();
  }
  assert.deepStrictEqual([info.box.state, info.queue], ['ready', { running: null, queued: [] }]);
});

const BAD_BOX_ROWS = [
  ['a box without isolation', { box: { definitionHash: HASH_A, rev: 1 } }, 'bad box'],
  ['a box that is a list', { isolation: 'container', box: [HASH_A] }, 'bad box'],
  ['a short hash', { isolation: 'container', box: { definitionHash: 'abc', rev: 1 } }, 'bad box.definitionHash'],
  ['an uppercase hash', { isolation: 'container', box: { definitionHash: 'A'.repeat(64), rev: 1 } }, 'bad box.definitionHash'],
  ['rev 0', { isolation: 'container', box: { definitionHash: HASH_A, rev: 0 } }, 'bad box.rev'],
  ['a definition over 64 KiB', { isolation: 'container', box: { definitionHash: HASH_A, rev: 1, definition: 'x'.repeat(65537) } }, 'bad box.definition'],
];

test('submit validates the named box before any Docker call', ahead(async (t) => {
  const lb = labelledBox();
  const f = await fixture(t, { runnerOver: { box: lb.box } });
  assert.strictEqual((await f.runner.submit(f.body('ok', 'hand', { isolation: 'container', box: { definitionHash: HASH_A, rev: 1, definition: 'x'.repeat(65536) } }))).ok, true, 'ENTER: a 64 KiB definition is accepted');
  const before = lb.docker.calls.length;
  const got = [];
  for (const [name, extra] of BAD_BOX_ROWS) got.push([name, await f.runner.submit(f.body(`bad-${got.length}`, 'hand', extra))]);
  assert.deepStrictEqual(got, BAD_BOX_ROWS.map(([name, , error]) => [name, { ok: false, status: 400, error }]));
  assert.strictEqual(lb.docker.calls.length, before);
}));

test('the runner accepts every box definition the team side can store', () => {
  assert.strictEqual(require('../suite-runner').BOX_DEFINITION_MAX, 65536);
  assert.strictEqual(require('../suite-runner').BOX_DEFINITION_MAX, require('../team-box').BOX_DEFINITION_MAX);
});

test('a submit body carrying a 64 KiB box definition fits under SUITE_SUBMIT_MAX', ahead(async (t) => {
  const f = await fixture(t);
  const { SUITE_SUBMIT_MAX } = require('../suite-dispatch');
  assert.strictEqual(SUITE_SUBMIT_MAX, 262144);
  const b = f.body('size', 'hand', { isolation: 'container', box: { definitionHash: HASH_A, rev: 1, definition: 'x'.repeat(65536) } });
  assert.strictEqual(Buffer.byteLength(b.box.definition), 65536, 'ENTER: the definition is the size it names');
  assert.ok(Buffer.byteLength(JSON.stringify(b)) < 262144, `submit body is ${Buffer.byteLength(JSON.stringify(b))} bytes`);
}));

const { suiteRunnerOptions, startSuiteRunner } = require('../remote-wiring');
const NAMED_IDENTITY = { ...BOX_IDENTITY, box: { imageId: IMG_A, definitionHash: HASH_A, rev: 1 } };
const labelsOnlyBox = (docker) => boxIsolation({ image: null, work: '/w', stateDir: '/state/suite-runner', docker, uid: 501, gid: 20, env: { CLODEX_NODE_NAME: 'box-host' } });

test('a runner wired from a setting with no boxImage runs a named job in its labelled image and refuses one naming nothing, with no Docker call at start or info', ahead(async (t) => {
  const f = await fixture(t);
  assert.strictEqual((await f.upload(f.body('seed'))).ok, true);
  await waitState(f.runner, 'seed', 'done');
  f.runner.close();
  const docker = imagesDocker(LABELLED);
  const opts = suiteRunnerOptions({}, f.root, { setting: { enabled: true, isolation: 'none', work: f.work } });
  assert.strictEqual(opts.boxImage, null, 'ENTER: the setting has no boxImage');
  const started = startSuiteRunner(opts, {
    log: { warn() {}, error() {} },
    load: () => ({ ...require('../suite-runner'), createSuiteRunner: (o) => f.make(o) }),
    loadBox: () => ({ boxIsolation: (o) => boxIsolation({ ...o, docker, uid: 501, gid: 20, env: { CLODEX_NODE_NAME: 'box-host' } }) }),
  });
  t.after(() => started.runner && started.runner.close());
  const { runner } = started;
  await drain();
  assert.deepStrictEqual([started.error, (await runner.info()).box, docker.calls], [null, null, []]);
  assert.deepStrictEqual(await runner.submit(f.body('unnamed', 'hand', { isolation: 'container' })), { ok: false, status: 409, error: 'this runner has no box image configured' });
  assert.deepStrictEqual(docker.calls, []);
  assert.strictEqual((await runner.submit(f.body('named', 'hand', NAMED(HASH_A)))).state, 'queued');
  const named = await waitState(runner, 'named', 'done');
  assert.deepStrictEqual([named.reason, named.env.box], [null, { imageId: IMG_A, definitionHash: HASH_A, rev: 1 }]);
  assert.deepStrictEqual(f.calls.filter((c) => c.cmd === 'docker').map((c) => [c.args[0], imageOf(c)]), [['run', IMG_A]]);
}));

test('with no boxImage an interrupted box job dir is held until Docker confirms the runner-label sweep, a queued unnamed box job ends box-unavailable and a named one stays queued', ahead(async (t) => {
  const f = await fixture(t);
  f.runner.close();
  const quiet = imagesDocker(LABELLED);
  f.make({ box: labelsOnlyBox(quiet) }).close();
  await drain();
  assert.deepStrictEqual(quiet.calls, [], 'a start with nothing interrupted calls Docker');
  storeJob(f, 'cut-box', 'running', { isolation: 'container', identity: NAMED_IDENTITY });
  storeJob(f, 'queued-plain', 'queued', { isolation: 'container', identity: BOX_IDENTITY });
  storeJob(f, 'queued-named', 'queued', { isolation: 'container', identity: NAMED_IDENTITY });
  const cutDir = jobPaths(f.work, 'cut-box').dir;
  fs.mkdirSync(path.join(cutDir, 'tree'), { recursive: true });
  const holdFile = path.join(f.root, 'suite-runner', 'box-hold.json');
  const down = imagesDocker(LABELLED, { fail: { ps: { ok: false, code: 1, stderr: 'injected: docker ps down', error: 'docker ps exited 1' } } });
  const r1 = f.make({ box: labelsOnlyBox(down) });
  t.after(() => r1.close());
  await drain();
  const states = (await r1.poll(['cut-box', 'queued-plain', 'queued-named'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(states, [['cut-box', 'done', 'runner-restart'], ['queued-plain', 'done', 'box-unavailable'], ['queued-named', 'queued', null]]);
  assert.deepStrictEqual([fs.existsSync(cutDir), JSON.parse(fs.readFileSync(holdFile, 'utf8')).dirs], [true, [cutDir]]);
  r1.close();
  const up = imagesDocker(LABELLED);
  const r2 = f.make({ box: labelsOnlyBox(up) });
  t.after(() => r2.close());
  await drain();
  assert.deepStrictEqual([up.calls[0].args.slice(0, 2), fs.existsSync(cutDir), fs.existsSync(holdFile)], [['ps', '-aq'], false, false]);
}));

test('activity lists the running box job, the waiting jobs in queue order, the last finished jobs and the box state, and carries no secrets', ahead(async (t) => {
  let clock = 100000;
  const fb = fakeBox();
  const plain = fb.box.probe;
  fb.box.probe = async (want) => (want
    ? { state: 'ready', env: { ...BOX_IDENTITY, box: { imageId: BOX_IMAGE, definitionHash: want.definitionHash, rev: want.rev } } }
    : plain());
  const f = await fixture(t, { now: () => clock, onSpawn: () => {} });
  f.runner.close();
  storeJob(f, 'old-pass', 'done', { kind: 'verify', team: 'avh', ticket: 't1500', origin: 'murmur', exit: { code: 0, signal: null }, queuedAt: 1000, startedAt: 4000, endedAt: 64000 });
  fs.writeFileSync(path.join(f.root, 'suite-runner', 'jobs', 'old-pass', 'stdout'), 'noise\nTOTALS: 5 pass, 0 fail, 5 tests\n');
  storeJob(f, 'old-box', 'done', { team: 'avh', ticket: 't1501', isolation: 'container', identity: BOX_IDENTITY, reason: 'box-failed', queuedAt: 2000, startedAt: 70000, endedAt: 75000 });
  storeJob(f, 'old-cut', 'running', { team: 'zed', ticket: 't9', queuedAt: 3000, startedAt: 5000 });
  const runner = f.make({ box: fb.box });
  t.after(() => runner.close());
  await drain();
  const upload = async (b, origin) => {
    const r = await runner.submit(b, { origin });
    if (r.state !== 'awaiting-pack') return r;
    const pack = fs.readFileSync((await buildPack(f.snap, { have: r.have })).file);
    assert.strictEqual((await runner.putPack(b.id, 0, pack)).ok, true);
    return runner.commit(b.id, { bytes: pack.length, sha256: sha256(pack) });
  };
  const token = `ghp_${'Z'.repeat(36)}`;
  clock = 200000;
  await upload(f.body('run-box', 'verify', { isolation: 'container', team: 'avh', ticket: 't1579', env: { PLAIN_VALUE: 'hunter2-env-value', API_TOKEN: token } }), 'avh-laptop');
  await waitState(runner, 'run-box', 'running');
  const stored = fs.readFileSync(path.join(f.root, 'suite-runner', 'jobs', 'run-box', 'job.json'), 'utf8');
  assert.ok(stored.includes('hunter2-env-value') && stored.includes(token), 'ENTER: the running job carries an env value and a token-shaped string');
  clock = 210000;
  assert.strictEqual((await upload(f.body('q-nat', 'hand', { team: 'avh', ticket: 't1580' }))).state, 'queued');
  clock = 220000;
  assert.strictEqual((await upload(f.body('q-def', 'verify', { isolation: 'container', box: { definitionHash: 'd'.repeat(64), rev: 2 }, team: 'kite', ticket: 't1581' }))).state, 'queued');
  clock = 600000;
  const jobsDir = path.join(f.root, 'suite-runner', 'jobs');
  fs.appendFileSync(path.join(jobsDir, 'run-box', 'stderr'), 'x'.repeat(10));
  const S = Math.floor(Date.now() / 1000) - 86400;
  fs.utimesSync(path.join(jobsDir, 'run-box', 'stdout'), S + 640, S + 640);
  fs.utimesSync(path.join(jobsDir, 'run-box', 'stderr'), S + 650, S + 650);
  fs.utimesSync(path.join(jobsDir, 'old-pass', 'stdout'), S + 64, S + 64);
  const snap = await runner.activity();
  const text = JSON.stringify(snap);
  assert.deepStrictEqual(['hunter2-env-value', token, f.work, f.repo].filter((s) => text.includes(s)), []);
  assert.deepStrictEqual(snap, {
    at: 600000,
    slots: { total: 1, inUse: 1 },
    running: [
      { id: 'run-box', team: 'avh', ticket: 't1579', kind: 'verify', origin: 'avh-laptop', isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, phase: 'run', queuedAt: 200000, startedAt: 200000, runStartedAt: 200000, lastOutputAt: (S + 650) * 1000,
        streams: { stdout: { bytes: 0, lastOutputAt: (S + 640) * 1000 }, stderr: { bytes: 10, lastOutputAt: (S + 650) * 1000 } } },
    ],
    waiting: [
      { id: 'q-def', team: 'kite', ticket: 't1581', kind: 'verify', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: 'dddddddddddd', phase: 'queued', queuedAt: 220000, startedAt: null, runStartedAt: null, lastOutputAt: null,
        streams: { stdout: { bytes: 0, lastOutputAt: null }, stderr: { bytes: 0, lastOutputAt: null } } },
      { id: 'q-nat', team: 'avh', ticket: 't1580', kind: 'hand', origin: null, isolation: 'native', image: null, definition: null, phase: 'queued', queuedAt: 210000, startedAt: null, runStartedAt: null, lastOutputAt: null,
        streams: { stdout: { bytes: 0, lastOutputAt: null }, stderr: { bytes: 0, lastOutputAt: null } } },
    ],
    recent: [
      { id: 'old-cut', team: 'zed', ticket: 't9', kind: 'hand', origin: null, isolation: 'native', image: null, definition: null, queuedAt: 3000, startedAt: 5000, runStartedAt: null, lastOutputAt: null,
        streams: { stdout: { bytes: 0, lastOutputAt: null }, stderr: { bytes: 0, lastOutputAt: null } }, outcome: 'runner-restart', pass: null, fail: null, endedAt: 100000, waitMs: 2000, runMs: 95000 },
      { id: 'old-box', team: 'avh', ticket: 't1501', kind: 'hand', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, queuedAt: 2000, startedAt: 70000, runStartedAt: null, lastOutputAt: null,
        streams: { stdout: { bytes: 0, lastOutputAt: null }, stderr: { bytes: 0, lastOutputAt: null } }, outcome: 'box-failed', pass: null, fail: null, endedAt: 75000, waitMs: 68000, runMs: 5000 },
      { id: 'old-pass', team: 'avh', ticket: 't1500', kind: 'verify', origin: 'murmur', isolation: 'native', image: null, definition: null, queuedAt: 1000, startedAt: 4000, runStartedAt: null, lastOutputAt: (S + 64) * 1000,
        streams: { stdout: { bytes: 38, lastOutputAt: (S + 64) * 1000 }, stderr: { bytes: 0, lastOutputAt: null } }, outcome: 'pass', pass: 5, fail: 0, endedAt: 64000, waitMs: 3000, runMs: 60000 },
    ],
    box: { state: 'ready', image: 'bbbbbbbbbbbb' },
  });
}));

test('job transitions ask for one activity refresh per burst', ahead(async (t) => {
  let calls = 0;
  const f = await fixture(t, { runnerOver: { onActivity: () => { calls += 1; } } });
  const armed = () => f.pending.filter((h) => h.ms === 1000);
  await f.upload(f.body('j1'));
  await waitState(f.runner, 'j1', 'done');
  assert.strictEqual(armed().length, 1, 'queued, setup, running and done coalesce into one timer');
  assert.strictEqual(calls, 0);
  armed()[0].fn();
  assert.strictEqual(calls, 1);
  await f.upload(f.body('j2'));
  await waitState(f.runner, 'j2', 'done');
  assert.strictEqual(armed().length, 2, 'the next burst arms a fresh timer');
}));

test('readOutput reads a job stream by id: tail by default, whole characters, expired distinct from no output yet', ahead(async (t) => {
  const f = await fixture(t, { onSpawn: () => {}, limits: { peekMax: 4 } });
  await f.upload(f.body('live'));
  await waitState(f.runner, 'live', 'running');
  const live = await f.runner.readOutput('live', { stream: 'stderr' });
  assert.deepStrictEqual({ ...live, at: 0, queuedAt: 0, startedAt: 0, lastOutputAt: 0 }, {
    ok: true, id: 'live', stream: 'stderr', phase: 'run', live: true, at: 0, queuedAt: 0, startedAt: 0, endedAt: null,
    lastOutputAt: 0, expired: false, total: 0, offset: 0, next: 0, text: '',
  });
  assert.ok(live.lastOutputAt > 0, 'the running job has written its empty files');
  f.runner.close();
  const jobsDir = path.join(f.root, 'suite-runner', 'jobs');
  storeJob(f, 'done-a', 'done', { queuedAt: 1000, startedAt: 2000, endedAt: Date.now() });
  fs.writeFileSync(path.join(jobsDir, 'done-a', 'stdout'), Buffer.from([0x61, 0xc3, 0xa9, 0x62, 0x63, 0x64, 0x65]));
  const S = Math.floor(Date.now() / 1000) - 86400;
  fs.utimesSync(path.join(jobsDir, 'done-a', 'stdout'), S + 900, S + 900);
  storeJob(f, 'gone', 'done', { queuedAt: 1000, startedAt: 2000, endedAt: Date.now() });
  storeJob(f, 'never', 'done', { queuedAt: 1000, startedAt: null, endedAt: Date.now(), reason: 'cancelled' });
  const runner = f.make();
  t.after(() => runner.close());
  const pick = (r) => [r.ok, r.phase, r.live, r.expired, r.total, r.offset, r.next, r.text, r.lastOutputAt];
  assert.deepStrictEqual(pick(await runner.readOutput('done-a', { offset: 0, length: 2 })), [true, 'done', false, false, 7, 0, 1, 'a', (S + 900) * 1000]);
  assert.deepStrictEqual(pick(await runner.readOutput('done-a', { offset: 1, length: 4 })), [true, 'done', false, false, 7, 1, 5, 'ébc', (S + 900) * 1000]);
  assert.deepStrictEqual(pick(await runner.readOutput('done-a', { length: 99 })), [true, 'done', false, false, 7, 3, 7, 'bcde', (S + 900) * 1000]);
  assert.deepStrictEqual(pick(await runner.readOutput('done-a', { offset: 99 })), [true, 'done', false, false, 7, 7, 7, '', (S + 900) * 1000]);
  assert.deepStrictEqual(pick(await runner.readOutput('gone')), [true, 'done', false, true, 0, 0, 0, '', null]);
  assert.deepStrictEqual(pick(await runner.readOutput('never')), [true, 'done', false, false, 0, 0, 0, '', null]);
  assert.deepStrictEqual(await runner.readOutput('nope'), { ok: false, status: 404, error: 'no such job' });
  assert.deepStrictEqual(await runner.readOutput('done-a', { stream: 'both' }), { ok: false, status: 400, error: 'bad stream' });
  assert.deepStrictEqual(await runner.output('done-a', { offset: 1, length: 4 }), { ok: true, total: 7, offset: 1, text: 'ébc' });
}));

const slotsOf = async (runner) => {
  const a = await runner.activity();
  return { slots: a.slots, running: a.running.map((j) => j.id), waiting: a.waiting.map((j) => j.id) };
};

function holdingFixture(t, over = {}) {
  const held = new Map();
  const waiting = new Map();
  const one = (id) => (held.has(id) ? Promise.resolve() : new Promise((resolve) => waiting.set(id, resolve)));
  return fixture(t, {
    ...over,
    onSpawn: (c) => {
      if (over.release && over.release(c)) { c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); return; }
      held.set(c.job, c.child);
      if (waiting.has(c.job)) waiting.get(c.job)();
    },
  }).then((f) => ({ ...f, held, spawned: (ids) => Promise.all(ids.map(one)) }));
}

test('with two slots three queued jobs start two at once, the third when either ends, in queue order', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 2 } });
  for (const id of ['s1', 's2', 's3']) assert.strictEqual((await f.upload(f.body(id))).state, 'queued');
  await f.spawned(['s1', 's2']);
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 2, inUse: 2 }, running: ['s1', 's2'], waiting: ['s3'] });
  f.held.get('s2').finish(0);
  await f.spawned(['s3']);
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 2, inUse: 2 }, running: ['s1', 's3'], waiting: [] });
  f.held.get('s1').finish(0);
  f.held.get('s3').finish(0);
  await waitState(f.runner, 's1', 'done');
  await waitState(f.runner, 's3', 'done');
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 2, inUse: 0 }, running: [], waiting: [] });
  assert.deepStrictEqual([f.calls.slice(0, 2).map((c) => c.job).sort(), f.calls.slice(2).map((c) => c.job)], [['s1', 's2'], ['s3']]);
}));

for (const [label, slots, total, started] of [
  ['absent', undefined, 1, ['u1']],
  ['1', 1, 1, ['u1']],
  ["the string '2'", '2', 1, ['u1']],
  ['2.5', 2.5, 1, ['u1']],
  ['0', 0, 1, ['u1']],
  ['9', 9, 4, ['u1', 'u2', 'u3']],
]) {
  test(`a slot count of ${label} runs ${total} at a time`, ahead(async (t) => {
    const f = await holdingFixture(t, { runnerOver: slots === undefined ? {} : { slots } });
    for (const id of ['u1', 'u2', 'u3']) assert.strictEqual((await f.upload(f.body(id))).state, 'queued');
    await f.spawned(started);
    await drain();
    const snap = await slotsOf(f.runner);
    assert.deepStrictEqual([snap.slots, snap.running, f.calls.map((c) => c.job).sort()], [{ total, inUse: started.length }, started, started]);
    for (const child of f.held.values()) child.finish(0);
  }));
}

test('slotTotal is the slot total info reports, clamped the same way', ahead(async (t) => {
  for (const [slots, total] of [[3, 3], [9, 4], [0, 1]]) {
    const f = await fixture(t, { runnerOver: { slots } });
    assert.deepStrictEqual([f.runner.slotTotal(), (await f.runner.info()).slots.total], [total, total], `slots ${slots}`);
  }
}));

test('a draining runner finishes its running job with its result, starts no queued job, queues a submit, reports no free slot, calls back once, then resumes', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 3 } });
  await f.upload(f.body('d1'));
  await f.spawned(['d1']);
  let drained = 0;
  let onDrained;
  const drainedOnce = new Promise((r) => { onDrained = r; });
  assert.strictEqual(f.runner.drain(() => { drained += 1; onDrained(); }), 1);
  assert.strictEqual((await f.upload(f.body('d2'))).state, 'queued');
  assert.strictEqual((await f.runner.submit(f.body('d3'))).state, 'queued');
  await drain();
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 3, inUse: 3, held: 'draining' });
  assert.deepStrictEqual([await slotsOf(f.runner), f.calls.map((c) => c.job)], [{ slots: { total: 3, inUse: 1 }, running: ['d1'], waiting: ['d2', 'd3'] }, ['d1']]);
  f.held.get('d1').stdout.write('TOTALS: 2 pass, 1 fail, 3 tests\n');
  f.held.get('d1').finish(1);
  const d1 = await waitState(f.runner, 'd1', 'done');
  await drainedOnce;
  await drain();
  assert.deepStrictEqual([d1.reason, d1.exit, drained], [null, { code: 1, signal: null }, 1]);
  await f.spawned(['d2', 'd3']);
  for (const id of ['d2', 'd3']) f.held.get(id).finish(0);
  await waitState(f.runner, 'd3', 'done');
}));

test('ending a drain starts the queued job on the same runner', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 2 } });
  await f.upload(f.body('e1'));
  await f.spawned(['e1']);
  let drained = 0;
  f.runner.drain(() => { drained += 1; });
  assert.strictEqual((await f.upload(f.body('e2'))).state, 'queued');
  f.runner.drain(null);
  await f.spawned(['e2']);
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 2, inUse: 2 });
  f.held.get('e1').finish(0);
  f.held.get('e2').finish(0);
  await waitState(f.runner, 'e2', 'done');
  assert.strictEqual(drained, 0);
}));

const ALONE = { exclusive: true };
const exclusiveRows = async (runner) => {
  const a = await runner.activity();
  return [...a.running, ...a.waiting].map((j) => [j.id, j.exclusive || null]);
};

test('t2428: an exclusive job waits for an idle runner, holds the jobs behind it, then runs alone with the runner reported full', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 3 } });
  await f.upload(f.body('x1'));
  await f.spawned(['x1']);
  assert.strictEqual((await f.upload(f.body('x-alone', 'hand', ALONE))).state, 'queued');
  assert.strictEqual((await f.upload(f.body('x2'))).state, 'queued');
  await drain();
  assert.deepStrictEqual([await slotsOf(f.runner), f.calls.map((c) => c.job)], [{ slots: { total: 3, inUse: 1 }, running: ['x1'], waiting: ['x-alone', 'x2'] }, ['x1']]);
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 3, inUse: 1 });
  f.held.get('x1').finish(0);
  await f.spawned(['x-alone']);
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 3, inUse: 1 }, running: ['x-alone'], waiting: ['x2'] });
  const info = await f.runner.info();
  assert.deepStrictEqual([info.slots, info.exclusive], [{ total: 3, inUse: 3, held: 'alone' }, 'honour']);
  assert.deepStrictEqual(await exclusiveRows(f.runner), [['x-alone', 'honoured'], ['x2', null]]);
  const polled = (await f.runner.poll(['x-alone', 'x2'])).jobs.map((j) => [j.id, j.exclusive]);
  assert.deepStrictEqual(polled, [['x-alone', 'honoured'], ['x2', undefined]]);
  assert.deepStrictEqual((await f.runner.poll(['x-alone'])).jobs.map((j) => 'exclusiveReason' in j), [false]);
  assert.strictEqual((await f.upload(f.body('x3'))).state, 'queued');
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['x1', 'x-alone']);
  f.held.get('x-alone').finish(0);
  await f.spawned(['x2', 'x3']);
  assert.deepStrictEqual(f.calls.map((c) => c.job).slice(0, 2), ['x1', 'x-alone']);
  assert.deepStrictEqual(f.calls.map((c) => c.job).sort(), ['x-alone', 'x1', 'x2', 'x3']);
  for (const id of ['x2', 'x3']) f.held.get(id).finish(0);
  await waitState(f.runner, 'x3', 'done');
}));

test('t2428: a later post-merge still sorts ahead of a queued exclusive hand job and starts beside the running job; the hold then resumes', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 3 } });
  await f.upload(f.body('p1'));
  await f.spawned(['p1']);
  await f.upload(f.body('p-alone', 'hand', ALONE));
  await f.upload(f.body('p-hand'));
  await f.upload(f.body('p-post', 'post-merge'));
  await f.spawned(['p-post']);
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 3, inUse: 2 }, running: ['p1', 'p-post'], waiting: ['p-alone', 'p-hand'] });
  f.held.get('p1').finish(0);
  f.held.get('p-post').finish(0);
  await f.spawned(['p-alone']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['p1', 'p-post', 'p-alone']);
  f.held.get('p-alone').finish(0);
  await f.spawned(['p-hand']);
  f.held.get('p-hand').finish(0);
  await waitState(f.runner, 'p-hand', 'done');
}));

test('t2461: a later shadow post-merge sorts behind a queued exclusive hand job, so it does not start beside the running job', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 3 } });
  await f.upload(f.body('p1'));
  await f.spawned(['p1']);
  await f.upload(f.body('p-alone', 'hand', ALONE));
  await f.upload(f.body('s-post', 'post-merge', { shadow: true }));
  await drain();
  assert.deepStrictEqual([await slotsOf(f.runner), f.calls.map((c) => c.job)], [{ slots: { total: 3, inUse: 1 }, running: ['p1'], waiting: ['p-alone', 's-post'] }, ['p1']]);
  f.held.get('p1').finish(0);
  await f.spawned(['p-alone']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['p1', 'p-alone']);
  f.held.get('p-alone').finish(0);
  await f.spawned(['s-post']);
  f.held.get('s-post').finish(0);
  await waitState(f.runner, 's-post', 'done');
}));

test('t2428: a queue head blocked by the serial-native rule lets a later job start, but never an exclusive one beside a running job', ahead(async (t) => {
  const fb = fakeBox();
  const f = await holdingFixture(t, {
    runnerOver: { box: fb.box, slots: 3 },
    wrap: (base) => { const { parallel, ...serial } = base; return serial; },
  });
  await f.upload(f.body('sn1'));
  await f.spawned(['sn1']);
  await f.runner.submit(f.body('sn2'));
  await f.runner.submit(f.body('sx', 'hand', { isolation: 'container', ...ALONE }));
  await drain();
  assert.deepStrictEqual([await slotsOf(f.runner), f.calls.map((c) => c.job)], [{ slots: { total: 3, inUse: 1 }, running: ['sn1'], waiting: ['sn2', 'sx'] }, ['sn1']]);
  f.held.get('sn1').finish(0);
  await f.spawned(['sn2']);
  await drain();
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['sn1', 'sn2']);
  f.held.get('sn2').finish(0);
  await f.spawned(['sx']);
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['sn1', 'sn2', 'sx']);
  f.held.get('sx').finish(0);
  await waitState(f.runner, 'sx', 'done');
}));
test('t2428: an exclusive box job held by the box hold does not hold the native jobs behind it; it runs alone once the hold clears and its recent row keeps the marker', ahead(async (t) => {
  const fb = fakeBox({ reap: (job) => { if (job.id === 'b1') throw new Error('box cleanup not confirmed: c0ffee'); } });
  const f = await holdingFixture(t, { runnerOver: { box: fb.box, slots: 2 } });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  await f.spawned(['b1']);
  assert.strictEqual((await f.runner.submit(f.body('n0'))).state, 'queued');
  await f.spawned(['n0']);
  assert.strictEqual((await f.runner.submit(f.body('bx', 'hand', { isolation: 'container', ...ALONE }))).state, 'queued');
  f.held.get('b1').finish(0);
  await waitState(f.runner, 'b1', 'done');
  await drain();
  assert.strictEqual(fs.existsSync(path.join(f.root, 'suite-runner', 'box-hold.json')), true, 'ENTER: the failed reap holds the box');
  assert.strictEqual((await f.runner.submit(f.body('n1'))).state, 'queued');
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 2, inUse: 2 }, running: ['n0', 'n1'], waiting: ['bx'] });
  await f.spawned(['n1']);
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['b1', 'n0', 'n1']);
  for (const id of ['n0', 'n1']) f.held.get(id).finish(0);
  await waitState(f.runner, 'n1', 'done');
  await f.runner.tick();
  await f.spawned(['bx']);
  f.held.get('bx').finish(0);
  await waitState(f.runner, 'bx', 'done');
  const recent = (await f.runner.activity()).recent.find((j) => j.id === 'bx');
  assert.strictEqual(recent.exclusive, 'honoured');
  assert.strictEqual('exclusiveReason' in recent, false);
}));

test('t2428: a drain completes with an exclusive job queued, and the job starts alone when the drain ends', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 2 } });
  await f.upload(f.body('d1'));
  await f.spawned(['d1']);
  await f.upload(f.body('d-alone', 'hand', ALONE));
  let drained = 0;
  assert.strictEqual(f.runner.drain(() => { drained += 1; }), 1);
  f.held.get('d1').finish(0);
  await waitState(f.runner, 'd1', 'done');
  await f.spawned(['d-alone']);
  assert.deepStrictEqual([drained, f.calls.map((c) => c.job)], [1, ['d1', 'd-alone']]);
  f.held.get('d-alone').finish(0);
  await waitState(f.runner, 'd-alone', 'done');
}));

test('t2428: a runner set to ignore admits an exclusive job as an ordinary one and says so', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 2, exclusive: 'ignore' } });
  await f.upload(f.body('i1'));
  await f.spawned(['i1']);
  await f.upload(f.body('i-alone', 'hand', ALONE));
  await f.spawned(['i-alone']);
  await drain();
  const info = await f.runner.info();
  assert.deepStrictEqual([info.slots, info.exclusive], [{ total: 2, inUse: 2 }, 'ignore']);
  assert.deepStrictEqual(await exclusiveRows(f.runner), [['i1', null], ['i-alone', 'ignored']]);
  const [ignored] = (await f.runner.poll(['i-alone'])).jobs;
  assert.deepStrictEqual([ignored.exclusive, ignored.exclusiveReason], ['ignored', 'mode']);
  for (const id of ['i1', 'i-alone']) f.held.get(id).finish(0);
  await waitState(f.runner, 'i-alone', 'done');
}));

test('t2428: submit refuses an exclusive that is not a boolean, and an exclusive false is stored as no request', ahead(async (t) => {
  const f = await fixture(t);
  for (const [i, v] of ['yes', 1, null, {}].entries()) {
    assert.deepStrictEqual(await f.runner.submit(f.body(`bad-${i}`, 'hand', { exclusive: v })), { ok: false, status: 400, error: 'bad exclusive' }, String(v));
  }
  assert.strictEqual((await f.runner.submit(f.body('plain-false', 'hand', { exclusive: false }))).ok, true);
  assert.strictEqual((await f.runner.poll(['plain-false'])).jobs[0].exclusive, undefined);
}));

test('a drained runner reloaded with slots lowered from 3 to 2 keeps its queue and runs at most 2 at once', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 3 } });
  for (const id of ['r1', 'r2', 'r3']) await f.upload(f.body(id));
  await f.spawned(['r1', 'r2', 'r3']);
  let next = null;
  const reloaded = new Promise((resolve) => {
    assert.strictEqual(f.runner.drain(() => {
      f.runner.close();
      next = f.make({ slots: 2 });
      next.start();
      resolve();
    }), 3);
  });
  t.after(() => { if (next) next.close(); });
  for (const id of ['q1', 'q2', 'q3']) assert.strictEqual((await f.upload(f.body(id))).state, 'queued');
  for (const id of ['r1', 'r2', 'r3']) f.held.get(id).finish(0);
  await reloaded;
  await f.spawned(['q1', 'q2']);
  await drain();
  assert.deepStrictEqual(await slotsOf(next), { slots: { total: 2, inUse: 2 }, running: ['q1', 'q2'], waiting: ['q3'] });
  f.held.get('q1').finish(0);
  await f.spawned(['q3']);
  await drain();
  assert.deepStrictEqual(await slotsOf(next), { slots: { total: 2, inUse: 2 }, running: ['q2', 'q3'], waiting: [] });
  f.held.get('q2').finish(0);
  f.held.get('q3').finish(0);
  await waitState(next, 'q3', 'done');
}));

test('a hold set while two box jobs run lets both finish with their own results, starts no box job until it clears, and does not block a native job', ahead(async (t) => {
  const fb = fakeBox({ reap: (job) => { if (job.id === 'b1') throw new Error('box cleanup not confirmed: c0ffee'); } });
  const f = await holdingFixture(t, { runnerOver: { box: fb.box, slots: 2 }, release: (c) => c.job === 'n1' || c.job === 'b3' });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  await f.spawned(['b1']);
  assert.strictEqual((await f.runner.submit(f.body('b2', 'hand', { isolation: 'container' }))).state, 'queued');
  await f.spawned(['b1', 'b2']);
  assert.strictEqual((await f.runner.submit(f.body('b3', 'hand', { isolation: 'container' }))).state, 'queued');
  assert.strictEqual((await f.runner.submit(f.body('n1'))).state, 'queued');
  f.held.get('b1').stdout.write('TOTALS: 3 pass, 0 fail, 3 tests\n');
  f.held.get('b1').finish(0);
  const n1 = await waitState(f.runner, 'n1', 'done');
  assert.deepStrictEqual([n1.reason, n1.exit], [null, { code: 0, signal: null }]);
  assert.deepStrictEqual([(await f.runner.poll(['b2'])).jobs[0].state, (await f.runner.poll(['b3'])).jobs[0].state], ['running', 'queued']);
  assert.strictEqual(fs.existsSync(path.join(f.root, 'suite-runner', 'box-hold.json')), true, 'ENTER: the failed reap holds the box');
  f.held.get('b2').stdout.write('TOTALS: 1 pass, 2 fail, 3 tests\n');
  f.held.get('b2').finish(1);
  const b2 = await waitState(f.runner, 'b2', 'done');
  await drain();
  const b1 = (await f.runner.poll(['b1'])).jobs[0];
  assert.deepStrictEqual([[b1.reason, b1.exit], [b2.reason, b2.exit]], [[null, { code: 0, signal: null }], [null, { code: 1, signal: null }]]);
  assert.strictEqual((await f.runner.poll(['b3'])).jobs[0].state, 'queued');
  await f.runner.tick();
  const b3 = await waitState(f.runner, 'b3', 'done');
  assert.deepStrictEqual([b3.reason, f.calls.map((c) => c.job)], [null, ['b1', 'b2', 'n1', 'b3']]);
}));

test('a restart with two live jobs accounts for both as runner-restart, reaps each with its own adapter, then drains the queue', ahead(async (t) => {
  const fb = fakeBox();
  const native = [];
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    wrap: (base) => ({ ...base, reap: (jobDir, ...rest) => { native.push(jobOf(jobDir)); return base.reap(jobDir, ...rest); } }),
  });
  await f.upload(f.body('warm'));
  await waitState(f.runner, 'warm', 'done');
  f.runner.close();
  storeJob(f, 'cut-nat', 'running');
  storeJob(f, 'cut-box', 'setup', { isolation: 'container', identity: BOX_IDENTITY });
  storeJob(f, 'after', 'queued');
  native.length = 0;
  fb.calls.length = 0;
  const runner = f.make({ box: fb.box, slots: 2 });
  t.after(() => runner.close());
  runner.start();
  const after = await waitState(runner, 'after', 'done');
  const states = (await runner.poll(['cut-nat', 'cut-box'])).jobs.map((j) => [j.id, j.state, j.reason]);
  assert.deepStrictEqual(states, [['cut-nat', 'done', 'runner-restart'], ['cut-box', 'done', 'runner-restart']]);
  assert.deepStrictEqual([after.reason, native, fb.calls.filter(([verb]) => verb === 'reap' || verb === 'sweep')], [null, ['cut-nat', 'after'], [['sweep'], ['reap', 'cut-box', 'cut-box']]]);
}));

test('cancelling one of two live jobs kills only it and leaves the other running', ahead(async (t) => {
  const f = await holdingFixture(t, { runnerOver: { slots: 2 } });
  await f.upload(f.body('c1'));
  await f.runner.submit(f.body('c2'));
  await f.spawned(['c1', 'c2']);
  await f.runner.cancel('c1');
  assert.deepStrictEqual(f.kills, [[-f.held.get('c1').pid, 'SIGKILL']]);
  f.held.get('c1').finish(null, 'SIGKILL');
  const c1 = await waitState(f.runner, 'c1', 'done');
  await drain();
  assert.deepStrictEqual([c1.reason, (await f.runner.poll(['c2'])).jobs[0].state], ['cancelled', 'running']);
  f.held.get('c2').finish(0);
  assert.strictEqual((await waitState(f.runner, 'c2', 'done')).reason, null);
}));

test('the release sweep after one of two box jobs ends keeps the live one\'s container and directory', ahead(async (t) => {
  const keeps = [];
  const fb = fakeBox({
    reap: (job) => { if (job.id === 'b1') throw new Error('box cleanup not confirmed: c0ffee'); },
    sweep: (keep) => { keeps.push(keep); },
  });
  const f = await holdingFixture(t, { runnerOver: { box: fb.box, slots: 2 } });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  await f.runner.submit(f.body('b2', 'hand', { isolation: 'container' }));
  await f.spawned(['b1', 'b2']);
  f.held.get('b1').finish(0);
  await waitState(f.runner, 'b1', 'done');
  await drain();
  const [b1Dir, b2Dir] = [jobPaths(f.work, 'b1').dir, jobPaths(f.work, 'b2').dir];
  assert.deepStrictEqual([fs.existsSync(b1Dir), fs.existsSync(path.join(f.root, 'suite-runner', 'box-hold.json'))], [true, true], 'ENTER: the failed reap held b1');
  await f.runner.tick();
  assert.deepStrictEqual([keeps, fs.existsSync(b1Dir), fs.existsSync(b2Dir), (await f.runner.poll(['b2'])).jobs[0].state], [[[], ['b2']], false, true, 'running']);
  f.held.get('b2').finish(0);
  assert.strictEqual((await waitState(f.runner, 'b2', 'done')).reason, null);
}));

test('an isolation that cannot run two native jobs keeps them one at a time while a box job runs beside them', ahead(async (t) => {
  assert.deepStrictEqual([noneIsolation().parallel, 'parallel' in userIsolation()], [true, false]);
  const fb = fakeBox();
  const f = await holdingFixture(t, {
    runnerOver: { box: fb.box, slots: 3 },
    wrap: (base) => { const { parallel, ...serial } = base; return serial; },
  });
  await f.upload(f.body('n1'));
  await f.spawned(['n1']);
  await f.runner.submit(f.body('n2'));
  await f.runner.submit(f.body('bx', 'hand', { isolation: 'container' }));
  await f.spawned(['n1', 'bx']);
  await drain();
  assert.deepStrictEqual(await slotsOf(f.runner), { slots: { total: 3, inUse: 2 }, running: ['n1', 'bx'], waiting: ['n2'] });
  f.held.get('n1').finish(0);
  await f.spawned(['n2']);
  f.held.get('n2').finish(0);
  f.held.get('bx').finish(0);
  await waitState(f.runner, 'n2', 'done');
  await waitState(f.runner, 'bx', 'done');
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['n1', 'bx', 'n2']);
}));

test('two live jobs needing the same missing deps entry build it once: the second waits and then hits', ahead(async (t) => {
  const setups = [];
  let seen;
  let blocked;
  const first = new Promise((resolve) => { seen = resolve; });
  const second = new Promise((resolve) => { blocked = resolve; });
  const f = await fixture(t, {
    runnerOver: { slots: 2, log: (m) => { if (m.includes('waits for deps entry')) blocked(); } },
    onSpawn: (c) => {
      if (c.cmd !== '/bin/sh') { c.child.finish(0); return; }
      setups.push(c);
      if (setups.length === 1) seen(); else blocked();
    },
  });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await f.upload(f.body('d1', 'hand', { setup }));
  await f.runner.submit(f.body('d2', 'hand', { setup }));
  await first;
  await second;
  assert.strictEqual(setups.length, 1, 'one job builds the entry while the other waits');
  const builder = setups[0].job;
  const other = builder === 'd1' ? 'd2' : 'd1';
  fs.mkdirSync(path.join(setups[0].opts.cwd, 'node_modules'));
  fs.writeFileSync(path.join(setups[0].opts.cwd, 'node_modules', 'x.txt'), 'built\n');
  setups[0].child.finish(0);
  const [a, b] = [await waitState(f.runner, builder, 'done'), await waitState(f.runner, other, 'done')];
  assert.deepStrictEqual([a.reason, b.reason, setups.length, f.calls.filter((c) => c.job === other).map((c) => c.cmd)], [null, null, 1, [process.execPath]]);
}));

test('the ledger row of a finished job carries its outcome and totals, and activity agrees', ahead(async (t) => {
  let big = null;
  const f = await fixture(t, {
    onSpawn: (c) => {
      if (c.job === 'big') big = c.child;
      else { c.child.stdout.write('no summary here\n'); c.child.finish(0); }
    },
  });
  await f.upload(f.body('big'));
  await waitState(f.runner, 'big', 'running');
  assert.strictEqual((await f.upload(f.body('gone'))).state, 'queued');
  await f.runner.cancel('gone');
  big.stdout.write('noise line\n'.repeat(7000));
  big.stdout.write('TOTALS: 3 pass, 1 fail, 4 tests\n');
  big.finish(1);
  await waitState(f.runner, 'big', 'done');
  assert.strictEqual((await f.upload(f.body('quiet'))).state, 'queued');
  await waitState(f.runner, 'quiet', 'done');
  const rows = fs.readFileSync(path.join(f.root, 'suite-runner', 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(rows.length, 3);
  assert.ok(fs.statSync(path.join(f.root, 'suite-runner', 'jobs', 'big', 'stdout')).size > 64 * 1024, 'ENTER: the summary sits past 64 KiB of output');
  assert.deepStrictEqual(rows.map(({ jobId, outcome, pass, fail, tests }) => ({ jobId, outcome, pass, fail, tests })), [
    { jobId: 'gone', outcome: 'unknown', pass: null, fail: null, tests: null },
    { jobId: 'big', outcome: 'fail', pass: 3, fail: 1, tests: 4 },
    { jobId: 'quiet', outcome: 'no-summary', pass: null, fail: null, tests: null },
  ]);
  const recent = (await f.runner.activity()).recent.map(({ id, outcome, pass, fail }) => ({ id, outcome, pass, fail }));
  assert.deepStrictEqual(recent.sort((a, b) => a.id.localeCompare(b.id)), [
    { id: 'big', outcome: 'fail', pass: 3, fail: 1 },
    { id: 'gone', outcome: 'cancelled', pass: null, fail: null },
    { id: 'quiet', outcome: 'no-summary', pass: null, fail: null },
  ]);
}));

test('activity reads the totals of a job whose stored record predates outcomes from its stdout tail', ahead(async (t) => {
  const f = await fixture(t, { onSpawn: () => {} });
  f.runner.close();
  const record = { jobId: 'old', outcome: null, reason: null, pass: null, fail: null, tests: null };
  storeJob(f, 'old', 'done', { exit: { code: 1, signal: null }, queuedAt: 1000, startedAt: 2000, endedAt: 3000, record });
  fs.writeFileSync(path.join(f.root, 'suite-runner', 'jobs', 'old', 'stdout'), 'TOTALS: 2 pass, 1 fail, 3 tests\n');
  const runner = f.make();
  t.after(() => runner.close());
  const recent = (await runner.activity()).recent.map(({ id, outcome, pass, fail }) => ({ id, outcome, pass, fail }));
  assert.deepStrictEqual(recent, [{ id: 'old', outcome: 'fail', pass: 2, fail: 1 }]);
}));

async function sharesFixture(t, shares, { onSpawn } = {}) {
  const fb = fakeBox();
  const spawned = [];
  const placed = [];
  const box = { ...fb.box, spawn(args) {
    spawned.push([args.job.id, args.argv[0], args.shares || null]);
    if (args.argv[0] === 'node') for (const s of args.shares || []) placed.push([s.name, fs.existsSync(path.join(args.cwd, '.shares', s.name))]);
    return fb.box.spawn(args);
  } };
  const f = await fixture(t, { runnerOver: { box }, onSpawn });
  f.runner.close();
  const runner = f.make({ box, shares: shares(f) });
  t.after(() => runner.close());
  const upload = async (b) => {
    const r = await runner.submit(b);
    if (r.state !== 'awaiting-pack') return r;
    const pack = fs.readFileSync((await buildPack(f.snap, { have: r.have })).file);
    assert.strictEqual((await runner.putPack(b.id, 0, pack)).ok, true);
    return runner.commit(b.id, { bytes: pack.length, sha256: sha256(pack) });
  };
  return { f, runner, upload, spawned, placed };
}

test('t2363: a box job naming two shares runs the tests with both mounted and is stamped with them; setup runs without them', ahead(async (t) => {
  const s = await sharesFixture(t, (f) => {
    for (const d of ['assets', 'models']) fs.mkdirSync(path.join(f.root, 'host', d), { recursive: true });
    return [{ name: 'a', path: path.join(f.root, 'host', 'assets'), version: 'v1' }, { name: 'b', path: path.join(f.root, 'host', 'models'), version: '2026.11' }];
  });
  const setup = { run: 'npm ci', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 };
  await s.upload(s.f.body('sh-ok', 'hand', { isolation: 'container', setup, shares: [{ share: 'a', version: 'v1' }, { share: 'b', version: '2026.11' }] }));
  const done = await waitState(s.runner, 'sh-ok', 'done');
  const host = fs.realpathSync(path.join(s.f.root, 'host'));
  assert.deepStrictEqual([done.reason, done.exit], [null, { code: 0, signal: null }], 'ENTER: the job passed');
  assert.deepStrictEqual(s.spawned, [
    ['sh-ok', '/bin/sh', null],
    ['sh-ok', 'node', [{ name: 'a', src: path.join(host, 'assets') }, { name: 'b', src: path.join(host, 'models') }]],
  ]);
  assert.deepStrictEqual(s.placed, [['a', true], ['b', true]]);
  assert.deepStrictEqual(done.env.box, { imageId: BOX_IMAGE, shares: [{ name: 'a', version: 'v1' }, { name: 'b', version: '2026.11' }] });
}));

test('t2363: a native job naming shares ignores them', ahead(async (t) => {
  const s = await sharesFixture(t, () => []);
  await s.upload(s.f.body('nat-sh', 'hand', { shares: [{ share: 'nope', version: 'v1' }] }));
  const done = await waitState(s.runner, 'nat-sh', 'done');
  assert.deepStrictEqual([done.reason, done.env.isolation, s.spawned], [null, 'none', []]);
}));

const SHARE_REFUSALS = [
  ['unknown name', (f) => [{ name: 'a', path: f.work, version: 'v1' }], [{ share: 'zz', version: 'v1' }], 'share zz: no share by that name on this runner'],
  ['version mismatch', (f) => [{ name: 'a', path: path.join(f.root, 'host'), version: 'v1' }], [{ share: 'a', version: 'v2' }], 'share a: version v2 asked, this runner holds v1'],
  ['missing path', (f) => [{ name: 'a', path: path.join(f.root, 'gone'), version: 'v1' }], [{ share: 'a', version: 'v1' }], 'share a: the folder is missing'],
  ['file not directory', (f) => [{ name: 'a', path: path.join(f.root, 'host', 'file.txt'), version: 'v1' }], [{ share: 'a', version: 'v1' }], 'share a: the folder is not a directory'],
  ['share equals work root (through a symlink)', (f) => [{ name: 'a', path: path.join(f.root, 'host', 'link'), version: 'v1' }], [{ share: 'a', version: 'v1' }], "share a: the folder overlaps the runner's work root"],
  ['share contains work root', (f) => [{ name: 'a', path: f.root, version: 'v1' }], [{ share: 'a', version: 'v1' }], "share a: the folder overlaps the runner's work root"],
  ['share inside state dir', (f) => [{ name: 'a', path: path.join(f.root, 'suite-runner', 'assets'), version: 'v1' }], [{ share: 'a', version: 'v1' }], "share a: the folder overlaps the runner's state dir"],
  ['tree already has .shares', (f) => [{ name: 'a', path: path.join(f.root, 'host'), version: 'v1' }], [{ share: 'a', version: 'v1' }], 'share a: the tree already has a .shares entry'],
];

for (const [label, held, asked, why] of SHARE_REFUSALS) {
  test(`t2363: a box job is refused before the test command — ${label}`, ahead(async (t) => {
    const s = await sharesFixture(t, (f) => {
      fs.mkdirSync(path.join(f.root, 'host'), { recursive: true });
      fs.mkdirSync(path.join(f.root, 'suite-runner', 'assets'), { recursive: true });
      fs.writeFileSync(path.join(f.root, 'host', 'file.txt'), 'x\n');
      fs.symlinkSync(f.work, path.join(f.root, 'host', 'link'));
      return held(f);
    }, {
      onSpawn: (c) => {
        if (c.cmd === '/bin/sh') fs.mkdirSync(path.join(c.opts.cwd, '.shares'));
        c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
        c.child.finish(0);
      },
    });
    const setup = label.startsWith('tree') ? { setup: { run: 'make shares', key: ['package.json'], paths: ['node_modules'], timeoutMs: 60000 } } : {};
    await s.upload(s.f.body('sh-no', 'hand', { isolation: 'container', shares: asked, ...setup }));
    const done = await waitState(s.runner, 'sh-no', 'done');
    assert.deepStrictEqual([done.reason, done.exit], ['box-failed', null]);
    assert.strictEqual((await s.runner.output('sh-no', { stream: 'stderr' })).text, `suite-runner: ${why}\n`);
    assert.deepStrictEqual(s.spawned.filter(([, cmd]) => cmd === 'node'), []);
    assert.strictEqual(done.env.box.shares, undefined);
  }));
}

test('t2363: info lists each share by name and version and never its path', ahead(async (t) => {
  const s = await sharesFixture(t, (f) => [{ name: 'assets', path: path.join(f.root, 'host-assets-dir'), version: 'v3' }]);
  const info = await s.runner.info();
  assert.deepStrictEqual(info.shares, [{ name: 'assets', version: 'v3' }]);
  assert.strictEqual(JSON.stringify(info).includes('host-assets-dir'), false);
}));

test('t2363: submit refuses a malformed shares list', ahead(async (t) => {
  const s = await sharesFixture(t, () => []);
  for (const shares of [[{ share: 'a', version: 'v 1' }], [{ share: 'a', version: 'v1' }, { share: 'a', version: 'v2' }], [{ share: 'a', version: 'v1', path: '/x' }], 'a']) {
    assert.deepStrictEqual(await s.runner.submit(s.f.body('bad-sh', 'hand', { isolation: 'container', shares })), { ok: false, status: 400, error: 'bad shares' });
  }
}));

const REFUSED_RESTARTING = { ok: false, status: 409, error: 'runner is restarting', code: 'runner-restarting' };
const fenceSlots = async (runner) => { const s = (await runner.info()).slots; return [s.total, s.inUse]; };

function waiterOver(runner, { suite = () => [] } = {}) {
  const { createIdleWaiter } = require('../restart-waiter');
  let t = 1_000_000;
  let next = null;
  const notes = [];
  const waiter = createIdleWaiter({
    getSessions: () => [{ name: 'a', agentType: 'claude', activityState: 'thinking' }],
    now: () => t, setTimer: (fn) => { next = fn; return 1; }, clearTimer: () => { next = null; },
    restart: () => notes.push('restart'), notify: (asked, why) => notes.push(['notify', why]), lastInputAt: () => 0,
    suiteJobs: suite, fence: (on) => runner.fence(on),
  });
  const tickAt = (ms) => { t = 1_000_000 + ms; const fn = next; next = null; fn(); };
  return { waiter, notes, tickAt };
}

test('t2400: a fenced runner shows no free slot and refuses a new job; admitted jobs still poll, read output and cancel', ahead(async (t) => {
  let blocker = null;
  const f = await fixture(t, {
    runnerOver: { slots: 2 },
    onSpawn: (c) => { if (c.job === 'blocker') blocker = c.child; else c.child.finish(0); },
  });
  await f.upload(f.body('blocker', 'hand'));
  await waitState(f.runner, 'blocker', 'running');
  const pending = await f.runner.submit(f.body('uploading', 'hand', { full: true }));
  assert.strictEqual(pending.state, 'awaiting-pack', 'ENTER: a second job is admitted and waiting on its pack');
  assert.deepStrictEqual(await fenceSlots(f.runner), [2, 1]);
  f.runner.fence(true);
  assert.deepStrictEqual((await f.runner.info()).slots, { total: 2, inUse: 2, held: 'fenced' });
  assert.deepStrictEqual(await f.runner.submit(f.body('newcomer', 'hand')), REFUSED_RESTARTING);
  assert.strictEqual((await f.runner.submit(f.body('uploading', 'hand', { full: true }))).ok, true, 'a resubmit of an admitted job is not a new admission');
  assert.strictEqual((await f.runner.poll(['blocker'])).jobs[0].state, 'running');
  const read = await f.runner.readOutput('blocker', { stream: 'stdout' });
  assert.deepStrictEqual([read.ok, read.id, read.live], [true, 'blocker', true]);
  assert.deepStrictEqual(await f.runner.output('blocker', { stream: 'stdout' }), { ok: true, total: 0, offset: 0, text: '' });
  await f.runner.cancel('uploading');
  assert.deepStrictEqual((await f.runner.poll(['uploading'])).jobs.map((j) => [j.state, j.reason]), [['done', 'cancelled']]);
  assert.deepStrictEqual((await f.runner.poll(['newcomer'])).jobs.map((j) => j.state), ['gone']);
  f.runner.fence(false);
  assert.deepStrictEqual(await fenceSlots(f.runner), [2, 1]);
  assert.strictEqual((await f.runner.submit(f.body('after', 'hand'))).ok, true);
  blocker.finish(0);
  await waitState(f.runner, 'blocker', 'done');
}));

test('t2400: arming the restart fences the runner before the first hold check, so a submit issued in the same tick is refused', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { slots: 2 } });
  const order = [];
  const { waiter } = waiterOver({ fence: (on) => { order.push(`fence:${on}`); f.runner.fence(on); } }, { suite: () => { order.push('hold'); return []; } });
  const racing = f.runner.submit(f.body('racing', 'hand'));
  waiter.arm();
  const after = f.runner.submit(f.body('after', 'hand'));
  assert.deepStrictEqual([await racing, await after], [REFUSED_RESTARTING, REFUSED_RESTARTING]);
  assert.deepStrictEqual(order, ['fence:true']);
  waiter.disarm({ abandoned: true });
}));

for (const [label, end] of [
  ['the menu cancel', (w) => w.waiter.disarm({ abandoned: true })],
  ['the give-up at the cap', (w) => w.tickAt(30 * 60_000)],
  ['an abandoned agent reboot', (w) => w.waiter.disarm({ abandoned: true })],
]) {
  test(`t2400: ${label} reopens admission`, ahead(async (t) => {
    const f = await fixture(t, { runnerOver: { slots: 2 } });
    const w = waiterOver(f.runner);
    const abandoned = [];
    if (label.includes('agent')) w.waiter.arm({ requester: 'hand-9', onAbandon: (why) => abandoned.push(why) });
    else w.waiter.arm();
    assert.deepStrictEqual(await fenceSlots(f.runner), [2, 2], 'ENTER: armed, the runner shows no free slot');
    end(w);
    assert.strictEqual(w.waiter.isArmed(), false);
    assert.deepStrictEqual(await fenceSlots(f.runner), [2, 0]);
    assert.strictEqual((await f.runner.submit(f.body('reopened', 'hand'))).ok, true);
    if (label.includes('agent')) assert.deepStrictEqual(abandoned, ['cancelled']);
  }));
}

test('t2439: info counts a job submitted and awaiting its pack as pending, beside slots, and not once it is queued', ahead(async (t) => {
  const f = await fixture(t);
  assert.strictEqual((await f.runner.info()).pending, 0);
  assert.strictEqual((await f.runner.submit(f.body('j1'))).state, 'awaiting-pack');
  const i = await f.runner.info();
  assert.deepStrictEqual([i.slots, i.queue, i.pending], [{ total: 1, inUse: 0 }, { running: null, queued: [] }, 1]);
}));

function lateRm(realFs, fail = null) {
  const removals = [];
  const waits = [];
  const io = { ...realFs, promises: { ...realFs.promises, rm: (p, o) => new Promise((resolve, reject) => {
    removals.push({ p, land: () => (fail ? Promise.reject(fail) : realFs.promises.rm(p, o)).then(resolve, reject) });
    for (const w of waits.filter((x) => removals.length >= x.n)) w.resolve();
  }) } };
  const arrived = (n) => (removals.length >= n ? Promise.resolve() : new Promise((resolve) => waits.push({ n, resolve })));
  return { io, removals, arrived };
}

test('t2470: while a finished job tree removal is pending, info, poll and the output answer and the next job waits for the slot', ahead(async (t) => {
  const { io, removals, arrived } = lateRm(resolveFs());
  const f = await fixture(t, { wrap: () => noneIsolation({ user: 'suite-test', kill: () => {}, fs: io }) });
  await f.upload(f.body('first'));
  assert.strictEqual((await f.runner.submit(f.body('second'))).state, 'queued');
  await waitState(f.runner, 'first', 'done');
  await Promise.race([arrived(1), waitState(f.runner, 'second', 'done')]);
  const firstDir = jobPaths(f.work, 'first').dir;
  assert.deepStrictEqual([removals.map((r) => r.p), fs.existsSync(firstDir)], [[firstDir], true], 'ENTER: the first tree removal is pending');
  const i = await f.runner.info();
  assert.deepStrictEqual([i.slots, i.queue.queued.length], [{ total: 1, inUse: 1 }, 1]);
  const polled = (await f.runner.poll(['first', 'second'])).jobs;
  assert.deepStrictEqual(polled.map((j) => [j.id, j.state]), [['first', 'done'], ['second', 'queued']]);
  assert.deepStrictEqual([polled[0].record.outcome, polled[0].record.pass], ['pass', 1]);
  assert.strictEqual((await f.runner.output('first')).text, 'TOTALS: 1 pass, 0 fail, 1 tests\n');
  const stored = JSON.parse(fs.readFileSync(path.join(f.root, 'suite-runner', 'jobs', 'first', 'job.json'), 'utf8'));
  assert.deepStrictEqual([stored.state, stored.record.outcome], ['done', 'pass']);
  assert.deepStrictEqual(f.calls.map((c) => c.job), ['first']);
  await removals[0].land();
  await waitState(f.runner, 'second', 'done');
  assert.deepStrictEqual([f.calls.map((c) => c.job), fs.existsSync(firstDir)], [['first', 'second'], false]);
  await arrived(2);
  await removals[1].land();
}));

test('t2470: a failed job tree removal is logged once with its path, keeps the outcome and does not hold the queue', ahead(async (t) => {
  const { io, removals, arrived } = lateRm(resolveFs(), new Error('EACCES: permission denied'));
  const logs = [];
  const f = await fixture(t, { wrap: () => noneIsolation({ user: 'suite-test', kill: () => {}, fs: io }), runnerOver: { log: (m) => logs.push(m) } });
  await f.upload(f.body('first'));
  assert.strictEqual((await f.runner.submit(f.body('second'))).state, 'queued');
  await waitState(f.runner, 'first', 'done');
  await Promise.race([arrived(1), waitState(f.runner, 'second', 'done')]);
  await removals[0].land().catch(() => {});
  const second = await waitState(f.runner, 'second', 'done');
  const firstDir = jobPaths(f.work, 'first').dir;
  assert.deepStrictEqual(logs.filter((m) => m.includes('reap first')), [`suite-runner: reap first (${firstDir}) failed: EACCES: permission denied`]);
  assert.deepStrictEqual([(await f.runner.poll(['first'])).jobs[0].record.outcome, second.record.outcome], ['pass', 'pass']);
}));

test('t2470: a box job tree removal that fails does not hold box jobs', ahead(async (t) => {
  const fb = fakeBox({ reap: (job) => { if (job.id === 'b1') throw Object.assign(new Error('removing /w/jobs/b1 failed: EACCES'), { removal: true }); } });
  const f = await fixture(t, { runnerOver: { box: fb.box } });
  await f.upload(f.body('b1', 'hand', { isolation: 'container' }));
  assert.strictEqual((await f.runner.submit(f.body('b2', 'hand', { isolation: 'container' }))).state, 'queued');
  await waitState(f.runner, 'b1', 'done');
  await drain();
  assert.deepStrictEqual((await f.runner.info()).box, { state: 'ready', env: BOX_IDENTITY });
  const b2 = await waitState(f.runner, 'b2', 'done');
  assert.deepStrictEqual([b2.reason, b2.exit], [null, { code: 0, signal: null }]);
}));

test('t2470: retention sets a pruned job store aside at once, removes it in the background, and a boot sweeps a store left mid-removal', ahead(async (t) => {
  let clock = 1000;
  const removals = [];
  let called;
  const firstCall = new Promise((r) => { called = r; });
  const f = await fixture(t, {
    now: () => (clock += 1),
    limits: { keepCount: 1 },
    runnerOver: { removeTree: (p) => new Promise((resolve) => { removals.push({ p, resolve }); called(); }) },
  });
  const store = path.join(f.root, 'suite-runner', 'jobs');
  await f.upload(f.body('old'));
  await waitState(f.runner, 'old', 'done');
  await f.upload(f.body('new'));
  await waitState(f.runner, 'new', 'done');
  await firstCall;
  assert.strictEqual(removals.length, 1, 'ENTER: one store removal is pending');
  const gone = removals[0].p;
  assert.deepStrictEqual([path.dirname(gone), path.basename(gone).startsWith('.gone~'), fs.existsSync(gone)], [store, true, true]);
  assert.deepStrictEqual(fs.readdirSync(store).filter((n) => !n.startsWith('.gone~')).sort(), ['new']);
  f.runner.close();
  const runner = f.make();
  t.after(() => runner.close());
  runner.start();
  await drain();
  assert.strictEqual(fs.existsSync(gone), false);
  removals[0].resolve();
}));

const LIST_A = ['--device=/dev/dri', '--env=SECRET_TOKEN=zzz'];
const LIST_B = ['--group-add=993'];
const jobArgOf = (id) => (c) => c.cmd === 'docker' && c.args.includes(`clodex.suite.job=${id}`);
const ownOf = (c) => c.args.slice(c.args.indexOf('SHELL=/bin/sh') + 1, c.args.indexOf('-c') - 1);

test('t2483: a job queued under list A runs with A after the setting changes to B, and its stamp says A', ahead(async (t) => {
  let blocker = null;
  const f = await fixture(t, {
    runnerOver: { box: labelledBox({ boxArgs: LIST_A, boxArgsLabel: 'card-a' }).box },
    onSpawn: (c) => {
      if (jobArgOf('blocker')(c)) { blocker = c.child; return; }
      c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
      c.child.finish(0);
    },
  });
  assert.strictEqual((await f.upload(f.body('blocker', 'hand', { isolation: 'container' }))).ok, true);
  await waitState(f.runner, 'blocker', 'running');
  assert.strictEqual((await f.runner.submit(f.body('q', 'hand', { isolation: 'container', boxArgs: LIST_B }))).state, 'queued');
  const queued = (await f.runner.poll(['q'])).jobs[0];
  assert.deepStrictEqual(queued.env.box.custom, { fingerprint: 'db6e81fe4f40', label: 'card-a' }, 'ENTER: admitted under A');
  assert.ok(!JSON.stringify(queued).includes('SECRET_TOKEN'), 'the status answer carries no raw option');
  assert.ok(!JSON.stringify(await f.runner.info()).includes('SECRET_TOKEN'), 'the info answer carries no raw option');
  f.runner.close();
  const next = f.make({ box: labelledBox({ boxArgs: LIST_B, boxArgsLabel: 'card-b' }).box });
  t.after(() => next.close());
  next.start();
  const done = await waitState(next, 'q', 'done');
  assert.deepStrictEqual([done.reason, done.env.box.custom], [null, { fingerprint: 'db6e81fe4f40', label: 'card-a' }]);
  assert.deepStrictEqual(f.calls.filter(jobArgOf('q')).map(ownOf), [LIST_A]);
  assert.ok(!JSON.stringify(done).includes('SECRET_TOKEN'), 'the finished status carries no raw option');
}));

test('t2483: a submitted body carrying boxArgs is ignored: a runner with no list runs the plain line', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { box: labelledBox().box } });
  assert.strictEqual((await f.upload(f.body('plain', 'hand', { isolation: 'container', boxArgs: LIST_B }))).ok, true);
  const done = await waitState(f.runner, 'plain', 'done');
  assert.deepStrictEqual([done.reason, 'custom' in done.env.box], [null, false]);
  assert.deepStrictEqual(f.calls.filter(jobArgOf('plain')).map(ownOf), [[]]);
}));

for (const [phase, extra] of [['test', {}], ['setup', { setup: { run: 'npm ci', key: ['package.json'], paths: ['node_modules'] } }]]) {
  test(`t2483: docker run exiting 125 under owner box options at the ${phase} exec ends box-args-failed with the label only; Docker's stderr goes to the runner log`, ahead(async (t) => {
    const logged = [];
    const f = await fixture(t, {
      runnerOver: { box: labelledBox({ boxArgs: LIST_A, boxArgsLabel: 'card-a' }).box, log: (m) => logged.push(m) },
      onSpawn: (c) => {
        c.child.stderr.write('docker: Error response from daemon: error gathering device information while adding custom device "--env=SECRET_TOKEN=zzz"\n');
        c.child.finish(125);
      },
    });
    assert.strictEqual((await f.upload(f.body('j', 'hand', { isolation: 'container', ...extra }))).ok, true);
    const done = await waitState(f.runner, 'j', 'done');
    assert.deepStrictEqual([done.reason, done.exit], ['box-args-failed', { code: 125, signal: null }]);
    const stderr = (await f.runner.output('j', { stream: 'stderr' })).text;
    assert.strictEqual(stderr, 'suite-runner: the runner owner\'s box options failed to start the box (card-a)\n');
    assert.ok(!JSON.stringify(done).includes('SECRET_TOKEN'), 'the status answer carries no raw option');
    assert.ok(logged.some((m) => m.includes('j: docker run exited 125 under the owner box options: docker: Error response from daemon')), logged.join('\n'));
  }));
}

test('t2483: a suite that starts and exits non-zero under owner box options is an ordinary test result; a 125 without a list stays box-failed', ahead(async (t) => {
  const f = await fixture(t, {
    runnerOver: { box: labelledBox({ boxArgs: LIST_A }).box },
    onSpawn: (c) => {
      c.child.stdout.write('TOTALS: 0 pass, 1 fail, 1 tests\n');
      c.child.finish(1);
    },
  });
  assert.strictEqual((await f.upload(f.body('red', 'hand', { isolation: 'container' }))).ok, true);
  const red = await waitState(f.runner, 'red', 'done');
  assert.deepStrictEqual([red.reason, red.exit, red.record.outcome], [null, { code: 1, signal: null }, 'fail']);
  const g2 = await fixture(t, { runnerOver: { box: labelledBox().box }, onSpawn: (c) => c.child.finish(125) });
  assert.strictEqual((await g2.upload(g2.body('plain125', 'hand', { isolation: 'container' }))).ok, true);
  assert.strictEqual((await waitState(g2.runner, 'plain125', 'done')).reason, 'box-failed');
}));

const DAEMON_125 = 'docker: Error response from daemon: unable to find group nosuchgroup-clodex: no matching entries in group file\n';
const DAEMON_127 = 'docker: Error response from daemon: error gathering device information while adding custom device "/dev/clodex-no-such-device": no such file or directory\n';
const DAEMON_126 = 'docker: Error response from daemon: failed to create task for container: permission denied\n';
const SUITE_127 = 'sh: 1: node: not found\n';
const SUITE_126 = 'sh: 1: ./run: Permission denied\n';
const START_ROWS = [
  ['list, daemon 125 before start', LIST_A, DAEMON_125, 125, 'box-args-failed'],
  ['list, client unknown flag 125', LIST_A, 'unknown flag: --devices\n\nUsage:  docker run [OPTIONS] IMAGE [COMMAND] [ARG...]\n', 125, 'box-args-failed'],
  ['list, client invalid value 125', LIST_A, 'invalid argument "x" for "--add-host" flag: bad format\n', 125, 'box-args-failed'],
  ['list, daemon 126 before start', LIST_A, DAEMON_126, 126, 'box-args-failed'],
  ['list, daemon 127 before start', LIST_A, DAEMON_127, 127, 'box-args-failed'],
  ['list, suite started then 126', LIST_A, SUITE_126, 126, null],
  ['list, suite started then 127', LIST_A, SUITE_127, 127, null],
  ['no list, daemon 125', [], DAEMON_125, 125, 'box-failed'],
  ['no list, daemon 126', [], DAEMON_126, 126, null],
  ['no list, daemon 127', [], DAEMON_127, 127, null],
];
for (const [name, list, stderr, code, reason] of START_ROWS) {
  test(`t2486: ${name} ends with reason ${reason}`, ahead(async (t) => {
    const logged = [];
    const f = await fixture(t, {
      runnerOver: { box: labelledBox(list.length ? { boxArgs: list, boxArgsLabel: 'card-a' } : {}).box, log: (m) => logged.push(m) },
      onSpawn: (c) => { c.child.stderr.write(stderr); c.child.finish(code); },
    });
    assert.strictEqual((await f.upload(f.body('j', 'hand', { isolation: 'container' }))).ok, true);
    const done = await waitState(f.runner, 'j', 'done');
    assert.deepStrictEqual([done.reason, done.exit], [reason, { code, signal: null }]);
    const out = (await f.runner.output('j', { stream: 'stderr' })).text;
    if (reason === 'box-args-failed') {
      assert.strictEqual(out, 'suite-runner: the runner owner\'s box options failed to start the box (card-a)\n');
      assert.ok(logged.some((m) => m === `suite-runner: j: docker run exited ${code} under the owner box options: ${stderr.trim()}`), logged.join('\n'));
    } else {
      assert.ok(out.includes(stderr), `the job's own stderr survives: ${out}`);
    }
  }));
}

test('t2486: a daemon 127 at the setup exec under owner box options ends box-args-failed', ahead(async (t) => {
  const f = await fixture(t, {
    runnerOver: { box: labelledBox({ boxArgs: LIST_A, boxArgsLabel: 'card-a' }).box },
    onSpawn: (c) => { c.child.stderr.write(DAEMON_127); c.child.finish(127); },
  });
  assert.strictEqual((await f.upload(f.body('s', 'hand', { isolation: 'container', setup: { run: 'npm ci', key: ['package.json'], paths: ['node_modules'] } }))).ok, true);
  const done = await waitState(f.runner, 's', 'done');
  assert.deepStrictEqual([done.reason, done.exit], ['box-args-failed', { code: 127, signal: null }]);
}));

const { suiteDispatch } = require('../suite-dispatch');
const { SUITE_DESK_REPLY_MAX, SUITE_DESK_V } = require('../suite-desk');
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG_HEAD = Buffer.from([0xff, 0xd8, 0xff]);
const png = (n, fill = 1) => Buffer.concat([PNG_HEAD, Buffer.alloc(n - PNG_HEAD.length, fill)]);
const jpg = (n, fill = 2) => Buffer.concat([JPG_HEAD, Buffer.alloc(n - JPG_HEAD.length, fill)]);
const shotStore = (f, id) => path.join(f.root, 'suite-runner', 'jobs', id, 'shots');
const writeShots = (dir, files) => { for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), bytes); };
const shotsTest = (files) => (c) => { writeShots(c.opts.env.CLODEX_SUITE_SHOTS, files); c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.child.finish(0); };

test('t2539: submit refuses a shots field that is not a boolean, or true without named files', ahead(async (t) => {
  const f = await fixture(t);
  const rows = [
    ['shots-str', { shots: 'yes', files: ['test/a.test.js'] }, 'bad shots'],
    ['shots-num', { shots: 1, files: ['test/a.test.js'] }, 'bad shots'],
    ['shots-null', { shots: null, files: ['test/a.test.js'] }, 'bad shots'],
    ['shots-empty', { shots: true, files: [] }, 'bad shots'],
    ['shots-nofiles', { shots: true, files: undefined }, 'bad shots'],
    ['shots-off', { shots: false, files: [] }, null],
    ['shots-on', { shots: true, files: ['test/a.test.js'] }, null],
  ];
  for (const [id, extra, why] of rows) {
    const r = await f.runner.submit(f.body(id, 'hand', extra));
    if (why) assert.deepStrictEqual(r, { ok: false, status: 400, error: why }, id);
    else assert.strictEqual(r.ok, true, id);
  }
}));

test('t2539: a runner under user isolation refuses a shots job, since the suite user cannot write the shots dir', ahead(async (t) => {
  const f = await fixture(t, { wrap: (base) => ({ ...base, mode: 'user', probe: async () => ({ mode: 'user' }) }) });
  assert.deepStrictEqual(await f.runner.submit(f.body('u-shots', 'hand', { shots: true, files: ['test/a.test.js'] })),
    { ok: false, status: 409, error: 'shots need container isolation on a user-isolation runner', code: 'shots-unsupported' });
  assert.strictEqual((await f.runner.submit(f.body('u-plain', 'hand', { files: ['test/a.test.js'] }))).ok, true);
}));

test('t2539: a native shots job keeps top-level png and jpeg files with matching magic, after killing the process group, and names every drop', ahead(async (t) => {
  let f = null;
  const kills = [];
  const outside = png(20, 9);
  f = await fixture(t, {
    limits: { shotFileMax: 64 },
    kill: (pid, sig) => kills.push([pid, sig, fs.existsSync(shotStore(f, 'sh'))]),
    onSpawn: (c) => {
      const dir = c.opts.env.CLODEX_SUITE_SHOTS;
      fs.writeFileSync(path.join(f.root, 'outside.png'), outside);
      fs.symlinkSync(path.join(f.root, 'outside.png'), path.join(dir, 'link.png'));
      fs.mkdirSync(path.join(dir, 'dir.png'));
      writeShots(dir, { 'a.png': png(20), 'b.png': png(30), 'c.jpg': jpg(25), 'notes.txt': 'hi', 'fake.png': jpg(20), 'huge.png': png(65) });
      c.child.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n');
      c.child.finish(0);
    },
  });
  await f.upload(f.body('sh', 'hand', { shots: true, files: ['test/a.test.js'] }));
  const done = await waitState(f.runner, 'sh', 'done');
  const call = f.calls.find((c) => c.job === 'sh');
  assert.strictEqual(call.opts.env.CLODEX_SUITE_SHOTS, path.join(jobPaths(f.work, 'sh').dir, 'shots'));
  assert.deepStrictEqual(kills, [[-4000, 'SIGKILL', false]]);
  assert.deepStrictEqual(done.shots, {
    state: 'ready',
    files: [
      { name: 'a.png', bytes: 20, sha256: sha256(png(20)) },
      { name: 'b.png', bytes: 30, sha256: sha256(png(30)) },
      { name: 'c.jpg', bytes: 25, sha256: sha256(jpg(25)) },
    ],
    dropped: [
      { name: 'dir.png', reason: 'not-regular' },
      { name: 'fake.png', reason: 'type' },
      { name: 'huge.png', reason: 'too-big' },
      { name: 'link.png', reason: 'not-regular' },
      { name: 'notes.txt', reason: 'name' },
    ],
  });
  assert.deepStrictEqual(fs.readdirSync(shotStore(f, 'sh')).sort(), ['0', '1', '2']);
  assert.deepStrictEqual(fs.readFileSync(path.join(shotStore(f, 'sh'), '2')), jpg(25));
  assert.deepStrictEqual([done.reason, done.exit, done.record.outcome], [null, { code: 0, signal: null }, 'pass']);
}));

test('t2539: names sort before the count and byte caps apply, and a long dropped name is cut to 100 characters', ahead(async (t) => {
  const f = await fixture(t, {
    limits: { shotCountMax: 3, shotJobMax: 100 },
    onSpawn: shotsTest({ 'a.png': png(40), 'e.png': png(10), 'c.png': png(40), 'b.png': png(40), 'd.png': png(10), [`${'x'.repeat(120)}.png`]: png(10) }),
  });
  await f.upload(f.body('caps', 'hand', { shots: true, files: ['test/a.test.js'] }));
  const done = await waitState(f.runner, 'caps', 'done');
  assert.deepStrictEqual(done.shots.files.map((x) => [x.name, x.bytes]), [['a.png', 40], ['b.png', 40], ['d.png', 10]]);
  assert.deepStrictEqual(done.shots.dropped, [
    { name: 'c.png', reason: 'over-bytes' },
    { name: 'e.png', reason: 'over-count' },
    { name: 'x'.repeat(100), reason: 'name' },
  ]);
  assert.deepStrictEqual(fs.readdirSync(shotStore(f, 'caps')).sort(), ['0', '1', '2']);
}));

test('t2539: a timed-out shots job collects nothing and answers an empty ready manifest', ahead(async (t) => {
  let child = null;
  let f = null;
  f = await fixture(t, {
    onSpawn: (c) => { child = c.child; writeShots(c.opts.env.CLODEX_SUITE_SHOTS, { 'a.png': png(20) }); },
    kill: (pid, sig) => { f.kills.push([pid, sig]); child.finish(null, 'SIGKILL'); },
  });
  await f.upload(f.body('slow-shots', 'hand', { shots: true, files: ['test/a.test.js'], timeoutMs: 5000 }));
  await waitState(f.runner, 'slow-shots', 'running');
  const timer = f.pending.find((h) => h.ms === 5000);
  assert.ok(timer, 'ENTER: the run armed its 5000 ms timer');
  timer.fn();
  const done = await waitState(f.runner, 'slow-shots', 'done');
  assert.strictEqual(done.reason, 'timeout');
  assert.deepStrictEqual(done.shots, { state: 'ready', files: [], dropped: [] });
  assert.strictEqual(fs.existsSync(shotStore(f, 'slow-shots')), false);
  assert.deepStrictEqual(await f.runner.shot('slow-shots', { i: 0 }), { ok: false, status: 400, error: 'bad index' });
}));

test('t2539: past the store cap the oldest done job\'s shots expire first, keeping their manifest', ahead(async (t) => {
  let at = 1000;
  const f = await fixture(t, {
    now: () => (at += 1),
    limits: { shotStoreMax: 100 },
    onSpawn: shotsTest({ 'a.png': png(40) }),
  });
  for (const id of ['old', 'mid', 'new']) {
    await f.upload(f.body(id, 'hand', { shots: true, files: ['test/a.test.js'] }));
    await waitState(f.runner, id, 'done');
  }
  const views = (await f.runner.poll(['old', 'mid', 'new'])).jobs;
  assert.deepStrictEqual(views.map((v) => [v.id, v.shots.state, v.shots.files.length]), [['old', 'expired', 1], ['mid', 'ready', 1], ['new', 'ready', 1]]);
  assert.deepStrictEqual(['old', 'mid', 'new'].map((id) => fs.existsSync(shotStore(f, id))), [false, true, true]);
  assert.deepStrictEqual(await f.runner.shot('old', { i: 0 }), { ok: false, status: 410, error: 'expired' });
}));

test('t2539: shot chunks clamp to 512 KiB, reassemble to the manifest sha256, fit the desk and peer reply caps, and survive a runner re-create', ahead(async (t) => {
  const big = png(600 * 1024 + 7, 5);
  const f = await fixture(t, { onSpawn: shotsTest({ 'big.png': big, 'small.jpg': jpg(10) }) });
  await f.upload(f.body('chunks', 'hand', { shots: true, files: ['test/a.test.js'] }));
  const done = await waitState(f.runner, 'chunks', 'done');
  assert.deepStrictEqual(done.shots.files[0], { name: 'big.png', bytes: 614407, sha256: sha256(big) });
  const ask = (runner, q) => suiteDispatch(runner, { method: 'GET', path: `/api/suite/jobs/chunks/shots?${q}` });
  const first = await ask(f.runner, 'i=0&offset=0&length=99999999');
  assert.strictEqual(first.status, 200);
  assert.deepStrictEqual([first.body.i, first.body.total, first.body.offset, Buffer.from(first.body.data, 'base64').length], [0, 614407, 0, 524288]);
  assert.ok(Buffer.byteLength(JSON.stringify(first.body)) < 1024 * 1024, 'under the peer client REPLY_MAX_BYTES');
  assert.ok(Buffer.byteLength(JSON.stringify({ v: SUITE_DESK_V, claim: 'c'.repeat(64), status: first.status, body: first.body })) < SUITE_DESK_REPLY_MAX, 'under SUITE_DESK_REPLY_MAX');
  f.runner.close();
  const again = f.make();
  t.after(() => again.close());
  assert.deepStrictEqual((await again.poll(['chunks'])).jobs[0].shots, done.shots);
  const parts = [];
  for (let offset = 0; offset < 614407;) {
    const r = await ask(again, `i=0&offset=${offset}`);
    assert.strictEqual(r.body.ok, true);
    const b = Buffer.from(r.body.data, 'base64');
    parts.push(b);
    offset += b.length;
  }
  assert.strictEqual(parts.length, 2);
  assert.strictEqual(sha256(Buffer.concat(parts)), done.shots.files[0].sha256);
  assert.deepStrictEqual(Buffer.from((await ask(again, 'i=1')).body.data, 'base64'), jpg(10));
  assert.deepStrictEqual((await ask(again, 'i=2')), { status: 400, body: { ok: false, status: 400, error: 'bad index' } });
  assert.deepStrictEqual((await ask(again, 'offset=0')), { status: 400, body: { ok: false, status: 400, error: 'bad index' } });
  assert.deepStrictEqual((await ask(again, 'i=1&offset=11')), { status: 400, body: { ok: false, status: 400, error: 'bad offset' } });
  assert.deepStrictEqual((await suiteDispatch(again, { method: 'GET', path: '/api/suite/jobs/nope/shots?i=0' })), { status: 404, body: { ok: false, status: 404, error: 'no such job' } });
}));

test('t2539: a job without shots gets no shots env, no group kill and the same poll view keys', ahead(async (t) => {
  const f = await fixture(t);
  await f.upload(f.body('plain', 'hand', { files: ['test/a.test.js'] }));
  const done = await waitState(f.runner, 'plain', 'done');
  assert.deepStrictEqual(Object.keys(done), ['id', 'attempt', 'state', 'position', 'reason', 'exit', 'treeHash', 'queueMs', 'setupMs', 'runMs', 'packWaitMs', 'env', 'out', 'record']);
  assert.strictEqual('CLODEX_SUITE_SHOTS' in f.calls[0].opts.env, false);
  assert.deepStrictEqual(f.kills, []);
  assert.deepStrictEqual(await f.runner.shot('plain', { i: 0 }), { ok: false, status: 400, error: 'job asked for no shots' });
}));

test('t2539: a box shots job sees /job/shots, and is collected from the job dir without a kill', ahead(async (t) => {
  const fb = fakeBox();
  const f = await fixture(t, {
    runnerOver: { box: fb.box },
    onSpawn: (c) => { writeShots(path.join(path.dirname(c.opts.cwd), 'shots'), { 'b.png': png(12) }); c.child.finish(0); },
  });
  assert.strictEqual((await f.upload(f.body('bx', 'hand', { isolation: 'container', shots: true, files: ['test/a.test.js'] }))).ok, true);
  const done = await waitState(f.runner, 'bx', 'done');
  assert.deepStrictEqual(done.shots, { state: 'ready', files: [{ name: 'b.png', bytes: 12, sha256: sha256(png(12)) }], dropped: [] });
  assert.deepStrictEqual(fb.calls.filter((c) => c[0] === 'spawn' || c[0] === 'kill'), [['spawn', 'bx', 'node', { ...BOX_FIXED_ENV, CLODEX_SUITE_SHOTS: '/job/shots' }]]);
}));

test('t2602: the job view carries how long the job sat in awaiting-pack, null until the commit', ahead(async (t) => {
  let clock = 1000;
  const f = await fixture(t, { now: () => clock, onSpawn: (c) => c.child.finish(0) });
  const b = f.body('packwait', 'hand');
  const r = await f.runner.submit(b);
  assert.strictEqual(r.state, 'awaiting-pack');
  assert.strictEqual((await f.runner.poll(['packwait'])).jobs[0].packWaitMs, null);
  const pack = fs.readFileSync((await buildPack(f.snap, { have: r.have })).file);
  clock = 4000;
  assert.strictEqual((await f.runner.putPack('packwait', 0, pack)).ok, true);
  clock = 5500;
  assert.strictEqual((await f.runner.commit('packwait', { bytes: pack.length, sha256: sha256(pack) })).ok, true);
  clock = 9000;
  const done = await waitState(f.runner, 'packwait', 'done');
  assert.strictEqual(done.packWaitMs, 4500);
}));

const ledgerRows = (f) => {
  const file = path.join(f.root, 'suite-runner', 'ledger.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
};

for (const [arch, ok] of [['amd64', true], ['x64', true], ['x86_64', true], ['arm64', true], ['aarch64', true], ['mips', false], ['', false], [7, false]]) {
  test(`t2621: submit ${ok ? 'accepts' : 'refuses 400 bad arch for'} arch ${JSON.stringify(arch)}`, ahead(async (t) => {
    const f = await fixture(t);
    const got = await f.runner.submit(f.body('a1', 'hand', { arch }));
    if (ok) assert.notStrictEqual(got.error, 'bad arch');
    else assert.deepStrictEqual(got, { ok: false, status: 400, error: 'bad arch' });
  }));
}

test('t2621: a runner on linux/amd64 refuses a job that requires arm64 409 arch-mismatch, before any job, slot or ledger row; amd64 runs and leaves one row', ahead(async (t) => {
  const f = await fixture(t);
  assert.deepStrictEqual(await f.runner.submit(f.body('wrong', 'hand', { arch: 'aarch64' })), {
    ok: false, status: 409, error: 'this runner runs linux/amd64, the job requires arm64', code: 'arch-mismatch',
  });
  assert.deepStrictEqual([(await f.runner.poll(['wrong'])).jobs[0].state, f.calls.length, ledgerRows(f)], ['gone', 0, 0]);
  assert.strictEqual((await f.upload(f.body('right', 'hand', { arch: 'x86_64' }))).ok, true);
  assert.strictEqual((await waitState(f.runner, 'right', 'done')).reason, null);
  assert.deepStrictEqual([f.calls.length, ledgerRows(f)], [1, 1]);
}));

test('t2621: a job with no arch field is accepted on any runner, as before', ahead(async (t) => {
  const f = await fixture(t, { runnerOver: { arch: 'arm64', platform: 'darwin' } });
  const got = await f.runner.submit(f.body('plain'));
  assert.deepStrictEqual([got.ok, got.id, got.state], [true, 'plain', 'awaiting-pack']);
  assert.strictEqual((await f.runner.submit(f.body('needs', 'hand', { arch: 'amd64' }))).error, 'this runner runs darwin/arm64, the job requires amd64');
}));
