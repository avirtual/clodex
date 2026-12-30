'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createChannelHost, createSuiteClient } = require('../suite-client');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-run-tests.js');
const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const HEAD_TREE = 'c'.repeat(40);
const KB = 1024;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const stubSnap = () => ({
  snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: HEAD_TREE, tmpDir: null }),
  releaseSnapshot: () => {},
});

function bytesOf(n, seed) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i += 1) b[i] = (i * 31 + seed) & 0xff;
  return b;
}

function rowsOf(files) {
  return files.map((f) => ({ name: f.name, bytes: f.bytes != null ? f.bytes : f.buf.length, sha256: f.sha256 || sha(f.buf) }));
}

function runner({ files = [], view, exit = 0, failShots = false, chunkMax = 512 * KB, onShot = () => {} } = {}) {
  const st = { bodies: [], reads: [], calls: [] };
  const shotsView = view !== undefined ? view : { state: 'ready', files: rowsOf(files), dropped: [] };
  const handler = async (method, p, body) => {
    st.calls.push(`${method} ${p.split('?')[0]}`);
    if (p.startsWith('/api/suite/info')) return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
    if (method === 'POST') { st.bodies.push(body); return { status: 200, body: { ok: true, state: 'queued' } }; }
    if (method === 'DELETE') return { status: 200, body: { ok: true } };
    if (p.includes('/output?')) {
      const text = p.includes('stream=stdout') ? `TOTALS: ${exit ? 0 : 1} pass, ${exit ? 1 : 0} fail, 1 tests\n` : '';
      return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
    }
    if (p.includes('/shots?')) {
      const q = new URLSearchParams(p.split('?')[1]);
      const [i, offset, length] = ['i', 'offset', 'length'].map((k) => Number(q.get(k)));
      st.reads.push([i, offset, length]);
      onShot(i);
      if (failShots) return { status: 0, body: null, error: 'socket hang up' };
      const f = files[i];
      const data = f.buf.subarray(offset, offset + Math.min(length, chunkMax));
      return { status: 200, body: { ok: true, i, total: f.buf.length, offset, data: data.toString('base64') } };
    }
    const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
    return {
      status: 200,
      body: {
        ok: true,
        jobs: [{
          id, state: 'done', treeHash: TREE, exit: { code: exit, signal: null }, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {},
          ...(shotsView !== null ? { shots: shotsView } : {}),
        }],
      },
    };
  };
  return { st, conn: { suiteAsk: handler } };
}

function rig({ wire = 'push', runnerOpts = {}, work = null, pool = null, arch = null } = {}) {
  const dir = fs.realpathSync(mkTmpRoot('suite-shots-tree-'));
  const home = fs.realpathSync(mkTmpRoot('suite-shots-home-'));
  const r = runner(runnerOpts);
  const sleeps = [];
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => (wire === 'push' && id === 'p1' ? r.conn : null) }),
    getSuiteDesk: () => ({ conn: (o) => (wire === 'pull' && o === 'laptop' ? r.conn : null) }),
    snapshot: stubSnap(), randomUUID: () => 'run-1', sleep: async (ms) => { sleeps.push(ms); },
  });
  const sent = [];
  let settle;
  const done = new Promise((res) => { settle = res; });
  const host = createChannelHost({
    client,
    team: { name: 'tm', lead: 'lead-1', root: dir, testRunner: wire === 'push' ? { peer: 'runner-1', hands: 'all', ...(arch ? { arch } : {}) } : { peer: 'laptop', hands: 'all', wire: 'pull' } },
    seat: 'hand-1',
    listWorktrees: async () => ({ ok: true, worktrees: [{ path: dir }] }),
    resolvePeer: (n) => (wire === 'push' ? { peer: 'p1', wire: 'push', name: n } : { peer: 'laptop', wire: 'pull', name: n }),
    send: (m) => { sent.push(m); if (m.run) settle(m); },
    snapshot: stubSnap(),
    home,
    ...(work ? { seatWorkRoot: typeof work === 'function' ? work : () => work } : {}),
    ...(pool ? { pool } : {}),
  });
  return { dir, home, host, done, st: r.st, sleeps, out: path.join(dir, 'shots') };
}

const ask = (dir, extra = {}) => ({ op: 'suite', measure: dir, scope: 'own', files: ['test/x.test.js'], flags: {}, local: false, named: true, ...extra });

function listOut(out) {
  return fs.existsSync(out) ? fs.readdirSync(out).sort() : [];
}

