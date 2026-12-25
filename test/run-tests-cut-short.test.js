'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const NORMAL = "require('node:test').test('normal', () => {});\n";
const EXIT_LINE = 'after(() => setImmediate(() => process.exit(0)));\n';

const LOSES_TAIL = `const { test, after } = require('node:test');
const real = process.stdout.write.bind(process.stdout);
let frames = 0;
process.stdout.write = (chunk, ...rest) => {
  frames += 1;
  if (frames <= 300) return real(chunk, ...rest);
  const done = rest.find((x) => typeof x === 'function');
  if (done) setImmediate(done);
  return true;
};
const leave = () => (frames > 300 ? real('', () => process.exit(0)) : setImmediate(leave));
after(() => setImmediate(leave));
for (let i = 0; i < 800; i++) test('filler ' + i, () => {});
test('the last one fails', () => { throw new Error('planted'); });
`;

function run(files, args = [], extra = {}) {
  const root = fs.realpathSync(mkTmpRoot('clx-cut-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), body);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), ...args],
    { encoding: 'utf8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...extra } });
  const totals = /^TOTALS: (\d+) pass, (\d+) fail, (\d+) tests$/m.exec(r.stdout);
  assert.ok(totals, `ENTER: the run printed its totals\n${r.stdout.slice(-600)}${r.stderr.slice(-600)}`);
  return { code: r.status, out: r.stdout, root, totals: totals.slice(1).map(Number) };
}

const named = (out) => [...out.matchAll(/^CUT SHORT: (\S+) /gm)].map((m) => m[1]);

for (const [scope, args, extra] of [
  ['a run of named files', ['cut.test.js', 'normal.test.js'], {}],
  ['an own-scope run', ['--reporter=dot', 'cut.test.js', 'normal.test.js'], { CLODEX_TEST_SLOW_ADVISORY: '1' }],
  ['a full run', [], {}],
]) {
  test(`cut short: ${scope} is red and names the file whose failing last test never arrived`, () => {
    const r = run({ 'cut.test.js': LOSES_TAIL, 'normal.test.js': NORMAL }, args, extra);
    assert.ok(!r.out.includes('the last one fails'), 'ENTER: the failure itself was lost');
    assert.strictEqual(r.code, 1);
    assert.deepStrictEqual(named(r.out), ['cut.test.js']);
    assert.match(r.out, /^✖ cut\.test\.js \(\d+ms\)$/m, 'in the shape the failure collectors parse');
    const [pass, fail, tests] = r.totals;
    assert.strictEqual(fail, 1);
    assert.ok(pass > 1 && pass < 800, `ENTER: part of the results arrived: ${pass}`);
    assert.strictEqual(tests, pass + fail);
  });
}

test('cut short: a file that exits the process after its tests is red even when every result arrived', () => {
  const r = run({
    'exits.test.js': `const { test, after } = require('node:test');\n${EXIT_LINE}test('one', () => {});\ntest('two', () => {});\n`,
    'normal.test.js': NORMAL,
  });
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(named(r.out), ['exits.test.js']);
  assert.match(r.out, /^CUT SHORT: exits\.test\.js .*\(2 arrived\)/m);
  const { files } = JSON.parse(fs.readFileSync(path.join(r.root, '.test-times.full.json'), 'utf8'));
  assert.deepStrictEqual(files.map((f) => f.tests).reduce((a, b) => a + b), r.totals[2], 'the times record adds up to TOTALS');
});

for (const [file, body] of [
  ['exits.test.mjs', `import { test, after } from 'node:test';\n${EXIT_LINE}test('one', () => {});\n`],
  ['exits.test.cjs', `const { test, after } = require('node:test');\n${EXIT_LINE}test('one', () => {});\n`],
]) {
  test(`cut short: a ${path.extname(file)} test file that exits early is reported cut short like a .js one`, () => {
    const r = run({ [file]: body, 'normal.test.js': NORMAL });
    assert.strictEqual(r.code, 1);
    assert.deepStrictEqual(named(r.out), [file]);
    assert.match(r.out, new RegExp(`^✖ ${file.replace(/\./g, '\\.')} \\(\\d+ms\\)$`, 'm'));
    assert.deepStrictEqual(r.totals, [3, 1, 4]);
  });
}

test('cut short: files that end on their own stay green, a filtered-out one and a helper without tests included', () => {
  const files = { 'normal.test.js': NORMAL, 'other.test.js': "require('node:test').test('other', () => {});\n", 'test-helper.js': '' };
  const full = run(files);
  assert.deepStrictEqual([full.code, full.totals, named(full.out)], [0, [4, 0, 4], []]);
  const filtered = run(files, ['--test-name-pattern=normal']);
  assert.deepStrictEqual([filtered.code, filtered.totals[1], named(filtered.out)], [0, 0, []]);
});

test('cut short: a crashed file is reported once, as the failure node already names', () => {
  const r = run({ 'crash.test.js': `${NORMAL}process.kill(process.pid, 'SIGKILL');\n` });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.totals[1], 1);
  assert.deepStrictEqual(named(r.out), []);
});
