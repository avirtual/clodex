'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSandboxMeasurement, compareInstalled, recordProblem, verdictLine } = require('../sandbox-measurement');
const { validRecord, checkRecord, lineOf } = require('../scripts/sandbox-verify/record');

const TRACKED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'sandbox-measurement.json'), 'utf8'));
const { unverifiedSince: _mark, ...UNMARKED } = TRACKED;
const EXE = 'a1'.repeat(32);
const madeRecord = (extra) => ({
  ...UNMARKED, measuredAt: '2031-02-03T04:05:06.789Z', platform: 'made-os', arch: 'made-arch', cli: { version: '9.8.7', sha256: EXE }, ...extra,
});
const madeNow = (extra) => ({ platform: 'made-os', arch: 'made-arch', exeSha256: EXE, ...extra });
const MARK = { unverifiedSince: { version: '9.9.9', reasons: ['executable'] } };
const without = (key) => { const r = madeRecord(); delete r[key]; return r; };

const MATCHES = 'sandbox measurement: matches (Claude CLI 9.8.7, measured 2031-02-03)';
const measured = (reasons) => `sandbox measurement: not verified (${reasons}); measured: Claude CLI 9.8.7 on 2031-02-03`;
const BAD = 'sandbox measurement: not verified (bad-record)';

