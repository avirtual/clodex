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
const { createSuiteRunner, noneIsolation } = require('../suite-runner');
const { suiteDispatch } = require('../suite-dispatch');

const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z', GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' };
const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false'];
const NO_SUCH_JOB = { ok: false, status: 404, error: 'no such job' };
const SLICE_BYTES = 256 * 1024;

function g(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...IDENT, ...args], { timeout: 30000, killSignal: 'SIGKILL', env: ENV, encoding: 'utf8' });
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function buildNear() {
  const repo = path.join(mkTmpRoot('suite-job-origin-near-'), 'near');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'master');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"x"}\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'one');
  return { repo, snap: await snapshotTree(repo) };
}

let near = null;
const nearOnce = () => (near ||= buildNear());
test.after(async () => { if (near) releaseSnapshot((await near).snap); });

async function fixture(t, { onSpawn } = {}) {
  const root = mkTmpRoot('suite-job-origin-');
  const { snap } = await nearOnce();
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const children = [];
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h; },
    clearTimeout: (h) => { const i = pending.indexOf(h); if (i >= 0) pending.splice(i, 1); },
    setInterval: () => ({}),
    clearInterval: () => {},
  };
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 4000 + children.length;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.finish = (code, signal = null) => {
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code, signal));
    };
    children.push(child);
    (onSpawn || ((c) => { c.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\n'); c.finish(0); }))(child, { cmd, args, opts });
    return child;
  };
  const runner = createSuiteRunner({ root, work, isolation: noneIsolation({ user: 'suite-test', kill: () => {} }), spawn, timers, platform: 'linux', arch: 'x64' });
  t.after(() => {
    runner.close();
    spawnSync('chmod', ['-R', 'u+w', root], { timeout: 30000, killSignal: 'SIGKILL' });
  });
  const body = (id, extra = {}) => ({
    id, attempt: 1, repoKey: snap.repoKey, kind: 'hand', scope: 'full', snap: snap.snap, treeHash: snap.treeHash,
    indexTree: snap.indexTree, sha: snap.head, branch: snap.branch, trunk: snap.trunk, refs: snap.refs,
    candidates: snap.candidates, files: [], flags: {}, ...extra,
  });
  const upload = async (b, origin) => {
    const r = await runner.submit(b, { origin });
    if (r.state !== 'awaiting-pack') return r;
    const built = await buildPack(snap, { have: r.have });
    const pack = fs.readFileSync(built.file);
    assert.strictEqual((await runner.putPack(b.id, 0, pack)).ok, true);
    return runner.commit(b.id, { bytes: pack.length, sha256: sha256(pack) });
  };
  return { runner, body, upload, children };
}

async function waitState(runner, id, state, origin) {
  for (;;) {
    const r = await runner.poll([id], { wait: 1 }, { origin });
    if (r.jobs[0].state === state) return r.jobs[0];
  }
}

test('t3110: poll, output, shot and cancel answer another origin as they answer an unknown id, and the submitter still gets its job', async (t) => {
  const f = await fixture(t);
  const alice = { origin: 'alice' };
  const mallory = { origin: 'mallory' };
  assert.strictEqual((await f.upload(f.body('j-done'), 'alice')).state, 'queued');
  await waitState(f.runner, 'j-done', 'done', 'alice');
  assert.strictEqual((await f.runner.submit(f.body('j-live', { snap: 'f'.repeat(40) }), alice)).state, 'awaiting-pack');

  const polled = await f.runner.poll(['j-done', 'j-live', 'j-none'], { wait: 0 }, mallory);
  assert.deepStrictEqual(polled.jobs, [{ id: 'j-done', state: 'gone' }, { id: 'j-live', state: 'gone' }, { id: 'j-none', state: 'gone' }]);
  const own = await f.runner.poll(['j-done', 'j-live'], { wait: 0 }, alice);
  assert.deepStrictEqual(own.jobs.map((j) => [j.id, j.state]), [['j-done', 'done'], ['j-live', 'awaiting-pack']]);

  assert.deepStrictEqual(await f.runner.output('j-done', { stream: 'stdout' }, mallory), NO_SUCH_JOB);
  assert.deepStrictEqual(await f.runner.output('j-none', { stream: 'stdout' }, mallory), NO_SUCH_JOB);
  assert.strictEqual((await f.runner.output('j-done', { stream: 'stdout' }, alice)).text, 'TOTALS: 1 pass, 0 fail, 1 tests\n');

  assert.deepStrictEqual(await f.runner.shot('j-done', { i: 0 }, mallory), NO_SUCH_JOB);
  assert.deepStrictEqual(await f.runner.shot('j-none', { i: 0 }, mallory), NO_SUCH_JOB);
  assert.deepStrictEqual(await f.runner.shot('j-done', { i: 0 }, alice), { ok: false, status: 400, error: 'job asked for no shots' });

  assert.deepStrictEqual(await f.runner.cancel('j-live', mallory), { ok: true });
  assert.deepStrictEqual(await f.runner.cancel('j-none', mallory), { ok: true });
  assert.strictEqual((await f.runner.poll(['j-live'], { wait: 0 }, alice)).jobs[0].state, 'awaiting-pack', 'ENTER: the other origin cancelled nothing');
  assert.deepStrictEqual(await f.runner.cancel('j-live', alice), { ok: true });
  const after = (await f.runner.poll(['j-live'], { wait: 0 }, alice)).jobs[0];
  assert.deepStrictEqual([after.state, after.reason], ['done', 'cancelled']);
});

test('t3110: a caller with no origin keeps the whole view; info nulls other origins\' queued ids in place so the client\'s queued.length load estimate holds', async (t) => {
  const f = await fixture(t, { onSpawn: () => {} });
  assert.strictEqual((await f.upload(f.body('a-run'), 'alice')).state, 'queued');
  await waitState(f.runner, 'a-run', 'running', 'alice');
  assert.strictEqual((await f.upload(f.body('b-wait'), 'bob')).state, 'queued');
  assert.strictEqual((await f.upload(f.body('a-wait'), 'alice')).state, 'queued');

  const everyone = await f.runner.info();
  assert.deepStrictEqual(everyone.queue, { running: 'a-run', queued: ['b-wait', 'a-wait'] });
  assert.deepStrictEqual((await f.runner.poll(['a-run', 'b-wait'], { wait: 0 })).jobs.map((j) => [j.id, j.state]), [['a-run', 'running'], ['b-wait', 'queued']]);
  assert.strictEqual((await f.runner.output('a-run', { stream: 'stdout' })).ok, true);

  const asAlice = await f.runner.info(null, { origin: 'alice' });
  assert.deepStrictEqual(asAlice.queue, { running: 'a-run', queued: [null, 'a-wait'] });
  const asBob = await f.runner.info(null, { origin: 'bob' });
  assert.deepStrictEqual(asBob.queue, { running: null, queued: ['b-wait', null] });
  assert.deepStrictEqual([asAlice.slots, asBob.slots], [everyone.slots, everyone.slots]);
  f.children[0].finish(0);
});

test('t3110: the literal requests a 5.285.0 client sends still work, on the pull wire with its label and on the push wire without one', async (t) => {
  const f = await fixture(t);
  assert.strictEqual((await f.upload(f.body('pull-1'), 'laptop')).state, 'queued');
  await waitState(f.runner, 'pull-1', 'done', 'laptop');
  assert.strictEqual((await f.upload(f.body('push-1'), null)).state, 'queued');
  await waitState(f.runner, 'push-1', 'done', null);
  const ask = (path_, origin) => suiteDispatch(f.runner, { method: 'GET', path: path_, headers: {}, ...(origin ? { origin } : {}) });
  const del = (path_, origin) => suiteDispatch(f.runner, { method: 'DELETE', path: path_, headers: {}, ...(origin ? { origin } : {}) });

  for (const [id, origin] of [['pull-1', 'laptop'], ['push-1', null]]) {
    const polled = await ask(`/api/suite/jobs?ids=${encodeURIComponent(id)}&wait=0`, origin);
    assert.deepStrictEqual([polled.status, polled.body.jobs.map((j) => [j.id, j.state])], [200, [[id, 'done']]], `${id} poll`);
    const read = await ask(`/api/suite/jobs/${encodeURIComponent(id)}/output?stream=stdout&offset=0&length=${SLICE_BYTES}`, origin);
    assert.deepStrictEqual([read.status, read.body.text], [200, 'TOTALS: 1 pass, 0 fail, 1 tests\n'], `${id} output`);
    assert.deepStrictEqual(await del(`/api/suite/jobs/${encodeURIComponent(id)}`, origin), { status: 200, body: { ok: true } }, `${id} cancel`);
  }
  const other = await ask('/api/suite/jobs/pull-1/output?stream=stdout&offset=0&length=1024', 'desktop');
  assert.deepStrictEqual(other, { status: 404, body: NO_SUCH_JOB });
  const info = await ask('/api/suite/info', 'laptop');
  assert.strictEqual(info.status, 200);
});
