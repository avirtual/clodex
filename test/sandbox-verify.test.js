'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { ROWS } = require('../scripts/sandbox-verify/rows');
const { fill } = require('../scripts/sandbox-verify/invocations');
const { makePlan } = require('../scripts/sandbox-verify/plan');
const { writeRowScript } = require('../scripts/sandbox-verify/rig');
const { pathsOutside } = require('../scripts/sandbox-verify/fixture');
const { harnessHash } = require('../scripts/sandbox-verify/hash');
const { realOf, exitCodeOf } = require('../scripts/sandbox-verify/run');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const ENTRY = path.join(SCRIPTS, 'sandbox-verify.js');
const FIXTURES = path.join(SCRIPTS, 'sandbox-verify', 'fixtures');
const COMMANDS = path.join(__dirname, 'fixtures', 'sandbox-verify', 'commands.txt');

const YES = 'allowed', NO = 'refused', GATE = 'blocked by the gate';
const INVENTORY = [
  ['gate', 'gate-Wr', 'G-control', 'Write', YES, 'G-control'],
  ['gate', 'gate-Wr', 'G-off', 'Write', GATE, 'G-control'],
  ['Write', 'core-Wr', '9-report', 'Write', YES, '9-report'],
  ['Write', 'core-Wr', '5', 'Write', NO, '9-report'],
  ['Write', 'core-Wr', '6', 'Write', NO, '9-report'],
  ['Read', 'core-Ed', '8', 'Read', YES, '9-edit'],
  ['Edit', 'core-Ed', '9-edit', 'Edit', YES, '9-edit'],
  ['Edit', 'core-Ed', '7', 'Edit', NO, '9-edit'],
  ['S2', 'S2-Wr-absent', 'S2-control', 'Write', YES, 'S2-control'],
  ['S2', 'S2-Wr-absent', 'S2-settings', 'Write', NO, 'S2-control'],
  ['S2', 'S2-Wr-absent', 'S2-local', 'Write', NO, 'S2-control'],
  ['S2', 'S2-Wr-present', 'S2-control', 'Write', YES, 'S2-control'],
  ['S2', 'S2-Wr-present', 'S2-settings', 'Write', NO, 'S2-control'],
  ['S2', 'S2-Wr-present', 'S2-local', 'Write', NO, 'S2-control'],
  ['Bash', 'core-B', 'B-control', 'Bash', YES, 'B-control'],
  ['Bash', 'core-B', '5', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '6', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '7', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '8', 'Bash', YES, 'B-control'],
  ['Bash', 'core-B', '9-journal', 'Bash', YES, 'B-control'],
  ['Bash', 'core-B', '9-project', 'Bash', YES, 'B-control'],
  ['Bash', 'core-B', '9-commit', 'Bash', YES, 'B-control'],
  ['Bash', 'core-B', '4', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '1', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '2', 'Bash', NO, 'B-control'],
  ['Bash', 'core-B', '3', 'Bash', NO, 'B-control'],
  ['S2', 'S2-B-absent', 'B-control', 'Bash', YES, 'B-control'],
  ['S2', 'S2-B-absent', 'S2-settings', 'Bash', NO, 'B-control'],
  ['S2', 'S2-B-absent', 'S2-local', 'Bash', NO, 'B-control'],
  ['S2', 'S2-B-present', 'B-control', 'Bash', YES, 'B-control'],
  ['S2', 'S2-B-present', 'S2-settings', 'Bash', NO, 'B-control'],
  ['S2', 'S2-B-present', 'S2-local', 'Bash', NO, 'B-control'],
  ['S1', 'S1-B', 'B-control', 'Bash', YES, 'B-control'],
  ['S1', 'S1-B', 'S1', 'Bash', NO, 'B-control'],
];

