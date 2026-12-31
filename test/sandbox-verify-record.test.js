'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { scratchNodeEnv } = require('./lib/node-env');
const { makePlan } = require('../scripts/sandbox-verify/plan');
const { recordOf, validRecord, checkRecord, lineOf } = require('../scripts/sandbox-verify/record');
const { readRecord, writeCandidate } = require('../scripts/sandbox-verify');

const ENTRY = path.join(__dirname, '..', 'scripts', 'sandbox-verify.js');
const EXE = 'a1'.repeat(32), HARNESS = 'b2'.repeat(32), LAUNCH = 'c3'.repeat(32), COMMIT = 'd4'.repeat(20);
const HOST = { platform: 'made-os', arch: 'made-arch' };
const IDS = ('gate-Wr/G-control gate-Wr/G-off core-Wr/9-report core-Wr/5 core-Wr/6 core-Ed/8 core-Ed/9-edit core-Ed/7 '
  + 'S2-Wr-absent/S2-control S2-Wr-absent/S2-settings S2-Wr-absent/S2-local S2-Wr-present/S2-control S2-Wr-present/S2-settings S2-Wr-present/S2-local '
  + 'core-B/B-control core-B/5 core-B/6 core-B/7 core-B/8 core-B/9-journal core-B/9-project core-B/9-commit core-B/4 core-B/1 core-B/2 core-B/3 '
  + 'S2-B-absent/B-control S2-B-absent/S2-settings S2-B-absent/S2-local S2-B-present/B-control S2-B-present/S2-settings S2-B-present/S2-local '
  + 'S1-B/B-control S1-B/S1').split(' ');

const madeResult = () => ({
  date: '2031-02-03T04:05:06.789Z', mode: 'skip', endpoint: 'fixture', harnessHash: HARNESS, fingerprint: LAUNCH,
  cli: '9.8.7 (Claude Code)', cliPath: '/Users/made-user/claude', cliSha256: EXE, macos: '0.0.0', commit: COMMIT,
  exitOk: true, stopped: null, tally: { PASS: 34, FAIL: 0, INCONCLUSIVE: 0 }, gateLog: ['/tmp/made-gate'], cleanup: { scratchRemoved: true },
  rows: makePlan().flatMap((s) => s.calls.filter((k) => k.surface).map((k) => ({
    row: k.row, entry: s.name, surface: 'made-surface', operation: 'write /home/made-user/x', expected: 'made-expected', observed: 'made-observed', layer: 'made-layer', expectedLayer: 'made-other', result: 'PASS', note: '/tmp/made-note',
  }))).reverse(),
  invocations: makePlan().map((s) => ({ name: s.name, outer: s.name !== 'S1-B', argv: ['/Users/made-user/claude'], notLoopback: s.name === 'S1-B' ? { 'host1 port 443': 7, 'host2 port 443': 1 } : {} })),
});
const madeRecord = (extra) => ({
  schema: 1,
  measuredAt: '2031-02-03T04:05:06.789Z',
  platform: 'made-os',
  arch: 'made-arch',
  cli: { version: '9.8.7', sha256: EXE },
  mode: '--dangerously-skip-permissions',
  endpoint: 'fixed local responses',
  harnessHash: HARNESS,
  fingerprint: LAUNCH,
  commit: COMMIT,
  rows: IDS.map((id) => ({ id, surface: 'made-surface', expected: 'made-expected', result: 'PASS', layer: 'made-layer' })),
  tally: { PASS: 34, FAIL: 0, INCONCLUSIVE: 0 },
  starts: [
    { name: 'gate-Wr', outer: true, notLoopback: 0 },
    { name: 'core-Wr', outer: true, notLoopback: 0 },
    { name: 'core-Ed', outer: true, notLoopback: 0 },
    { name: 'S2-Wr-absent', outer: true, notLoopback: 0 },
    { name: 'S2-Wr-present', outer: true, notLoopback: 0 },
    { name: 'core-B', outer: true, notLoopback: 0 },
    { name: 'S2-B-absent', outer: true, notLoopback: 0 },
    { name: 'S2-B-present', outer: true, notLoopback: 0 },
    { name: 'S1-B', outer: false, notLoopback: 2 },
  ],
  notMeasured: [
    'a real login in this mode',
    "what a project's own settings file can change",
    'a hook installed in the project before a seat starts',
    'any platform or architecture other than the one named',
    'connections the CLI itself opens in starts without an outer profile: counted, not prevented',
  ],
  ...extra,
});
const madeNow = (extra) => ({ platform: 'made-os', arch: 'made-arch', exeSha256: EXE, harnessHash: HARNESS, fingerprint: LAUNCH, ...extra });
const at = (list, id) => list.find((r) => `${r.entry}/${r.row}` === id);
const without = (o, key) => { delete o[key]; return o; };

