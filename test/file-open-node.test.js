'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine, noDesktopOpenPath } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const log = { info() {}, warn() {}, error() {} };

async function openOnce(seams, sub = 'open') {
  const tmp = mkTmpRoot('clx-open-node-');
  const engine = createEngine({
    userDataPath: tmp, log,
    seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home'), ...seams },
  });
  const file = path.join(fs.realpathSync(tmp), 'report.md');
  fs.writeFileSync(file, 'x');
  const replies = [];
  const rows = [];
  engine.manager._injectText = (_s, text) => replies.push(text);
  engine.manager._broadcast = (channel, msg) => { if (channel === 'ipc-message' && msg.type === 'file') rows.push(msg.body); };
  engine.manager._handleFileIntent({ name: 'seat', cwd: tmp }, sub, 'report.md');
  await new Promise((r) => setImmediate(r));
  return { file, replies, rows };
}

function assertNodeRefusal({ file, replies, rows }) {
  assert.strictEqual(replies.length, 1);
  assert.ok(replies[0].startsWith('[agent:file] error: this node has no desktop app'), replies[0]);
  assert.ok(replies[0].includes(`"${file}"`), replies[0]);
  assert.ok(replies[0].includes(`[agent:file view ${file}]`), replies[0]);
  assert.strictEqual(rows.length, 1);
  assert.ok(rows[0].startsWith('file open report.md → REFUSED: this node has no desktop app'), rows[0]);
}

test('headless seam: file open gets one error reply naming file view, and the row says refused', async () => {
  assertNodeRefusal(await openOnce({ openPath: noDesktopOpenPath(log) }));
});

test('engine default seam: file open is refused the same way', async () => {
  assertNodeRefusal(await openOnce({}));
});

test('headless-main wires the no-desktop opener', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8');
  assert.match(src, /\n {4}openPath: noDesktopOpenPath\(log\),\n {4}hasDesktopApp: false,\n/);
});

for (const [label, seams] of [
  ['headless seams', { openPath: noDesktopOpenPath(log), hasDesktopApp: false }],
  ['engine default seams', {}],
]) {
  test(`${label} with no page: file view gets one error reply that does not offer file open`, async () => {
    const { replies } = await openOnce(seams, 'view');
    assert.deepStrictEqual(replies, ['[agent:file] error: no page of this node is open to show the file in — the file can be viewed once one is']);
    assert.ok(!replies[0].includes('file open'), replies[0]);
  });
}

test('desktop seams with the window closed: file view replies the old text', async () => {
  const { replies } = await openOnce({ openPath: async () => '' }, 'view');
  assert.deepStrictEqual(replies, ['[agent:file] error: your workspace window is closed — [agent:file open] still works']);
});

for (const [label, openPath] of [
  ['throws', () => { throw new Error('boom'); }],
  ['returns undefined', () => undefined],
  ['rejects', () => Promise.reject(new Error('boom'))],
]) {
  test(`a seam that ${label}: one error reply and a refused row`, async () => {
    const { replies, rows } = await openOnce({ openPath });
    assert.strictEqual(replies.length, 1);
    assert.ok(replies[0].startsWith('[agent:file] error: could not open'), replies[0]);
    assert.strictEqual(rows.length, 1);
    assert.ok(rows[0].startsWith('file open report.md → REFUSED: '), rows[0]);
  });
}

test("desktop seam resolving '': no reply, and the row says opened", async () => {
  const { file, replies, rows } = await openOnce({ openPath: async () => '' });
  assert.deepStrictEqual(replies, []);
  assert.deepStrictEqual(rows, [`file open report.md → ${file}`]);
});
