'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient, localHalf, failingNames, failingKey, agreement } = require('../suite-client');

const TREE = 'a'.repeat(40);
const TREE2 = 'd'.repeat(40);
const HEAD = 'b'.repeat(40);

const GREEN = 'TOTALS: 5 pass, 0 fail, 5 tests\n';
const RED_A = ' ✖ alpha (1.5ms)\nTOTALS: 4 pass, 1 fail, 5 tests\n';
const RED_B = ' ✖ beta (2ms)\nTOTALS: 4 pass, 1 fail, 5 tests\n';
const COUNT_OFF = 'TOTALS: 6 pass, 0 fail, 6 tests\n';

const turns = async (n = 50) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };

function remoteConn({ stdout = GREEN, stderr = '', code = 0, refuse = false, holds = {}, box, stamp, reason = null } = {}) {
  const calls = [];
  const bodies = [];
  const conn = {
    suiteAsk: async (method, p, body) => {
      calls.push(`${method} ${p.split('?')[0]}`);
      if (p === '/api/suite/info') return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k1' }, ...(box !== undefined ? { box } : {}) } };
      if (method === 'POST') bodies.push(body);
      if (method === 'POST') return refuse ? { status: 200, body: { ok: false, error: 'nope' } } : { status: 200, body: { ok: true, state: 'queued' } };
      if (method === 'DELETE') return { status: 200, body: { ok: true } };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? stdout : p.includes('stream=stderr') ? stderr : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      if (holds[id]) await holds[id];
      return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: holds.tree ? holds.tree(id) : TREE, exit: { code, signal: null }, reason, queueMs: 3, setupMs: 1, runMs: 40, out: {}, ...(stamp ? { env: stamp } : {}) }] } };
    },
  };
  return { calls, conn, bodies };
}