const TABLE = [
  ['the measured executable on the measured platform', madeRecord(), madeNow(), 'matches', [], MATCHES],
  ['no record', null, madeNow(), 'not-verified', ['no-record'], 'sandbox measurement: not verified (no-record)'],
  ['no record and no executable', null, madeNow({ exeSha256: null }), 'not-verified', ['no-record'], 'sandbox measurement: not verified (no-record)'],
  ['a marked record', madeRecord(MARK), madeNow(), 'not-verified', ['marked-unverified'], measured('marked-unverified')],
  ['another platform', madeRecord(), madeNow({ platform: 'other-os' }), 'not-verified', ['platform'], measured('platform')],
  ['another architecture', madeRecord(), madeNow({ arch: 'other-arch' }), 'not-verified', ['platform'], measured('platform')],
  ['no executable', madeRecord(), madeNow({ exeSha256: null }), 'not-verified', ['no-executable'], measured('no-executable')],
  ['another executable', madeRecord(), madeNow({ exeSha256: 'b2'.repeat(32) }), 'not-verified', ['executable'], measured('executable')],
  ['another platform and executable', madeRecord(), madeNow({ platform: 'other-os', exeSha256: 'b2'.repeat(32) }), 'not-verified', ['platform', 'executable'], measured('platform, executable')],
  ['a marked record and another executable', madeRecord(MARK), madeNow({ exeSha256: 'b2'.repeat(32) }), 'not-verified', ['marked-unverified', 'executable'], measured('marked-unverified, executable')],
  ['a marked record, another platform, no executable', madeRecord(MARK), madeNow({ arch: 'other-arch', exeSha256: null }), 'not-verified', ['marked-unverified', 'platform', 'no-executable'], measured('marked-unverified, platform, no-executable')],
  ['a list for a record', [], madeNow(), 'not-verified', ['bad-record'], BAD],
  ['a text for a record', 'made-up', madeNow(), 'not-verified', ['bad-record'], BAD],
  ['schema 2', madeRecord({ schema: 2 }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['no platform', without('platform'), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['an empty arch', madeRecord({ arch: '' }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['a number for measuredAt', madeRecord({ measuredAt: 7 }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['no cli', without('cli'), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['no CLI version', madeRecord({ cli: { sha256: EXE } }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['a hash of 63 characters', madeRecord({ cli: { version: '9.8.7', sha256: 'a'.repeat(63) } }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['a hash that is not hex', madeRecord({ cli: { version: '9.8.7', sha256: 'z'.repeat(64) } }), madeNow(), 'not-verified', ['bad-record'], BAD],
  ['a bad record that is marked, on another platform', madeRecord({ ...MARK, schema: 2 }), madeNow({ platform: 'other-os' }), 'not-verified', ['bad-record'], BAD],
];

for (const [name, record, now, state, reasons, line] of TABLE) {
  test(`sandbox measurement: ${name} gives ${reasons.join(', ') || 'matches'}`, () => {
    const got = compareInstalled(record, now);
    assert.deepStrictEqual(got, { state, reasons });
    assert.strictEqual(verdictLine(record, got), line);
  });
}

test('sandbox measurement: the verdict and the line equal the check verb\'s wherever the record is usable', () => {
  const rows = TABLE.filter(([, , , , reasons]) => reasons[0] !== 'bad-record');
  assert.strictEqual(rows.length, 11, 'ENTER: the rows that are not bad-record');
  assert.strictEqual(rows.filter(([, record]) => record).length, 9, 'ENTER: the rows that carry a record');
  for (const [name, record, now] of rows) {
    if (record) assert.deepStrictEqual(validRecord(record), [], `ENTER: ${name}: the measuring code accepts the record`);
    const theirs = checkRecord(record, { ...now, harnessHash: record?.harnessHash, fingerprint: record?.fingerprint });
    const ours = compareInstalled(record, now);
    assert.deepStrictEqual(ours, theirs, name);
    assert.strictEqual(verdictLine(record, ours), lineOf(record, theirs), name);
  }
});

test('sandbox measurement: the tracked record is usable', () => {
  assert.strictEqual(recordProblem(TRACKED), null);
});

const FIRST = 'made-up claude, first build\n';
const FIRST_SHA = 'a6674526e540a5de654d07d8adf280ee79c45d609be6e1ca03bafd564faf7ca3';
const OTHER = 'made-up claude, other build\n';
const OTHER_SHA = '01ade7949b0a545a7547ef0012c385eb306175f6e0ea6045794bd6d7ef53b739';
const LONGER = 'made-up claude, first build, and more\n';
const LONGER_SHA = '28c5d77b37acd00bd66ed2f595be600060f8be42b95108e647736fc9156fb082';
const T1 = new Date('2031-01-01T00:00:00Z');
const T2 = new Date('2031-01-02T00:00:00Z');

function madeHost({ record = madeRecord({ cli: { version: '9.8.7', sha256: FIRST_SHA } }), whichBin, stream } = {}) {
  const dir = mkTmpRoot('sandbox-measurement-');
  const exe = path.join(dir, 'made-build');
  const link = path.join(dir, 'claude');
  const recordFile = path.join(dir, 'record.json');
  const put = (text, at) => { fs.writeFileSync(exe, text); fs.utimesSync(exe, at, at); };
  put(FIRST, T1);
  fs.symlinkSync(exe, link);
  fs.writeFileSync(recordFile, typeof record === 'string' ? record : JSON.stringify(record));
  const opened = [];
  const asked = [];
  const measurement = createSandboxMeasurement({
    fs: { ...fs, promises: fs.promises, createReadStream: (file, opts) => { opened.push(file); return stream ? stream(file, opts, opened.length) : fs.createReadStream(file, opts); } },
    path, platform: 'made-os', arch: 'made-arch', recordFile,
    whichBin: whichBin || ((cmd) => { asked.push(cmd); return link; }),
  });
  return { measurement, opened, asked, put, exe, recordFile, real: fs.realpathSync(exe) };
}

const none = { platform: 'made-os', arch: 'made-arch', exeSha256: null };

test('sandbox measurement: the hash is the linked file\'s, and an unchanged file is read once', async () => {
  const h = madeHost();
  assert.deepStrictEqual(await h.measurement.installed(), { ...none, exeSha256: FIRST_SHA });
  assert.deepStrictEqual(await h.measurement.installed(), { ...none, exeSha256: FIRST_SHA });
  assert.deepStrictEqual(h.asked, ['claude', 'claude']);
  assert.deepStrictEqual(h.opened, [h.real]);
});

test('sandbox measurement: two checks at once read the file once', async () => {
  const h = madeHost();
  const both = await Promise.all([h.measurement.installed(), h.measurement.installed()]);
  assert.deepStrictEqual(both.map((n) => n.exeSha256), [FIRST_SHA, FIRST_SHA]);
  assert.deepStrictEqual(h.opened, [h.real]);
});

for (const [what, text, at, sha] of [
  ['mtime at the same size', OTHER, T2, OTHER_SHA],
  ['size at the same mtime', LONGER, T1, LONGER_SHA],
]) {
  test(`sandbox measurement: a changed ${what} is read again`, async () => {
    const h = madeHost();
    assert.strictEqual((await h.measurement.installed()).exeSha256, FIRST_SHA);
    h.put(text, at);
    assert.strictEqual((await h.measurement.installed()).exeSha256, sha);
    assert.deepStrictEqual(h.opened, [h.real, h.real]);
  });
}

for (const [what, whichBin] of [
  ['a lookup that finds nothing', () => null],
  ['a lookup that throws', () => { throw new Error('made-up'); }],
  ['a found file that is gone', () => path.join(mkTmpRoot('sandbox-measurement-gone-'), 'claude')],
]) {
  test(`sandbox measurement: ${what} gives no hash`, async () => {
    const h = madeHost({ whichBin });
    assert.deepStrictEqual(await h.measurement.installed(), none);
    assert.deepStrictEqual(h.opened, []);
    assert.deepStrictEqual((await h.measurement.verdict()).reasons, ['no-executable']);
  });
}

test('sandbox measurement: a failed read gives no hash and is tried again', async () => {
  const h = madeHost({
    stream: (file, opts, n) => (n === 1
      ? new Readable({ read() { this.destroy(new Error('made-up')); } })
      : fs.createReadStream(file, opts)),
  });
  assert.deepStrictEqual(await h.measurement.installed(), none);
  assert.deepStrictEqual(await h.measurement.installed(), { ...none, exeSha256: FIRST_SHA });
  assert.strictEqual(h.opened.length, 2);
});

test('sandbox measurement: the whole verdict, for a match and for another build', async () => {
  const h = madeHost();
  assert.deepStrictEqual(await h.measurement.verdict(), { state: 'matches', reasons: [], line: MATCHES });
  h.put(OTHER, T2);
  assert.deepStrictEqual(await h.measurement.verdict(), { state: 'not-verified', reasons: ['executable'], line: measured('executable') });
});

for (const [what, text, reason] of [
  ['that is not JSON', '{ made-up', 'bad-record'],
  ['that holds null', 'null', 'bad-record'],
  ['that is absent', null, 'no-record'],
]) {
  test(`sandbox measurement: a record file ${what} gives ${reason} and reads no executable`, async () => {
    const h = madeHost({ record: text === null ? '' : text });
    if (text === null) fs.rmSync(h.recordFile);
    assert.deepStrictEqual(await h.measurement.verdict(), { state: 'not-verified', reasons: [reason], line: `sandbox measurement: not verified (${reason})` });
    assert.deepStrictEqual(h.asked, []);
    assert.deepStrictEqual(h.opened, []);
  });
}

test('sandbox measurement: without a record path the shipped record is the one compared', async () => {
  const { line } = await createSandboxMeasurement({ fs, path, whichBin: () => null, platform: 'other-os', arch: 'made-arch' }).verdict();
  assert.ok(line.includes(`measured: Claude CLI ${TRACKED.cli.version} on ${TRACKED.measuredAt.slice(0, 10)}`), line);
});