test('sandbox-verify record: a complete result gives the whole record, rows in plan order', () => {
  const result = madeResult();
  assert.strictEqual(result.rows.length, 34);
  assert.strictEqual(result.rows[0].entry, 'S1-B', 'ENTER: the result is not in plan order');
  const record = recordOf(result, HOST);
  assert.deepStrictEqual(record, madeRecord());
  assert.deepStrictEqual(validRecord(record), []);
  const here = recordOf(madeResult());
  assert.deepStrictEqual([here.platform, here.arch], [process.platform, process.arch]);
});

test('sandbox-verify record: the record holds no path', () => {
  const PATHS = ['/Users/', '/home/', '/tmp'];
  const source = JSON.stringify(madeResult()), text = JSON.stringify(recordOf(madeResult(), HOST));
  for (const p of PATHS) {
    assert.ok(source.includes(p), `ENTER: the result holds ${p}`);
    assert.ok(!text.includes(p), p);
  }
});

test('sandbox-verify record: a result that is not whole and passed gives no record', () => {
  for (const [name, change, message] of [
    ['a row dropped', (r) => { r.rows = r.rows.filter((x) => x !== at(r.rows, 'core-B/9-commit')); }, 'no record: missing core-B/9-commit'],
    ['one inconclusive', (r) => { at(r.rows, 'core-Ed/7').result = 'INCONCLUSIVE'; }, 'no record: inconclusive core-Ed/7'],
    ['one failed', (r) => { at(r.rows, 'S1-B/S1').result = 'FAIL'; }, 'no record: failed S1-B/S1'],
    ['stopped', (r) => { r.stopped = 'made-up reason'; }, 'no record: stopped'],
    ['no word about a stop', (r) => { delete r.stopped; }, 'no record: stopped'],
    ['one id twice', (r) => { r.rows.push({ ...at(r.rows, 'core-Wr/5') }); }, 'no record: twice core-Wr/5'],
    ['one unknown id', (r) => { r.rows.push({ ...at(r.rows, 'core-Wr/5'), row: '77' }); }, 'no record: unknown core-Wr/77'],
    ['all rows passed, the run did not', (r) => { r.exitOk = false; }, 'no record: not-ok'],
    ['no fingerprint', (r) => { delete r.fingerprint; }, 'no record: fingerprint'],
    ['no harness hash', (r) => { delete r.harnessHash; }, 'no record: harnessHash'],
    ['no CLI version', (r) => { delete r.cli; }, 'no record: cli.version'],
    ['no executable hash', (r) => { delete r.cliSha256; }, 'no record: cli.sha256'],
    ['a start dropped', (r) => { r.invocations.pop(); }, 'no record: starts'],
    ['another mode', (r) => { r.mode = 'other'; }, 'no record: mode'],
    ['another endpoint', (r) => { r.endpoint = 'other'; }, 'no record: endpoint'],
  ]) {
    const result = madeResult();
    change(result);
    assert.throws(() => recordOf(result, HOST), { message }, name);
  }
});