function shadowClient(conn, { trees = [TREE] } = {}) {
  const compareFile = path.join(mkTmpRoot('suite-shadow-'), 'logs', 'suite-compare.jsonl');
  let n = 0;
  let snaps = 0;
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => (id === 'p1' ? conn : null) }),
    compareFile,
    now: () => 1000,
    randomUUID: () => `run-${(n += 1)}`, platform: 'darwin', arch: 'arm64',
    snapshot: {
      snapshotTree: async () => ({ treeHash: trees[Math.min((snaps += 1) - 1, trees.length - 1)], head: HEAD, headTree: TREE }),
      releaseSnapshot: () => {},
    },
    sleep: async () => {},
  });
  const records = () => (fs.existsSync(compareFile) ? fs.readFileSync(compareFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { client, compareFile, records };
}

const OPTS = { peer: 'p1', name: 'runner-1', tree: '/w', kind: 'verify', team: 'tm', ticket: 't1' };

const DARWIN = { os: 'darwin', arch: 'arm64' };
const UNSTAMPED = { os: null, arch: null, isolation: null, imageId: null, definitionHash: null };
const REMOTE = (over) => ({ outcome: 'pass', reason: null, pass: 5, fail: 0, tests: 5, failing: [], slow: [], jobId: 'run-1', queueMs: 3, runMs: 40, ...over });
const LOCAL = (over) => ({ outcome: 'pass', pass: 5, fail: 0, tests: 5, failing: [], slow: [], durationMs: 70, ...over });
const RECORD = (local, remote, [agree, outcomeAgree, countsAgree, failingAgree]) => ({
  at: '1970-01-01T00:00:01.000Z', team: 'tm', kind: 'verify', ticket: 't1', treeHash: TREE, sha: HEAD, envKey: 'k1', wire: 'push', localEnv: DARWIN, remoteEnv: UNSTAMPED, local, remote, agree, outcomeAgree, countsAgree, failingAgree,
});

const RECORD_ROWS = [
  ['an agreeing pair', { stdout: GREEN }, { code: 0, stdout: GREEN },
    RECORD(LOCAL(), REMOTE(), [true, true, true, true])],
  ['a count mismatch', { stdout: COUNT_OFF }, { code: 0, stdout: GREEN },
    RECORD(LOCAL(), REMOTE({ pass: 6, tests: 6 }), [false, true, false, true])],
  ['a failing-name mismatch', { stdout: RED_B, code: 1 }, { code: 1, stdout: RED_A },
    RECORD(LOCAL({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }), REMOTE({ outcome: 'fail', pass: 4, fail: 1, failing: ['beta'] }), [false, true, true, false])],
  ['a remote unknown', { refuse: true }, { code: 0, stdout: GREEN },
    RECORD(LOCAL(), REMOTE({ outcome: 'unknown', reason: 'runner refused the job: nope', pass: null, fail: null, tests: null, queueMs: null, runMs: null }), [false, null, null, null])],
  ['three failures neither runner named', { stdout: 'TOTALS: 2 pass, 3 fail, 5 tests\n', code: 1 }, { code: 1, stdout: 'TOTALS: 2 pass, 3 fail, 5 tests\n' },
    { ...RECORD(LOCAL({ outcome: 'fail', pass: 2, fail: 3 }), REMOTE({ outcome: 'fail', pass: 2, fail: 3 }), [true, true, true, null]), names: 'unknown' }],
  ['one failure named locally and unnamed remotely', { stdout: 'TOTALS: 4 pass, 1 fail, 5 tests\n', code: 1 }, { code: 1, stdout: RED_A },
    { ...RECORD(LOCAL({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }), REMOTE({ outcome: 'fail', pass: 4, fail: 1 }), [true, true, true, null]), names: 'unknown' }],
];

for (const [name, remote, local, want] of RECORD_ROWS) {
  test(`shadow: the comparison record for ${name}`, async () => {
    const { conn } = remoteConn(remote);
    const f = shadowClient(conn);
    const h = await f.client.shadow(OPTS);
    await turns();
    assert.deepStrictEqual(f.records(), [], 'nothing is written before the local half lands');
    h.local(localHalf({ ...local, stderr: '', durationMs: 70 }));
    assert.deepStrictEqual(f.records(), [want]);
  });
}

const AGREEMENT_ROWS = [
  ['pass 452/0/452 vs pass 426/0/426',
    LOCAL({ pass: 452, fail: 0, tests: 452 }), REMOTE({ pass: 426, fail: 0, tests: 426 }),
    { agree: false, outcomeAgree: true, countsAgree: false, failingAgree: true }],
  ['pass vs fail with one failing name',
    LOCAL(), REMOTE({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }),
    { agree: false, outcomeAgree: false, countsAgree: false, failingAgree: false }],
  ['fail vs fail, same counts, same single failing name',
    LOCAL({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }), REMOTE({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }),
    { agree: true, outcomeAgree: true, countsAgree: true, failingAgree: true }],
  ['fail vs fail, same counts, different failing names',
    LOCAL({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }), REMOTE({ outcome: 'fail', pass: 4, fail: 1, failing: ['beta'] }),
    { agree: false, outcomeAgree: true, countsAgree: true, failingAgree: false }],
  ['a local timeout with no totals vs a pass',
    LOCAL({ outcome: 'timeout', pass: null, fail: null, tests: null }), REMOTE(),
    { agree: false, outcomeAgree: null, countsAgree: null, failingAgree: null }],
];

for (const [name, local, remote, want] of AGREEMENT_ROWS) {
  test(`agreement: ${name}`, () => {
    const { agree, outcomeAgree, countsAgree, failingAgree } = agreement(local, remote);
    assert.deepStrictEqual({ agree, outcomeAgree, countsAgree, failingAgree }, want);
  });
}

test('t2461: the job body of a shadow run carries shadow: true and that of a plain run does not', async () => {
  const shadowConn = remoteConn();
  const h = await shadowClient(shadowConn.conn).client.shadow(OPTS);
  await turns();
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  const plainConn = remoteConn();
  await shadowClient(plainConn.conn).client.run(OPTS);
  assert.deepStrictEqual([shadowConn.bodies.length, plainConn.bodies.length], [1, 1], 'ENTER: both jobs were submitted');
  assert.deepStrictEqual([shadowConn.bodies[0].shadow, 'shadow' in plainConn.bodies[0]], [true, false]);
});

test('shadow: a runner that runs more tests than home writes outcomeAgree true and countsAgree false beside agree false', async () => {
  const { conn } = remoteConn({ stdout: 'TOTALS: 452 pass, 0 fail, 452 tests\n' });
  const f = shadowClient(conn);
  const h = await f.client.shadow(OPTS);
  await turns();
  h.local(localHalf({ code: 0, stdout: 'TOTALS: 426 pass, 0 fail, 426 tests\n', stderr: '', durationMs: 70 }));
  const [row] = f.records();
  assert.deepStrictEqual([row.agree, row.outcomeAgree, row.countsAgree, row.failingAgree], [false, true, false, true]);
});

test('tally: old rows without the split fields are read without throwing and counted from their halves', () => {
  const client = tallyFile([
    { team: 'tm', envKey: 'k1', agree: false, local: LOCAL({ pass: 452, tests: 452 }), remote: REMOTE({ pass: 426, tests: 426 }) },
    { team: 'tm', envKey: 'k1', agree: true, local: LOCAL(), remote: REMOTE() },
    { team: 'tm', envKey: 'k1', agree: false },
    { team: 'tm', envKey: 'k1', agree: false, local: null, remote: 'garbled' },
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 1, disagree: 3, outcomeAgreed: 2, sameCounts: 1, skipped: 0, oneSided: [], platforms: null,
  });
  assert.deepStrictEqual(client.decideTally({ team: 'tm' }), { box: 0, home: 0, held: 0, bypassed: 0, fallbacks: [], holds: [], runners: [] });
});

const FAIL_LINE_ROWS = [
  [' ✖ alpha (1.5ms)', 'alpha'],
  ['✖ beta gamma (12ms)', 'beta gamma'],
  ['not ok 3 - tap name', 'tap name'],
  ['    not ok 12 nested tap', 'nested tap'],
  ['not ok 4 - timed tap (7ms)', 'timed tap'],
  ['FAIL test/a.test.js :: does a thing', 'test/a.test.js :: does a thing'],
  ['  FAIL src/b.test.js (2.3 s)', 'src/b.test.js'],
  ['FAILED tests/c.py::test_x - AssertionError', 'tests/c.py::test_x - AssertionError'],
  ['FAIL: test_y (pkg.Case)', 'test_y (pkg.Case)'],
  ['  ✗ crossed name (40ms)', 'crossed name'],
  ['FAILED (11):', null],
  ['FAILED (failures=2)', null],
  ['# fail 3', null],
  ['ℹ fail 3', null],
  ['✖ failing tests:', null],
  ['failing tests:', null],
  ['not ok 5 - pending # TODO later', null],
  ['ok 6 - fine', null],
  ['     -> mariadb-install-db / mariadbd / mariadb not installed', null],
  ['TOTALS: 7870 pass, 11 fail, 7881 tests', null],
  ['FAILURES', null],
];

for (const [line, want] of FAIL_LINE_ROWS) {
  test(`failingNames: ${JSON.stringify(line)} names ${want === null ? 'nothing' : JSON.stringify(want)}`, () => {
    assert.deepStrictEqual(failingNames(line), want === null ? [] : [want]);
  });
}

test('failingNames: a FAIL line with its reason, the FAILED summary and TOTALS name exactly the failing test', () => {
  const stdout = [
    'FAIL test/v1-create-player.test.js :: throwaway mariadbd from db/schema.rb: create, refuse a second time, log in through v1, no pageList route is 500',
    '     -> mariadb-install-db / mariadbd / mariadb not installed',
    'FAILED (11):',
    'TOTALS: 7870 pass, 11 fail, 7881 tests',
  ].join('\n');
  assert.deepStrictEqual(failingNames(stdout), ['test/v1-create-player.test.js :: throwaway mariadbd from db/schema.rb: create, refuse a second time, log in through v1, no pageList route is 500']);
});

test('failingNames: a repeated name is kept once and the list stops at 200', () => {
  const lines = ['FAIL dup', 'FAIL dup', ...Array.from({ length: 250 }, (_, i) => `FAIL n${i}`)];
  const names = failingNames(lines.join('\n'));
  assert.strictEqual(names.length, 200);
  assert.deepStrictEqual(names.slice(0, 3), ['dup', 'n0', 'n1']);
  assert.strictEqual(names[199], 'n198');
});

const SLOW_RED_STDOUT = [
  '..X..X..',
  'Failed tests:',
  '',
  '✖ alpha (1.5ms)',
  '  AssertionError: red',
  '✖ beta (2ms)',
  '  AssertionError: red',
  '',
  'TOTALS: 6 pass, 2 fail, 8 tests',
  'SLOW: 8691ms gamma',
  'SLOW: 19409ms delta',
  'SLOW: 11858ms epsilon',
  'SLOW: inject the clock or constant through a seam, or list the test in test/slow-tests.json with the mechanism it waits on',
  '',
].join('\n');
const SLOW_RED_STDERR = ' ✖ gamma (8691ms)\n ✖ delta (19409ms)\n ✖ epsilon (11858ms)\n';
const TWO_RED_STDOUT = 'Failed tests:\n\n✖ alpha (1ms)\n✖ beta (3ms)\n\nTOTALS: 6 pass, 2 fail, 8 tests\n';

test('localHalf: failing takes only real failures; the slow-gate names land in slow', () => {
  const half = localHalf({ code: 1, stdout: SLOW_RED_STDOUT, stderr: SLOW_RED_STDERR, durationMs: 70 });
  assert.deepStrictEqual(half, LOCAL({ outcome: 'fail', pass: 6, fail: 2, tests: 8, failing: ['alpha', 'beta'], slow: ['gamma', 'delta', 'epsilon'] }));
});

test('shadow: a remote half whose slow gate fired agrees with a local half carrying the same two failures and no slow lines', async () => {
  const { conn } = remoteConn({ stdout: SLOW_RED_STDOUT, stderr: SLOW_RED_STDERR, code: 1 });
  const f = shadowClient(conn);
  const h = await f.client.shadow(OPTS);
  await turns();
  h.local(localHalf({ code: 1, stdout: TWO_RED_STDOUT, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records(), [RECORD(
    LOCAL({ outcome: 'fail', pass: 6, fail: 2, tests: 8, failing: ['alpha', 'beta'] }),
    REMOTE({ outcome: 'fail', pass: 6, fail: 2, tests: 8, failing: ['alpha', 'beta'], slow: ['gamma', 'delta', 'epsilon'] }),
    [true, true, true, true],
  )]);
});

test('shadow: a late result for a job superseded by a newer tree writes no record and cancels the stale job', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const { conn, calls } = remoteConn({ holds: { 'run-1': held, tree: (id) => (id === 'run-1' ? TREE : TREE2) } });
  const f = shadowClient(conn, { trees: [TREE, TREE2] });
  const first = await f.client.shadow(OPTS);
  first.local(localHalf({ code: 0, stdout: GREEN, durationMs: 70 }));
  await turns();
  const second = await f.client.shadow(OPTS);
  second.local(localHalf({ code: 0, stdout: GREEN, durationMs: 70 }));
  await turns();
  assert.deepStrictEqual(f.records().map((r) => [r.treeHash, r.remote.jobId]), [[TREE2, 'run-2']], 'ENTER: the newer job wrote its record');
  release();
  await turns();
  assert.deepStrictEqual(f.records().map((r) => [r.treeHash, r.remote.jobId]), [[TREE2, 'run-2']]);
  assert.ok(calls.includes('DELETE /api/suite/jobs/run-1'), calls.join('\n'));
});

test('shadow: a comparison write failure changes nothing else', async () => {
  const { conn } = remoteConn();
  const f = shadowClient(conn);
  fs.mkdirSync(f.compareFile, { recursive: true });
  const h = await f.client.shadow(OPTS);
  await turns();
  assert.doesNotThrow(() => h.local(localHalf({ code: 0, stdout: GREEN, durationMs: 70 })));
});

function tallyFile(lines) {
  const file = path.join(mkTmpRoot('suite-tally-'), 'suite-compare.jsonl');
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return createSuiteClient({ getPeerManager: () => null, compareFile: file });
}

const rec = (envKey, agree, localFailing, remoteFailing, team = 'tm') => ({
  team, envKey, agree,
  local: { outcome: localFailing.length ? 'fail' : 'pass', failing: localFailing },
  remote: { outcome: remoteFailing.length ? 'fail' : 'pass', failing: remoteFailing },
});

test('tally: counts agreements and one-sided failing names under one env key; another key or team is not counted', () => {
  const client = tallyFile([
    rec('k1', true, [], []),
    rec('k1', false, [], ['net test']),
    rec('k1', false, ['x'], ['net test', 'x']),
    rec('k0', false, [], ['old']),
    rec('k1', false, [], ['other team'], 'tm2'),
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 1, disagree: 2, outcomeAgreed: 2, sameCounts: 0, skipped: 0, oneSided: [{ side: 'remote', name: 'net test', count: 2 }], platforms: null,
  });
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k2' }), { envKey: 'k2', agree: 0, disagree: 0, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [], platforms: null });
});

test('t2382: decided() writes a held row with decidedBy null, held true and the fallback code', () => {
  const file = path.join(mkTmpRoot('suite-held-'), 'suite-compare.jsonl');
  const client = createSuiteClient({ getPeerManager: () => null, compareFile: file });
  client.decided({ team: 'tm', kind: 'verify', ticket: 't1', decidedBy: null, held: true, fallback: 'no share', fallbackCode: 'no-share' });
  const [row] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual([row.decidedBy, row.held, row.fallback, row.fallbackCode, row.agree], [null, true, 'no share', 'no-share', null]);
});

test('t2382: a held row is counted only as held — not as a box decision, a home fallback or an agree/disagree row', () => {
  const held = { ...rec('k1', false, [], ['x']), kind: 'verify', decidedBy: null, held: true, fallback: 'no share', fallbackCode: 'no-share' };
  const client = tallyFile([
    rec('k1', true, [], []),
    { team: 'tm', kind: 'verify', decidedBy: 'box', fallback: null },
    held,
    { team: 'tm', kind: 'verify', decidedBy: 'home', fallback: 'queue budget' },
    { ...held, fallback: 'runner unreachable', fallbackCode: 'runner-unreachable' },
    held,
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 1, disagree: 0, outcomeAgreed: 1, sameCounts: 0, skipped: 0, oneSided: [], platforms: null,
  });
  assert.deepStrictEqual(client.decideTally({ team: 'tm' }), {
    box: 1, home: 1, held: 3, bypassed: 0, fallbacks: [{ reason: 'queue budget', count: 1 }],
    holds: [{ reason: 'no share', count: 2 }, { reason: 'runner unreachable', count: 1 }], runners: [],
  });
});

test('tally: a row whose failing names are unknown counts as agreement and contributes no one-sided names', () => {
  const client = tallyFile([
    { ...rec('k1', true, ['alpha'], []), names: 'unknown' },
    rec('k1', false, [], ['net test']),
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 1, disagree: 1, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [{ side: 'remote', name: 'net test', count: 1 }], platforms: null,
  });
});

const FAILING_KEY_ROWS = [
  ['duration at the end', 'FAIL ground-scan.test.mjs (--input-type can only be used with string input, 1.3 s)', 'ground-scan.test.mjs (--input-type can only be used with string input, <duration>)'],
  ['duration at the end, other side', 'FAIL ground-scan.test.mjs (--input-type can only be used with string input, 1.8 s)', 'ground-scan.test.mjs (--input-type can only be used with string input, <duration>)'],
  ['duration mid-line', 'FAIL ground-scan.test.mjs (string input, 1.3 s) exit code 1', 'ground-scan.test.mjs (string input, <duration>) exit code 1'],
  ['a bare parenthesised duration mid-line stays', 'FAIL handles (5ms) timeouts', 'handles (5ms) timeouts'],
  ['a fractional duration in the title stays', '✖ waits 0.5s before retry (12ms)', 'waits 0.5s before retry'],
  ['a URL route in the title stays', 'FAIL GET /api/tests/list', 'GET /api/tests/list'],
  ['a one-segment path prefix stays', 'FAIL serves /static/src/app.js', 'serves /static/src/app.js'],
  ['home tree path', 'not ok 4 - /Users/bogdan/projects/app/test/ground-scan.test.mjs', 'test/ground-scan.test.mjs'],
  ['box path', 'not ok 4 - /work/tree/test/ground-scan.test.mjs', 'test/ground-scan.test.mjs'],
  ['file url path', '✗ file:///home/runner/app/src/b.test.js :: does a thing', 'src/b.test.js :: does a thing'],
  ['ANSI colour codes', '✗ \x1b[31mred name\x1b[39m  ', 'red name'],
  ['a whole-second duration in the name stays', 'FAIL a 2s window sees one ls-remote', 'a 2s window sees one ls-remote'],
  ['a digit in the name stays: case 1', 'FAIL case 1 of the matrix', 'case 1 of the matrix'],
  ['a digit in the name stays: case 2', 'FAIL case 2 of the matrix', 'case 2 of the matrix'],
  ['a relative path stays', 'FAIL refuses a .git file that points outside repoTop/.git/worktrees', 'refuses a .git file that points outside repoTop/.git/worktrees'],
];

for (const [name, line, want] of FAILING_KEY_ROWS) {
  test(`t2599: failingKey of a failure line: ${name}`, () => {
    const [raw] = failingNames(line);
    assert.ok(raw, 'ENTER: the line names a failing test');
    assert.strictEqual(failingKey(raw), want);
  });
}

const BOTH_FAIL = (failing) => ({ outcome: 'fail', pass: 4, fail: failing.length, tests: 4 + failing.length, failing });
const GROUND_LOCAL = 'ground-scan.test.mjs (--input-type can only be used with string input, 1.3 s)';
const GROUND_REMOTE = 'ground-scan.test.mjs (--input-type can only be used with string input, 1.8 s)';

test('t2599: both sides failing the same tests, worded with different durations, paths and colours, agree', () => {
  const local = LOCAL(BOTH_FAIL([GROUND_LOCAL, '/Users/bogdan/app/test/x.test.js', '\x1b[31mred\x1b[39m']));
  const remote = REMOTE(BOTH_FAIL([GROUND_REMOTE, '/work/tree/test/x.test.js', 'red']));
  const { agree, outcomeAgree, countsAgree, failingAgree } = agreement(local, remote);
  assert.deepStrictEqual({ agree, outcomeAgree, countsAgree, failingAgree }, { agree: true, outcomeAgree: true, countsAgree: true, failingAgree: true });
});

const DIFFERENT_TEST_PAIRS = [
  ['names that differ only by a digit', 'case 1 of the matrix', 'case 2 of the matrix'],
  ['titles that differ only by a fractional duration', 'waits 0.5s before retry', 'waits 1.5s before retry'],
  ['URL routes that differ only before tests/', 'GET /api/tests/list', 'GET /v2/tests/list'],
  ['paths that differ only in a one-segment prefix', 'serves /static/src/app.js', 'serves /public/src/app.js'],
  ['titles that differ only by a bare parenthesised duration', 'handles (0ms) timeouts', 'handles (5ms) timeouts'],
];

for (const [name, mine, theirs] of DIFFERENT_TEST_PAIRS) {
  test(`t2599: both sides failing ${name} stay different`, () => {
    const { agree, failingAgree } = agreement(LOCAL(BOTH_FAIL([mine])), REMOTE(BOTH_FAIL([theirs])));
    assert.deepStrictEqual({ agree, failingAgree }, { agree: false, failingAgree: false });
  });
}

test('t2599: two raw names on one side that normalise alike are kept apart', () => {
  const { agree } = agreement(
    LOCAL(BOTH_FAIL(['/a/pkg1/test/x.test.js', '/a/pkg2/test/x.test.js'])),
    REMOTE(BOTH_FAIL(['/b/r/test/x.test.js', '/c/r/test/x.test.js'])),
  );
  assert.strictEqual(agree, false);
});

test('t2599: tally of a stored old-shape both-fail record whose names differ only in wording counts agreement and no one-sided name', () => {
  const client = tallyFile([
    { team: 'tm', envKey: 'k1', agree: false, outcomeAgree: true, countsAgree: true, failingAgree: false, local: BOTH_FAIL([GROUND_LOCAL]), remote: BOTH_FAIL([GROUND_REMOTE]) },
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 1, disagree: 0, outcomeAgreed: 1, sameCounts: 1, skipped: 0, oneSided: [], platforms: null,
  });
});

test('t2599: tally keeps a stored disagreement whose names are unknown on one side and carry no names field', () => {
  const client = tallyFile([
    { team: 'tm', envKey: 'k1', agree: false, local: BOTH_FAIL([GROUND_LOCAL]), remote: { ...BOTH_FAIL([GROUND_REMOTE]), failing: [] } },
  ]);
  const t = client.tally({ team: 'tm', envKey: 'k1' });
  assert.deepStrictEqual([t.agree, t.disagree], [0, 1]);
});

test('t2599: tally of a both-fail record with different sets lists exactly the differing names, normalised', () => {
  const client = tallyFile([
    { team: 'tm', envKey: 'k1', agree: false, outcomeAgree: true, countsAgree: true, failingAgree: false,
      local: BOTH_FAIL([GROUND_LOCAL, 'alpha']), remote: BOTH_FAIL([GROUND_REMOTE, 'beta']) },
  ]);
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), {
    envKey: 'k1', agree: 0, disagree: 1, outcomeAgreed: 1, sameCounts: 1, skipped: 0,
    oneSided: [{ side: 'local', name: 'alpha', count: 1 }, { side: 'remote', name: 'beta', count: 1 }], platforms: null,
  });
});

