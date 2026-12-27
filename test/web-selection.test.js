'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { createSelectionArm } = require('../selection-arm');
const { registerIpcHandlers } = require('../ipc-handlers');
const { initStores } = require('../stores');
const { prefsGate } = require('../renderer/lib/prefs-gate');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');

const REPO = path.join(__dirname, '..');
const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const NOT_HERE = { armed: false, reason: 'no such session in this workspace' };
const HELD = { armed: false, reason: 'another page holds a selection for this session' };
const ARM = 'drawer:armSelection';
const INSPECT = 'drawer:inspectSelection';
const RELEASE = 'drawer:releaseSelection';

function selectionManager(stores) {
  const posts = [];
  const clears = [];
  const queued = [];
  const selectionArm = createSelectionArm({
    enabled: () => stores.uiSettings.get().selectionHints === true,
    armHints: async ({ route, hint }) => { posts.push([route, hint.text]); return { status: 200 }; },
    clearHints: async ({ route }) => { clears.push(route); return { status: 200 }; },
    queue: ({ name, text }) => { queued.push([name, text]); },
  });
  const manager = mk({
    log: quietLog, selectionArm, getPersistence: () => stores.persistence,
    resolveProxyBase: () => 'http://127.0.0.1:9', PROXY_AGENT_PREFIX: 'clodex-',
  });
  const seat = (name, workspaceId, incarnation = 'i1') => manager.sessions.set(name, {
    name, workspaceId, incarnation, agentType: 'claude', proxyBase: 'http://127.0.0.1:9', proxyAgent: `clodex-${name}-aa11`,
  });
  seat('one', 'ws-a');
  seat('two', 'ws-b');
  return { manager, seat, posts, clears, queued };
}

async function rig(t, { on = true } = {}) {
  const dir = mkTmpRoot('clx-websel-');
  const stores = initStores(dir, { log: quietLog, registryDir: path.join(dir, 'registry'), resourcesDir: path.join(dir, 'no-seed') });
  if (on) stores.uiSettings.set({ selectionHints: true });
  const m = selectionManager(stores);
  const web = createWebHost({
    engine: {
      manager: m.manager, stores, enableSelectionServices: false,
      wirescope: { autoStartWanted: () => false, start: async () => {}, stop() {} },
      syncTerminalReports() {}, rebuildAllStatusScripts() {}, syncRemoteServer() {}, syncPeerManager() {},
      envPinsRemoteToken: () => false,
    },
    log: quietLog, port: 0, host: '127.0.0.1', userDataPath: dir,
  });
  if (!web._server.listening) await once(web._server, 'listening');
  t.after(() => web.close());
  return { ...m, web, stores, port: web._server.address().port };
}

