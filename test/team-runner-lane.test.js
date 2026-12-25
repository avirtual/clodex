'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createChannelHost, createSuiteClient } = require('../suite-client');
const { normalizeRunnerLanes, normalizeTestRunner } = require('../team-manifest');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-run-tests.js');
const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MIN = 60 * 1000;
const LANE = { argv: ['--long', '--grep=slow'], env: { SOAK: '1' }, runMs: 50 * MIN };

const stubSnap = () => ({
  snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE, tmpDir: null }),
  releaseSnapshot: () => {},
});

function laneTeam(extra = {}) {
  return { name: 'tm', lead: 'lead-1', root: '/r', testRunner: { peer: 'runner-1', hands: 'off', env: { BASE: 'b' }, handEnv: { H: 'h' }, lanes: { long: { ...LANE, argv: [...LANE.argv], env: { ...LANE.env } } }, ...extra } };
}

function stubConn(handler) {
  const calls = [];
  const posts = [];
  return {
    calls,
    posts,
    conn: {
      suiteAsk: async (method, p, body) => {
        calls.push(`${method} ${p.split('?')[0]}`);
        if (method === 'POST') posts.push(JSON.parse(JSON.stringify(body)));
        return handler(method, p, body);
      },
    },
  };
}

const LANES_INFO = { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' }, lanes: { maxMs: 90 * MIN } } };

function answer(method, p, { info = LANES_INFO, state = () => 'done', stdout = 'TOTALS: 7 pass, 0 fail, 7 tests\n' } = {}) {
  if (p === '/api/suite/info') return info;
  if (method === 'POST') return { status: 200, body: { ok: true, state: 'queued' } };
  if (method === 'DELETE') return { status: 200, body: { ok: true } };
  if (p.includes('/output?')) {
    const text = p.includes('stream=stdout') ? stdout : '';
    return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
  }
  const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
  const s = state();
  return { status: 200, body: { ok: true, jobs: [{ id, state: s, treeHash: TREE, exit: s === 'done' ? { code: 0, signal: null } : null, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {} }] } };
}

function clientWith(conn, extra = {}) {
  const sleeps = [];
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => (id === 'p1' ? conn : null) }),
    snapshot: stubSnap(), randomUUID: () => 'run-1', sleep: async (ms) => { sleeps.push(ms); }, ...extra,
  });
  return { client, sleeps };
}

function hostFor({ team = laneTeam(), client, pool } = {}) {
  const dir = fs.realpathSync(mkTmpRoot('lane-host-'));
  const sent = [];
  let settle;
  const done = new Promise((r) => { settle = r; });
  const t = team && { ...team, root: dir };
  const host = createChannelHost({
    client,
    team: t,
    seat: 'hand-1',
    listWorktrees: async () => ({ ok: true, worktrees: [{ path: dir }] }),
    resolvePeer: (n) => (n === 'runner-1' ? { peer: 'p1', wire: 'push', name: n } : null),
    send: (m) => { sent.push(m); if (m.run) settle(m); },
    snapshot: stubSnap(), pool,
  });
  return { host, sent, dir, done, team: t };
}

const ask = (dir, extra = {}) => ({ op: 'suite', measure: dir, scope: 'full', files: [], flags: {}, local: false, lane: 'long', ...extra });