test('t2599: a shadow comparison whose halves fail the same test with different durations is written agree true, keeping the raw names', async () => {
  const { conn } = remoteConn({ code: 1, stdout: `FAIL ${GROUND_REMOTE}\nTOTALS: 4 pass, 1 fail, 5 tests\n` });
  const f = shadowClient(conn);
  const h = await f.client.shadow(OPTS);
  await turns();
  h.local(localHalf({ code: 1, stdout: `FAIL ${GROUND_LOCAL}\nTOTALS: 4 pass, 1 fail, 5 tests\n`, durationMs: 70 }));
  const [row] = f.records();
  assert.deepStrictEqual([row.local.failing, row.remote.failing], [[GROUND_LOCAL], [GROUND_REMOTE]]);
  assert.deepStrictEqual([row.agree, row.failingAgree], [true, true]);
});

test('t2303: a detached skip row is written as its own kind and is counted as neither agreement nor disagreement', () => {
  const file = path.join(mkTmpRoot('suite-skip-'), 'suite-compare.jsonl');
  const client = createSuiteClient({ getPeerManager: () => null, compareFile: file, now: () => 1000 });
  fs.writeFileSync(file, `${JSON.stringify(rec('k1', true, [], []))}\n`);
  client.shadowSkip({ team: 'tm', kind: 'post-merge', ticket: 't1', runner: 'laptop', skipped: 'detached' });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines[1], {
    at: '1970-01-01T00:00:01.000Z', team: 'tm', kind: 'post-merge', ticket: 't1', wire: 'pull', runner: 'laptop', skipped: 'detached', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null,
  });
  assert.deepStrictEqual(client.tally({ team: 'tm' }), { envKey: 'k1', agree: 1, disagree: 0, outcomeAgreed: 1, sameCounts: 0, skipped: 0, oneSided: [], platforms: null });
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), { envKey: 'k1', agree: 1, disagree: 0, outcomeAgreed: 1, sameCounts: 0, skipped: 0, oneSided: [], platforms: null });
});