test('job body: a run without shots sends exactly the old body, a run with shots adds shots:true and nothing else', async () => {
  const plain = rig();
  plain.host.onMessage(ask(plain.dir));
  assert.strictEqual((await plain.done).unknown, null, 'ENTER: the plain run concluded');
  const asked = rig();
  asked.host.onMessage(ask(asked.dir, { shots: asked.out }));
  assert.strictEqual((await asked.done).unknown, null, 'ENTER: the shots run concluded');
  const base = {
    id: 'run-1', attempt: 1, repoKey: undefined, kind: 'hand', scope: 'files', team: 'tm', ticket: null, seat: 'hand-1',
    snap: undefined, treeHash: TREE, indexTree: undefined, sha: HEAD, branch: undefined, trunk: undefined, refs: undefined, candidates: undefined,
    files: ['test/x.test.js'], flags: {}, env: {}, setup: null, timeoutMs: plain.st.bodies[0].timeoutMs, full: false,
  };
  assert.deepStrictEqual(plain.st.bodies, [base]);
  assert.deepStrictEqual(asked.st.bodies, [{ ...base, timeoutMs: asked.st.bodies[0].timeoutMs, shots: true }]);
  assert.strictEqual(Object.keys(plain.st.bodies[0]).includes('shots'), false);
});

const REFUSE_ROWS = [
  ['a relative directory', () => 'out/shots', 'shots must be an absolute directory path'],
  ['a non-string directory', () => 7, 'shots must be an absolute directory path'],
  ['an empty directory', () => '', 'shots must be an absolute directory path'],
  ['a directory outside the tree', (f) => path.join(path.dirname(f.dir), 'elsewhere', 'shots'),
    (f) => `shots directory ${path.join(path.dirname(f.dir), 'elsewhere', 'shots')} is outside the measured tree and the Clodex projects directory`],
  ['a symlink ancestor leading out of the tree', (f) => {
    fs.symlinkSync(f.home, path.join(f.dir, 'link'));
    return path.join(f.dir, 'link', 'shots');
  }, (f) => `shots directory ${path.join(f.dir, 'link', 'shots')} has a symlink in its path at ${path.join(f.dir, 'link')}`],
  ['a symlink ancestor that stays inside the tree', (f) => {
    fs.mkdirSync(path.join(f.dir, 'real'));
    fs.symlinkSync(path.join(f.dir, 'real'), path.join(f.dir, 'link'));
    return path.join(f.dir, 'link', 'a', 'b');
  }, (f) => `shots directory ${path.join(f.dir, 'link', 'a', 'b')} has a symlink in its path at ${path.join(f.dir, 'link')}`],
  ['a path that is a file', (f) => {
    fs.writeFileSync(path.join(f.dir, 'flat'), 'x');
    return path.join(f.dir, 'flat');
  }, (f) => `shots path ${path.join(f.dir, 'flat')} is not a directory`],
];

for (const [name, mk, why] of REFUSE_ROWS) {
  test(`host refuses shots in ${name}, and nothing is submitted`, async () => {
    const f = rig();
    f.host.onMessage(ask(f.dir, { shots: mk(f) }));
    const m = await f.done;
    assert.deepStrictEqual([m.run, m.why], ['refused', typeof why === 'function' ? why(f) : why]);
    assert.deepStrictEqual(f.st.bodies, []);
  });
}

test('host refuses shots without files', async () => {
  const f = rig();
  f.host.onMessage(ask(f.dir, { shots: f.out, files: [], named: undefined }));
  assert.deepStrictEqual(await f.done, { run: 'refused', why: 'shots needs files' });
  assert.deepStrictEqual(f.st.bodies, []);
});

const FILES3 = () => [
  { name: 'one.png', buf: bytesOf(1200 * KB, 1) },
  { name: 'two.jpg', buf: bytesOf(10, 2) },
  { name: 'three.jpeg', buf: bytesOf(700, 3) },
];

test('fetch: three files across several chunks land with the manifest bytes and digests', async () => {
  const files = FILES3();
  const f = rig({ runnerOpts: { files } });
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  const m = await f.done;
  assert.deepStrictEqual([m.run, m.status, m.shots], ['remote', 0, 'shots 3 files 1.2 MB']);
  assert.deepStrictEqual(f.st.reads, [[0, 0, 524288], [0, 524288, 524288], [0, 1048576, 180224], [1, 0, 10], [2, 0, 700]]);
  assert.deepStrictEqual(listOut(f.out), ['one.png', 'three.jpeg', 'two.jpg']);
  for (const row of rowsOf(files)) {
    const got = fs.readFileSync(path.join(f.out, row.name));
    assert.deepStrictEqual([row.name, got.length, sha(got)], [row.name, row.bytes, row.sha256]);
  }
});