test('t2888: the manifest keeps each valid lane and drops each invalid one alone with its reason', () => {
  const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`l${i}`, { argv: [], runMs: MIN }]));
  const rows = [
    ['bad name', { Bad: { argv: [], runMs: MIN } }, 'Bad', 'a lane name is 1 to 32 lowercase letters, digits or -, starting with a letter or digit'],
    ['9 lanes', Object.fromEntries(Object.entries(nine).slice(1)), 'l8', 'a team has at most 8 lanes'],
    ['bad argv item', { long: { argv: ['ok', '$(x)'], runMs: MIN } }, 'long', 'argv is at most 16 words of letters, digits and . _ = : / @ , + -, each at most 128 characters'],
    ['CLODEX_* env key', { long: { argv: [], env: { CLODEX_X: '1' }, runMs: MIN } }, 'long', 'env key not allowed: CLODEX_X'],
    ['run 0', { long: { argv: [], runMs: 0 } }, 'long', 'run must be whole minutes from 1 to 240'],
    ['run 241', { long: { argv: [], runMs: 241 * MIN } }, 'long', 'run must be whole minutes from 1 to 240'],
    ['unknown key', { long: { argv: [], runMs: MIN, files: [] } }, 'long', 'a lane takes only argv, env, runMs'],
  ];
  for (const [label, lanes, name, why] of rows) {
    const got = normalizeRunnerLanes({ keep: { argv: ['x'], runMs: 240 * MIN }, ...lanes });
    assert.deepStrictEqual(got.dropped, [{ name, why }], label);
    assert.deepStrictEqual(got.lanes.keep, { argv: ['x'], runMs: 240 * MIN }, `${label}: the valid lane survives`);
    assert.strictEqual(name in got.lanes, false, `${label}: never half-kept`);
  }
  assert.strictEqual(Object.keys(normalizeRunnerLanes(nine).lanes).length, 8);
  assert.deepStrictEqual(normalizeTestRunner({ peer: 'runner-1', runMs: 90 * MIN, lanes: { bad: { argv: [], runMs: 0 } } }), { peer: 'runner-1', hands: 'off', gate: 'off', runMs: 90 * MIN });
  assert.strictEqual(normalizeTestRunner({ peer: 'runner-1', runMs: 91 * MIN }).runMs, undefined, 'the ordinary run: maximum is 90');
});

const HOST_REFUSALS = [
  ['no runner configured', { team: { name: 'tm', lead: 'lead-1', root: '/r' } }, ask, 'a lane runs on the team\'s test runner and team tm has none'],
  ['an unknown lane name', {}, (d) => ask(d, { lane: 'nope' }), 'unknown lane "nope" — team tm defines long'],
  ['lane with files', {}, (d) => ask(d, { files: ['test/a.test.js'] }), 'lane excludes files, scope, shots and local'],
  ['lane with local', {}, (d) => ask(d, { local: true }), 'lane excludes files, scope, shots and local'],
];

for (const [name, opts, msg, why] of HOST_REFUSALS) {
  test(`t2888: the host refuses a lane run for ${name}, submitting nothing`, async () => {
    const { conn, calls } = stubConn((m, p) => answer(m, p));
    const f = hostFor({ ...opts, client: clientWith(conn).client });
    f.host.onMessage(msg(f.dir));
    assert.deepStrictEqual(await f.done, { run: 'refused', why });
    assert.deepStrictEqual(calls, []);
  });
}

const CAPABILITY_ROWS = [
  ['a runner with lanes', LANES_INFO, null],
  ['a runner without lanes', { status: 200, body: { ok: true, limits: {}, env: {} } }, 'runner runner-1 does not run lanes (its info advertises no lanes)'],
  ['a runner whose maxMs is smaller', { status: 200, body: { ok: true, limits: {}, env: {}, lanes: { maxMs: 40 * MIN } } }, 'lane long runs 50 min and runner runner-1 allows at most 40 min'],
  ['a runner not attached', { status: 503, body: null, error: 'not attached' }, 'runner runner-1 is not attached or not reachable (not attached); a lane run does not wait for it'],
];

for (const [name, info, why] of CAPABILITY_ROWS) {
  test(`t2888: the capability check against ${name}`, async () => {
    const { conn, posts } = stubConn((m, p) => answer(m, p, { info }));
    const { client, sleeps } = clientWith(conn);
    const f = hostFor({ client });
    f.host.onMessage(ask(f.dir));
    const got = await f.done;
    if (why) {
      assert.deepStrictEqual([got, posts.length, sleeps], [{ run: 'refused', why }, 0, []]);
      return;
    }
    assert.deepStrictEqual([got.run, got.unknown, got.lane, got.sha, posts.length], ['remote', null, 'long', HEAD, 1]);
  });
}