async function page(r, workspaceId) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/`);
  const frames = [];
  const waiting = new Set();
  ws.on('message', (raw) => { frames.push(JSON.parse(raw)); for (const w of waiting) w(); });
  await once(ws, 'open');
  const find = async (pred) => {
    for (;;) {
      const hit = frames.find(pred);
      if (hit) return hit;
      await new Promise((res) => { const w = () => { waiting.delete(w); res(); }; waiting.add(w); });
    }
  };
  let seq = 0;
  const invoke = async (channel, ...args) => {
    const id = `q${++seq}`;
    ws.send(JSON.stringify({ t: 'invoke', id, channel, args }));
    const f = await find((x) => x.t === 'reply' && x.id === id);
    assert.strictEqual(f.ok, true, `${channel}: ${f.error}`);
    return f.value;
  };
  ws.send(JSON.stringify({ t: 'hello', workspaceId }));
  await find((f) => f.t === 'welcome');
  const conn = [...r.web._workspaceConns.get(workspaceId)].pop();
  return { ws, conn, find, frames, invoke };
}

test('a page arms, reads and releases a selection for a session of its own workspace', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  assert.deepStrictEqual((await a.invoke(ARM, 'one', { text: 'alpha line', tab: 'term' })).armed, true);
  assert.strictEqual(r.posts.length, 1);
  assert.strictEqual(r.posts[0][0], 'clodex-one-aa11');
  assert.match(r.posts[0][1], /<selection>[\s\S]*alpha line[\s\S]*<\/selection>/);
  assert.strictEqual((await a.invoke(INSPECT, 'one')).local.peek.text, 'alpha line');
  assert.deepStrictEqual(await a.invoke(RELEASE, 'one'), { armed: false });
  assert.deepStrictEqual(r.clears, ['clodex-one-aa11']);
});

test('a page is refused for a session of another workspace, for a peer seat and for a name that is not one, and touches nothing', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  const b = await page(r, 'ws-b');
  assert.strictEqual((await b.invoke(ARM, 'two', { text: 'beta line' })).armed, true, 'ENTER: its own workspace may arm it');
  for (const name of ['two', 'one@peer-x', 'missing', '', null, { name: 'one' }]) {
    assert.deepStrictEqual(await a.invoke(ARM, name, { text: 'alpha line' }), NOT_HERE);
    assert.deepStrictEqual(await a.invoke(ARM, name, { text: 'alpha copy', attach: true }), NOT_HERE);
    assert.strictEqual(await a.invoke(INSPECT, name), null);
    assert.deepStrictEqual(await a.invoke(RELEASE, name), { armed: false });
  }
  assert.deepStrictEqual([r.posts.length, r.clears.length, r.queued.length], [1, 0, 0]);
  assert.strictEqual((await b.invoke(INSPECT, 'two')).local.peek.text, 'beta line');
  assert.strictEqual((await a.invoke(ARM, 'one', { text: 'alpha line' })).armed, true, 'ENTER: the refused page may arm its own session');
});

test('a connection that cannot write to terminals is refused on all three', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  assert.strictEqual((await a.invoke(ARM, 'one', { text: 'alpha line' })).armed, true, 'ENTER: granted while it can write');
  const call = (channel, ...args) => r.web._handlers.get(channel)(a.conn.senderToken, ...args);
  a.conn.authed = false;
  assert.deepStrictEqual(await call(ARM, 'one', { text: 'other line' }), NOT_HERE);
  assert.deepStrictEqual(await call(ARM, 'one', { text: 'other line', attach: true }), NOT_HERE);
  assert.strictEqual(await call(INSPECT, 'one'), null);
  assert.deepStrictEqual(await call(RELEASE, 'one'), { armed: false });
  a.conn.authed = true;
  assert.strictEqual((await a.invoke(INSPECT, 'one')).local.peek.text, 'alpha line');
  assert.deepStrictEqual([r.posts.length, r.clears.length, r.queued.length], [1, 0, 0]);
});

test('two pages on one session: the second is refused and cannot release, until the first page is closed; nothing a page sends names its owner', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  const b = await page(r, 'ws-a');
  assert.strictEqual((await a.invoke(ARM, 'one', { text: 'alpha line' })).armed, true);
  assert.deepStrictEqual(await b.invoke(ARM, 'one', { text: 'beta line', owner: { id: 1 }, id: 1 }, { id: 1 }), HELD);
  assert.deepStrictEqual(await b.invoke(RELEASE, 'one', { id: 1 }), { armed: false });
  assert.deepStrictEqual([r.posts.length, r.clears.length], [1, 0]);
  a.ws.close();
  await once(a.ws, 'close');
  assert.strictEqual((await b.invoke(ARM, 'one', { text: 'beta line' })).armed, true);
  assert.strictEqual((await b.invoke(INSPECT, 'one')).local.peek.text, 'beta line');
});

test('a new seat of the same name starts with no pending text and no peek', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  await a.invoke(ARM, 'one', { text: 'alpha line' });
  await a.invoke(ARM, 'one', { text: 'alpha copy', attach: true });
  const local = async () => (await a.invoke(INSPECT, 'one')).local;
  const before = await local();
  assert.deepStrictEqual([before.peek.text, before.pending], ['alpha line', ['alpha copy']], 'ENTER: the first seat holds both');
  r.seat('one', 'ws-a', 'i2');
  assert.deepStrictEqual(await local(), { peek: null, pending: [] });
});

test('Copy from two pages waits as two attachments, and their submit tells every page of that workspace and no other', async (t) => {
  const r = await rig(t);
  const a = await page(r, 'ws-a');
  const a2 = await page(r, 'ws-a');
  const b = await page(r, 'ws-b');
  assert.strictEqual((await a.invoke(ARM, 'one', { text: 'alpha copy', attach: true })).handed, true);
  assert.strictEqual((await a2.invoke(ARM, 'one', { text: 'beta copy', attach: true })).handed, true);
  assert.strictEqual((await a2.invoke(ARM, 'one', { text: 'alpha copy', attach: true })).unchanged, true);
  assert.strictEqual(r.queued.length, 2);
  assert.match(r.queued[0][1], /<attachment>[\s\S]*alpha copy[\s\S]*<\/attachment>/);
  r.manager._armSubmit(r.manager.sessions.get('one'), 'next message');
  const sent = (f) => f.t === 'event' && f.channel === 'selection-sent';
  assert.deepStrictEqual((await a.find(sent)).args, ['one']);
  assert.deepStrictEqual((await a2.find(sent)).args, ['one']);
  await b.invoke(INSPECT, 'two');
  assert.deepStrictEqual(b.frames.filter(sent), []);
});

test('the preference starts off, is saved from a web page, and applies to the next selection', async (t) => {
  const r = await rig(t, { on: false });
  const a = await page(r, 'ws-a');
  assert.strictEqual((await a.invoke('settings:get')).selectionHints, false);
  assert.deepStrictEqual(await a.invoke(ARM, 'one', { text: 'alpha line' }), { armed: false, reason: 'selection hints are off' });
  assert.strictEqual((await a.invoke('settings:set', { selectionHints: true })).selectionHints, true);
  assert.strictEqual(r.stores.uiSettings.get().selectionHints, true);
  assert.strictEqual((await a.invoke(ARM, 'one', { text: 'alpha line' })).armed, true);
});

test('the Preferences dialog of the web page has the selection row and nothing hides or disables it', () => {
  const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
  const row = /<label class="prefs-check">\s*<input type="checkbox" id="prefs-selection-hints">\s*<span>Send text I select in the panel<\/span>/;
  assert.match(read('renderer', 'index.html'), row);
  assert.match(read('web-dist', 'index.html'), row);
  const uses = read('renderer', 'renderer.js').split('\n').filter((l) => /prefsSelectionHints|prefs-selection-hints/.test(l)).map((l) => l.trim());
  assert.deepStrictEqual(uses, [
    "const prefsSelectionHints = document.getElementById('prefs-selection-hints');",
    'if (prefsSelectionHints) prefsSelectionHints.checked = !!s.selectionHints;',
    'selectionHints: prefsSelectionHints ? prefsSelectionHints.checked : false,',
  ]);
  assert.doesNotMatch(read('renderer', 'web', 'app.css'), /prefs-/);
  assert.deepStrictEqual(Object.keys(prefsGate({ proxyEnabled: false })).sort(), ['compactOnResume', 'contextHints', 'semanticHints']);
});

test('desktop: a window arms its own workspace session, a sender with no window is refused, and a destroyed window gives its peek up', async () => {
  const dir = mkTmpRoot('clx-desksel-');
  const stores = initStores(dir, { log: quietLog, registryDir: path.join(dir, 'registry'), resourcesDir: path.join(dir, 'no-seed') });
  stores.uiSettings.set({ selectionHints: true });
  const m = selectionManager(stores);
  const handlers = new Map();
  const target = {
    handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn),
    enableSelectionServices: true, manager: m.manager, surfaceOfSender: () => 'desktop',
    workspaceOfSenderStrict: (e) => e.sender.ws, workspaceOfSender: () => 'ws-a',
  };
  registerIpcHandlers(new Proxy(target, {
    get: (o, k) => (k in o ? o[k] : () => () => {}),
    has: (o, k) => k in o,
  }));
  const win = (ws) => { const s = { ws, dead: false, isDestroyed: () => s.dead }; return { sender: s }; };
  const [first, second, closing] = [win('ws-a'), win('ws-a'), win(null)];
  assert.deepStrictEqual(await handlers.get(ARM)(closing, 'one', { text: 'alpha line' }), NOT_HERE);
  assert.strictEqual((await handlers.get(ARM)(first, 'one', { text: 'alpha line' })).armed, true);
  assert.deepStrictEqual(await handlers.get(ARM)(second, 'one', { text: 'beta line' }), HELD);
  first.sender.dead = true;
  assert.strictEqual((await handlers.get(ARM)(second, 'one', { text: 'beta line' })).armed, true);
});
