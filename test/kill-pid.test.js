'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { killPid, killGroup } = require('./lib/kill-pid');

const BAD = [
  ['empty string', ''],
  ['zero', '0'],
  ['one', '1'],
  ['negative', '-5'],
  ['letters', 'abc'],
  ['fraction', '12.5'],
  ['NaN', NaN],
  ['undefined', undefined],
  ['own pid', String(process.pid)],
];

for (const [label, value] of BAD) {
  test(`killPid refuses ${label} and sends no signal`, (t) => {
    const kill = t.mock.method(process, 'kill', () => true);
    assert.throws(() => killPid(value, 'SIGKILL'), (e) => e instanceof assert.AssertionError && e.message.includes('refusing to signal'));
    assert.strictEqual(kill.mock.callCount(), 0);
  });
  test(`killGroup refuses ${label} and sends no signal`, (t) => {
    const kill = t.mock.method(process, 'kill', () => true);
    assert.throws(() => killGroup(value, 'SIGKILL'), (e) => e instanceof assert.AssertionError && e.message.includes('refusing to signal'));
    assert.strictEqual(kill.mock.callCount(), 0);
  });
}

test('the refusal names the raw value', (t) => {
  t.mock.method(process, 'kill', () => true);
  assert.throws(() => killPid('', 'SIGKILL'), /refusing to signal: '' is not/);
  assert.throws(() => killPid('12.5', 'SIGKILL'), /refusing to signal: '12\.5' is not/);
});

test('killPid signals a spawned sleeper once', async (t) => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve(signal)));
  const kill = t.mock.method(process, 'kill');
  killPid(String(child.pid), 'SIGKILL');
  assert.deepStrictEqual(kill.mock.calls.map((c) => c.arguments), [[child.pid, 'SIGKILL']]);
  assert.strictEqual(await closed, 'SIGKILL');
});

test('killGroup signals a detached sleeper group once, negated', async (t) => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore', detached: true });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve(signal)));
  const kill = t.mock.method(process, 'kill');
  killGroup(child.pid, 'SIGKILL');
  assert.deepStrictEqual(kill.mock.calls.map((c) => c.arguments), [[-child.pid, 'SIGKILL']]);
  assert.strictEqual(await closed, 'SIGKILL');
});

test('t2640: a marker read between creation and content signals group 0 by the old line and throws by the helper', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kill-pid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'running');
  fs.writeFileSync(marker, '');
  assert.ok(fs.existsSync(marker), 'ENTER: the old wait loop exits on existence alone');
  const raw = fs.readFileSync(marker, 'utf8');
  const kill = t.mock.method(process, 'kill', () => true);
  const oldPid = Number(raw);
  process.kill(oldPid, 'SIGKILL');
  assert.deepStrictEqual(kill.mock.calls.map((c) => c.arguments), [[0, 'SIGKILL']], 'the old line signals the caller\'s own group');
  assert.throws(() => killPid(raw, 'SIGKILL'), /refusing to signal: '' is not/);
  assert.strictEqual(kill.mock.callCount(), 1);
});