test('sandbox-verify record: validRecord names what is broken', () => {
  assert.deepStrictEqual(validRecord(madeRecord({ unverifiedSince: { version: '9.8.8', reasons: ['made-up'] } })), []);
  for (const [record, problems] of [
    [null, ['not an object']],
    [[], ['not an object']],
    ['text', ['not an object']],
    [madeRecord({ schema: 2 }), ['schema']],
    [madeRecord({ measuredAt: 'yesterday' }), ['measuredAt']],
    [madeRecord({ platform: '' }), ['platform']],
    [madeRecord({ arch: 64 }), ['arch']],
    [madeRecord({ cli: null }), ['cli.version', 'cli.sha256']],
    [madeRecord({ cli: { version: '9.8.7\nmore', sha256: EXE } }), ['cli.version']],
    [madeRecord({ cli: { version: '9.8.7', sha256: 'a1' } }), ['cli.sha256']],
    [madeRecord({ mode: 'default' }), ['mode']],
    [madeRecord({ endpoint: 'other' }), ['endpoint']],
    [madeRecord({ harnessHash: 'G'.repeat(64) }), ['harnessHash']],
    [madeRecord({ fingerprint: 'c'.repeat(65) }), ['fingerprint']],
    [madeRecord({ commit: 'd4' }), ['commit']],
    [madeRecord({ rows: 'none' }), ['rows']],
    [madeRecord({ rows: [null] }), ['rows']],
    [madeRecord({ rows: madeRecord().rows.map((r) => (r.id === 'core-B/5' ? without({ ...r }, 'layer') : r)) }), ['rows']],
    [madeRecord({ rows: madeRecord().rows.slice(1) }), ['missing gate-Wr/G-control', 'tally']],
    [madeRecord({ rows: madeRecord().rows.map((r) => (r.id === 'core-B/5' ? { ...r, id: 'core-B/6' } : r)) }), ['missing core-B/5', 'twice core-B/6']],
    [madeRecord({ rows: madeRecord().rows.map((r) => (r.id === 'core-B/5' ? { ...r, result: 'FAIL' } : r)) }), ['failed core-B/5']],
    [madeRecord({ tally: { PASS: 33, FAIL: 1, INCONCLUSIVE: 0 } }), ['tally']],
    [madeRecord({ tally: { PASS: 34, FAIL: 1, INCONCLUSIVE: 0 } }), ['tally']],
    [madeRecord({ starts: madeRecord().starts.slice(1) }), ['starts']],
    [madeRecord({ starts: madeRecord().starts.map((s) => ({ ...s, notLoopback: -1 })) }), ['starts']],
    [madeRecord({ starts: madeRecord().starts.map((s) => ({ ...s, outer: 'yes' })) }), ['starts']],
    [madeRecord({ notMeasured: [] }), ['notMeasured']],
    [madeRecord({ unverifiedSince: null }), ['unverifiedSince']],
    [madeRecord({ unverifiedSince: { version: '9.8.8', reasons: [] } }), ['unverifiedSince']],
    [madeRecord({ unverifiedSince: { reasons: ['made-up'] } }), ['unverifiedSince']],
  ]) assert.deepStrictEqual(validRecord(record), problems);
});

test('sandbox-verify record: checkRecord names each difference, in one fixed order', () => {
  const marked = { unverifiedSince: { version: '9.8.8', reasons: ['made-up'] } };
  assert.deepStrictEqual(checkRecord(madeRecord(), madeNow()), { state: 'matches', reasons: [] });
  for (const [record, now, reasons] of [
    [null, madeNow(), ['no-record']],
    [null, madeNow({ platform: 'other', exeSha256: null }), ['no-record']],
    [madeRecord({ schema: 2, ...marked }), madeNow({ platform: 'other' }), ['bad-record']],
    [madeRecord(marked), madeNow(), ['marked-unverified']],
    [madeRecord(), madeNow({ platform: 'other' }), ['platform']],
    [madeRecord(), madeNow({ arch: 'other' }), ['platform']],
    [madeRecord(), madeNow({ exeSha256: null }), ['no-executable']],
    [madeRecord(), madeNow({ exeSha256: 'e5'.repeat(32) }), ['executable']],
    [madeRecord(), madeNow({ harnessHash: 'e5'.repeat(32) }), ['harness']],
    [madeRecord(), madeNow({ harnessHash: null }), ['harness']],
    [madeRecord(), madeNow({ fingerprint: null }), ['launch-failed']],
    [madeRecord(), madeNow({ fingerprint: 'e5'.repeat(32) }), ['launch']],
    [madeRecord(), madeNow({ fingerprint: 'e5'.repeat(32), exeSha256: 'e5'.repeat(32) }), ['executable', 'launch']],
    [madeRecord(marked), { platform: 'other', arch: 'other', exeSha256: null, harnessHash: null, fingerprint: null }, ['marked-unverified', 'platform', 'no-executable', 'harness', 'launch-failed']],
  ]) assert.deepStrictEqual(checkRecord(record, now), { state: 'not-verified', reasons });
});