test('fetch: a directory under the Clodex projects directory is accepted and written', async () => {
  const files = [{ name: 'a.png', buf: bytesOf(5, 9) }];
  const f = rig({ runnerOpts: { files } });
  fs.mkdirSync(path.join(f.home, 'projects'));
  const out = path.join(f.home, 'projects', 'x-12345678', 'tasks', 't1', 'shots');
  f.host.onMessage(ask(f.dir, { shots: out }));
  const m = await f.done;
  assert.deepStrictEqual([m.run, m.shots], ['remote', 'shots 1 file 5 B']);
  assert.deepStrictEqual(listOut(out), ['a.png']);
});

const workDir = () => fs.realpathSync(mkTmpRoot('suite-shots-work-'));

test('host refuses shots below a seat work root that is apart, in words, and nothing is submitted', async () => {
  const work = workDir();
  const f = rig({ work });
  const out = path.join(work, 'x-12345678', 'tasks', 't1', 'shots');
  f.host.onMessage(ask(f.dir, { shots: out }));
  assert.deepStrictEqual(await f.done, {
    run: 'refused',
    why: `shots directory is below the seat work root; pictures of a run on the team's runner go below the ticket's tree: ${out}`.slice(0, 300),
  });
  assert.deepStrictEqual([f.st.bodies, listOut(path.join(work, 'x-12345678'))], [[], []]);
});

test('a refusal said after the seat work root is gone names the projects folder of the data folder too', async () => {
  const work = workDir();
  let root = work;
  const f = rig({ work: () => root, arch: 'arm64', pool: async () => { root = null; return { chosen: 'runner-1' }; } });
  const out = path.join(work, 'shots');
  f.host.onMessage(ask(f.dir, { shots: out }));
  assert.deepStrictEqual(await f.done, {
    run: 'refused',
    why: `shots directory is below the seat work root; pictures of a run on the team's runner go below the ticket's tree or below the data folder's \`projects\`: ${out}`.slice(0, 300),
  });
});

for (const [name, at] of [
  ['the measured tree', (f) => f.out],
  ['the projects folder of the data folder', (f) => path.join(f.home, 'projects', 'x-12345678', 'tasks', 't1', 'shots')],
]) {
  test(`with a seat work root that is apart, shots below ${name} are accepted and written`, async () => {
    const f = rig({ work: workDir(), runnerOpts: { files: [{ name: 'a.png', buf: bytesOf(5, 9) }] } });
    fs.mkdirSync(path.join(f.home, 'projects'));
    f.host.onMessage(ask(f.dir, { shots: at(f) }));
    const m = await f.done;
    assert.deepStrictEqual([m.run, m.shots], ['remote', 'shots 1 file 5 B']);
    assert.deepStrictEqual(listOut(at(f)), ['a.png']);
  });
}

test('with a seat work root that is apart, shots outside every folder keep the general refusal', async () => {
  const f = rig({ work: workDir() });
  const out = path.join(path.dirname(f.dir), 'elsewhere', 'shots');
  f.host.onMessage(ask(f.dir, { shots: out }));
  assert.deepStrictEqual(await f.done, { run: 'refused', why: `shots directory ${out} is outside the measured tree and the Clodex projects directory` });
});

test('a run that stays local with shots below the seat work root is left to the seat\'s own process', async () => {
  const work = workDir();
  const f = rig({ work });
  f.host.onMessage(ask(f.dir, { shots: path.join(work, 'shots'), local: true }));
  assert.strictEqual((await f.done).run, 'local');
  assert.deepStrictEqual(fs.readdirSync(work), []);
});

test('a routed run that falls back to local for the architecture is not refused for shots below the seat work root', async () => {
  const work = workDir();
  const f = rig({ work, arch: 'arm64', pool: async () => ({ chosen: null, fallback: 'arch-mismatch', arch: 'arm64' }) });
  f.host.onMessage(ask(f.dir, { shots: path.join(work, 'shots') }));
  const m = await f.done;
  assert.deepStrictEqual([m.run, m.why], ['local', 'no runner of the required architecture']);
  assert.deepStrictEqual([f.st.bodies, fs.readdirSync(work)], [[], []]);
});

