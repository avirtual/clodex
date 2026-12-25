'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { resolveSessionArgsPatch } = require('../session-args');

const SHIM = path.join(__dirname, '..', 'renderer', 'web', 'api-shim.js');
const silentLog = { info() {}, warn() {}, error() {} };

function fakeNode() {
  return {
    style: {}, children: [], classList: { add() {}, remove() {}, contains() { return false; } },
    appendChild(c) { this.children.push(c); return c; }, remove() {}, addEventListener() {},
  };
}

async function withPage(registerHandlers, run) {
  const manager = { registerWindow() {}, unregisterWindow() {}, listForWorkspace: () => [] };
  const host = createWebHost({
    engine: { manager, stores: {} }, log: silentLog, host: '127.0.0.1', port: 0,
    userDataPath: os.tmpdir(), registerHandlers,
  });
  const prev = { window: global.window, document: global.document, location: global.location, WebSocket: global.WebSocket };
  let socket = null;
  try {
    if (!host._server.listening) await new Promise((res) => host._server.once('listening', res));
    const { port } = host._server.address();
    global.window = new EventTarget();
    global.document = {
      head: fakeNode(), body: fakeNode(), visibilityState: 'visible', hasFocus: () => true,
      createElement: fakeNode, addEventListener() {},
    };
    global.location = { search: '?workspace=default', protocol: 'http:', host: `127.0.0.1:${port}`, hostname: '127.0.0.1', reload() {} };
    global.WebSocket = class extends WebSocket { constructor(url) { super(url); socket = this; } };
    delete require.cache[require.resolve(SHIM)];
    const shim = require(SHIM);
    await shim.start();
    await run(shim);
  } finally {
    if (socket) { socket.onclose = null; socket.close(); }
    delete require.cache[require.resolve(SHIM)];
    for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete global[k]; else global[k] = prev[k]; }
    host.close();
  }
}

const ROWS = [
  { label: 'a top-level argument', args: ['a', undefined, 'c'] },
  { label: 'a trailing argument', args: ['a', undefined] },
  { label: 'an array element', args: [['a', undefined, 'c']] },
  { label: 'an object key', args: [{ kept: 1, gone: undefined }] },
  { label: 'nested two levels', args: [{ a: { b: [undefined, { c: undefined }] } }] },
  { label: 'beside a real null', args: [null, undefined, [null, undefined], { n: null, u: undefined }] },
];

for (const row of ROWS) {
  test(`an invoke from the page reaches the node as sent: undefined as ${row.label}`, async () => {
    let got;
    await withPage(({ handle }) => handle('t:echo', (_e, ...args) => { got = args; }), async (shim) => {
      await shim.invoke('t:echo', row.args);
    });
    assert.deepStrictEqual(got, row.args);
  });
}

test('a send from the page reaches the node with its undefined values', async () => {
  let got;
  await withPage(({ on, handle }) => {
    on('session:context-menu', (_e, ...args) => { got = args; });
    handle('t:flush', () => {});
  }, async (shim) => {
    global.window.api.showSessionContextMenu('seat', undefined);
    await shim.invoke('t:flush', []);
  });
  assert.deepStrictEqual(got, [{ name: 'seat', cwd: undefined }]);
});

test('a real null still arrives as null', async () => {
  let got;
  await withPage(({ handle }) => handle('t:echo', (_e, ...args) => { got = args; }), async (shim) => {
    await shim.invoke('t:echo', [null, [null], { k: null }]);
  });
  assert.deepStrictEqual(got, [null, [null], { k: null }]);
});

const REPLIES = [
  { label: 'the whole value', value: undefined },
  { label: 'an array element', value: ['a', undefined] },
  { label: 'an object key', value: { kept: 1, gone: undefined } },
  { label: 'nested two levels beside null', value: { a: { b: [null, undefined, { c: undefined }] } } },
];

for (const row of REPLIES) {
  test(`a reply from the node reaches the page as returned: undefined as ${row.label}`, async () => {
    await withPage(({ handle }) => handle('t:reply', () => row.value), async (shim) => {
      assert.deepStrictEqual(await shim.invoke('t:reply', []), row.value);
    });
  });
}

test('a session settings save that leaves fields untouched keeps the stored values', async () => {
  const stored = {
    systemPrompt: 'stored prompt', intents: ['dm'], execCommands: ['run'], env: { A: '1' },
    plugins: ['p'], mcpServers: ['m'], disabledSkills: ['s'], injectSkills: ['i'],
  };
  let resolved, patch;
  const registerHandlers = (deps) => require('../ipc-handlers').registerIpcHandlers({
    ...deps,
    applySessionArgs: (_name, given) => { patch = given; resolved = resolveSessionArgsPatch(given, stored); return { ok: true }; },
    workspaceOfSender: () => 'default',
  });
  await withPage(registerHandlers, async () => {
    const res = await global.window.api.setSessionArgs('seat', [], false, null, undefined, [], [], [],
      undefined, undefined, null, [], undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);
    assert.deepStrictEqual(res, { ok: true });
  });
  assert.strictEqual(patch.systemPrompt, undefined);
  assert.strictEqual(resolved.systemPrompt, 'stored prompt');
  assert.deepStrictEqual(
    [resolved.intents, resolved.execCommands, resolved.env, resolved.plugins, resolved.mcpServers, resolved.disabledSkills, resolved.injectSkills],
    [['dm'], ['run'], { A: '1' }, ['p'], ['m'], ['s'], ['i']],
  );
});
