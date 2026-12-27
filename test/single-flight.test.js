'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { singleFlightByKey } = require('../single-flight');

function heldCore() {
  const calls = [];
  const core = (key) => new Promise((resolve, reject) => { calls.push({ key, resolve, reject }); });
  return { calls, core };
}

const flush = () => new Promise((r) => setImmediate(r));

test('two overlapping calls for one workspace run the core once and both resolve to the same rows', async () => {
  const h = heldCore();
  const restore = singleFlightByKey(h.core);
  const a = restore('ws1');
  const b = restore('ws1');
  await flush();
  assert.strictEqual(h.calls.length, 1);
  h.calls[0].resolve([{ name: 'seat-a' }]);
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepStrictEqual(ra, [{ name: 'seat-a' }]);
  assert.deepStrictEqual(rb, [{ name: 'seat-a' }]);
});

test('a call after the run settles runs the core again', async () => {
  const h = heldCore();
  const restore = singleFlightByKey(h.core);
  const a = restore('ws1');
  await flush();
  h.calls[0].resolve(['first']);
  assert.deepStrictEqual(await a, ['first']);
  const b = restore('ws1');
  await flush();
  assert.strictEqual(h.calls.length, 2);
  h.calls[1].resolve(['second']);
  assert.deepStrictEqual(await b, ['second']);
});

test('a core that throws clears the entry, so the next call runs again', async () => {
  const h = heldCore();
  const restore = singleFlightByKey(h.core);
  const a = restore('ws1');
  await flush();
  h.calls[0].reject(new Error('boom'));
  await assert.rejects(a, /boom/);
  const b = restore('ws1');
  await flush();
  assert.strictEqual(h.calls.length, 2);
  h.calls[1].resolve([]);
  assert.deepStrictEqual(await b, []);
});

test('a core that throws synchronously rejects the call and clears the entry', async () => {
  let n = 0;
  const restore = singleFlightByKey(() => { n += 1; if (n === 1) throw new Error('sync boom'); return ['ok']; });
  await assert.rejects(restore('ws1'), /sync boom/);
  assert.deepStrictEqual(await restore('ws1'), ['ok']);
  assert.strictEqual(n, 2);
});

test('two workspaces run concurrently', async () => {
  const h = heldCore();
  const restore = singleFlightByKey(h.core);
  const a = restore('ws1');
  const b = restore('ws2');
  await flush();
  assert.deepStrictEqual(h.calls.map((c) => c.key), ['ws1', 'ws2']);
  h.calls[1].resolve(['two']);
  assert.deepStrictEqual(await b, ['two']);
  h.calls[0].resolve(['one']);
  assert.deepStrictEqual(await a, ['one']);
});

test('only a caller that joins a quiet run gets the after-quiet rows, and all such callers share one pass', async () => {
  const h = heldCore();
  const passes = [];
  const restore = singleFlightByKey(h.core, (key, rows) => { passes.push(key); return [...rows, `shown ${passes.length}`]; });
  const quiet = restore('ws1', { quiet: true });
  const joined = [restore('ws1'), restore('ws1'), restore('ws1', { quiet: true })];
  const plain = restore('ws2');
  const joinedPlain = [restore('ws2'), restore('ws2', { quiet: true })];
  await flush();
  assert.deepStrictEqual(h.calls.map((c) => c.key), ['ws1', 'ws2']);
  h.calls[0].resolve(['one']);
  h.calls[1].resolve(['two']);
  assert.deepStrictEqual(await quiet, ['one']);
  assert.deepStrictEqual(await Promise.all(joined), [['one', 'shown 1'], ['one', 'shown 1'], ['one']]);
  assert.deepStrictEqual([await plain, ...await Promise.all(joinedPlain)], [['two'], ['two'], ['two']]);
  assert.deepStrictEqual(passes, ['ws1']);
});

test('engine routes restoreSessionsForWorkspace through singleFlightByKey over the restore run', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf-8');
  assert.match(src, /^const restoreSessionsForWorkspace = singleFlightByKey\(runRestoreForWorkspace, rowsForJoinedPage\);$/m);
  assert.match(src, /^async function runRestoreForWorkspace\(workspaceId, \{ quiet \}\) \{$/m);
  assert.doesNotMatch(src, /function restoreSessionsForWorkspace\(/);
});