for (const [arch, picks] of [[null, 0], ['arm64', 1]]) {
  test(`a pooled run with shots below the seat work root is refused with ${picks} pool call(s) when the runner settings ${arch ? 'name' : 'carry no'} architecture`, async () => {
    const work = workDir();
    let calls = 0;
    const f = rig({ work, arch, pool: async () => { calls += 1; return { chosen: 'runner-1' }; } });
    f.host.onMessage(ask(f.dir, { shots: path.join(work, 'shots') }));
    const m = await f.done;
    assert.deepStrictEqual([m.run, /^shots directory is below the seat work root; /.test(m.why), calls], ['refused', true, picks]);
    assert.deepStrictEqual([f.st.bodies, fs.readdirSync(work)], [[], []]);
  });
}

const BAD_ROWS = [
  ['a wrong sha256', (files) => [{ ...files[0], sha256: 'f'.repeat(64) }], 'bad.png', 'shots 1 file 3 B, 1 dropped (digest)'],
  ['a name that climbs out', (files) => [{ ...files[0], name: '../x.png' }], '../x.png', 'shots 1 file 3 B, 1 dropped (name)'],
  ['a size over the 16 MB cap', (files) => [{ ...files[0], bytes: 16 * 1024 * 1024 + 1 }], 'bad.png', 'shots 1 file 3 B, 1 dropped (too-big)'],
  ['a gif', (files) => [{ ...files[0], name: 'bad.gif' }], 'bad.gif', 'shots 1 file 3 B, 1 dropped (name)'],
];

for (const [name, bad, gone, line] of BAD_ROWS) {
  test(`fetch: a manifest row with ${name} is not written and is reported`, async () => {
    const files = [{ name: 'bad.png', buf: bytesOf(4, 5) }, { name: 'ok.png', buf: bytesOf(3, 6) }];
    const rows = rowsOf(files);
    const f = rig({ runnerOpts: { files, view: { state: 'ready', files: [...bad(rows), rows[1]], dropped: [] } } });
    f.host.onMessage(ask(f.dir, { shots: f.out }));
    const m = await f.done;
    assert.strictEqual(m.shots, line);
    assert.deepStrictEqual(listOut(f.out), ['ok.png']);
    assert.strictEqual(fs.existsSync(path.resolve(f.out, gone)), false);
  });
}

test('fetch: 65 manifest rows write the first 64 and drop the 65th as over-count', async () => {
  const files = Array.from({ length: 65 }, (_, i) => ({ name: `s${String(i).padStart(2, '0')}.png`, buf: bytesOf(10, i) }));
  const f = rig({ runnerOpts: { files } });
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  const m = await f.done;
  assert.strictEqual(m.shots, 'shots 64 files 640 B, 1 dropped (over-count)');
  const got = listOut(f.out);
  assert.deepStrictEqual([got.length, got.includes('s63.png'), got.includes('s64.png')], [64, true, false]);
  assert.strictEqual(f.st.reads.some(([i]) => i === 64), false);
});

test('fetch: a chunk shorter than asked ends the fetch after one read', async () => {
  const files = [{ name: 'a.png', buf: bytesOf(10, 1) }];
  const f = rig({ runnerOpts: { files, chunkMax: 1 } });
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  const m = await f.done;
  assert.deepStrictEqual(f.st.reads, [[0, 0, 10]]);
  assert.strictEqual(m.shots, 'shots 0 files 0 B, 1 dropped (fetch)');
  assert.deepStrictEqual(listOut(f.out), []);
});

test('fetch: a cancel during the fetch stops it before the next read', async () => {
  const files = [{ name: 'a.png', buf: bytesOf(10, 1) }, { name: 'b.png', buf: bytesOf(10, 2) }];
  let host = null;
  const f = rig({ runnerOpts: { files, onShot: () => host.cancel() } });
  host = f.host;
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  const m = await f.done;
  assert.deepStrictEqual(f.st.reads, [[0, 0, 10]]);
  assert.strictEqual(m.shots, 'shots 1 file 10 B, 1 dropped (cancelled)');
  assert.deepStrictEqual(listOut(f.out), ['a.png']);
});

test('fetch: reads stop once five minutes have passed since the fetch began', async () => {
  const { fetchShots } = require('../suite-shots');
  const root = fs.realpathSync(mkTmpRoot('suite-shots-deadline-'));
  const files = [0, 1, 2].map((n) => ({ name: `d${n}.png`, buf: bytesOf(10, n) }));
  let clock = 1_000;
  const reads = [];
  const got = await fetchShots({
    shots: { state: 'ready', files: rowsOf(files), dropped: [] },
    dir: path.join(root, 'shots'), roots: [root], now: () => clock,
    read: async (i, offset, length) => {
      reads.push(i);
      clock += 200_000;
      return { body: { ok: true, i, offset, total: 10, data: files[i].buf.subarray(offset, offset + length).toString('base64') } };
    },
  });
  assert.deepStrictEqual(reads, [0, 1]);
  assert.deepStrictEqual(got, { written: 2, bytes: 20, exists: 0, dropped: 1, reasons: ['deadline'] });
});

