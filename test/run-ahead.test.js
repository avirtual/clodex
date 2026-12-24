'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests, spawnText } = require('./lib/run-ahead');

const ROOT = path.join(__dirname, '..');
const STARTED = 'started.log';
const SUBJECT = 'test/subject.test.js';

const subject = (slowEveryTime) => `
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { aheadTests } = require('./lib/run-ahead');
const LOG = path.join(__dirname, '..', '${STARTED}');
const ahead = aheadTests(4);
let slowEnded;
const ended = new Promise((resolve) => { slowEnded = resolve; });
const started = (name) => {
  const before = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
  fs.appendFileSync(LOG, name + '\\n');
  return before.split('\\n').includes(name);
};
test('listed first', ahead(async () => { started('listed first'); await ended; }));
test('slow second', ahead(async () => {
  const again = started('slow second');
  if (${slowEveryTime} || !again) await new Promise((resolve) => { setTimeout(resolve, 700); });
  slowEnded();
}));
test('quick third', ahead(async () => { started('quick third'); }));
`;

async function runSubject(t, slowEveryTime) {
  const root = fs.realpathSync(mkTmpRoot('clx-run-ahead-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const f of ['scripts/run-tests.js', 'scripts/test-escapes.js', 'test/lib/run-ahead.js']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(root, f));
  }
  fs.writeFileSync(path.join(root, 'test', 'slow-tests.json'), JSON.stringify({ 'listed first': 'waits for the second' }));
  fs.writeFileSync(path.join(root, SUBJECT), subject(slowEveryTime));
  const env = { ...process.env, CLODEX_TEST_SLOW_MS: '500' };
  for (const k of Object.keys(env)) {
    if (k === 'NODE_TEST_CONTEXT' || (k.startsWith('CLODEX_TEST_') && k !== 'CLODEX_TEST_SLOW_MS')) delete env[k];
  }
  const res = await spawnText(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), '--reporter=dot'], { cwd: root, env });
  const json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).files;
  return {
    code: res.status,
    out: res.stdout + res.stderr,
    started: fs.readFileSync(path.join(root, STARTED), 'utf8').trim().split('\n'),
    durations: json('.test-durations.last.json'),
    times: json('.test-times.full.json'),
  };
}

test('run-ahead: a slow body started ahead is still reported slow, and its re-run starts that body only', async (t) => {
  const r = await runSubject(t, true);
  assert.deepStrictEqual(r.started, ['listed first', 'slow second', 'quick third', 'slow second'],
    'the full run starts all three ahead; the filtered re-run starts the selected body alone');
  assert.match(r.out, /TOTALS: \d+ pass, 0 fail/, 'ENTER: every test passed, so only the slow gate can fail the run');
  assert.match(r.out, /^SLOW: \d+ms slow second$/m);
  assert.notStrictEqual(r.code, 0);
});

test('run-ahead: a body slow only in the full run is cleared by its re-run, and its rows name the test file', async (t) => {
  const r = await runSubject(t, false);
  assert.match(r.out, /^SLOW \(load, re-timed alone\): \d+ms → \d+ms slow second$/m);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(r.durations.filter((f) => f.tests === 3).map((f) => f.file), [SUBJECT]);
  assert.deepStrictEqual(r.times.filter((f) => f.slowListed).map((f) => f.file), [SUBJECT]);
});

test('run-ahead: every after hook runs, and the error of the body is the one thrown', async () => {
  const ran = [];
  const callback = aheadTests(1)(async (t) => {
    t.after(() => { ran.push('first'); throw new Error('hook'); });
    t.after(() => { ran.push('second'); });
    throw new Error('body');
  });
  await assert.rejects(callback({ name: 'n' }), /^Error: body$/);
  assert.deepStrictEqual(ran, ['first', 'second']);
});

test('run-ahead: a hook that throws after a passing body fails the test', async () => {
  const callback = aheadTests(1)(async (t) => { t.after(() => { throw new Error('hook'); }); });
  await assert.rejects(callback({ name: 'n' }), /^Error: hook$/);
});

test('spawnText: a child past its timeout is killed and answered as ETIMEDOUT', async () => {
  const res = await spawnText(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 50 });
  assert.strictEqual(res.signal, 'SIGKILL');
  assert.strictEqual(res.error.code, 'ETIMEDOUT');
});

test('run-ahead: a slow-tests key written TAP-escaped names its test', async (t) => {
  const root = fs.realpathSync(mkTmpRoot('clx-run-ahead-key-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'test', 'lib'), { recursive: true });
  const lib = path.join(root, 'test', 'lib', 'run-ahead.js');
  fs.copyFileSync(path.join(ROOT, 'test', 'lib', 'run-ahead.js'), lib);
  fs.writeFileSync(path.join(root, 'test', 'slow-tests.json'), JSON.stringify({ 'a \\# b': 'why' }));
  const clock = [];
  const waits = [];
  t.mock.method(performance, 'now', () => clock.shift());
  t.mock.method(global, 'setTimeout', (fn, ms) => { waits.push(ms); fn(); });
  const run = async (name) => {
    clock.push(10000, 0, 7000, 10000, 17000);
    await require(lib).aheadTests(1)(async () => {})({ name });
    clock.length = 0;
  };
  await run('other');
  assert.deepStrictEqual(waits, [7000], 'ENTER: an unlisted slow body is padded');
  await run('a # b');
  assert.deepStrictEqual(waits, [7000]);
});