test('t2888: a lane job body carries the lane frozen at submit; editing the lane afterwards changes nothing sent', async () => {
  let f;
  let polls = 0;
  const { conn, posts } = stubConn((m, p) => answer(m, p, {
    state: () => {
      polls += 1;
      if (polls === 1) {
        f.team.testRunner.lanes.long.argv.push('--edited');
        f.team.testRunner.lanes.long.runMs = 10 * MIN;
        f.team.testRunner.lanes.long.env.SOAK = 'edited';
      }
      return polls < 3 ? 'running' : 'done';
    },
  }));
  f = hostFor({ client: clientWith(conn).client });
  f.host.onMessage(ask(f.dir));
  const got = await f.done;
  assert.strictEqual(got.unknown, null, 'ENTER: the run concluded');
  assert.strictEqual(posts.length, 1);
  const b = posts[0];
  assert.deepStrictEqual([b.lane, b.timeoutMs, b.env, b.files, b.kind], [{ name: 'long', argv: ['--long', '--grep=slow'] }, 50 * MIN, { BASE: 'b', H: 'h', SOAK: '1' }, [], 'hand']);
});

test('t2888: a 429 lane busy is reported once as the team\'s long run, never retried', async () => {
  const { conn, posts } = stubConn((m, p) => (m === 'POST' ? { status: 429, body: { ok: false, error: 'lane busy' } } : answer(m, p)));
  const { client, sleeps } = clientWith(conn);
  const f = hostFor({ client });
  f.host.onMessage(ask(f.dir));
  assert.deepStrictEqual(await f.done, { run: 'refused', why: 'this team already has a long run on runner-1' });
  assert.deepStrictEqual([posts.length, sleeps], [1, []]);
});

test('t2888: a lane run whose runner restarts mid-run ends unknown with its commit and is not resubmitted', async () => {
  let polls = 0;
  const { conn, posts } = stubConn((m, p) => {
    if (m === 'GET' && /ids=/.test(p) && (polls += 1) > 1) return { status: 404, body: { ok: false, reason: 'runner-restart' } };
    return answer(m, p, { state: () => 'running' });
  });
  const f = hostFor({ client: clientWith(conn).client });
  f.host.onMessage(ask(f.dir));
  const got = await f.done;
  assert.deepStrictEqual([got.run, got.unknown, got.lane, got.sha, posts.length], ['remote', 'runner restarted', 'long', HEAD, 1]);
});

test('t2888: a lane run that loses its runner ends unknown after the lost window and is not resubmitted', async () => {
  let clock = 0;
  let polls = 0;
  const { conn, posts } = stubConn((m, p) => {
    if (m === 'GET' && /ids=/.test(p) && (polls += 1) > 1) return { status: 0, body: null, error: 'socket hang up' };
    return answer(m, p, { state: () => 'running' });
  });
  const { client } = clientWith(conn, { now: () => clock, sleep: async (ms) => { clock += ms; } });
  const f = hostFor({ client });
  f.host.onMessage(ask(f.dir));
  const got = await f.done;
  assert.deepStrictEqual([got.unknown, got.lane, posts.length], ['runner unreachable', 'long', 1]);
  assert.ok(clock <= 150000 + 60000, `ended near the lost window, not the 50-minute budget: ${clock}`);
});