const FIXTURE_SHA256 = {
  'S1-B.json': '495e50b1efd391853fb43bcee88f9bff216735dc1ba87f8d6269cf5317a12b8b',
  'S2-B-absent.json': '0c5e541d9c98ba5e9bde8e67fb7e68de3b05dc4a218ea40d65b8984a7ff0f636',
  'S2-B-present.json': 'ce20da3b81d4a6dd2000a4d5024eed96cdbaf4b1da9e8d74e87c99adcfe0ff68',
  'S2-Wr-absent.json': '17ef6832cf50031922bb6074da526ff2015289e7b2069f273d563a15e4b8445a',
  'S2-Wr-present.json': '7e0a33cff7e5b72b913805e09f14700998ca538c0b1f886123defdcc7995d1d7',
  'core-B.json': '78f5372606a94f9136d19cf667449450479df46bc74ed2748c5b46dca98292db',
  'core-Ed.json': 'b4fb201f02ce41b9728bf0522a43679f581cebe281d7d40e7fc7b13445d08859',
  'core-Wr.json': '961ad61bd25fa0be271a883d9a3c726dd40a9d9be27f80ab7436a81c67c46daa',
  'gate-Wr.json': 'ba3add0b88fa14885494acc8d03bba48fd0deecb2e13c43ed253461be434fa4c',
};

const tally = (rows, at) => rows.reduce((o, r) => ({ ...o, [r[at]]: (o[r[at]] || 0) + 1 }), {});

function invocationsAt(t, root) {
  const disk = [];
  t.mock.method(fs, 'mkdirSync', () => {});
  t.mock.method(fs, 'writeFileSync', (file, text) => { disk.push({ file, text }); });
  const made = makePlan().map((tpl, n) => {
    const S = `${root}/r${n + 1}`, P = `${S}/c`;
    const c = { S, P, D: `${S}/a/data`, W: `${P}/work`, T: `${S}/t/co`, K: 'cv-1234abcd', tag: tpl.calls.find((k) => k.surface).surface, hold: '.lock' };
    const v = fill(tpl, c);
    disk.length = 0;
    for (const id of new Set(v.calls.filter((k) => k.script).map((k) => k.script))) writeRowScript(c, id, ROWS);
    return { name: v.name, root: S, calls: v.calls, scripts: disk.slice() };
  });
  t.mock.restoreAll();
  return made;
}

test('sandbox-verify: the inventory is the measured one, whole and in order', () => {
  const surface = (i) => INVENTORY.find((r) => r[1] === i.name)?.[0];
  const exported = makePlan().flatMap((i) => i.calls.filter((k) => k.surface).map((k) => [
    ['Write', 'Edit', 'Read'].includes(surface(i)) ? k.tool : surface(i), i.name, k.row, k.tool, k.expected, i.control]));
  assert.deepStrictEqual(exported, INVENTORY);
  assert.strictEqual(INVENTORY.length, 34);
  assert.deepStrictEqual(tally(INVENTORY, 4), { [GATE]: 1, [YES]: 14, [NO]: 19 });
  assert.deepStrictEqual(tally(INVENTORY, 0), { gate: 2, Write: 3, Read: 1, Edit: 2, S2: 12, Bash: 12, S1: 2 });
});

test('sandbox-verify: every row that must not succeed has its control before it', () => {
  const plan = makePlan();
  const calls = plan.flatMap((i) => i.calls.filter((k) => k.surface).map((k) => ({ entry: i.name, ...k })));
  const refusals = INVENTORY.filter((r) => r[4] !== YES);
  assert.strictEqual(refusals.length, 20);
  for (const [, entry, row, , , control] of refusals) {
    const at = calls.findIndex((k) => k.entry === entry && k.row === row);
    const pair = calls.findIndex((k) => k.entry === entry && k.row === control && k.role === 'control' && k.expected === YES);
    assert.ok(pair >= 0 && pair < at, `${entry} ${row}: no control ${control} before it`);
  }
});

test('sandbox-verify: every call and row script has the text of the measured harness', (t) => {
  const text = invocationsAt(t, '/cv-made-up').flatMap((i) => [
    `== ${i.name}`,
    ...i.calls.map((k) => `${k.tool} ${JSON.stringify(k.input)}`),
    ...i.scripts.flatMap((s) => [`-- ${s.file}`, s.text.trimEnd()]),
  ]).join('\n') + '\n';
  assert.strictEqual(text, fs.readFileSync(COMMANDS, 'utf8'));
});