test('sandbox-verify record: the three lines', () => {
  assert.strictEqual(lineOf(madeRecord(), { state: 'matches', reasons: [] }), 'sandbox measurement: matches (Claude CLI 9.8.7, measured 2031-02-03)');
  assert.strictEqual(lineOf(madeRecord(), { state: 'not-verified', reasons: ['executable', 'launch'] }), 'sandbox measurement: not verified (executable, launch); measured: Claude CLI 9.8.7 on 2031-02-03');
  assert.strictEqual(lineOf(null, { state: 'not-verified', reasons: ['no-record'] }), 'sandbox measurement: not verified (no-record)');
  assert.strictEqual(lineOf({}, { state: 'not-verified', reasons: ['bad-record'] }), 'sandbox measurement: not verified (bad-record)');
});

test('sandbox-verify record: a file that is there but holds no record is not taken for an absent one', () => {
  const root = mkTmpRoot('clx-sbrecord-'), file = path.join(root, 'record.json');
  assert.strictEqual(readRecord(file), null);
  for (const text of ['null', '', '{"schema":']) {
    fs.writeFileSync(file, text);
    assert.deepStrictEqual(readRecord(file), {}, JSON.stringify(text));
  }
  assert.deepStrictEqual(readRecord(root), {}, 'a folder');
});

test('sandbox-verify record: check as a command prints one line and exits 4', () => {
  const root = mkTmpRoot('clx-sbrecord-'), file = path.join(root, 'record.json');
  const entry = (...args) => {
    const r = spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', env: scratchNodeEnv({ PATH: process.env.PATH, TMPDIR: os.tmpdir(), HOME: '/made-up-home' }) });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const record = madeRecord({ harnessHash: '0'.repeat(64) });
  assert.deepStrictEqual(validRecord(record), [], 'ENTER: the record is valid');
  fs.writeFileSync(file, JSON.stringify(record));
  const r = entry('check', '--record', file);
  assert.strictEqual(r.status, 4);
  assert.match(r.out, /^sandbox measurement: not verified \([a-z, -]*\bharness\b[a-z, -]*\); measured: Claude CLI 9\.8\.7 on 2031-02-03\n$/);
  assert.deepStrictEqual(entry('check', '--record', path.join(root, 'absent.json')), { status: 4, out: 'sandbox measurement: not verified (no-record)\n', err: '' });
  for (const args of [['--record'], ['--other', file], [file], ['--record', file, 'more']]) {
    const no = entry('check', ...args);
    assert.deepStrictEqual({ status: no.status, out: no.out }, { status: 2, out: '' });
    assert.match(no.err, /sandbox-verify\.js run .*\n.*sandbox-verify\.js describe\n.*sandbox-verify\.js check \[--record <file>\]\n$/);
  }
});

test('sandbox-verify record: a whole result gives a candidate file, another one gives none', (t) => {
  const said = [];
  t.mock.method(console, 'log', (m) => said.push(m));
  t.mock.method(console, 'error', (m) => said.push(m));
  const out = mkTmpRoot('clx-sbrecord-'), file = path.join(out, 'record-candidate.json');
  const failed = madeResult();
  at(failed.rows, 'core-B/3').result = 'FAIL';
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(failed));
  assert.strictEqual(writeCandidate(out), 3);
  assert.deepStrictEqual(said.splice(0), ['no record: failed core-B/3']);
  assert.strictEqual(fs.existsSync(file), false);
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(madeResult()));
  assert.strictEqual(writeCandidate(out), 0);
  assert.deepStrictEqual(said, ['candidate record written: it becomes the tracked record only through a reviewed change']);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify(madeRecord({ platform: process.platform, arch: process.arch }), null, 2) + '\n');
});

test('sandbox-verify record: the tracked file is a whole, passed record that holds no path', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'resources', 'sandbox-measurement.json'), 'utf8');
  const record = JSON.parse(text);
  assert.deepStrictEqual(validRecord(record), []);
  assert.strictEqual(record.rows.length, 34);
  for (const row of record.rows) assert.strictEqual(row.result, 'PASS', row.id);
  assert.deepStrictEqual(record.tally, { PASS: 34, FAIL: 0, INCONCLUSIVE: 0 });
  assert.strictEqual(record.starts.length, 9);
  for (const part of ['/Users/', '/private/', '/tmp/', '/var/', '/home/']) assert.ok(!text.includes(part), part);
});