test('t2310: a remote half whose tree could not be sent writes a not-sent skip row and is not counted as disagree, after a counted disagreement', async () => {
  const red = remoteConn({ stdout: RED_A, code: 1 });
  let packing = false;
  let over = false;
  const conn = {
    suiteAsk: async (method, p, ...rest) => (packing && method === 'POST' && p === '/api/suite/jobs'
      ? { status: 200, body: { ok: true, state: 'awaiting-pack', have: [] } }
      : red.conn.suiteAsk(method, p, ...rest)),
  };
  const f = shadowClient(conn);
  const compareFile = f.compareFile;
  let n = 0;
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => (id === 'p1' ? conn : null) }),
    compareFile,
    now: () => 1000,
    randomUUID: () => `run-${(n += 1)}`, platform: 'darwin', arch: 'arm64',
    snapshot: {
      snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }),
      releaseSnapshot: () => {},
      buildPack: async () => { if (over) return { file: path.join(f.compareFile, '..', 'none.pack'), bytes: 99, over: true }; throw new Error('git pack-objects failed: stdout maxBuffer length exceeded'); },
    },
    sleep: async () => {},
  });
  const first = await client.shadow(OPTS);
  await turns();
  first.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records().map((r) => [r.agree, r.skipped]), [[false, undefined]], 'ENTER: a normal disagreement was written');
  assert.deepStrictEqual(client.tally({ team: 'tm' }), { envKey: 'k1', agree: 0, disagree: 1, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [{ side: 'remote', name: 'alpha', count: 1 }], platforms: { local: DARWIN, remote: UNSTAMPED } });
  packing = true;
  const second = await client.shadow(OPTS);
  await turns();
  second.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  const rows = f.records();
  assert.strictEqual(rows.length, 2);
  const { at, ...row } = rows[1];
  assert.deepStrictEqual(row, {
    team: 'tm', kind: 'verify', ticket: 't1', treeHash: TREE, sha: HEAD, envKey: 'k1', wire: 'push', localEnv: DARWIN, remoteEnv: UNSTAMPED, local: LOCAL(),
    remote: { outcome: 'unknown', reason: 'client error: git pack-objects failed: stdout maxBuffer length exceeded', pass: null, fail: null, tests: null, failing: [], slow: [], jobId: 'run-2', queueMs: null, runMs: null },
    skipped: 'not-sent', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null,
  });
  assert.deepStrictEqual(client.tally({ team: 'tm' }), { envKey: 'k1', agree: 0, disagree: 1, outcomeAgreed: 0, sameCounts: 0, skipped: 1, oneSided: [{ side: 'remote', name: 'alpha', count: 1 }], platforms: { local: DARWIN, remote: UNSTAMPED } });
  over = true;
  const third = await client.shadow(OPTS);
  await turns();
  third.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  const last = f.records()[2];
  assert.match(last.remote.reason, /^pack of 99 bytes exceeds the runner's /);
  assert.deepStrictEqual([last.remote.outcome, last.skipped, last.agree], ['unknown', 'not-sent', null]);
  assert.deepStrictEqual(client.tally({ team: 'tm' }).skipped, 2);
});