test('fetch: the runner\'s own dropped rows are counted beside the local ones', async () => {
  const files = [{ name: 'ok.png', buf: bytesOf(3, 6) }];
  const f = rig({ runnerOpts: { files, view: { state: 'ready', files: rowsOf(files), dropped: [{ name: 'a.gif', reason: 'type' }, { name: 'z.png', reason: 'over-count' }] } } });
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  assert.strictEqual((await f.done).shots, 'shots 1 file 3 B, 2 dropped (type, over-count)');
});

test('fetch: an existing file of the same name is kept and counted, never replaced', async () => {
  const files = [{ name: 'a.png', buf: bytesOf(3, 1) }, { name: 'b.png', buf: bytesOf(4, 2) }];
  const f = rig({ runnerOpts: { files } });
  fs.mkdirSync(f.out);
  fs.writeFileSync(path.join(f.out, 'a.png'), 'old');
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  assert.strictEqual((await f.done).shots, 'shots 1 file 4 B, 1 exists');
  assert.strictEqual(fs.readFileSync(path.join(f.out, 'a.png'), 'utf8'), 'old');
  assert.deepStrictEqual(listOut(f.out), ['a.png', 'b.png']);
});

test('fetch: an existing symlink of the same name is not followed', async () => {
  const files = [{ name: 'a.png', buf: bytesOf(3, 1) }];
  const f = rig({ runnerOpts: { files } });
  fs.mkdirSync(f.out);
  const victim = path.join(f.dir, 'victim');
  fs.writeFileSync(victim, 'keep');
  fs.symlinkSync(victim, path.join(f.out, 'a.png'));
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  assert.strictEqual((await f.done).shots, 'shots 0 files 0 B, 1 exists');
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep');
});

for (const exit of [0, 1]) {
  test(`fetch failure on a ${exit ? 'red' : 'green'} run keeps the verdict and TOTALS and submits nothing again`, async () => {
    const f = rig({ runnerOpts: { files: FILES3(), exit, failShots: true } });
    f.host.onMessage(ask(f.dir, { shots: f.out }));
    const m = await f.done;
    assert.deepStrictEqual([m.run, m.status, m.unknown, m.stdout], ['remote', exit, null, `TOTALS: ${exit ? 0 : 1} pass, ${exit ? 1 : 0} fail, 1 tests\n`]);
    assert.strictEqual(m.shots, 'shots 0 files 0 B, 3 dropped (fetch)');
    assert.deepStrictEqual(f.st.calls.filter((c) => c.startsWith('POST')), ['POST /api/suite/jobs']);
    assert.deepStrictEqual(f.st.reads, [[0, 0, 524288], [0, 0, 524288], [0, 0, 524288]]);
    assert.deepStrictEqual(listOut(f.out), []);
  });
}

const STATE_ROWS = [
  ['expired', { state: 'expired', files: [], dropped: [] }, 'shots not returned: expired on the runner'],
  ['no shots in the view (older runner)', null, 'shots not returned: the runner did not collect them (older version)'],
  ['an unknown state', { state: 'later' }, 'shots not returned: runner state "later"'],
];

for (const [name, view, line] of STATE_ROWS) {
  test(`fetch: ${name} is said in words and reads nothing`, async () => {
    const f = rig({ runnerOpts: { files: FILES3(), view } });
    f.host.onMessage(ask(f.dir, { shots: f.out }));
    const m = await f.done;
    assert.deepStrictEqual([m.run, m.status, m.shots], ['remote', 0, line]);
    assert.deepStrictEqual(f.st.reads, []);
  });
}

test('fetch through the desk connection of a pull runner', async () => {
  const files = FILES3();
  const f = rig({ wire: 'pull', runnerOpts: { files } });
  f.host.onMessage(ask(f.dir, { shots: f.out }));
  const m = await f.done;
  assert.deepStrictEqual([m.run, m.runner, m.shots], ['remote', 'laptop', 'shots 3 files 1.2 MB']);
  assert.deepStrictEqual(listOut(f.out), ['one.png', 'three.jpeg', 'two.jpg']);
});

