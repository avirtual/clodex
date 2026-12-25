'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  SUITE_STUBS, mkRepo, commitOnBranch, mkLoop, traceLoopRows, SUITE_ENV_PROBE, createShadowClient, SHADOW_LOCAL,
  shadowRemote, shadowLoop, SHADOW_ON, BOX_DEF, BOX_HASH, BOX_TREE, BOX_SHA, BOX_OUT, boxRemote, GATE_ON, boxLoop,
  maskAt, provenanceLoop, GATE_HOLD, undecided, heldNotes, heldLoop,
} = require('./helpers/ticket-loop-verify-fixture');

for (const [label, opts, kind] of [['verify', {}, 'verify'], ['post-merge', { merge: true }, 'post-merge']]) {
  test(`t2254: a ${label} run hands the runner the ledger, kind ${kind} and the ticket id`, async () => {
    const repo = mkRepo();
    const f = mkLoop({ repo, suite: 'green' });
    const probe = pathReal.join(repo.dir, 'suite-env.json');
    fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'),
      SUITE_ENV_PROBE(probe, 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n'));
    const stray = { CLODEX_SUITE_SEAT: 'inherited-seat', CLODEX_SUITE_TEST_ROOTS: '["x"]', CLODEX_SUITE_NAMED: '3' };
    const saved = Object.fromEntries(Object.keys(stray).map((k) => [k, process.env[k]]));
    Object.assign(process.env, stray);
    try {
      const r = await f.m._runTicketSuite(f.team, f.one(), null, opts);
      assert.strictEqual(r.green, true, 'ENTER: the probe runner ran to a green TOTALS');
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    const got = JSON.parse(fsReal.readFileSync(probe, 'utf8'));
    assert.strictEqual(got.CLODEX_SUITE_LEDGER, pathReal.join(f.home, 'logs', 'suite-runs.jsonl'), 'ENTER: the ledger key reached the runner');
    assert.strictEqual(got.CLODEX_SUITE_TEST_ROOTS, undefined);
    assert.strictEqual(got.CLODEX_SUITE_NAMED, undefined);
    assert.match(got.CLODEX_SUITE_RUN_ID, /^[0-9a-f-]{36}$/, 'the caller mints the run id');
    assert.deepStrictEqual(got, {
      CLODEX_SUITE_LEDGER: pathReal.join(f.home, 'logs', 'suite-runs.jsonl'),
      CLODEX_SUITE_KIND: kind,
      CLODEX_SUITE_TICKET: 't1',
      CLODEX_SUITE_TEAM: 'team',
      CLODEX_SUITE_RUN_ID: got.CLODEX_SUITE_RUN_ID,
    });
  });
}

const PHASE_ENV_PROBE = (probe) => 'const fs = require("fs");\n'
  + 'const e = {};\n'
  + 'for (const k of ["T_A", "T_B", "T_H", "T_V", "T_M", "PATH", "CLODEX_SUITE_KIND", "CLODEX_TEST_LOCK_MERGE"]) e[k] = process.env[k] === undefined ? null : process.env[k];\n'
  + `fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify(e));\n`
  + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n';

const PHASE_ENV_RUNNER = {
  peer: 'runner-1', hands: 'off', gate: 'off',
  env: { T_A: '1', T_B: 'env', PATH: '/team/bin', CLODEX_SUITE_KIND: 'team', CLODEX_TEST_LOCK_MERGE: 'team' },
  handEnv: { T_B: 'hand', T_H: '1' }, verifyEnv: { T_B: 'verify', T_V: '1' }, mergeEnv: { T_B: 'merge', T_M: '1' },
};

const PHASE_LOCAL_ROWS = [
  ['verify', {}, { T_A: '1', T_B: 'verify', T_H: null, T_V: '1', T_M: null, PATH: process.env.PATH, CLODEX_SUITE_KIND: 'verify', CLODEX_TEST_LOCK_MERGE: '0' }],
  ['post-merge', { merge: true }, { T_A: '1', T_B: 'merge', T_H: null, T_V: null, T_M: '1', PATH: process.env.PATH, CLODEX_SUITE_KIND: 'post-merge', CLODEX_TEST_LOCK_MERGE: '1' }],
];

for (const [label, opts, want] of PHASE_LOCAL_ROWS) {
  test(`t2458: a ${label} run on the source machine gets env with its phase map over it, never another phase's, a refused name or a CLODEX_* key over the loop's`, async () => {
    const repo = mkRepo();
    const f = mkLoop({ repo, suite: 'green' });
    const probe = pathReal.join(repo.dir, 'phase-env.json');
    fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), PHASE_ENV_PROBE(probe));
    const r = await f.m._runTicketSuite({ ...f.team, testRunner: PHASE_ENV_RUNNER }, f.one(), null, opts);
    assert.strictEqual(r.green, true, 'ENTER: the probe runner ran to a green TOTALS');
    assert.deepStrictEqual(JSON.parse(fsReal.readFileSync(probe, 'utf8')), want);
  });
}

const DROPPED_PROBE = (probe) => 'const fs = require("fs");\n'
  + `fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ dropped: process.env.CLODEX_SUITE_ENV_DROPPED === undefined ? null : process.env.CLODEX_SUITE_ENV_DROPPED }));\n`
  + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n';

const DROPPED_ROWS = [
  ['verify', {}, PHASE_ENV_RUNNER, '{"envDropped":[{"name":"PATH","why":"reserved"},{"name":"CLODEX_SUITE_KIND","why":"reserved"},{"name":"CLODEX_TEST_LOCK_MERGE","why":"reserved"}]}'],
  ['post-merge', { merge: true }, { ...PHASE_ENV_RUNNER, mergeEnv: { T_M: '1', HOME: '/h' } }, '{"envDropped":[{"name":"PATH","why":"reserved"},{"name":"CLODEX_SUITE_KIND","why":"reserved"},{"name":"CLODEX_TEST_LOCK_MERGE","why":"reserved"},{"name":"HOME","why":"reserved"}]}'],
  ['verify, nothing refused', {}, { peer: 'runner-1', hands: 'off', gate: 'off', env: { T_A: '1' } }, null],
];

for (const [label, opts, tr, want] of DROPPED_ROWS) {
  test(`t2462: a ${label} run on the source machine hands the runner the names it dropped, and the result carries them`, async () => {
    const repo = mkRepo();
    const f = mkLoop({ repo, suite: 'green' });
    const probe = pathReal.join(repo.dir, 'dropped.json');
    fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), DROPPED_PROBE(probe));
    const r = await f.m._runTicketSuite({ ...f.team, testRunner: tr }, f.one(), null, opts);
    assert.strictEqual(r.green, true, 'ENTER: the probe runner ran to a green TOTALS');
    assert.strictEqual(JSON.parse(fsReal.readFileSync(probe, 'utf8')).dropped, want);
    if (want === null) assert.ok(!('envDropped' in r), 'nothing dropped leaves the result shape as it was');
    else assert.deepStrictEqual({ envDropped: r.envDropped.dropped }, JSON.parse(want));
  });
}

