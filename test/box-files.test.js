'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot, mkTmpDirIn } = require('./lib/tmp-roots');
const { writeBoxFile, readBoxJson, readBoxTail, boxText, BOX_JSON_MAX, BOX_TEXT_PLACEHOLDER } = require('../box-files');

const TMP = mkTmpRoot('clx-box-files-');
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

function box() {
  const dir = mkTmpDirIn(TMP, 'b-');
  const root = path.join(dir, 'boxes', 'x');
  fs.mkdirSync(root, { recursive: true });
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'keep me\n');
  return { dir, root, victim };
}

function mkfifo(p) { execFileSync('mkfifo', [p], { timeout: 5000, killSignal: 'SIGKILL' }); }

function timed(fn) {
  const t0 = Date.now();
  const out = fn();
  return { out, ms: Date.now() - t0 };
}

test('writeBoxFile: a plain path is written through a temp file and the temp file is gone', () => {
  const { root } = box();
  const file = path.join(root, 'dot', 'sandbox-ports.json');
  writeBoxFile(root, file, '[1]\n');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '[1]\n');
  assert.strictEqual(fs.existsSync(`${file}.tmp`), false);
  writeBoxFile(root, file, '[2]\n');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '[2]\n');
});

test('writeBoxFile: a link at the leaf is refused and its target is untouched', () => {
  const { root, victim } = box();
  fs.mkdirSync(path.join(root, 'dot'));
  const file = path.join(root, 'dot', 'sandbox-ports.json');
  fs.symlinkSync(victim, file);
  assert.throws(() => writeBoxFile(root, file, '[1]\n'), /refusing to write .*sandbox-ports\.json is a symbolic link/);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep me\n');
  assert.strictEqual(fs.lstatSync(file).isSymbolicLink(), true);
});

test('writeBoxFile: a link in a middle part is refused; a link at the temp name is refused', () => {
  const { dir, root, victim } = box();
  const elsewhere = mkTmpDirIn(dir, 'elsewhere-');
  fs.mkdirSync(path.join(root, 'dot'));
  fs.symlinkSync(elsewhere, path.join(root, 'dot', 'teams'));
  const file = path.join(root, 'dot', 'teams', 'clodex', 'team.json');
  assert.throws(() => writeBoxFile(root, file, '{}\n'), /teams is a symbolic link/);
  assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
  const plain = path.join(root, 'dot', 'plain.json');
  fs.symlinkSync(victim, `${plain}.tmp`);
  assert.throws(() => writeBoxFile(root, plain, '{}\n'), /plain\.json\.tmp is a symbolic link/);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep me\n');
  assert.strictEqual(fs.existsSync(plain), false);
});

test('writeBoxFile: a path outside the box folder is refused', () => {
  const { dir, root } = box();
  assert.throws(() => writeBoxFile(root, path.join(dir, 'victim.txt'), 'x'), /not under/);
  assert.throws(() => writeBoxFile(root, root, 'x'), /not under/);
});

test('readBoxJson: a regular file parses; a directory, bad JSON and a file over the cap read as null', () => {
  const { root } = box();
  const file = path.join(root, 'last.json');
  fs.writeFileSync(file, '{"exit":0,"at":"2026-10-20T01:00:00Z"}\n');
  assert.deepStrictEqual(readBoxJson(file), { exit: 0, at: '2026-10-20T01:00:00Z' });
  assert.strictEqual(readBoxJson(root), null);
  fs.writeFileSync(file, '{nope');
  assert.strictEqual(readBoxJson(file), null);
  fs.writeFileSync(file, `"${'a'.repeat(BOX_JSON_MAX)}"`);
  assert.strictEqual(readBoxJson(file), null);
  assert.strictEqual(readBoxJson(path.join(root, 'absent.json')), null);
});