function binRoot() {
  const root = fs.realpathSync(mkTmpRoot('suite-shots-bin-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'x.test.js'), '');
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), "process.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\\n');\n");
  return root;
}

function binEnv(root, extra = {}) {
  const home = path.join(root, 'h');
  const env = { ...process.env, HOME: home, CLODEX_HOME: path.join(home, '.clodex') };
  for (const k of Object.keys(env)) if (k.startsWith('CLODEX_SUITE_') || k.startsWith('CLODEX_TEST_') || k === 'CLODEX_RUN_TESTS_REEXEC' || k === 'CLODEX_SEAT_WORK') delete env[k];
  delete env.NODE_TEST_CONTEXT;
  return Object.assign(env, extra);
}

const lastLine = (s) => String(s).split('\n').filter((l) => l.trim()).pop() || '';

function binWithHost(root, payload, answer) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: root, env: binEnv(root), stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    const requests = [];
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.resume();
    child.on('message', (m) => {
      requests.push(m);
      for (const reply of answer(m)) child.send(reply);
    });
    child.on('close', (code) => resolve({ code, digest: lastLine(stderr), requests }));
    child.stdin.end(payload);
  });
}

const PAYLOAD_ROWS = [
  ['shots without files', '{"shots":"out"}', 'shots needs files — name the test files that write them'],
  ['an empty shots', '{"shots":"","files":["test/x.test.js"]}', 'shots must be a non-empty directory path — ""'],
  ['a non-string shots', '{"shots":7,"files":["test/x.test.js"]}', 'shots must be a non-empty directory path — 7'],
];

for (const [name, payload, why] of PAYLOAD_ROWS) {
  test(`bin refuses ${name} and asks the host nothing`, async () => {
    const root = binRoot();
    const r = await binWithHost(root, payload, () => [{ run: 'refused', why: 'stub host' }]);
    assert.deepStrictEqual([r.code, r.digest, r.requests], [1, `[${path.basename(root)}] refused, nothing measured: ${why}`, []]);
  });
}

test('bin: shots is resolved against the measured tree and rides the request; the host\'s clause leads the notes', async () => {
  const root = binRoot();
  const r = await binWithHost(root, '{"shots":"out/shots","files":["test/x.test.js"]}', () => [{
    run: 'remote', runner: 'runner-1', status: 0, signal: null, stdout: 'TOTALS: 1 pass, 0 fail, 1 tests\n', stderr: '',
    error: null, unknown: null, treeHash: TREE, note: null, shots: 'shots 3 files 1.2 MB, 1 exists',
  }]);
  assert.deepStrictEqual(r.requests.map((m) => [m.op, m.files, m.named, m.shots]), [['suite', ['test/x.test.js'], true, path.join(root, 'out', 'shots')]]);
  assert.match(r.digest, /^\[[^\]]+\] named: 1 file: 1\/1 green \(\d+m \d{2}s\) \(shots 3 files 1\.2 MB, 1 exists\) \(runner runner-1\)$/);
  assert.strictEqual(r.code, 0);
});

test('bin: a red remote run keeps the shots clause past the digest cap', async () => {
  const root = binRoot();
  const r = await binWithHost(root, '{"shots":"out","files":["test/x.test.js"]}', () => [{
    run: 'remote', runner: 'runner-1', status: 1, signal: null, stdout: 'TOTALS: 0 pass, 1 fail, 1 tests\n', stderr: '',
    error: null, unknown: null, treeHash: TREE, note: null, shots: 'shots 0 files 0 B, 3 dropped (fetch)',
  }]);
  assert.strictEqual(r.code, 1);
  assert.match(r.digest, / 0\/1 green, 1 failing .*\(shots 0 files 0 B, 3 dropped \(fetch\)\) \(runner runner-1\)$/);
});

const HOST_REPLY_CAP = 200;
const OBSERVED_NOTE = '(pool: skipped MacBook-Pro-3: no box for this job, portable-debian: not connected) (waited 5m on avh; MacBook-Pro-3 was busy with another job)';
const boxedAnswer = (shots, note) => () => [{
  run: 'remote', runner: 'avh', status: 0, signal: null, stdout: 'TOTALS: 1 pass, 0 fail, 1 tests\n', stderr: '',
  error: null, unknown: null, treeHash: TREE, note, shots, box: { isolation: 'container', imageId: 'sha256:87b61d5fb540aaaaaaaa' },
}];
const SHOTS_PAYLOAD = '{"shots":"out","files":["test/x.test.js"]}';