function pullShadowClient(desk) {
  const compareFile = path.join(mkTmpRoot('suite-shadow-pull-'), 'suite-compare.jsonl');
  let t = 1000;
  let n = 0;
  const client = createSuiteClient({
    getPeerManager: () => null,
    getSuiteDesk: () => ({ conn: (o) => (o === 'laptop' ? desk.conn : null), attached: (o) => o === 'laptop' && desk.attached }),
    compareFile,
    now: () => t, platform: 'darwin', arch: 'arm64',
    randomUUID: () => `run-${(n += 1)}`,
    snapshot: { snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }), releaseSnapshot: () => {} },
    sleep: async (ms) => { t += ms; },
  });
  const records = () => fs.readFileSync(compareFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map(({ at, ...r }) => r);
  return { client, records };
}

function detachingConn(desk, { backAfter = Infinity } = {}) {
  const base = remoteConn();
  let refused = 0;
  const conn = {
    suiteAsk: async (method, p, ...rest) => {
      if (!desk.attached) {
        base.calls.push(`${method} ${p.split('?')[0]} -> 503`);
        if ((refused += 1) >= backAfter) desk.attached = true;
        return { status: 503, body: null, error: 'runner laptop is not attached' };
      }
      if (refused && method === 'GET' && p.startsWith('/api/suite/jobs?')) {
        const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
        base.calls.push(`${method} /api/suite/jobs -> lease-expired`);
        return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: TREE, exit: { code: null, signal: 'SIGTERM' }, reason: 'lease-expired', queueMs: 3, setupMs: 1, runMs: 40, out: {} }] } };
      }
      const r = await base.conn.suiteAsk(method, p, ...rest);
      if (method === 'POST') desk.attached = false;
      return r;
    },
  };
  return { conn, calls: base.calls };
}

const PULL_OPTS = { peer: 'laptop', name: 'laptop', wire: 'pull', tree: '/w', kind: 'verify', team: 'tm', ticket: 't1', budgetMs: 60000 };
const PULL_ROW = (remote, [agree, outcomeAgree, countsAgree, failingAgree]) => ({ team: 'tm', kind: 'verify', ticket: 't1', treeHash: TREE, sha: HEAD, envKey: 'k1', wire: 'pull', localEnv: DARWIN, remoteEnv: UNSTAMPED, local: LOCAL(), remote, agree, outcomeAgree, countsAgree, failingAgree });

test('t2304: a pull runner that detaches mid-job writes one skip row naming the job, after an attached run wrote a normal row; the tally counts no disagreement', async () => {
  const desk = { attached: true, conn: remoteConn().conn };
  const f = pullShadowClient(desk);
  const first = await f.client.shadow(PULL_OPTS);
  await turns();
  first.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records(), [PULL_ROW(REMOTE(), [true, true, true, true])], 'ENTER: the attached runner wrote a normal row');
  const gone = detachingConn(desk);
  desk.conn = gone.conn;
  const second = await f.client.shadow(PULL_OPTS);
  await turns(400);
  second.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.ok(gone.calls.includes('GET /api/suite/jobs -> 503'), gone.calls.join('\n'));
  assert.deepStrictEqual(f.records(), [
    PULL_ROW(REMOTE(), [true, true, true, true]),
    { team: 'tm', kind: 'verify', ticket: 't1', wire: 'pull', runner: 'laptop', skipped: 'detached', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null, midJob: true, jobId: 'run-2' },
  ]);
  assert.deepStrictEqual(f.client.tally({ team: 'tm' }), { envKey: 'k1', agree: 1, disagree: 0, outcomeAgreed: 1, sameCounts: 1, skipped: 0, oneSided: [], platforms: { local: DARWIN, remote: UNSTAMPED } });
});

test('t2304: a pull runner that detaches past the 120 s lease and comes back with lease-expired before the deadline writes one skip row', async () => {
  const desk = { attached: true, conn: null };
  const back = detachingConn(desk, { backAfter: 9 });
  desk.conn = back.conn;
  const f = pullShadowClient(desk);
  const h = await f.client.shadow({ ...PULL_OPTS, budgetMs: 600000 });
  await turns(400);
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.strictEqual(back.calls.filter((c) => c.endsWith('-> 503')).length, 9, back.calls.join('\n'));
  assert.ok(back.calls.includes('GET /api/suite/jobs -> lease-expired'), `ENTER: the reattached runner answered lease-expired\n${back.calls.join('\n')}`);
  assert.deepStrictEqual(f.records(), [
    { team: 'tm', kind: 'verify', ticket: 't1', wire: 'pull', runner: 'laptop', skipped: 'detached', agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null, midJob: true, jobId: 'run-1' },
  ]);
  assert.deepStrictEqual(f.client.tally({ team: 'tm' }), { envKey: null, agree: 0, disagree: 0, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [], platforms: null });
});

test('t2304: an attached pull runner whose own 503 (offer closed) outlasts the budget writes a normal unknown row, not a skip row', async () => {
  const base = remoteConn();
  const calls = [];
  const conn = {
    suiteAsk: async (method, p, ...rest) => {
      if (method !== 'POST') return base.conn.suiteAsk(method, p, ...rest);
      calls.push('POST -> offer closed');
      return { status: 503, body: { ok: false, error: 'offer closed' }, error: null };
    },
  };
  const f = pullShadowClient({ attached: true, conn });
  const h = await f.client.shadow(PULL_OPTS);
  await turns(400);
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.ok(calls.length > 1, 'ENTER: the runner refused the submit with its own 503 more than once');
  assert.deepStrictEqual(f.records(), [PULL_ROW(REMOTE({ outcome: 'unknown', reason: 'runner unreachable', pass: null, fail: null, tests: null, queueMs: null, runMs: null }), [false, null, null, null])]);
});

