'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createDmStore, withDmEvents, MESSAGES_CHANGED } = require('../dm-store');
const { maskSecrets } = require('../log-mask');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { mk } = require('./lib/session-fixtures');
const { API_CONTRACT } = require('../api-contract');
const { initStores } = require('../stores.js');
const { registerIpcHandlers } = require('../ipc-handlers');
const { ipcDmHidden, exportHeadLines, DM_MOVED_EXPORT_HEAD, DM_MOVED_LINE } = require('../renderer/lib/ipc-export');
const { createDmRoute, HINT_SETTING } = require('../renderer/lib/dm-route');

const REPO = path.join(__dirname, '..');
const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = Date.UTC(2026, 11, 21, 9, 0, 0);
const src = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');

function fakeWin() {
  const w = { sent: [], webContents: { send: (...a) => w.sent.push(a) }, isDestroyed: () => false, isFocused: () => true, show() {}, focus() {} };
  return w;
}

function hostRig({ retainDays = 90 } = {}) {
  const m = mk({ log: quietLog });
  const desk = fakeWin();
  const web = fakeWin();
  m.registerWindow('ws-desk', desk, { desktop: true });
  m.registerWindow('ws-web', web);
  const broadcastChannels = [];
  const realBroadcast = m._broadcast.bind(m);
  m._broadcast = (ch, ...a) => { broadcastChannels.push(ch); realBroadcast(ch, ...a); };
  const dir = mkTmpRoot('clx-msglive-');
  const raw = createDmStore({ dbPath: path.join(dir, 'dm-store.sqlite'), fs, maskSecrets, log: quietLog, now: () => T0, getRetainDays: () => retainDays });
  const store = withDmEvents(raw, (meta) => m._broadcastDesktop(MESSAGES_CHANGED, meta));
  return { m, desk, web, broadcastChannels, store };
}

const ROW = { kind: 'dm', fromName: 'alice', fromGen: 1, fromPeer: null, toName: 'bob', toGen: null, toPeer: 'box', team: 't', ts: T0, body: 'zebra quartz lantern' };

test('event: a recorded row and its outcome change each reach the desktop renderer as metadata, with no body', (t) => {
  const { m, desk, store } = hostRig();
  t.after(() => store.close());
  assert.ok(m, 'ENTER: the manager is built');
  const id = store.record(ROW);
  assert.ok(id, 'ENTER: the row was stored');
  assert.strictEqual(store.outcome(id, 'refused:no-such-agent'), true);
  assert.strictEqual(store.outcome('no-such-id', 'delivered'), false);
  assert.deepStrictEqual(desk.sent, [
    ['messages:changed', { id, ts: T0, kind: 'dm', from: 'alice', fromPeer: null, to: 'bob', toPeer: 'box', outcome: null, bytes: 20 }],
    ['messages:changed', { id, ts: T0, kind: 'dm', from: 'alice', fromPeer: null, to: 'bob', toPeer: 'box', outcome: 'refused:no-such-agent', bytes: 20 }],
  ]);
  const wire = JSON.stringify(desk.sent);
  for (const word of ['zebra', 'quartz', 'lantern']) assert.ok(!wire.includes(word), word);
  for (const [, payload] of desk.sent) assert.ok(!('body' in payload) && !('snippet' in payload));
});

test('event: a store switched off records nothing and sends nothing', (t) => {
  const { desk, store } = hostRig({ retainDays: 0 });
  t.after(() => store.close());
  assert.strictEqual(store.record(ROW), null);
  assert.deepStrictEqual(desk.sent, []);
});

test('closed door: the web and phone server never get the event — a window registered without the desktop flag is skipped', (t) => {
  const { desk, web, store } = hostRig();
  t.after(() => store.close());
  store.record(ROW);
  assert.strictEqual(desk.sent.length, 1, 'ENTER: the desktop window got it');
  assert.deepStrictEqual(web.sent, []);
  assert.match(src('main.js'), /manager\.registerWindow\(workspaceId, win, \{ desktop: true \}\);/);
  assert.match(src('web-host.js'), /manager\.registerWindow\(conn\.workspaceId, h\);/);
  assert.ok(src('remote.js').includes("this._broadcast('assistant', { rev });"), 'ENTER: the phone SSE fan-out is remote.js _broadcast');
  assert.ok(!/messages:changed|MESSAGES_CHANGED|_broadcastDesktop/.test(src('remote.js') + src('remote-wiring.js') + src('web-host.js')));
});