test('t2462: a green verify that dropped team env names them on one line of the lead\'s notice', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'off', env: { PATH: '/x', T_A: '1' } };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const events = traceLoopRows(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: the reviewer was spawned');
  const green = events.find((e) => e !== 'SPAWN' && e.body.includes('suite green'));
  assert.ok(green, 'ENTER: the green notice was sent');
  assert.match(green.body, / — spawning reviewer\nteam env not applied here: PATH \(reserved\)$/);
});

test('t2462: a red verify that dropped team env names them on one line of the lead\'s re-measuring notice', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'red' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'off', env: { PATH: '/x', T_A: '1' } };
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const events = traceLoopRows(f);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const red = events.find((e) => e !== 'SPAWN' && e.body.includes('suite red'));
  assert.ok(red, 'ENTER: the re-measuring notice was sent');
  assert.match(red.body, / — re-measuring\nteam env not applied here: PATH \(reserved\)$/);
});

test('t2254: a run killed by the suite timeout gets its end record from the loop, under the id it handed the runner', async () => {
  const repo = mkRepo();
  const f = mkLoop({ repo, suite: 'green', suiteTimeoutMs: 3000 });
  const probe = pathReal.join(repo.dir, 'suite-env.json');
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'),
    SUITE_ENV_PROBE(probe, 'setTimeout(() => process.exit(0), 60000);\n'));
  const r = await f.m._runTicketSuite(f.team, f.one());
  assert.match(String(r.error), /did not finish within 3000ms/, 'ENTER: the timeout arm killed the run');
  const id = JSON.parse(fsReal.readFileSync(probe, 'utf8')).CLODEX_SUITE_RUN_ID;
  const lines = fsReal.readFileSync(pathReal.join(f.home, 'logs', 'suite-runs.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.match(rec.endedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.strictEqual(rec.reason, r.error, 'the end row carries the sentence the lead is told');
  assert.ok(Number.isInteger(rec.durationMs) && rec.durationMs >= 2990, `durationMs covers the wait within the timer/Date.now skew: ${rec.durationMs}`);
  assert.deepStrictEqual({ ...rec, endedAt: 'x', durationMs: 'x' }, {
    id, phase: 'end', outcome: 'timeout', reason: 'the suite did not finish within 3000ms (killed)', pass: null, fail: null, tests: null, endedAt: 'x', durationMs: 'x',
  });
});
const SHADOW_REMOTES = [
  ['green', () => shadowRemote('green')],
  ['red', () => shadowRemote('red')],
  ['unknown', () => shadowRemote('unknown')],
  ['throwing', () => shadowRemote('throwing')],
  ['never-resolving', () => shadowRemote('never-resolving')],
  ['a client whose submit throws', () => ({ shadow: async () => { throw new Error('snapshot failed'); } })],
];

for (const [local, script] of Object.entries(SHADOW_LOCAL)) {
  test(`t2264: gate:shadow returns the gate:off object and spawns the same argv and env for a ${local} local run, whatever the remote does`, async () => {
    const f = shadowLoop(script);
    const off = await f.run({ peer: 'runner-1', hands: 'off', gate: 'off' }, shadowRemote('green'));
    assert.strictEqual(off.spawns.length, 1, 'ENTER: the local arm spawned once');
    assert.strictEqual(off.submits, 0);
    for (const [remote, mk] of SHADOW_REMOTES) {
      const client = mk();
      const sh = await f.run(SHADOW_ON, client);
      assert.strictEqual(sh.submits, 1, `ENTER: ${remote} remote was submitted`);
      assert.deepStrictEqual(sh.out, off.out, `${local} local, ${remote} remote`);
      assert.deepStrictEqual(sh.spawns, off.spawns, `${local} local, ${remote} remote`);
      if (remote !== 'green') continue;
      for (let i = 0; i < 100 && !fsReal.existsSync(client.compareFile); i += 1) await new Promise((r) => setImmediate(r));
      const rec = JSON.parse(fsReal.readFileSync(client.compareFile, 'utf8'));
      assert.deepStrictEqual([rec.kind, rec.ticket, rec.local.outcome, rec.remote.outcome], ['verify', 't1', SHADOW_OUTCOME[local], 'pass']);
    }
  });
}

const SHADOW_OUTCOME = { green: 'pass', red: 'fail', 'no-TOTALS': 'no-summary', 'zero-tests': 'pass' };

test('t2264: no runner and gate:off submit nothing; gate:shadow submits once', async () => {
  const f = shadowLoop(SHADOW_LOCAL.green);
  const rows = [
    ['no runner', null, 0],
    ['gate:off', { peer: 'runner-1', hands: 'all', gate: 'off' }, 0],
    ['gate:shadow', SHADOW_ON, 1],
  ];
  for (const [name, testRunner, want] of rows) {
    const r = await f.run(testRunner, shadowRemote('green'));
    assert.strictEqual(r.submits, want, name);
  }
});

test('t2303: an attached pull runner gets the shadow job over the desk; detached, nothing starts and exactly one skip row is written', async () => {
  const PULL = { peer: 'laptop', hands: 'off', gate: 'shadow', wire: 'pull' };
  const desk = { up: true, conns: [], remote: null };
  desk.attached = (o) => desk.up && o === 'laptop';
  desk.origins = () => [];
  desk.conn = (o) => { desk.conns.push(o); return desk.remote.conn; };
  desk.remote = shadowRemote('green', { desk });
  const rows = () => (fsReal.existsSync(desk.remote.compareFile)
    ? fsReal.readFileSync(desk.remote.compareFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const f = shadowLoop(SHADOW_LOCAL.green, { desk });
  const on = await f.run(PULL, desk.remote);
  assert.strictEqual(on.submits, 1, 'ENTER: the attached pull runner was submitted');
  for (let i = 0; i < 200 && rows().length < 1; i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(desk.conns.length > 0 && desk.conns.every((o) => o === 'laptop'), 'ENTER: the job went over the desk');
  assert.deepStrictEqual(rows().map((r) => [r.wire, r.agree, r.skipped]), [['pull', true, undefined]]);
  desk.up = false;
  desk.conns.length = 0;
  const off = await f.run(PULL, desk.remote);
  assert.strictEqual(off.submits, 0);
  assert.deepStrictEqual(desk.conns, []);
  assert.deepStrictEqual(off.out, on.out, 'the local run is unchanged');
  const [first, skip] = rows();
  assert.strictEqual(rows().length, 2);
  assert.deepStrictEqual({ ...skip, at: '<at>' }, {
    at: '<at>', team: first.team, kind: 'verify', ticket: first.ticket, wire: 'pull', runner: 'laptop', skipped: 'detached', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null,
  });
});

test('t2264: a shadow snapshot that never settles holds the local spawn only until the 2000ms wait passes, submits nothing, and is released when it settles late', async () => {
  const f = shadowLoop(SHADOW_LOCAL.green);
  const off = await f.run({ peer: 'runner-1', hands: 'off', gate: 'off' }, shadowRemote('green'));
  const mkClient = (hang) => {
    const t = { posts: 0, waits: [], fire: null, settle: null, released: [] };
    const remote = shadowRemote('green');
    const snapshotTree = hang
      ? () => new Promise((resolve) => { t.settle = resolve; })
      : async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'a'.repeat(40) });
    t.client = createShadowClient({
      getPeerManager: () => ({ get: () => ({ suiteAsk: (method, p) => {
        if (method === 'POST') t.posts += 1;
        return remote.conn.suiteAsk(method, p);
      } }) }),
      compareFile: remote.compareFile,
      snapshot: { snapshotTree, releaseSnapshot: (s) => t.released.push(s) },
      sleep: async () => {},
      snapshotSleep: (ms) => new Promise((resolve) => { t.waits.push(ms); t.fire = resolve; }),
    });
    return t;
  };
  const spawned = f.spawnCount;
  const hung = mkClient(true);
  const pending = f.run(SHADOW_ON, hung.client);
  for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(hung.waits, [2000], 'ENTER: the snapshot wait is armed at 2000ms');
  assert.strictEqual(spawned(), 0, 'the local spawn waits for the snapshot bound');
  hung.fire();
  const sh = await pending;
  assert.strictEqual(sh.spawns.length, 1);
  assert.deepStrictEqual(sh.out, off.out);
  assert.deepStrictEqual(sh.spawns, off.spawns);
  assert.strictEqual(hung.posts, 0, 'a dropped shadow run submits nothing');
  const late = { treeHash: 'c'.repeat(40) };
  hung.settle(late);
  for (let i = 0; i < 10 && !hung.released.length; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(hung.released, [late], 'the late snapshot is released');

  const prompt = mkClient(false);
  const ok = await f.run(SHADOW_ON, prompt.client);
  assert.deepStrictEqual(ok.out, off.out);
  for (let i = 0; i < 100 && !prompt.posts; i += 1) await new Promise((r) => setImmediate(r));
  assert.strictEqual(prompt.posts, 1, 'a prompt snapshot is submitted');
});

const GATE_SHAPES = [
  {
    shape: 'clodex dot reporter',
    lines: ['.XX', '', 'Failed tests:', '', '✖ the thing that broke (1.15ms)', '✖ the other thing (0.42ms)',
      '✖ the thing that broke (1.15ms)'],
    failing: 'the thing that broke; the other thing',
  },
  { shape: 'tap not ok', lines: ['ok 1 - fine', 'not ok 2 - parses the header'], failing: 'parses the header' },
  { shape: 'FAIL <file> :: <name>', lines: ['PASS test/b.test.js :: fine', 'FAIL test/a.test.js :: rejects empty'], failing: 'test/a.test.js :: rejects empty' },
  { shape: 'FAILED: pytest', lines: ['FAILED: tests/test_x.py::test_y', 'FAILED (failures=1)'], failing: 'tests/test_x.py::test_y' },
  { shape: 'cross mark', lines: ['✓ fine', '✗ drops the trailing slash (3 ms)'], failing: 'drops the trailing slash' },
];

for (const row of GATE_SHAPES) {
  test(`t2325: the gate names the failing tests of a ${row.shape} run`, async () => {
    SUITE_STUBS[`t2325 ${row.shape}`] = `${row.lines.map((l) => `console.log(${JSON.stringify(l)});\n`).join('')}`
      + 'console.log("TOTALS: 3 pass, 1 fail, 4 tests");\nprocess.exit(1);\n';
    const repo = mkRepo();
    const f = mkLoop({ repo, suite: `t2325 ${row.shape}` });

    const r = await f.m._runTicketSuite(f.team, f.one());

    assert.strictEqual(r.ran, true, 'ENTER: the run produced a summary');
    assert.strictEqual(r.green, false, 'ENTER: and it is the red arm');
    assert.ok(r.failing.length > 0, 'ENTER: a name was read');
    assert.strictEqual(r.failing, row.failing);
  });
}

const maskRow = (r) => ({ ...r, at: '<at>', ...(r.remote ? { remote: { ...r.remote, jobId: typeof r.remote.jobId } } : {}), ...(r.local ? { local: { ...r.local, durationMs: typeof r.local.durationMs } } : {}) });

test('t2338: under gate:on a box pass and a box fail decide the result without a home spawn, and each writes one box row', async () => {
  const b = boxLoop(SHADOW_LOCAL.red);
  const cwd = pathReal.join(b.repo.dir, 'wt');
  const base = { slowOnly: false, slow: [], cwd, error: null, runnerPid: 'object', startedAt: '<at>', decidedBy: 'box', fallback: null, durationMs: 'number' };
  const head = (await b.run({ ...GATE_ON, gate: 'off' }, null));
  const rows = [
    ['green', { ...base, ran: true, green: true, code: 0, summary: '5/5 passing, 0 failing (exit 0)', failing: '', output: '', totals: { pass: 5, fail: 0, tests: 5 } },
      { outcome: 'pass', reason: null, pass: 5, fail: 0, tests: 5, failing: [], slow: [], jobId: 'string', queueMs: 0, runMs: 1 }],
    ['red', { ...base, ran: true, green: false, code: 1, summary: '4/5 passing, 1 failing (exit 1)', failing: 'box only', failingNames: ['box only'], namesComplete: true, output: `${BOX_OUT.red}\n`, totals: { pass: 4, fail: 1, tests: 5 } },
      { outcome: 'fail', reason: null, pass: 4, fail: 1, tests: 5, failing: ['box only'], slow: [], jobId: 'string', queueMs: 0, runMs: 1 }],
  ];
  for (const [mode, want, remote] of rows) {
    const r = boxRemote(mode, b.events);
    const out = await b.run(GATE_ON, r.client);
    assert.deepStrictEqual(out, { ...want, head: head.head, headEnd: head.headEnd }, mode);
    assert.deepStrictEqual(b.events, ['post'], `${mode}: one box job, no home spawn`);
    assert.deepStrictEqual(r.rows().map(maskRow), [{
      at: '<at>', team: 'team', kind: 'verify', ticket: 't1', treeHash: BOX_TREE, sha: BOX_SHA, envKey: 'bk', wire: 'push',
      localEnv: null, remoteEnv: { os: 'linux', arch: 'arm64', isolation: 'container', imageId: `sha256:${'e'.repeat(64)}`, definitionHash: BOX_HASH },
      local: null, remote, agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null, decidedBy: 'box', fallback: null,
    }], mode);
  }
});

test('t2471: a box run whose output cannot be read decides on the runner record: a pass passes with the notice, a fail names no tests and points at the job on the runner', async () => {
  const b = boxLoop(SHADOW_LOCAL.red);
  const NOTICE = "the runner's output could not be read; the verdict and counts are the runner's own record";
  const rows = [
    ['unread green', true, 0, '5/5 passing, 0 failing (exit 0)', { pass: 5, fail: 0, tests: 5 }, 'pass'],
    ['unread red', false, 1, '4/5 passing, 1 failing (exit 1)', { pass: 4, fail: 1, tests: 5 }, 'fail'],
  ];
  for (const [mode, green, code, summary, totals, outcome] of rows) {
    const r = boxRemote(mode, b.events);
    const out = await b.run(GATE_ON, r.client, true);
    assert.deepStrictEqual([out.decidedBy, out.ran, out.green, out.code, out.summary, out.totals, out.error, out.box.output, out.box.runner, typeof out.box.jobId],
      ['box', true, green, code, summary, totals, null, 'unavailable', 'runner-1', 'string'], mode);
    assert.deepStrictEqual(b.events, ['post'], `${mode}: one box job, no home spawn`);
    assert.strictEqual(b.f.m._suiteWhere(out), ` (box) — ${NOTICE}`, mode);
    assert.deepStrictEqual([out.failing, out.slow], green ? ['', []]
      : [`none named — ${NOTICE}; the output stays on runner runner-1 for 24 h as job ${out.box.jobId}`, []], mode);
    const [row] = r.rows();
    assert.deepStrictEqual([row.decidedBy, row.remote.outcome, row.remote.pass, row.remote.fail, row.remote.tests, row.remote.failing, row.remote.slow, row.remote.output],
      ['box', outcome, totals.pass, totals.fail, totals.tests, [], [], 'unavailable'], mode);
  }
});

test('t2428: an exclusive team whose box runner answers no exclusive field decides as unsupported, and the verify notice says the job did not run alone', async () => {
  const b = boxLoop(SHADOW_LOCAL.red);
  const r = boxRemote('green', b.events);
  const out = await b.run({ ...GATE_ON, exclusive: true }, r.client);
  assert.deepStrictEqual([out.decidedBy, out.green, out.exclusive], ['box', true, 'unsupported']);
  assert.strictEqual(b.f.m._suiteWhere(out), ' (box) (did not run alone: the runner is too old to know exclusive jobs, so other jobs could run beside it)');
});

test('a box job answered ignored with a reason carries it to the verify notice', async () => {
  const b = boxLoop(SHADOW_LOCAL.red);
  const r = boxRemote('green', b.events, { jobExtra: { exclusive: 'ignored', exclusiveReason: 'mode' } });
  const out = await b.run({ ...GATE_ON, exclusive: true }, r.client);
  assert.deepStrictEqual([out.decidedBy, out.exclusive, out.exclusiveReason], ['box', 'ignored', 'mode']);
  assert.strictEqual(b.f.m._suiteWhere(out), ' (box) (did not run alone: the runner\'s owner set it to ignore exclusive requests, so other jobs could run beside it)');
});

const IGNORED_NOTE = ' (did not run alone: the runner\'s owner set it to ignore exclusive requests, so other jobs could run beside it)';
const LANE_NOTE = ' (did not run alone: a job on a long lane never runs alone, so other jobs could run beside it)';
const UNEXPLAINED_NOTE = ' (did not run alone: the runner gave no reason, either its owner set it to ignore exclusive requests or the job was on a long lane, so other jobs could run beside it)';
const UNSUPPORTED_NOTE = ' (did not run alone: the runner is too old to know exclusive jobs, so other jobs could run beside it)';
test('t2428: _suiteWhere names a box-decided run that did not run alone, with and without a reroute', () => {
  const b = boxLoop(null);
  for (const [exclusive, rerouted, want, exclusiveReason] of [
    ['honoured', null, ' (box)'],
    ['ignored', null, ` (box)${IGNORED_NOTE}`, 'mode'],
    ['ignored', null, ` (box)${LANE_NOTE}`, 'lane'],
    ['ignored', null, ` (box)${UNEXPLAINED_NOTE}`],
    ['unsupported', null, ` (box)${UNSUPPORTED_NOTE}`],
    ['honoured', { from: 'r1', to: 'r2' }, ' (box, rerouted from r1 to r2)'],
    ['ignored', { from: 'r1', to: 'r2' }, ` (box, rerouted from r1 to r2)${IGNORED_NOTE}`, 'mode'],
    ['unsupported', { from: 'r1', to: 'r2' }, ` (box, rerouted from r1 to r2)${UNSUPPORTED_NOTE}`],
  ]) {
    assert.strictEqual(b.f.m._suiteWhere({ decidedBy: 'box', exclusive, ...(exclusiveReason ? { exclusiveReason } : {}), ...(rerouted ? { rerouted } : {}) }), want, `${exclusive} ${exclusiveReason || '-'} ${rerouted ? 'rerouted' : 'direct'}`);
  }
});

const BOX_FALLBACKS = [
  ['unreachable', 'runner unreachable', 'runner-unreachable', 'transient', 'unknown', 'runner unreachable: status 0'],
  ['queue budget', 'queue budget', 'queue-budget', 'budget', 'timeout', 'the job did not start within the 300000ms queue budget (cancelled)'],
  ['run budget', 'run budget', 'run-budget', 'budget', 'timeout', 'no result within the 6660000ms budget (cancelled); last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests'],
  ['runner killed', 'run budget', 'run-budget', 'budget', 'timeout', 'the suite did not finish within 1260000ms (killed); last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests'],
  ['refused', 'outcome unknown', 'outcome-unknown', 'unknown', 'unknown', 'runner refused the job: nope'],
  ['cancelled', 'outcome unknown', 'outcome-unknown', 'unknown', 'unknown', 'cancelled on runner; last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests'],
  ['no totals', 'no totals', 'no-totals', 'deterministic', 'no-summary', null],
  ['tree mismatch', 'tree mismatch', 'tree-mismatch', 'deterministic', 'unknown', 'runner answered for tree cccccccc, not aaaaaaaa'],
  ['definition mismatch', 'definition mismatch', 'definition-mismatch', 'deterministic', 'unknown', 'box mismatch: asked box 2d7c08e27395, runner ran image eeeeeeeeeeee; last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests'],
  ['runner restart', 'runner restart', 'runner-restart', 'transient', 'unknown', 'runner restarted'],
  ['build budget', 'box build', 'box-build-budget', 'budget', 'timeout', 'the box build did not finish within the 1500000ms build budget (cancelled)'],
  ['build failed', 'box build', 'box-build-failed', 'deterministic', 'unknown', 'box build on runner: docker build exited 1: ERROR: boom'],
  ['box options failed', 'box options', 'box-args-failed', 'deterministic', 'unknown', 'the runner owner\'s box options failed to start the box (card-a); last output: ✖ box only (2ms) | TOTALS: 4 pass, 1 fail, 5 tests'],
];

for (const [local, script] of [['green', SHADOW_LOCAL.green], ['red', SHADOW_LOCAL.red]]) {
  test(`t2338: every box fallback cancels the box job, then runs the ${local} home suite once and returns its result with the reason`, async () => {
    const b = boxLoop(script);
    const off = await b.run({ ...GATE_ON, gate: 'off' }, null);
    assert.deepStrictEqual(b.events, ['spawn'], 'ENTER: gate:off spawned the home suite once');
    for (const [mode, reason, code, cls, remoteOutcome, remoteReason] of BOX_FALLBACKS) {
      const r = boxRemote(mode, b.events);
      const out = await b.run(GATE_ON, r.client);
      assert.deepStrictEqual(out, { ...off, decidedBy: 'home', fallback: reason, fallbackCode: code, fallbackClass: cls, durationMs: 'number' }, mode);
      assert.strictEqual(b.events.filter((e) => e === 'spawn').length, 1, `${mode}: one home spawn`);
      assert.strictEqual(b.events[b.events.length - 1], 'spawn', `${mode}: the home spawn came last`);
      assert.strictEqual(b.events[b.events.length - 2], 'cancel', `${mode}: the box job was cancelled right before the home spawn: ${b.events}`);
      const got = r.rows();
      assert.strictEqual(got.length, 1, mode);
      assert.deepStrictEqual([got[0].decidedBy, got[0].fallback, got[0].fallbackCode, got[0].local.outcome, got[0].remote.outcome, got[0].remote.reason],
        ['home', reason, code, local === 'green' ? 'pass' : 'fail', remoteOutcome, remoteReason], mode);
    }
  });
}

function guardClock() {
  let clock = 0;
  const due = [];
  const timers = {
    setTimeout: (fn, ms) => { const h = { at: clock + ms, fn }; due.push(h); return h; },
    clearTimeout: (h) => { const i = due.indexOf(h); if (i >= 0) due.splice(i, 1); },
  };
  const advance = (ms) => {
    clock += ms;
    for (const h of due.filter((x) => x.at <= clock)) { due.splice(due.indexOf(h), 1); h.fn(); }
  };
  return { timers, advance, due };
}

test('t2366: a first build that spends the whole build budget, then queues and runs within the run budget, is decided by the box', async () => {
  const g = guardClock();
  const b = boxLoop(SHADOW_LOCAL.red, { extraDeps: { ticketSuiteTimeoutMs: 2_460_000, boxDecideTimers: g.timers } });
  const r = boxRemote('green', b.events);
  const client = {
    ...r.client,
    run: (o) => {
      assert.strictEqual(g.due.length, 1, 'ENTER: the guard timer is armed');
      o.onJob({ jobId: 'job-b', attempt: 1 });
      o.onState('queued');
      g.advance(300_000);
      o.onState('build');
      g.advance(1_500_000);
      o.onState('running');
      g.advance(2_459_999);
      assert.strictEqual(g.due.length, 1, 'the guard has not fired');
      return r.client.run(o);
    },
  };
  const out = await b.run(GATE_ON, client);
  assert.deepStrictEqual([out.decidedBy, out.fallback, out.green], ['box', null, true]);
  assert.deepStrictEqual(b.events, ['post']);
});

test('t2366: a guard that fires while the job is still in build falls back as box build, never as run budget', async () => {
  const g = guardClock();
  const b = boxLoop(SHADOW_LOCAL.green, { extraDeps: { ticketSuiteTimeoutMs: 2_460_000, boxDecideTimers: g.timers } });
  const off = await b.run({ ...GATE_ON, gate: 'off' }, null);
  const r = boxRemote('build budget', b.events);
  const client = {
    ...r.client,
    run: (o) => {
      o.onJob({ jobId: 'job-b', attempt: 1 });
      o.onState('build');
      g.advance(4_379_999);
      assert.strictEqual(g.due.length, 1, 'ENTER: the guard is still armed 1ms before it fires');
      g.advance(1);
      return new Promise(() => {});
    },
  };
  const out = await b.run(GATE_ON, client);
  assert.deepStrictEqual(out, { ...off, decidedBy: 'home', fallback: 'box build', fallbackCode: 'box-build-budget', fallbackClass: 'budget', durationMs: 'number' });
  assert.deepStrictEqual(b.events, ['cancel', 'spawn']);
  assert.deepStrictEqual(r.rows().map((x) => [x.decidedBy, x.fallback, x.remote.reason]), [['home', 'box build', 'the box build did not finish within 4380000ms']]);
});

test('t2597: a gate:on verify whose queued box job is withdrawn for a restart mid-wait is deferred, with no home spawn', async () => {
  const b = boxLoop(SHADOW_LOCAL.green);
  const r = boxRemote('queue budget', b.events, { hostHeld: () => b.events.includes('post') });
  const out = await b.run(GATE_ON, r.client);
  assert.deepStrictEqual([out.deferred, out.error], [true, 'a restart is waiting on this host, so the box run was not started']);
  assert.deepStrictEqual(b.events, ['post', 'cancel']);
});

test('t2338: a cancel that rejects still lets the home run proceed', async () => {
  const b = boxLoop(SHADOW_LOCAL.green);
  const off = await b.run({ ...GATE_ON, gate: 'off' }, null);
  const r = boxRemote('queue budget', b.events);
  const client = { ...r.client, cancel: async () => { b.events.push('rejected cancel'); throw new Error('socket hang up'); } };
  const out = await b.run(GATE_ON, client);
  assert.deepStrictEqual(out, { ...off, decidedBy: 'home', fallback: 'queue budget', fallbackCode: 'queue-budget', fallbackClass: 'budget', durationMs: 'number' });
  assert.deepStrictEqual(b.events.slice(-2), ['rejected cancel', 'spawn']);
});

for (const [local, script, late, lateGreen] of [['red', SHADOW_LOCAL.red, 'green', true], ['green', SHADOW_LOCAL.green, 'red', false]]) {
  test(`t2338: a late box ${late} after the fallback began does not change a ${local} home result`, async () => {
    const b = boxLoop(script, { extraDeps: { boxDecideGuardMs: 0 } });
    const off = await b.run({ ...GATE_ON, gate: 'off' }, null);
    const r = boxRemote(late, b.events);
    let settle = null;
    const jobs = [];
    const client = {
      ...r.client,
      run: (o) => { o.onJob({ jobId: 'job-late', attempt: 1 }); return new Promise((res) => { settle = res; }).then(() => r.client.run(o)).then((x) => { jobs.push(x); return x; }); },
      cancel: async (peer, id) => { b.events.push(`cancel ${peer} ${id}`); return { ok: true }; },
    };
    const out = await b.run(GATE_ON, client);
    assert.deepStrictEqual(out, { ...off, decidedBy: 'home', fallback: 'run budget', fallbackCode: 'run-budget', fallbackClass: 'budget', durationMs: 'number' });
    assert.deepStrictEqual(b.events, ['cancel p1 job-late', 'spawn']);
    settle();
    for (let i = 0; i < 200 && !jobs.length; i += 1) await new Promise((res) => setImmediate(res));
    assert.strictEqual(jobs.length, 1, 'ENTER: the late box job finished');
    assert.strictEqual(jobs[0].record.outcome === 'pass', lateGreen, 'ENTER: with the opposite outcome');
    assert.deepStrictEqual(out.green, off.green);
    const got = r.rows();
    assert.deepStrictEqual(got.map((x) => [x.decidedBy, x.fallback, x.remote.reason]), [['home', 'run budget', 'no box result within 0ms']]);
  });
}

test('t2412: a rerouted box pass says (box, rerouted from …) and a late red from the abandoned attempt adds its line once', async () => {
  const b = boxLoop(null, { suite: 'red' });
  const real = boxRemote('green', b.events).client;
  const attempts = [{ runner: 'runner-0', jobId: 'j', outcome: 'late-fail' }, { runner: 'runner-1', jobId: 'j-2', outcome: 'pass' }];
  b.holder.client = { ...real, run: async (o) => ({ ...(await real.run(o)), attempts, rerouted: { from: 'runner-0', to: 'runner-1' } }) };
  b.f.team.testRunner = GATE_ON;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  b.f.tstore.save(b.f.team.root, [{ ...b.f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const notes = traceLoopRows(b.f);
  await b.f.m._runTicketLoop(b.f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(b.f.created.length, 1, 'ENTER: the reviewer was spawned');
  const late = notes.filter((n) => n !== 'SPAWN' && /reported red late/.test(n.body));
  assert.deepStrictEqual(late.map((n) => n.body), [
    'ticket t1 verify: suite green (5/5 passing, 0 failing (exit 0)) (box, rerouted from runner-0 to runner-1) — spawning reviewer\nrunner runner-0 reported red late for the abandoned attempt; runner-1 decided green',
  ]);
});

test('t2338: a gate:on verify decided by a box pass spawns the reviewer with no home run and says (box)', async () => {
  const b = boxLoop(null, { suite: 'red' });
  b.holder.client = boxRemote('green', b.events).client;
  b.f.team.testRunner = GATE_ON;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  b.f.tstore.save(b.f.team.root, [{ ...b.f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const notes = traceLoopRows(b.f);
  await b.f.m._runTicketLoop(b.f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(b.f.created.length, 1, 'the reviewer was spawned');
  assert.deepStrictEqual(b.events, ['post']);
  assert.ok(notes.some((n) => n !== 'SPAWN' && n.body === 'ticket t1 verify: suite green (5/5 passing, 0 failing (exit 0)) (box) — spawning reviewer'), JSON.stringify(notes));
});

test('t2338: a gate:on verify decided by a box fail re-measures in the box and sends the box\'s failing names back, with no home run', async () => {
  const b = boxLoop(null, { suite: 'green' });
  const remote = boxRemote('red', b.events);
  b.holder.client = remote.client;
  b.f.team.testRunner = GATE_ON;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  const real = b.f.m._rejectTicketFromLoop;
  const texts = [];
  b.f.m._rejectTicketFromLoop = (...args) => { texts.push(args[2]); return real.apply(b.f.m, args); };
  b.f.tstore.save(b.f.team.root, [{ ...b.f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  const notes = traceLoopRows(b.f);
  await b.f.m._runTicketLoop(b.f.team, 't1');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(texts.length, 1, 'ENTER: the loop reached the reject');
  assert.match(texts[0], /FAILING \(run 2\): box only\nFAILING \(run 1\): box only/);
  assert.strictEqual(b.f.created.length, 0, 'no reviewer');
  assert.deepStrictEqual(b.events, ['post', 'post'], 'both runs went to the box');
  assert.deepStrictEqual(remote.rows().map((r) => r.decidedBy), ['box', 'box']);
  assert.ok(notes.some((n) => n !== 'SPAWN' && n.body === 'ticket t1 verify: suite red (4/5 passing, 1 failing (exit 1)) (box) — re-measuring'), JSON.stringify(notes));
});

const HOME_RUN = (over = {}) => ({
  at: 'string', decidedBy: 'home', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: null,
  runner: null, jobId: null, definitionHash: null, image: null, fallback: null, fallbackCode: null, fallbackClass: null, ...over,
});

test('t2379: a box-decided verify records the whole box provenance on the ticket and leaves postMerge null', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-23T06:00:00.000Z') });
  const p = provenanceLoop({ testRunner: GATE_ON, box: true, suite: 'red' });
  p.seed();
  await p.loop();
  assert.deepStrictEqual(p.b.events, ['post'], 'ENTER: the box decided with no home run');
  const jobId = p.remote.rows()[0].remote.jobId;
  assert.strictEqual(typeof jobId, 'string', 'ENTER: the box row carries the job id');
  assert.deepStrictEqual(p.b.f.one().suiteProvenance, {
    verify: {
      at: '2026-11-23T06:00:00.000Z', decidedBy: 'box', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: BOX_TREE,
      runner: 'runner-1', jobId, definitionHash: BOX_HASH, image: `sha256:${'e'.repeat(64)}`, fallback: null, fallbackCode: null, fallbackClass: null,
    },
    postMerge: null,
  });
});

for (const [name, extra, want] of [
  ['fallback, fallbackCode and fallbackClass', { fallbackCode: 'ECONNREFUSED', fallbackClass: 'unreachable' }, { fallbackCode: 'ECONNREFUSED', fallbackClass: 'unreachable' }],
  ['only fallback', {}, { fallbackCode: null, fallbackClass: null }],
]) {
  test(`t2379: a fallback verify whose result carries ${name} stores what it carries and nulls the rest`, async () => {
    const p = provenanceLoop({ testRunner: GATE_ON, box: true });
    p.b.f.m._boxDecide = async () => ({ decided: false, fallback: 'runner unreachable', out: null, client: null, wire: 'push', kind: 'verify', ...extra });
    p.seed();
    await p.loop();
    assert.deepStrictEqual(p.b.events, ['spawn'], 'ENTER: the home suite decided');
    const got = p.b.f.one().suiteProvenance;
    assert.deepStrictEqual({ verify: maskAt(got.verify), postMerge: got.postMerge }, {
      verify: HOME_RUN({ fallback: 'runner unreachable', ...want }), postMerge: null,
    });
  });
}

test('t2379: with the gate off a verify still records that home decided, with no fallback', async () => {
  const p = provenanceLoop({ testRunner: { ...GATE_ON, gate: 'off' } });
  p.seed();
  await p.loop();
  assert.deepStrictEqual(p.b.events, ['spawn'], 'ENTER: the home suite ran');
  assert.deepStrictEqual(maskAt(p.b.f.one().suiteProvenance.verify), HOME_RUN());
});

test('t2379: a done after a reject clears both records before the new suite starts, then verify describes the new run', async () => {
  const p = provenanceLoop({ testRunner: GATE_ON, box: true });
  const stale = { ...HOME_RUN({ outcome: 'fail', totals: { pass: 4, fail: 1, tests: 5 } }), at: '2026-11-22T06:00:00.000Z' };
  p.seed({ state: 'open', loopStep: null, reviewRound: 1, suiteProvenance: { verify: stale, postMerge: stale } });
  const seen = [];
  const run = p.b.f.m._runTicketSuite;
  p.b.f.m._runTicketSuite = function (...args) { seen.push(p.b.f.one().suiteProvenance); return run.apply(this, args); };
  const loops = [];
  const loop = p.b.f.m._runTicketLoop;
  p.b.f.m._runTicketLoop = function (...args) { const r = loop.apply(this, args); loops.push(r); return r; };
  await p.b.f.m._taskDone(p.b.f.seat('team-hand'), p.b.f.team, { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed it' }, () => {});
  assert.strictEqual(loops.length, 1, 'ENTER: the done started the loop');
  await loops[0];
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(seen, [{ verify: null, postMerge: null }]);
  const got = p.b.f.one().suiteProvenance;
  assert.deepStrictEqual({ verify: { ...got.verify, at: typeof got.verify.at, jobId: typeof got.verify.jobId }, postMerge: got.postMerge }, {
    verify: {
      at: 'string', decidedBy: 'box', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: BOX_TREE,
      runner: 'runner-1', jobId: 'string', definitionHash: BOX_HASH, image: `sha256:${'e'.repeat(64)}`, fallback: null, fallbackCode: null, fallbackClass: null,
    },
    postMerge: null,
  });
});

const HOLD_ROWS = [
  ['runner-unreachable', 'runner unreachable', 'transient', 'runner runner-1 is not a known peer',
    '[ticket t1 HELD] the box did not decide (runner unreachable): runner runner-1 is not a known peer. Not run on the home suite (fallback:hold).\n'
    + 'It retries by itself, queueing on the runner in turn behind jobs already there, up to 6 times within 60 min, then stays held and tells you; to retry now, [agent:task verify t1].'],
  ['no-share', 'no share', 'deterministic', 'runner has no share assets@v1',
    '[ticket t1 HELD] the box did not decide (no share): runner has no share assets@v1. Not run on the home suite (fallback:hold).\n'
    + 'This will not clear by itself: fix the cause (no share), then [agent:task verify t1].'],
  ['queue-budget', 'queue budget', 'budget', 'the job did not start within the 300000ms queue budget (cancelled)',
    '[ticket t1 HELD] the box did not decide (queue budget): the job did not start within the 300000ms queue budget (cancelled). Not run on the home suite (fallback:hold).\n'
    + 'It retries by itself, queueing on the runner in turn behind jobs already there, up to 6 times within 60 min, then stays held and tells you; to retry now, [agent:task verify t1].'],
  ['outcome-unknown', 'outcome unknown', 'unknown', 'cancelled on runner',
    '[ticket t1 HELD] the box did not decide (outcome unknown): cancelled on runner. Not run on the home suite (fallback:hold).\n'
    + 'This will not clear by itself: fix the cause (outcome unknown), then [agent:task verify t1].'],
];

for (const [code, reason, cls, why, notice] of HOLD_ROWS) {
  test(`t2380: under fallback:hold an undecided box (${code}) holds the verify at verify: box with no home run, no reviewer and one ${cls} notice from _notifyBoxHold`, async () => {
    const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
    p.b.f.m._boxDecide = undecided(code, why);
    p.seed();
    await p.loop();
    const t = p.b.f.one();
    assert.deepStrictEqual(p.b.events, [], 'no home suite was spawned');
    assert.strictEqual(p.b.f.created.length, 0, 'no reviewer');
    assert.deepStrictEqual([t.state, t.loopStep], ['done', 'verify']);
    assert.deepStrictEqual({ ...t.verifyHold, at: typeof t.verifyHold.at }, {
      step: 'verify: box', at: 'number', evidence: `${reason}: ${why}`, recovery: 'box', code, class: cls,
    });
    assert.deepStrictEqual(maskAt(t.suiteProvenance.verify), {
      at: 'string', decidedBy: null, outcome: 'held', totals: null, treeHash: null, runner: null, jobId: null,
      definitionHash: null, image: null, fallback: reason, fallbackCode: code, fallbackClass: cls,
    });
    assert.deepStrictEqual(heldNotes(p.b.f), [notice]);
    assert.deepStrictEqual(p.b.f.gated.filter((g) => g.target !== 'lead'), [], 'the hand is not told to rework');
    assert.strictEqual(p.b.f.esc().length, 0, 'no escalation beside the notice');
  });
}

test('t2380: a hold through the real _boxDecide carries the fall why-text into the notice and the verifyHold evidence', async () => {
  const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
  p.b.f.m._runnerPeerStatus = () => null;
  p.seed();
  await p.loop();
  const t = p.b.f.one();
  assert.deepStrictEqual(p.b.events, [], 'no home suite was spawned');
  assert.deepStrictEqual({ ...t.verifyHold, at: typeof t.verifyHold.at }, {
    step: 'verify: box', at: 'number', evidence: 'runner unreachable: runner runner-1 is not a known peer',
    recovery: 'box', code: 'runner-unreachable', class: 'transient',
  });
  assert.deepStrictEqual(heldNotes(p.b.f), [
    '[ticket t1 HELD] the box did not decide (runner unreachable): runner runner-1 is not a known peer. Not run on the home suite (fallback:hold).\n'
    + 'It retries by itself, queueing on the runner in turn behind jobs already there, up to 6 times within 60 min, then stays held and tells you; to retry now, [agent:task verify t1].',
  ]);
});

test('t2380: the same undecided box under fallback:home runs the home suite and holds nothing', async () => {
  const p = provenanceLoop({ testRunner: GATE_ON, box: true });
  p.b.f.m._boxDecide = undecided('runner-unreachable', 'gone');
  p.seed();
  await p.loop();
  assert.deepStrictEqual(p.b.events, ['spawn']);
  assert.strictEqual(p.b.f.created.length, 1, 'the reviewer was spawned');
  assert.strictEqual(p.b.f.one().verifyHold, undefined);
  assert.deepStrictEqual(heldNotes(p.b.f), []);
});

for (const [kind, spawned, want] of [
  ['post-merge', [], [true, false, false, null, 'runner-undecided']],
  ['staging-check', ['spawn'], [undefined, true, true, 'home', undefined]],
]) {
  test(`t2951: _homeStop — a ${kind} run under fallback:hold with an undecided box ${spawned.length ? 'still falls back to the home suite' : 'is held and starts no home suite'}`, async () => {
    const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
    p.b.f.m._boxDecide = undecided('runner-unreachable', 'gone');
    const out = await p.b.f.m._runTicketSuite(p.b.f.team, p.b.f.one(), null, { merge: true, ...(kind === 'staging-check' ? { kind } : {}) });
    assert.deepStrictEqual(p.b.events, spawned);
    assert.deepStrictEqual([out.held, out.ran, out.green, out.decidedBy, out.heldCode], want);
    assert.strictEqual(out.fallbackCode, 'runner-unreachable');
  });
}

test('t2380: a box run that completes red under fallback:hold is rejected as today, never held', async () => {
  const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
  p.b.holder.client = boxRemote('red', p.b.events).client;
  p.seed();
  await p.loop();
  const t = p.b.f.one();
  assert.deepStrictEqual(p.b.events, ['post', 'post'], 'ENTER: both runs were decided by the box');
  assert.deepStrictEqual([t.state, t.verifyHold], ['open', undefined]);
  assert.deepStrictEqual(heldNotes(p.b.f), []);
});

test('t2380: [agent:task verify] (_releaseBoxHold) re-enters a box-held ticket once and passes on a now-deciding box', async () => {
  const h = heldLoop();
  h.p.seed();
  await h.p.loop();
  assert.strictEqual(h.p.b.f.one().verifyHold.step, 'verify: box', 'ENTER: the ticket is held');
  delete h.p.b.f.m._boxDecide;
  h.verify('lead');
  h.verify('lead');
  assert.strictEqual(h.loops.length, 2, 'the seeded run and one re-verify: a second intent in the same tick starts no second run');
  assert.deepStrictEqual(h.replies, [
    'ticket t1 re-verifying (was held at "verify: box")',
    'error: ticket t1 is already verifying — only a ticket held at "verify: box" can be re-verified',
  ]);
  await h.loops[1];
  await new Promise((r) => setImmediate(r));
  const t = h.p.b.f.one();
  assert.strictEqual(t.verifyHold, undefined);
  assert.strictEqual(t.suiteProvenance.verify.decidedBy, 'box');
  assert.strictEqual(h.p.b.f.created.length, 1, 'the reviewer was spawned');
  assert.deepStrictEqual(h.p.b.events, ['post'], 'the retry went to the box, not home');
});

test('t2380: [agent:task verify] (_boxHeld) is refused for a non-held ticket and for a non-lead, and a second failure holds again with a fresh notice', async () => {
  const h = heldLoop();
  h.p.seed({ state: 'open', loopStep: null });
  h.verify('lead');
  assert.deepStrictEqual(h.replies.splice(0), ['error: ticket t1 is open — only a ticket held at "verify: box" can be re-verified']);
  h.p.seed({ verifyHold: { step: 'verify: diff', at: 1, evidence: 'e', recovery: 'infra' } });
  h.verify('lead');
  assert.match(h.replies.splice(0)[0], /^error: ticket t1 is held at "verify: diff", not "verify: box"\. This is not something the branch can fix/);
  assert.strictEqual(h.loops.length, 0, 'no run for another hold');
  h.p.seed();
  await h.p.loop();
  h.verify('team-hand');
  assert.deepStrictEqual(h.replies.splice(0), ['error: only the team lead (lead) can re-verify a ticket']);
  assert.strictEqual(h.loops.length, 1, 'ENTER: only the seeded loop ran');
  h.verify('lead');
  await h.loops[1];
  assert.strictEqual(h.p.b.f.one().verifyHold.step, 'verify: box');
  assert.strictEqual(heldNotes(h.p.b.f).length, 2, 'one notice per hold');
  assert.deepStrictEqual(h.p.b.events, [], 'no home suite either time');
});

test('t2380: a ticket held at verify: box stays held across a restart and is not re-run', async () => {
  const h = heldLoop();
  h.p.seed();
  await h.p.loop();
  const before = h.p.b.f.one().verifyHold;
  assert.strictEqual(before.step, 'verify: box', 'ENTER: the ticket is held');
  h.p.b.f.m._verifyLooped = new Set();
  h.p.b.f.m._resumeOrphanedVerify(h.p.b.f.team);
  assert.strictEqual(h.loops.length, 1, 'no resume');
  assert.deepStrictEqual(h.p.b.f.one().verifyHold, before);
});

for (const [gate, line] of [
  [GATE_HOLD, 'ticket t1: verify box run did not decide (runner unreachable) — runner runner-1 is not a known peer; the ticket is held (fallback:hold)'],
  [GATE_ON, 'ticket t1: verify box run did not decide (runner unreachable) — runner runner-1 is not a known peer; running the suite here'],
]) {
  test(`t2382: _boxDecide's fall logs the exact line under fallback:${gate.fallback || 'home'}`, async () => {
    const p = provenanceLoop({ testRunner: gate, box: true });
    p.b.f.m._runnerPeerStatus = () => null;
    p.seed();
    await p.loop();
    assert.deepStrictEqual(p.b.f.logs.filter((l) => l.level === 'warn' && /box run did not decide/.test(l.msg)).map((l) => l.msg), [line]);
  });
}

test('t2382: a fallback after the box job was submitted keeps its job id in suiteProvenance; a pre-submit one stores null', async () => {
  const b = boxLoop(null, { extraDeps: { boxDecideGuardMs: 0 } });
  const r = boxRemote('green', b.events);
  b.holder.client = {
    ...r.client,
    run: (o) => { o.onJob({ jobId: 'job-late', attempt: 1 }); return new Promise(() => {}); },
    cancel: async () => ({ ok: true }),
  };
  b.f.team.testRunner = GATE_ON;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  require('../team-box').writeBox(b.f.team.dir, BOX_DEF);
  const late = await b.f.m._runTicketSuite(b.f.team, b.f.one());
  assert.deepStrictEqual([late.decidedBy, late.fallbackCode], ['home', 'run-budget'], 'ENTER: the run fell back after submit');
  assert.strictEqual(b.f.m._suiteProvenance(late).jobId, 'job-late');
  b.f.m._runnerPeerStatus = () => null;
  const pre = await b.f.m._runTicketSuite(b.f.team, b.f.one());
  assert.deepStrictEqual([pre.decidedBy, pre.fallbackCode], ['home', 'runner-unreachable'], 'ENTER: the run fell back before submit');
  assert.strictEqual(b.f.m._suiteProvenance(pre).jobId, null);
});

test('t2382: a held verify writes one compare row with decidedBy null, held true and the fallback code', async () => {
  const p = provenanceLoop({ testRunner: GATE_HOLD, box: true });
  p.b.f.m._runnerPeerStatus = () => null;
  p.seed();
  await p.loop();
  assert.strictEqual(p.b.f.one().verifyHold.step, 'verify: box', 'ENTER: the ticket is held');
  assert.deepStrictEqual(p.remote.rows().map((r) => [r.decidedBy, r.held, r.fallback, r.fallbackCode]), [[null, true, 'runner unreachable', 'runner-unreachable']]);
});
