'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { registerIpcHandlers } = require('../ipc-handlers');
const { refitOnReturn } = require('../renderer/lib/web-refit');
const { mkTmpRoot } = require('./lib/tmp-roots');

const silentLog = { info() {}, warn() {}, error() {} };

async function boot(t) {
  const calls = [];
  const handles = new Map();
  const sessions = new Map([['N', { workspaceId: 'w1' }]]);
  const manager = {
    sessions,
    resize: (...args) => { calls.push(args); },
    registerWindow: (workspaceId, handle) => handles.set(workspaceId, handle),
    unregisterWindow: (workspaceId) => handles.delete(workspaceId),
    listForWorkspace: () => [],
  };
  const host = createWebHost({
    engine: { manager, stores: {} }, log: silentLog, host: '127.0.0.1', port: 0, token: null,
    userDataPath: mkTmpRoot('clodex-web-size-'),
  });
  t.after(() => host.close());
  await host.listened;
  const serverSockets = [];
  host._wss.on('connection', (ws) => serverSockets.push(ws));

  async function page(workspaceId = 'w1') {
    const ws = new WebSocket(`ws://127.0.0.1:${host.info.port}`);
    const replies = new Map();
    let welcomed;
    const welcome = new Promise((resolve) => { welcomed = resolve; });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') welcomed();
      if (m.t === 'reply') replies.get(m.id)(m);
    });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ t: 'hello', workspaceId }));
    await welcome;
    const server = serverSockets[serverSockets.length - 1];
    let id = 0;
    const invoke = (channel, args) => new Promise((resolve) => {
      const mine = ++id;
      replies.set(mine, resolve);
      ws.send(JSON.stringify({ t: 'invoke', id: mine, channel, args }));
    });
    return {
      size: (cols, rows, name = 'N') => invoke('session:resize', [name, cols, rows]),
      async focus(visible = true) {
        ws.send(JSON.stringify({ t: 'visible', visible }));
        await invoke('test:barrier', []);
      },
      async leave() {
        const gone = new Promise((resolve) => server.once('close', resolve));
        ws.close();
        await gone;
      },
    };
  }

  const exit = (name) => {
    handles.get('w1').webContents.send('session-exit', name, 0);
    sessions.delete(name);
  };
  return { calls, sessions, page, exit };
}

test('a: the page in use sizes first, then the background page is not applied', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40]]);
});

test('b: the background page sizes first, and its later size is not applied', async (t) => {
  const h = await boot(t);
  const b = await h.page();
  await b.size(80, 24);
  const a = await h.page();
  await a.focus();
  await a.size(100, 40);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 80, 24], ['N', 100, 40]]);
});

test('c: with no page reporting focus every size is applied', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  await a.size(80, 24);
  const b = await h.page();
  await a.size(90, 30);
  await b.size(70, 20);
  assert.deepStrictEqual(h.calls, [['N', 80, 24], ['N', 90, 30], ['N', 70, 20]]);
});

test('d: a focused page that has not sized the session refuses nobody for it', async (t) => {
  const h = await boot(t);
  h.sessions.set('M', { workspaceId: 'w1' });
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40, 'M');
  await b.size(80, 24);
  await a.size(100, 40);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['M', 100, 40], ['N', 80, 24], ['N', 100, 40]]);
});

test('e: the focus moves at unchanged dimensions and a focused sender is never refused', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40);
  await b.focus();
  await b.size(80, 24);
  await a.focus(false);
  await a.size(100, 40);
  await a.focus();
  await a.size(100, 40);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 80, 24], ['N', 100, 40]]);
});

test('f: the say of a page ends when its socket closes', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40);
  await b.size(80, 24);
  await a.leave();
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 80, 24]]);
});

test('g: a focused page of one workspace refuses nobody on another', async (t) => {
  const h = await boot(t);
  const a = await h.page('w1');
  const b = await h.page('w2');
  await a.focus();
  await a.size(100, 40);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 80, 24]]);
});

test('h: a new session of the same name starts with no say from any page', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40);
  h.exit('N');
  await a.size(100, 40);
  h.sessions.set('N', { workspaceId: 'w1' });
  await b.size(80, 24);
  await a.size(101, 41);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 100, 40], ['N', 80, 24], ['N', 101, 41]]);
});

test('i: a page that never reported visibility refuses nobody', async (t) => {
  const h = await boot(t);
  const f = await h.page();
  const b = await h.page();
  await f.size(100, 40);
  await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 80, 24]]);
});

test('i: a page that lost the focus refuses nobody, itself included, for a size it set while focused', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  await a.size(100, 40);
  await a.focus(false);
  await b.size(80, 24);
  await a.size(100, 40);
  assert.deepStrictEqual(h.calls, [['N', 100, 40], ['N', 80, 24], ['N', 100, 40]]);
});

test('j: a refused size gets the reply of an applied one', async (t) => {
  const h = await boot(t);
  const a = await h.page();
  const b = await h.page();
  await a.focus();
  const applied = await a.size(100, 40);
  const refused = await b.size(80, 24);
  assert.deepStrictEqual(h.calls, [['N', 100, 40]]);
  assert.strictEqual(applied.ok, true);
  assert.deepStrictEqual({ ...refused, id: 0 }, { ...applied, id: 0 });
});

test('j: a handler set without the gate resizes as before', () => {
  const calls = [];
  const handlers = new Map();
  const manager = { resize: (...args) => { calls.push(args); } };
  registerIpcHandlers({ handle: (channel, fn) => handlers.set(channel, fn), on: () => {}, manager });
  handlers.get('session:resize')({ sender: {} }, 'N', 80, 24);
  handlers.get('session:resize')({ sender: { conn: {} } }, 'N', 90, 30);
  assert.deepStrictEqual(calls, [['N', 80, 24], ['N', 90, 30]]);
});

test('j: the gate admits a sender without a web connection', async (t) => {
  let deps;
  const manager = { sessions: new Map([['N', {}]]), registerWindow() {}, unregisterWindow() {}, listForWorkspace: () => [] };
  const host = createWebHost({
    engine: { manager, stores: {} }, log: silentLog, host: '127.0.0.1', port: 0, token: null,
    userDataPath: mkTmpRoot('clodex-web-size-'), registerHandlers: (d) => { deps = d; },
  });
  t.after(() => host.close());
  await host.listened;
  assert.strictEqual(deps.sizeGate.admits({ sender: {} }, 'N', 80, 24), true);
});

test('one focus event sends the visibility report before the terminal size', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'web', 'api-shim.js'), 'utf8');
  const report = /function reportFocus\(\) \{[\s\S]*?\n\}\n/.exec(src);
  const wiring = /window\.addEventListener\('focus', reportFocus\);/.exec(src);
  assert.ok(report && wiring, 'ENTER: the report and its focus wiring are found');

  const frames = [];
  const pending = [];
  const listeners = [];
  const window = { __CLODEX_WEB__: true, addEventListener: (type, fn) => { if (type === 'focus') listeners.push(fn); } };
  const document = { hidden: false, visibilityState: 'visible', hasFocus: () => true, addEventListener() {} };
  new Function('window', 'document', 'frameSend', `${report[0]}\n${wiring[0]}`)(window, document, (frame) => frames.push(frame.t));
  refitOnReturn({ win: window, doc: document, raf: (fn) => pending.push(fn), refit: () => frames.push('size') });
  for (const fn of listeners) fn();
  for (const fn of pending.splice(0)) fn();
  assert.deepStrictEqual(frames, ['visible', 'size']);
  assert.match(src, /flushOutbox\(\);\n\s*reportFocus\(\);\n\s*readyResolve\(frame\);/);
});