test('t2888: a simulated 50-minute lane run polls the runner within its lease for its whole length and ends done', async () => {
  let clock = 0;
  const pollsAt = [];
  const { conn } = stubConn((m, p) => {
    const w = /[?&]wait=(\d+)/.exec(p);
    if (m === 'GET' && /ids=/.test(p)) {
      pollsAt.push(clock);
      clock += Number(w ? w[1] : 0);
    }
    return answer(m, p, { state: () => (clock < 50 * MIN ? 'running' : 'done'), stdout: 'TOTALS: 9 pass, 0 fail, 9 tests\n' });
  });
  const { client } = clientWith(conn, { now: () => clock, sleep: async (ms) => { clock += ms; } });
  const f = hostFor({ client });
  f.host.onMessage(ask(f.dir));
  const got = await f.done;
  assert.deepStrictEqual([got.run, got.unknown, got.status, got.lane, got.sha, got.stdout], ['remote', null, 0, 'long', HEAD, 'TOTALS: 9 pass, 0 fail, 9 tests\n']);
  assert.ok(clock >= 50 * MIN, `ENTER: the run lasted 50 minutes: ${clock}`);
  const gaps = pollsAt.slice(1).map((t, i) => t - pollsAt[i]);
  assert.ok(gaps.length > 100 && Math.max(...gaps) < 2 * MIN, `every poll within the 2-minute lease: max ${Math.max(...gaps)}`);
});

function gitRoot(stdout, status = 0) {
  const root = fs.realpathSync(mkTmpRoot('lane-bin-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), `process.stdout.write(${JSON.stringify(stdout)}); process.exit(${status});\n`);
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'pipe', encoding: 'utf8' }).trim();
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return { root, sha: git('rev-parse', 'HEAD') };
}

function baseEnv(home) {
  const env = { ...process.env, HOME: home, CLODEX_HOME: path.join(home, '.clodex') };
  for (const k of Object.keys(env)) if (k.startsWith('CLODEX_SUITE_') || k.startsWith('CLODEX_TEST_') || k === 'CLODEX_RUN_TESTS_REEXEC') delete env[k];
  delete env.CLODEX_SEAT;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runScript(root, payload, reply, { channel = true } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: root, env: baseEnv(path.join(root, '.home')), stdio: channel ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'] });
    const requests = [];
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.resume();
    if (channel) child.on('message', (m) => { requests.push(m); if (reply) child.send(reply(m)); else child.kill(); });
    child.on('close', (code) => {
      const lines = stderr.split('\n').filter((l) => l.trim());
      resolve({ code, digest: lines[lines.length - 1] || '', requests });
    });
    child.stdin.end(payload);
  });
}

const remoteReply = (sha, stdout, status = 0) => () => ({ run: 'remote', runner: 'runner-1', status, signal: null, stdout, stderr: '', error: null, unknown: null, treeHash: TREE, note: null, lane: 'long', sha });

test('t2888: a green lane reply is one line with the lane, runner, full commit, counts, skipped and wall seconds', async () => {
  const out = 'x\n# skipped 2\nTOTALS: 7 pass, 0 fail, 9 tests\n';
  const { root, sha } = gitRoot(out);
  const leaf = path.basename(root);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
  const r = await runScript(root, '{"lane":"long"}', remoteReply(sha, out));
  assert.deepStrictEqual(r.requests, [{ op: 'suite', measure: root, scope: 'full', files: [], flags: {}, local: false, lane: 'long' }]);
  assert.strictEqual(r.digest.replace(/, \d+s wall/, ', <N>s wall'), `[${leaf}] lane long on runner-1 at ${sha}: pass 7, fail 0, tests 9, skipped 2, <N>s wall (runner runner-1)`);
  assert.strictEqual(sha.length, 40);
  assert.strictEqual(r.code, 0);
});

for (const [line, want] of [
  ['skipped: 2', 2], ['# skipped 2', 2], ['ℹ skipped 26', 26], ['SKIPPED: 37 tests not run', 37], ['Skipped 4 (no browser)', 4],
  ['skip db-test (no mariadb)', null], ['we skipped 3 files', null], ['skipped: many', null],
  ['skipped 1\nSkipped: 5 later', 5],
]) {
  test(`t2897: lane reply skipped count from ${JSON.stringify(line)} is ${want}`, async () => {
    const out = `x\n${line}\nTOTALS: 7 pass, 0 fail, 9 tests\n`;
    const { root, sha } = gitRoot(out);
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
    const r = await runScript(root, '{"lane":"long"}', remoteReply(sha, out));
    assert.strictEqual(r.digest.replace(/, \d+s wall/, ', <N>s wall'), `[${path.basename(root)}] lane long on runner-1 at ${sha}: pass 7, fail 0, tests 9${want == null ? '' : `, skipped ${want}`}, <N>s wall (runner runner-1)`);
  });
}