test('closed door: the plugin event bus and peers never get the event — it does not ride _broadcast', (t) => {
  const { desk, broadcastChannels, store } = hostRig();
  t.after(() => store.close());
  const id = store.record(ROW);
  store.outcome(id, 'delivered');
  assert.strictEqual(desk.sent.length, 2, 'ENTER: both events were sent');
  assert.deepStrictEqual(broadcastChannels, []);
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-l', '-E', 'messages:changed|MESSAGES_CHANGED|_broadcastDesktop', '--', '*.js', ':!test/**'], { cwd: REPO, encoding: 'utf8' });
  } catch (e) { if (e.status !== 1) throw e; }
  assert.deepStrictEqual(out.split('\n').filter(Boolean).sort(), ['api-contract.js', 'dm-store.js', 'engine.js', 'session-manager.js']);
  assert.ok(src('engine.js').includes('}), (m) => manager._broadcastDesktop(MESSAGES_CHANGED, m));'));
  assert.deepStrictEqual(API_CONTRACT.filter((r) => r.channel === 'messages:changed'), [{ name: 'onMessagesChanged', kind: 'on', channel: 'messages:changed' }]);
});

for (const [label, makeStore] of [
  ['retain days 0', () => createDmStore({ dbPath: path.join(mkTmpRoot('clx-msglive-off-'), 'dm-store.sqlite'), fs, maskSecrets, log: quietLog, now: () => T0, getRetainDays: () => 0 })],
  ['record throws', () => ({ record() { throw new Error('SQLITE_BUSY'); }, outcome() { return false; }, close() {} })],
]) {
  test(`host: a local dm the store did not record (${label}) is broadcast unstored, so a renderer that believes the store is on still draws it`, async (t) => {
    const store = makeStore();
    t.after(() => store.close());
    const m = mk({ log: quietLog, getDmStore: () => store });
    const rows = [];
    m._broadcast = (ch, payload) => { if (ch === 'ipc-message') rows.push(payload); };
    m.sessions.set('sh', { name: 'sh', agentType: null });
    await m._handleIntent('alice', { type: 'dm', target: 'sh', body: 'zebra' });
    const dm = rows.filter((r) => r.type === 'dm');
    assert.strictEqual(dm.length, 1, 'ENTER: the dm was broadcast');
    assert.strictEqual(dm[0].unstored, true);
    assert.strictEqual(ipcDmHidden(dm[0], true), false);
  });
}

test('host: a local dm the store recorded is broadcast without the unstored flag, and a store-on renderer hides it', async (t) => {
  const { store } = hostRig();
  t.after(() => store.close());
  const m = mk({ log: quietLog, getDmStore: () => store });
  const rows = [];
  m._broadcast = (ch, payload) => { if (ch === 'ipc-message') rows.push(payload); };
  m.sessions.set('sh', { name: 'sh', agentType: null });
  await m._handleIntent('alice', { type: 'dm', target: 'sh', body: 'zebra' });
  const dm = rows.filter((r) => r.type === 'dm');
  assert.strictEqual(dm.length, 1, 'ENTER: the dm was broadcast');
  assert.ok(!('unstored' in dm[0]));
  assert.strictEqual(ipcDmHidden(dm[0], true), true);
});

const ON = { ok: true, available: true, retainDays: 90 };

const TRAFFIC = [
  ['dm', {}, false],
  ['dm', { body: 'UNDELIVERED (no such agent): hi' }, false],
  ['dm', { unstored: true, body: 'WIRE relay a→b: hi' }, true],
  ['spill', { verb: 'dm', path: '/x.md' }, false],
  ['spill', { verb: 'task.add', path: '/x.md' }, true],
  ['spill', { verb: 'prose', path: '/x.md' }, true],
  ['notify', {}, true],
  ['remind', {}, true],
  ['exec', {}, true],
  ['context', {}, true],
  ['spawn', {}, true],
  ['task', {}, true],
  ['system', {}, true],
  ['attention', {}, true],
  ['file', {}, true],
  ['term', {}, true],
  ['sub', {}, true],
  ['reboot', {}, true],
  ['intent', {}, true],
  ['keepwarm', {}, true],
  ['restart-wait', {}, true],
  ['review-done', {}, true],
  ['team-review', {}, true],
  ['exit', {}, true],
  [undefined, { kind: 'peer-control' }, true],
];

test('traffic: with the store on, the desktop log drops stored dms and their spill link and draws every other type', async () => {
  const route = createDmRoute({ api: apiWith({ stats: ON, settings: { [HINT_SETTING]: true } }), desktop: true });
  await route.refresh();
  for (const [type, extra, drawn] of TRAFFIC) {
    const msg = { type, from: 'a', to: 'b', body: 'x', ...extra };
    assert.strictEqual(!ipcDmHidden(msg, true), drawn, `${type} ${JSON.stringify(extra)}`);
    assert.strictEqual(route.decide(msg) === 'draw', drawn, `route ${type} ${JSON.stringify(extra)}`);
  }
});


function apiWith(state) {
  const calls = [];
  return {
    calls,
    messagesStats: async () => { calls.push('messagesStats'); return state.stats; },
    getSettings: async () => { calls.push('getSettings'); return state.settings || {}; },
    setSettings: async (p) => { calls.push(['setSettings', p]); },
  };
}

test('fallback: store on hides dm rows, store off or unavailable draws them, in both directions', async () => {
  const state = { stats: ON, settings: { [HINT_SETTING]: true } };
  const route = createDmRoute({ api: apiWith(state), desktop: true });
  const dm = { type: 'dm', from: 'a', to: 'b', body: 'x' };
  assert.strictEqual(route.decide(dm), 'draw', 'before the store state is known');
  await route.refresh();
  assert.strictEqual(route.decide(dm), 'hide');
  state.stats = { ok: true, available: true, retainDays: 0 };
  await route.refresh();
  assert.strictEqual(route.decide(dm), 'draw');
  state.stats = ON;
  await route.refresh();
  assert.strictEqual(route.decide(dm), 'hide');
  state.stats = { ok: true, available: false, retainDays: 90 };
  await route.refresh();
  assert.strictEqual(route.decide(dm), 'draw');
  state.stats = { ok: false, error: 'the message store is read from the desktop app only' };
  await route.refresh();
  assert.strictEqual(route.decide(dm), 'draw');
});

test('fallback: the renderer reads the store state at start and again when Preferences are saved', () => {
  const r = src('renderer/renderer.js');
  assert.ok(r.includes('const dmRoute = createDmRoute({ api: window.api, desktop: !(window.__CLODEX_WEB__ || !window.require) });\n'
    + 'const { appendIpcEntry } = createIpcLog({ host: drawerHost, openFilePeek, showToast, dmRoute });\ndmRoute.refresh();'));
  assert.match(r, /async function writePrefsSettings\(\) \{[\s\S]*?await dmRoute\.refresh\(\);\n\}/);
  assert.match(src('renderer/ipc-log.js'), /function appendIpcEntry\(msg\) \{\n {4}const verdict = dmRoute \? dmRoute\.decide\(msg\) : 'draw';\n {4}if \(verdict !== 'draw'\) \{/);
});

test('web: the web and phone traffic view keeps drawing dms and never asks for the store state', async () => {
  const api = apiWith({ stats: ON, settings: {} });
  const route = createDmRoute({ api, desktop: false });
  await route.refresh();
  assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'x' }), 'draw');
  assert.strictEqual(route.decide({ type: 'spill', verb: 'dm', from: 'clodex', to: 'a', body: 'x' }), 'draw');
  assert.strictEqual(route.storeOn(), false);
  assert.deepStrictEqual(api.calls, []);
});

test('export: with the store on the saved log says where the direct messages went; off, it says nothing', () => {
  assert.deepStrictEqual(exportHeadLines({ dropped: 0, lines: 3, dmMoved: true }), ['# Direct messages are now under File ▸ Messages; this log does not list them']);
  assert.deepStrictEqual(exportHeadLines({ dropped: 2, lines: 3, dmMoved: true }), ['# 2 older message(s) dropped (buffer keeps the last 5000)', DM_MOVED_EXPORT_HEAD]);
  assert.deepStrictEqual(exportHeadLines({ dropped: 0, lines: 3, dmMoved: false }), []);
  assert.deepStrictEqual(exportHeadLines({ dropped: 0, lines: 0, dmMoved: true }), []);
  assert.match(src('renderer/ipc-log.js'), /exportHeadLines\(\{ dropped: exportDropped, lines: exportLines\.length, dmMoved: !!\(dmRoute && dmRoute\.storeOn\(\)\) \}\)/);
});

test('hint: the first dm the log would have drawn shows the moved line once, remembered in ui settings', async () => {
  const api = apiWith({ stats: ON, settings: {} });
  const route = createDmRoute({ api, desktop: true });
  await route.refresh();
  assert.strictEqual(route.decide({ type: 'notify', from: 'a', to: 'user', body: 'x' }), 'draw');
  assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'x' }), 'hint');
  assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'y' }), 'hide');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepStrictEqual(api.calls.filter((c) => Array.isArray(c)), [['setSettings', { messagesMovedHint: true }]]);
  assert.strictEqual(DM_MOVED_LINE, 'Direct messages are now under File ▸ Messages');
  const later = createDmRoute({ api: apiWith({ stats: ON, settings: { messagesMovedHint: true } }), desktop: true });
  await later.refresh();
  assert.strictEqual(later.decide({ type: 'dm', from: 'a', to: 'b', body: 'x' }), 'hide');
});

test('hint: ui settings keep the remembered flag, a later partial write does not clear it, and settings:get hands it on', () => {
  const dir = mkTmpRoot('clx-msghint-');
  const { uiSettings, agentDefaults } = initStores(dir, { log: quietLog, registryDir: path.join(dir, 'registry'), resourcesDir: path.join(dir, '__no_seed__') });
  assert.strictEqual(uiSettings.get().messagesMovedHint, false);
  uiSettings.set({ messagesMovedHint: true });
  uiSettings.set({ theme: uiSettings.get().theme });
  assert.strictEqual(uiSettings.get().messagesMovedHint, true);
  const handlers = new Map();
  registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: quietLog, uiSettings, agentDefaults });
  assert.strictEqual(handlers.get('settings:get')({}).messagesMovedHint, true);
});
