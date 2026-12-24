'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { registerIpcHandlers } = require('../ipc-handlers');
const { NOT_ON_THIS_SURFACE, errorEnvelope } = require('../plugin-api');

function fixture(boxes, surface = 'desktop') {
  const opened = [];
  const windows = [];
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    manager: {},
    persistence: {},
    surfaceOfSender: () => surface,
    terminalWriteOfSender: () => surface === 'web',
    openExternal: () => { throw new Error('a box web UI must not open in the system browser'); },
    openRemoteWindow: (key, url, opts) => { opened.push(url); windows.push({ key, opts }); },
    getSandbox: (id) => boxes[id] || null,
    log: { info() {}, error() {} },
  });
  return { opened, windows, openWeb: (id) => handlers.get('sandbox:openWeb')(null, id) };
}

test('sandbox:openWeb opens the box console with its own web token, and the token never crosses IPC', async () => {
  const statusCalls = [];
  const boxes = {
    b1: {
      id: 'b1',
      label: 'Box One',
      async status() { statusCalls.push('b1'); return { state: 'running', ports: { web: 7812, wirescope: 7813, wire: 7820 } }; },
      webToken: () => 'ab cd&ef',
    },
    legacy: {
      async status() { return { state: 'running', ports: { web: 7830 } }; },
      webToken: () => null,
    },
    stopped: {
      async status() { return { state: 'exited' }; },
      webToken: () => 'never-used',
    },
  };
  const { opened, windows, openWeb } = fixture(boxes);

  const r = await openWeb('b1');
  assert.deepStrictEqual(r, { ok: true }, 'the reply carries no url and no token');
  assert.deepStrictEqual(opened, ['http://localhost:7812'], 'the address every host passes on carries no token');
  assert.deepStrictEqual(statusCalls, ['b1'], 'the port comes from the box\'s live status, not the renderer');

  await openWeb('legacy');
  assert.strictEqual(opened[1], 'http://localhost:7830', 'a box minted before the web token existed opens plain');
  assert.deepStrictEqual(windows, [
    { key: 'sandbox:b1', opts: { title: 'Box One — Clodex', token: 'ab cd&ef' } },
    { key: 'sandbox:legacy', opts: { title: 'legacy — Clodex' } },
  ]);

  const off = await openWeb('stopped');
  assert.strictEqual(off.ok, false);
  assert.match(off.error, /not serving a web UI/);
  assert.strictEqual(opened.length, 2, 'nothing opened for a box with no web port');

  const missing = await openWeb('nope');
  assert.deepStrictEqual(missing, { ok: false, error: 'no such sandbox: nope' });
  assert.strictEqual(opened.length, 2);
});

test('t3053: sandbox:openWeb refuses a caller off the desktop before the box or its token is read', async () => {
  for (const surface of ['web', null]) {
    const reads = [];
    const box = {
      async status() { reads.push('status'); return { state: 'running', ports: { web: 7812 } }; },
      webToken: () => { reads.push('webToken'); return 'secret'; },
    };
    const { opened, windows, openWeb } = fixture({ b1: box }, surface);
    assert.deepStrictEqual(await openWeb('b1'), errorEnvelope(NOT_ON_THIS_SURFACE), `surface ${surface}`);
    assert.deepStrictEqual([reads, opened, windows], [[], [], []], `surface ${surface}`);
  }
});