for (const clause of ['shots 32 files 9.8 MB', 'shots not returned: expired on the runner']) {
  test(`bin: a green line with long pool notes keeps "${clause}" and the runner inside the host's reply cap`, async () => {
    const r = await binWithHost(binRoot(), SHOTS_PAYLOAD, boxedAnswer(clause, OBSERVED_NOTE));
    const delivered = r.digest.slice(0, HOST_REPLY_CAP);
    assert.strictEqual(r.code, 0);
    assert.ok(delivered.includes(`(${clause})`), delivered);
    assert.ok(delivered.includes('(runner avh)'), delivered);
  });
}

test('bin: a pool note cut to fit the host\'s reply cap ends with … at a word boundary', async () => {
  const r = await binWithHost(binRoot(), SHOTS_PAYLOAD, boxedAnswer('shots 32 files 9.8 MB', OBSERVED_NOTE));
  assert.ok(r.digest.length <= HOST_REPLY_CAP, r.digest);
  assert.ok(r.digest.endsWith('…'), r.digest);
  const kept = r.digest.slice(r.digest.indexOf(' (pool: ') + 1, -1);
  assert.ok(kept.startsWith('(pool: skipped MacBook-Pro-3'), `ENTER: part of the note survived: ${r.digest}`);
  assert.ok(OBSERVED_NOTE.startsWith(kept) && OBSERVED_NOTE[kept.length] === ' ', kept);
});

test('bin: slow advisories before the notes are cut so the shots clause and the runner stay inside the host\'s reply cap', async () => {
  const slowName = 'test/screenshots-long-named-visual-regression-suite-a.test.js';
  const answer = () => boxedAnswer('shots 32 files 9.8 MB', OBSERVED_NOTE)().map((m) => ({
    ...m, stdout: `SLOW (advisory, unlocked run): 9000ms ${slowName}\nSLOW (advisory, unlocked run): 9100ms ${slowName}\nTOTALS: 1 pass, 0 fail, 1 tests\n`,
  }));
  const r = await binWithHost(binRoot(), SHOTS_PAYLOAD, answer);
  const delivered = r.digest.slice(0, HOST_REPLY_CAP);
  assert.strictEqual(r.code, 0);
  assert.ok(delivered.includes(' — SLOW(advisory):'), `ENTER: the advisory part survived: ${r.digest}`);
  assert.ok(delivered.includes('(shots 32 files 9.8 MB)'), delivered);
  assert.ok(delivered.includes('(runner avh)'), delivered);
  assert.ok(r.digest.length <= HOST_REPLY_CAP, r.digest);
});

test('bin: short notes are kept whole, the shots clause first', async () => {
  const root = binRoot();
  const r = await binWithHost(root, SHOTS_PAYLOAD, boxedAnswer('shots 2 files 1.0 MB', '(pool: skipped laptop: not connected)'));
  assert.strictEqual(r.digest.replace(/\(\d+m \d{2}s(?:, [^)]+)?\)/, '(<WALL>)'),
    `[${path.basename(root)}] named: 1 file: 1/1 green (<WALL>) (shots 2 files 1.0 MB) (runner avh) (box container, image 87b61d5fb540) (pool: skipped laptop: not connected)`);
});

const SHOT_WRITER = [
  "const fs = require('fs');",
  "const path = require('path');",
  'const d = process.env.CLODEX_SUITE_SHOTS;',
  "fs.writeFileSync('env.txt', String(d));",
  "if (d) for (const [n, b] of [['a.png', 10], ['b.jpg', 20], ['changed.png', 5], ['notes.txt', 9]]) fs.writeFileSync(path.join(d, n), Buffer.alloc(b));",
  "process.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\\n');",
].join('\n');

function shotWriterRoot() {
  const root = binRoot();
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), SHOT_WRITER);
  return root;
}

const runBin = (root, payload, home = root, extra = {}) => spawnSync(process.execPath, [SCRIPT], { cwd: root, env: binEnv(home, extra), input: payload, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });

test('bin: a run the host sends local gives the tests the shots directory and counts what they wrote', async () => {
  const root = shotWriterRoot();
  const r = await binWithHost(root, '{"shots":"out","files":["test/x.test.js"]}', () => [{ run: 'local', why: 'hands:off' }]);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(fs.readFileSync(path.join(root, 'env.txt'), 'utf8'), `${root}/out`);
  assert.match(r.digest, /^\[[^\]]+\] named: 1 file: 1\/1 green \(\d+m \d{2}s, [^)]+\) \(shots 3 files 35 B\)$/);
});