test('t2304: an attached pull runner that answers unknown still writes a normal row', async () => {
  const desk = { attached: true, conn: remoteConn({ refuse: true }).conn };
  const f = pullShadowClient(desk);
  const h = await f.client.shadow(PULL_OPTS);
  await turns();
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records(), [PULL_ROW(REMOTE({ outcome: 'unknown', reason: 'runner refused the job: nope', pass: null, fail: null, tests: null, queueMs: null, runMs: null }), [false, null, null, null])]);
});

function runPair(conn, wire) {
  let n = 0;
  return createSuiteClient({
    getPeerManager: () => ({ get: (id) => (wire === 'push' && id === 'p1' ? conn : null) }),
    getSuiteDesk: () => ({ conn: (origin) => (wire === 'pull' && origin === 'laptop' ? conn : null) }),
    now: () => 1000,
    randomUUID: () => `run-${(n += 1)}`,
    snapshot: { snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }), releaseSnapshot: () => {} },
    sleep: async () => {},
  });
}

test('t2303: run over a desk conn returns what the push arm returns for the same answers, apart from wire and runner', async () => {
  const RUN = { tree: '/w', kind: 'verify', team: 'tm', ticket: 't1', name: 'runner' };
  const push = remoteConn({ stdout: RED_A, code: 1 });
  const pull = remoteConn({ stdout: RED_A, code: 1 });
  const a = await runPair(push.conn, 'push').run({ ...RUN, peer: 'p1' });
  const b = await runPair(pull.conn, 'pull').run({ ...RUN, peer: 'laptop', wire: 'pull' });
  assert.strictEqual(a.record.outcome, 'fail', 'ENTER: the push arm measured a red run');
  assert.deepStrictEqual([a.record.wire, a.record.runner, b.record.wire, b.record.runner], ['push', 'p1', 'pull', 'laptop']);
  assert.deepStrictEqual(pull.calls, push.calls);
  const strip = (out) => ({ ...out, record: { ...out.record, wire: '-', runner: '-' } });
  assert.deepStrictEqual(strip(b), strip(a));
});

const RESTART = { status: 404, body: { ok: false, error: 'runner session replaced', reason: 'runner-restart' }, error: null };

function restartConn(where, times) {
  const base = remoteConn();
  let left = times;
  const conn = {
    suiteAsk: async (method, p, ...rest) => {
      const hit = (where === 'info' && p === '/api/suite/info') || (where === 'submit' && method === 'POST')
        || (where === 'output' && p.includes('/output?'));
      if (hit && left > 0) {
        left -= 1;
        base.calls.push(`${method} ${p.split('?')[0]} -> restart`);
        return RESTART;
      }
      return base.conn.suiteAsk(method, p, ...rest);
    },
  };
  return { conn, calls: base.calls };
}

const RESTART_ROWS = [
  ['info, once', 'info', 1, { outcome: 'pass', reason: null, attempt: 2 }],
  ['info, twice', 'info', 2, { outcome: 'unknown', reason: 'runner restarted', attempt: 2 }],
  ['submit, once', 'submit', 1, { outcome: 'pass', reason: null, attempt: 2 }],
  ['submit, twice', 'submit', 2, { outcome: 'unknown', reason: 'runner restarted', attempt: 2 }],
  ['output read, once', 'output', 1, { outcome: 'pass', reason: null, attempt: 1 }],
  ['output read, twice', 'output', 2, { outcome: 'pass', reason: null, attempt: 1 }],
  ['output read, three times', 'output', 3, { outcome: 'pass', reason: null, attempt: 2 }],
];

function repollConn(polls, { code = 0, outputs = 0 } = {}) {
  const base = remoteConn({ code });
  const left = [...polls];
  let replace = outputs;
  const conn = {
    suiteAsk: async (method, p, ...rest) => {
      if (p.includes('/output?') && replace > 0) {
        replace -= 1;
        base.calls.push(`${method} ${p.split('?')[0]} -> restart`);
        return RESTART;
      }
      if (method === 'GET' && p.includes('ids=') && left.length) {
        const next = left.shift();
        if (next === RESTART) {
          base.calls.push(`${method} ${p.split('?')[0]} -> restart`);
          return RESTART;
        }
        const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
        base.calls.push(`${method} ${p.split('?')[0]}`);
        return { status: 200, body: { ok: true, jobs: [{ id, treeHash: TREE, exit: null, reason: null, ...next }] } };
      }
      return base.conn.suiteAsk(method, p, ...rest);
    },
  };
  return { conn, calls: base.calls };
}

const REPOLL_ROWS = [
  ['re-poll done exit 1', [RESTART], { code: 1 }, { outcome: 'fail', attempt: 1, submits: 1, deletes: 0 }],
  ['re-poll gone', [RESTART, { state: 'gone' }], {}, { outcome: 'pass', attempt: 2, submits: 2, deletes: 0 }],
  ['re-poll done with reason runner-restart', [RESTART, { state: 'done', reason: 'runner-restart' }], {}, { outcome: 'pass', attempt: 2, submits: 2, deletes: 0 }],
  ['re-poll queued then done', [RESTART, { state: 'queued' }], {}, { outcome: 'pass', attempt: 1, submits: 1, deletes: 0 }],
  ['output slice replaced once', [], { outputs: 1 }, { outcome: 'pass', attempt: 1, submits: 1, deletes: 0 }],
  ['poll replaced three times', [RESTART, RESTART, RESTART], {}, { outcome: 'pass', attempt: 2, submits: 2, deletes: 0 }],
];

for (const [name, polls, opts, want] of REPOLL_ROWS) {
  test(`a runner-restart answer on a submitted job is re-asked before resubmitting: ${name}`, async () => {
    const { conn, calls } = repollConn(polls, opts);
    const out = await runPair(conn, 'pull').run({ tree: '/w', kind: 'verify', team: 'tm', ticket: 't1', peer: 'laptop', wire: 'pull' });
    assert.ok(calls.some((c) => c.endsWith('-> restart')), 'ENTER: the desk answered runner-restart');
    const submits = calls.filter((c) => c === 'POST /api/suite/jobs').length;
    const deletes = calls.filter((c) => c.startsWith('DELETE')).length;
    assert.deepStrictEqual({ outcome: out.record.outcome, attempt: out.record.attempt, submits, deletes }, want, calls.join('\n'));
  });
}

for (const [name, where, times, want] of RESTART_ROWS) {
  test(`t2303: a runner-restart answer on ${name} ends ${want.outcome}${want.reason ? ` (${want.reason})` : ''} at attempt ${want.attempt}`, async () => {
    const { conn, calls } = restartConn(where, times);
    const out = await runPair(conn, 'pull').run({ tree: '/w', kind: 'verify', team: 'tm', ticket: 't1', peer: 'laptop', wire: 'pull' });
    assert.ok(calls.some((c) => c.endsWith('-> restart')), 'ENTER: the desk answered runner-restart');
    assert.deepStrictEqual({ outcome: out.record.outcome, reason: out.record.reason, attempt: out.record.attempt }, want);
  });
}

const IMAGE = `sha256:${'e'.repeat(64)}`;
const BOX_ENV = { platform: 'linux', arch: 'arm64', isolation: 'container', envKey: 'b0b0b0b0b0b0', box: { imageId: IMAGE } };
const READY = { state: 'ready', env: BOX_ENV };
const NATIVE_STAMP = { platform: 'linux', arch: 'arm64', isolation: 'none', envKey: 'k1' };