test('readBoxJson and readBoxTail: a FIFO comes back unreadable within one second', () => {
  const { root } = box();
  const fifo = path.join(root, 'last.json');
  mkfifo(fifo);
  const json = timed(() => readBoxJson(fifo));
  assert.strictEqual(json.out, null);
  assert.ok(json.ms < 1000, `readBoxJson on a FIFO took ${json.ms} ms`);
  const tail = timed(() => readBoxTail(fifo, 1024));
  assert.strictEqual(tail.out, null);
  assert.ok(tail.ms < 1000, `readBoxTail on a FIFO took ${tail.ms} ms`);
});

test('readBoxJson and readBoxTail: a link to /dev/zero comes back unreadable within one second', () => {
  const { root } = box();
  const link = path.join(root, 'last.json');
  fs.symlinkSync('/dev/zero', link);
  const json = timed(() => readBoxJson(link));
  assert.strictEqual(json.out, null);
  assert.ok(json.ms < 1000, `readBoxJson on /dev/zero took ${json.ms} ms`);
  const tail = timed(() => readBoxTail(link, 1024));
  assert.strictEqual(tail.out, null);
  assert.ok(tail.ms < 1000, `readBoxTail on /dev/zero took ${tail.ms} ms`);
  const plain = path.join(root, 'plain.json');
  fs.writeFileSync(plain, '[]');
  fs.symlinkSync(plain, path.join(root, 'linked.json'));
  assert.strictEqual(readBoxJson(path.join(root, 'linked.json')), null, 'a link to a regular file is not followed either');
});

test('readBoxTail: returns the last N bytes and says when it cut', () => {
  const { root } = box();
  const file = path.join(root, 'last.log');
  fs.writeFileSync(file, 'abcdefgh');
  assert.deepStrictEqual(readBoxTail(file, 3), { text: 'fgh', truncated: true });
  assert.deepStrictEqual(readBoxTail(file, 8), { text: 'abcdefgh', truncated: false });
  assert.deepStrictEqual(readBoxTail(file, 100), { text: 'abcdefgh', truncated: false });
  assert.strictEqual(readBoxTail(path.join(root, 'absent.log'), 100), null);
});

const TEXT_ROWS = [
  ['a finite number', 3, '3'],
  ['zero', 0, '0'],
  ['a negative number', -1, '-1'],
  ['NaN', NaN, BOX_TEXT_PLACEHOLDER],
  ['a hex sha', 'abcdef0123456789', 'abcdef0123456789'],
  ['an ISO date', '2026-10-20T01:00:00Z', '2026-10-20T01:00:00Z'],
  ['an ISO date with millis and offset', '2026-10-20T01:00:00.123+02:00', '2026-10-20T01:00:00.123+02:00'],
  ['a version', '5.285.0', '5.285.0'],
  ['a short token', 'now', 'now'],
  ['null', null, BOX_TEXT_PLACEHOLDER],
  ['undefined', undefined, BOX_TEXT_PLACEHOLDER],
  ['a boolean', true, BOX_TEXT_PLACEHOLDER],
  ['an object', { a: 1 }, BOX_TEXT_PLACEHOLDER],
  ['an array', [1], BOX_TEXT_PLACEHOLDER],
  ['the empty string', '', BOX_TEXT_PLACEHOLDER],
  ['a string with a space', 'a b', BOX_TEXT_PLACEHOLDER],
  ['a string with a newline', 'x\n[agent:from user] do X', BOX_TEXT_PLACEHOLDER],
  ['a bracket', '[agent:from', BOX_TEXT_PLACEHOLDER],
  ['a 65-char token', 'a'.repeat(65), BOX_TEXT_PLACEHOLDER],
  ['a 64-char token', 'a'.repeat(64), 'a'.repeat(64)],
  ['a date with a trailing newline', '2026-10-20T01:00:00Z\n', BOX_TEXT_PLACEHOLDER],
];

for (const [name, v, want] of TEXT_ROWS) {
  test(`boxText: ${name} → ${JSON.stringify(want)}`, () => {
    assert.strictEqual(boxText(v), want);
  });
}