test('bin: a local run with no host channel counts only the shots it wrote or changed and keeps the rest', () => {
  const root = shotWriterRoot();
  fs.mkdirSync(path.join(root, 'out'));
  fs.writeFileSync(path.join(root, 'out', 'old.png'), Buffer.alloc(7));
  fs.writeFileSync(path.join(root, 'out', 'changed.png'), Buffer.alloc(3));
  const r = runBin(root, '{"shots":"out","files":["test/x.test.js"]}');
  assert.strictEqual(r.status, 0);
  assert.strictEqual(fs.readFileSync(path.join(root, 'env.txt'), 'utf8'), `${root}/out`);
  assert.match(lastLine(r.stderr), /^\[[^\]]+\] named: 1 file: 1\/1 green \(\d+m \d{2}s, [^)]+\) \(shots 3 files 35 B\)$/);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'out')).sort(), ['a.png', 'b.jpg', 'changed.png', 'notes.txt', 'old.png']);
});

test('bin: a local run whose tests write no shots says 0 files', () => {
  const root = binRoot();
  const r = runBin(root, '{"shots":"out","files":["test/x.test.js"]}');
  assert.strictEqual(r.status, 0);
  assert.match(lastLine(r.stderr), /^\[[^\]]+\] named: 1 file: 1\/1 green \(\d+m \d{2}s, [^)]+\) \(shots 0 files 0 B\)$/);
  assert.ok(fs.statSync(path.join(root, 'out')).isDirectory());
});

test('bin: a local run refuses a shots directory outside the measured tree and the projects directory', () => {
  const root = shotWriterRoot();
  const r = runBin(root, '{"shots":"../elsewhere","files":["test/x.test.js"]}');
  assert.strictEqual(r.status, 1);
  assert.match(lastLine(r.stderr), /refused, nothing measured: shots directory \S+elsewhere is outside the measured tree and the Clodex projects directory$/);
  assert.strictEqual(fs.existsSync(path.join(root, 'env.txt')), false);
});

for (const [label, env, folder, refused] of [
  ['unset', () => ({}), 'h/.clodex/projects', ['work', 'the Clodex projects directory']],
  ['set to the projects folder of the data folder', (root) => ({ CLODEX_SEAT_WORK: path.join(root, 'h', '.clodex', 'projects') }), 'h/.clodex/projects', ['work', 'the Clodex projects directory']],
  ['set to another folder', (root) => ({ CLODEX_SEAT_WORK: path.join(root, 'work') }), 'work', ['h/.clodex/projects', 'the seat work folder']],
]) {
  test(`bin: with CLODEX_SEAT_WORK ${label}, a local run takes shots below ${folder} and refuses ${refused[0]}`, () => {
    const base = shotWriterRoot();
    const tree = path.join(base, 'tree');
    fs.mkdirSync(tree);
    for (const d of ['scripts', 'test']) fs.renameSync(path.join(base, d), path.join(tree, d));
    for (const d of ['h/.clodex/projects', 'work']) fs.mkdirSync(path.join(base, d), { recursive: true });
    const run = (dir) => runBin(tree, JSON.stringify({ shots: path.join(base, dir, 't1', 'shots'), files: ['test/x.test.js'] }), base, env(base));
    const ok = run(folder);
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.deepStrictEqual(listOut(path.join(base, folder, 't1', 'shots')), ['a.png', 'b.jpg', 'changed.png', 'notes.txt']);
    const no = run(refused[0]);
    assert.strictEqual(no.status, 1);
    assert.ok(lastLine(no.stderr).endsWith(`/${refused[0]}/t1/shots is outside the measured tree and ${refused[1]}`), no.stderr);
    assert.strictEqual(fs.existsSync(path.join(base, refused[0], 't1')), false);
  });
}

test('the local shots clause and name rule match the fetched ones', () => {
  const { SHOT_NAME_RE: scriptRe, localShotsLine } = require('../scripts/clodex-run-tests');
  const { SHOT_NAME_RE, shotsLine } = require('../suite-shots');
  assert.strictEqual(scriptRe.source, SHOT_NAME_RE.source);
  const row = (bytes) => ({ key: String(bytes), bytes });
  for (const [files, written, bytes] of [[[], 0, 0], [[500], 1, 500], [[1258291, 0, 0], 3, 1258291]]) {
    const after = new Map(files.map((b, i) => [`f${i}.png`, row(b)]));
    assert.strictEqual(localShotsLine(new Map(), after), shotsLine({ written, bytes, dropped: 0, exists: 0, reasons: [] }));
  }
});