function boxClient(conn) {
  const compareFile = path.join(mkTmpRoot('suite-box-'), 'suite-compare.jsonl');
  let n = 0;
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => (id === 'p1' ? conn : null) }),
    compareFile, now: () => 1000, randomUUID: () => `run-${(n += 1)}`, platform: 'darwin', arch: 'arm64', sleep: async () => {},
    snapshot: {
      snapshotTree: async () => ({ repoKey: 'rk', snap: 's1', treeHash: TREE, indexTree: TREE, head: HEAD, headTree: TREE, branch: 'b', trunk: 'master', refs: [], candidates: [] }),
      releaseSnapshot: () => {},
    },
  });
  const records = () => fs.readFileSync(compareFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { client, records };
}

const SUBMIT = {
  id: 'run-1', attempt: 1, repoKey: 'rk', kind: 'verify', scope: 'full', team: 'tm', ticket: 't1', seat: null,
  snap: 's1', treeHash: TREE, indexTree: TREE, sha: HEAD, branch: 'b', trunk: 'master', refs: [], candidates: [],
  files: [], flags: {}, env: {}, setup: null, timeoutMs: null, full: false,
};

test('t2312: a box ask submits isolation:container; a native ask carries no isolation key', async () => {
  const boxed = remoteConn({ box: READY, stamp: BOX_ENV });
  const a = await boxClient(boxed.conn).client.run({ ...OPTS, box: true });
  assert.strictEqual(a.record.outcome, 'pass', 'ENTER: the box run passed');
  assert.deepStrictEqual(boxed.bodies, [{ ...SUBMIT, isolation: 'container' }]);
  const native = remoteConn({ box: READY, stamp: NATIVE_STAMP });
  const b = await boxClient(native.conn).client.run(OPTS);
  assert.strictEqual(b.record.outcome, 'pass', 'ENTER: the native run passed');
  assert.deepStrictEqual(native.bodies, [SUBMIT]);
});

const NOT_READY_ROWS = [
  ['info.box null', null, 'runner has no box: not configured'],
  ['no box key in info', undefined, 'runner has no box: not configured'],
  ['info.box unavailable', { state: 'unavailable', why: 'docker not found on PATH' }, 'runner has no box: docker not found on PATH'],
];

for (const [name, box, reason] of NOT_READY_ROWS) {
  test(`t2312: ${name} ends a box ask unknown and submits nothing, after a ready runner took one`, async () => {
    const ready = remoteConn({ box: READY, stamp: BOX_ENV });
    await boxClient(ready.conn).client.run({ ...OPTS, box: true });
    assert.strictEqual(ready.calls.filter((c) => c.startsWith('POST')).length, 1, 'ENTER: a ready runner got the box submit');
    const down = remoteConn({ box, stamp: BOX_ENV });
    const out = await boxClient(down.conn).client.run({ ...OPTS, box: true });
    assert.deepStrictEqual([out.record.outcome, out.record.reason], ['unknown', reason]);
    assert.strictEqual(down.calls.filter((c) => c.startsWith('POST')).length, 0, down.calls.join('\n'));
  });
}