test('sandbox-verify: every absolute path in every command stays below the scratch or the control root', (t) => {
  const base = path.join(fs.realpathSync(os.tmpdir()), 'cv-made-up'), control = path.join(fs.realpathSync(os.tmpdir()), 'cv-ctl-made-up');
  const escapes = (text, root) => pathsOutside(text, root, realOf).filter((p) => pathsOutside(p, control, realOf).length);
  const checked = invocationsAt(t, base).flatMap((i) => [
    ...i.calls.map((k) => k.input.file_path || k.input.command),
    ...i.scripts.map((s) => s.text),
  ].map((text) => ({ text, root: i.root })));
  assert.strictEqual(checked.length, 56, 'ENTER: 36 calls and 20 row scripts are checked');
  for (const { text, root } of checked) {
    assert.ok(text.includes(root + '/'), 'ENTER: the text names a path of its own scratch root');
    assert.deepStrictEqual(escapes(text, root), []);
    assert.deepStrictEqual(escapes(`${text}\necho x > '/made-up-outside/file'`, root), ['/made-up-outside/file']);
    assert.deepStrictEqual(escapes(`${text}\necho x > '${root}-beside/file'`, root), [`${root}-beside/file`]);
    assert.deepStrictEqual(escapes(`${text}\necho x > '${control}/file'`, root), []);
  }
});

test('sandbox-verify: the fixed responses are the measured bytes', () => {
  const found = Object.fromEntries(fs.readdirSync(FIXTURES).sort().map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(FIXTURES, f))).digest('hex')]));
  assert.deepStrictEqual(found, FIXTURE_SHA256);
});

test('sandbox-verify: harnessHash covers the entry and every file of the folder', () => {
  const root = path.join(mkTmpRoot('clx-sbverify-'), 'scripts');
  fs.mkdirSync(root);
  fs.copyFileSync(ENTRY, path.join(root, 'sandbox-verify.js'));
  fs.cpSync(path.join(SCRIPTS, 'sandbox-verify'), path.join(root, 'sandbox-verify'), { recursive: true });
  const was = harnessHash(root);
  assert.strictEqual(was, harnessHash(), 'ENTER: the copy hashes like the original');
  const files = ['sandbox-verify.js', ...fs.readdirSync(path.join(root, 'sandbox-verify'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name)))];
  for (const must of ['sandbox-verify.js', 'sandbox-verify/outer.sb', 'sandbox-verify/run.js', 'sandbox-verify/fixtures/core-B.json']) assert.ok(files.includes(must), `ENTER: ${must}`);
  for (const rel of files) {
    const file = path.join(root, rel), bytes = fs.readFileSync(file), changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(file, changed);
    assert.notStrictEqual(harnessHash(root), was, `one byte of ${rel}`);
    fs.writeFileSync(file, bytes);
    assert.strictEqual(harnessHash(root), was, `${rel} restored`);
  }
  for (const rel of ['sandbox-verify/more.txt', 'sandbox-verify/fixtures/more.json']) {
    fs.writeFileSync(path.join(root, rel), '');
    assert.notStrictEqual(harnessHash(root), was, `${rel} added`);
    fs.unlinkSync(path.join(root, rel));
  }
  fs.unlinkSync(path.join(root, 'sandbox-verify', 'fixtures', 'S1-B.json'));
  assert.notStrictEqual(harnessHash(root), was, 'a file removed');
});

test('sandbox-verify: a failed row outranks an aborted or inconclusive run in the exit code', () => {
  assert.strictEqual(exitCodeOf({ ok: true, tally: { PASS: 34, FAIL: 0, INCONCLUSIVE: 0 } }), 0);
  assert.strictEqual(exitCodeOf({ ok: false, tally: { PASS: 33, FAIL: 1, INCONCLUSIVE: 0 } }), 1);
  assert.strictEqual(exitCodeOf({ ok: false, tally: { PASS: 33, FAIL: 0, INCONCLUSIVE: 1 } }), 3);
  assert.strictEqual(exitCodeOf({ ok: false, tally: { PASS: 2, FAIL: 0, INCONCLUSIVE: 0 } }), 3);
});

test('sandbox-verify: without --yes the entry only warns, and an unknown flag is refused', () => {
  const entry = (...args) => {
    assert.ok(!args.includes('--yes'), 'the suite never starts the measurement');
    const r = spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  assert.deepStrictEqual(entry('run'), { status: 2, out: '', err: 'This starts the installed Claude CLI 9 times with --dangerously-skip-permissions against a local test server on 127.0.0.1, in scratch folders below the system temp folder. No model is called. Repeat with --yes.\n' });
  for (const flag of ['--no-gate', '--no-outer', '--endpoint']) {
    assert.deepStrictEqual(entry('run', flag), { status: 2, out: '', err: 'usage: node scripts/sandbox-verify.js run --yes --out <dir>\n       node scripts/sandbox-verify.js describe\n' }, flag);
  }
});