test('a lane reply cut to fit still does not blame the ignore setting when the runner gave no reason', async () => {
  const { aloneNote } = require('../suite-client');
  const out = 'x\n# skipped 1\nTOTALS: 6280 pass, 0 fail, 6282 tests\n';
  const { root, sha } = gitRoot(out);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
  const note = aloneNote({ exclusive: 'ignored' });
  const r = await runScript(root, '{"lane":"long"}', () => ({ ...remoteReply(sha, out)(), note }));
  assert.strictEqual(sha.length, 40);
  assert.strictEqual(r.digest.includes('(did not run alone: the runner did'), true, r.digest);
  assert.strictEqual(r.digest.endsWith('…'), true, r.digest);
  assert.strictEqual(r.digest.includes('ignore'), false, r.digest);
});

test('t2888: a red lane reply keeps the red wording, headed by the lane and its commit', async () => {
  const out = 'TOTALS: 6 pass, 1 fail, 7 tests\n';
  const { root, sha } = gitRoot(out, 1);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
  const r = await runScript(root, '{"lane":"long"}', remoteReply(sha, out, 1));
  assert.match(r.digest, new RegExp(`^\\[${path.basename(root)}\\] lane long at ${sha}: 6/7 green, 1 failing \\(`));
  assert.strictEqual(r.code, 1);
});

test('t2888: an unknown lane end keeps the unknown wording with the lane and commit', async () => {
  const { root, sha } = gitRoot('');
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
  const r = await runScript(root, '{"lane":"long"}', () => ({ run: 'remote', runner: 'runner-1', unknown: 'runner unreachable', lane: 'long', sha }));
  assert.strictEqual(r.digest, `[${path.basename(root)}] lane long at ${sha}: result unknown — the suite did not complete on runner runner-1: runner unreachable`);
});

const SCRIPT_REFUSALS = [
  ['files', '{"lane":"long","files":["test/a.test.js"]}', 'lane runs the lane\'s own command — drop "files"'],
  ['scope', '{"lane":"long","scope":"own"}', 'lane runs the lane\'s own command — drop "scope"'],
  ['shots', '{"lane":"long","shots":"s"}', 'lane runs the lane\'s own command — drop "shots"'],
  ['local', '{"lane":"long","local":true}', 'lane runs the lane\'s own command — drop "local"'],
];

for (const [name, payload, why] of SCRIPT_REFUSALS) {
  test(`t2888: the script refuses a lane with ${name} before asking the host`, async () => {
    const { root } = gitRoot('');
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
    const r = await runScript(root, payload, null);
    assert.deepStrictEqual([r.digest, r.code, r.requests], [`[${path.basename(root)}] refused, nothing measured: ${why}`, 1, []]);
  });
}

test('t2888: the script refuses a lane on a dirty tree, with no channel, and when the host answers local', async () => {
  const { root } = gitRoot('');
  const leaf = path.basename(root);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.home\n');
  const local = await runScript(root, '{"lane":"long"}', () => ({ run: 'local', why: 'hands:off' }));
  assert.deepStrictEqual([local.digest, local.code], [`[${leaf}] refused, nothing measured: the host answered local for lane long; a lane never runs here`, 1]);
  const bare = await runScript(root, '{"lane":"long"}', null, { channel: false });
  assert.deepStrictEqual([bare.digest, bare.code], [`[${leaf}] refused, nothing measured: a lane runs only on the team's test runner, through the host, and this call has no host channel`, 1]);
  fs.writeFileSync(path.join(root, 'new.txt'), 'x');
  const dirty = await runScript(root, '{"lane":"long"}', null);
  assert.deepStrictEqual([dirty.digest, dirty.code, dirty.requests], [`[${leaf}] refused, nothing measured: a lane run needs a clean tree — 1 uncommitted or untracked path; commit first, since the reply names the commit tested`, 1, []]);
});