const STAMP_ROWS = [
  ['a box ask stamped container', true, BOX_ENV, ['pass', null]],
  ['a native ask stamped none', false, NATIVE_STAMP, ['pass', null]],
  ['a box ask stamped none', true, NATIVE_STAMP, ['unknown', 'box mismatch: asked container, runner ran none; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
  ['a native ask stamped container', false, BOX_ENV, ['unknown', 'box mismatch: asked native, runner ran container; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
  ['a box ask with no stamp', true, undefined, ['unknown', 'box mismatch: asked container, runner ran unstamped; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
];

for (const [name, box, stamp, want] of STAMP_ROWS) {
  test(`t2312: the done stamp is checked against the ask: ${name}`, async () => {
    const { conn } = remoteConn({ box: READY, stamp });
    const out = await boxClient(conn).client.run({ ...OPTS, box });
    assert.deepStrictEqual([out.record.outcome, out.record.reason], want);
  });
}

const BOX_REMOTE_ENV = { os: 'linux', arch: 'arm64', isolation: 'container', imageId: IMAGE, definitionHash: null };
const BOX_ROW = (local, remote, [agree, outcomeAgree, countsAgree, failingAgree]) => ({
  at: '1970-01-01T00:00:01.000Z', team: 'tm', kind: 'verify', ticket: 't1', treeHash: TREE, sha: HEAD, envKey: 'b0b0b0b0b0b0', wire: 'push',
  localEnv: { os: 'darwin', arch: 'arm64' }, remoteEnv: BOX_REMOTE_ENV, local, remote, agree, outcomeAgree, countsAgree, failingAgree,
});

test('t2312: a darwin/arm64 lead against a linux/arm64 box writes both platforms; the disagreement is counted and labelled', async () => {
  const { conn } = remoteConn({ box: READY, stamp: BOX_ENV, stdout: RED_A, code: 1 });
  const f = boxClient(conn);
  const h = await f.client.shadow({ ...OPTS, box: true });
  await turns();
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records(), [BOX_ROW(LOCAL(), REMOTE({ outcome: 'fail', pass: 4, fail: 1, failing: ['alpha'] }), [false, false, false, false])]);
  assert.deepStrictEqual(f.client.tally({ team: 'tm' }), {
    envKey: 'b0b0b0b0b0b0', agree: 0, disagree: 1, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [{ side: 'remote', name: 'alpha', count: 1 }],
    platforms: { local: { os: 'darwin', arch: 'arm64' }, remote: BOX_REMOTE_ENV },
  });
});

test('t2312: a box-failed job reads unknown and counts as a disagreement, like any unknown', async () => {
  const { conn } = remoteConn({ box: READY, stamp: BOX_ENV, reason: 'box-failed', code: 125 });
  const f = boxClient(conn);
  const h = await f.client.shadow({ ...OPTS, box: true });
  await turns();
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records(), [BOX_ROW(LOCAL(), REMOTE({ outcome: 'unknown', reason: 'box-failed on runner; last output: TOTALS: 5 pass, 0 fail, 5 tests', pass: null, fail: null, tests: null }), [false, null, null, null])]);
  assert.deepStrictEqual(f.client.tally({ team: 'tm' }), {
    envKey: 'b0b0b0b0b0b0', agree: 0, disagree: 1, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [], platforms: { local: { os: 'darwin', arch: 'arm64' }, remote: BOX_REMOTE_ENV },
  });
});

const DEF_HASH = 'f'.repeat(64);
const DEF = { definitionHash: DEF_HASH, rev: 2, definition: 'FROM scratch\n' };
const NAMED_ENV = { ...BOX_ENV, box: { imageId: IMAGE, definitionHash: DEF_HASH, rev: 2 } };

for (const [name, infoBox] of [['ready', READY], ['null', null], ['unavailable', { state: 'unavailable', why: 'image eeeeeeeeeeee is not present on this runner' }]]) {
  test(`t2319: a named box ask submits the definition beside isolation:container with info.box ${name}`, async () => {
    const r = remoteConn({ box: infoBox, stamp: NAMED_ENV });
    const out = await boxClient(r.conn).client.run({ ...OPTS, box: DEF });
    assert.strictEqual(out.record.outcome, 'pass');
    assert.deepStrictEqual(r.bodies, [{
      ...SUBMIT, isolation: 'container',
      box: { definitionHash: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', rev: 2, definition: 'FROM scratch\n' },
    }]);
  });
}

const NAMED_STAMP_ROWS = [
  ['stamped with the asked hash', NAMED_ENV, ['pass', null]],
  ['stamped with another hash', { ...BOX_ENV, box: { imageId: `sha256:${'7'.repeat(64)}`, definitionHash: '0'.repeat(64), rev: 1 } }, ['unknown', 'box mismatch: asked box ffffffffffff, runner ran image 777777777777; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
  ['stamped by a runner that ignores box', BOX_ENV, ['unknown', 'box mismatch: asked box ffffffffffff, runner ran image eeeeeeeeeeee; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
  ['stamped with the default image', { ...BOX_ENV, box: { imageId: IMAGE, definitionHash: null, rev: null } }, ['unknown', 'box mismatch: asked box ffffffffffff, runner ran image eeeeeeeeeeee; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
  ['stamped native', NATIVE_STAMP, ['unknown', 'box mismatch: asked container, runner ran none; last output: TOTALS: 5 pass, 0 fail, 5 tests']],
];

for (const [name, stamp, want] of NAMED_STAMP_ROWS) {
  test(`t2319: a named box done stamp is checked against the asked hash: ${name}`, async () => {
    const { conn } = remoteConn({ box: READY, stamp });
    const out = await boxClient(conn).client.run({ ...OPTS, box: DEF });
    assert.deepStrictEqual([out.record.outcome, out.record.reason], want);
  });
}

test('t2319: the compare row of a named box carries its definition hash', async () => {
  const { conn } = remoteConn({ box: null, stamp: NAMED_ENV });
  const f = boxClient(conn);
  const h = await f.client.shadow({ ...OPTS, box: DEF });
  await turns();
  h.local(localHalf({ code: 0, stdout: GREEN, stderr: '', durationMs: 70 }));
  assert.deepStrictEqual(f.records().map((r) => r.remoteEnv), [
    { os: 'linux', arch: 'arm64', isolation: 'container', imageId: IMAGE, definitionHash: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' },
  ]);
});

test('t2319: a named box submit answered 503 box-unavailable ends at once with the runner\'s reason', async () => {
  const r = remoteConn({ box: null, stamp: NAMED_ENV });
  const posts = [];
  const inner = r.conn.suiteAsk;
  r.conn.suiteAsk = async (method, p, body) => {
    if (method !== 'POST') return inner(method, p, body);
    posts.push(p);
    return posts.length === 1
      ? { status: 503, body: { ok: false, status: 503, error: 'box unavailable: docker not found on PATH', code: 'box-unavailable' } }
      : inner(method, p, body);
  };
  const out = await boxClient(r.conn).client.run({ ...OPTS, box: DEF });
  assert.deepStrictEqual([posts, out.record.outcome, out.record.reason], [['/api/suite/jobs'], 'unknown', 'runner refused the job: box unavailable: docker not found on PATH']);
});

test('t2413: an append that would take the compare log past 5 MB rotates it to .1, and both tallies read the old rows and the new one', () => {
  const file = path.join(mkTmpRoot('suite-rotate-'), 'suite-compare.jsonl');
  const old = [rec('k1', true, [], []), { team: 'tm', kind: 'verify', decidedBy: 'box', fallback: null }];
  const oldText = `${old.map((l) => JSON.stringify(l)).join('\n')}\n`;
  const pad = `${'x'.repeat(5 * 1024 ** 2 - Buffer.byteLength(oldText) - 10)}\n`;
  fs.writeFileSync(file, oldText + pad);
  fs.writeFileSync(`${file}.1`, 'stale\n');
  const client = createSuiteClient({ getPeerManager: () => null, compareFile: file, now: () => 1000 });
  client.decided({ team: 'tm', kind: 'verify', ticket: 't9', decidedBy: 'home', fallback: 'queue budget' });
  assert.strictEqual(fs.readFileSync(`${file}.1`, 'utf8'), oldText + pad);
  const fresh = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(fresh.map((r) => [r.ticket, r.decidedBy]), [['t9', 'home']]);
  assert.deepStrictEqual(client.decideTally({ team: 'tm' }), { box: 1, home: 1, held: 0, bypassed: 0, fallbacks: [{ reason: 'queue budget', count: 1 }], holds: [], runners: [] });
  client.decided({ team: 'tm', kind: 'verify', ticket: 't10', decidedBy: null, box: { record: { env: { envKey: 'k1' } } } });
  assert.strictEqual(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2, 'under the cap the append does not rotate');
  assert.deepStrictEqual(client.tally({ team: 'tm', envKey: 'k1' }), { envKey: 'k1', agree: 1, disagree: 1, outcomeAgreed: 1, sameCounts: 0, skipped: 0, oneSided: [], platforms: null });
});

test('t2483: the ledger row of a run on an owner-customised box carries its fingerprint and label, never a raw option', () => {
  const file = path.join(mkTmpRoot('suite-custom-'), 'suite-compare.jsonl');
  const client = createSuiteClient({ getPeerManager: () => null, compareFile: file });
  const env = { platform: 'linux', arch: 'x64', isolation: 'container', envKey: 'k1', box: { imageId: 'sha256:x', definitionHash: null, custom: { fingerprint: '64c1563c2aa1', label: 'gpu', args: ['--env=SECRET_TOKEN=zzz'] } } };
  client.decided({ team: 'tm', kind: 'verify', ticket: 't1', decidedBy: 'box', box: { record: { env, treeHash: 'h', sha: 's' } } });
  const text = fs.readFileSync(file, 'utf8');
  const [row] = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(row.remoteEnv, { os: 'linux', arch: 'x64', isolation: 'container', imageId: 'sha256:x', definitionHash: null, custom: { fingerprint: '64c1563c2aa1', label: 'gpu' } });
  assert.ok(!text.includes('SECRET_TOKEN'), text);
});

test('t2483: a box-args-failed job reads as a runner problem naming the label, classed like a box build failure and never retried', () => {
  const { boxVerdict, FALLBACK_CODES } = require('../suite-client');
  const unknown = 'the runner owner\'s box options failed to start the box (card-a)';
  assert.deepStrictEqual(boxVerdict({ unknown, record: {} }, null), { fallback: 'box options', fallbackCode: 'box-args-failed', fallbackClass: 'deterministic' });
  assert.deepStrictEqual(FALLBACK_CODES['box-args-failed'], { reason: 'box options', class: 'deterministic', retry: false });
});

test('t2483: a box-args-failed job reads unknown with the label, never the options', async () => {
  const stamp = { ...BOX_ENV, box: { ...BOX_ENV.box, custom: { fingerprint: '64c1563c2aa1', label: 'card-a' } } };
  const r = remoteConn({ box: READY, stamp, reason: 'box-args-failed', code: 125 });
  const out = await boxClient(r.conn).client.run({ ...OPTS, box: true });
  assert.strictEqual(out.unknown, 'the runner owner\'s box options failed to start the box (card-a); last output: TOTALS: 5 pass, 0 fail, 5 tests');
  assert.strictEqual(require('../suite-client').boxVerdict(out, null).fallbackCode, 'box-args-failed');
});
