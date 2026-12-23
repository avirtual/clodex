'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { createDmStore, withDmEvents, MESSAGES_CHANGED } = require('../dm-store');
const { maskSecrets } = require('../log-mask');
const { createDmRoute, HINT_SETTING } = require('../renderer/lib/dm-route');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = Date.UTC(2026, 11, 21, 9, 0, 0);
const SECRET_PATH = '/srv/clodex/userdata/dm-store.sqlite';
const ROW = { kind: 'dm', fromName: 'alice', fromGen: 1, fromPeer: null, toName: 'bob', toGen: 2, toPeer: null, team: 't', ts: T0, body: 'zebra quartz lantern' };

async function rig(t, { host = '127.0.0.1', token = null, insecure = false, retainDays = 90, storeOver = null } = {}) {
  const dir = mkTmpRoot('clx-msgweb-');
  const manager = mk({ log: quietLog });
  const typed = [];
  manager.write = (name, data) => { typed.push([name, data]); };
  const settings = { dmStore: { retainDays }, [HINT_SETTING]: true };
  const uiSettings = { get: () => settings, set: (p) => Object.assign(settings, p) };
  const raw = createDmStore({ dbPath: path.join(dir, 'dm-store.sqlite'), fs, maskSecrets, log: quietLog, now: () => T0, getRetainDays: () => retainDays });
  const store = withDmEvents(raw, (m) => manager._broadcastToMessageReaders(MESSAGES_CHANGED, m));
  const served = storeOver ? { ...store, ...storeOver } : store;
  const web = createWebHost({
    engine: { manager, stores: { uiSettings }, getDmStore: () => served },
    log: quietLog, port: 0, host, token, insecure, userDataPath: dir,
  });
  if (!web._server.listening) await new Promise((res) => web._server.once('listening', res));
  t.after(() => { web.close(); store.close(); });
  return { web, store, manager, typed, settings, port: web._server.address().port };
}

function dial(port, { url = '', headers } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${url}`, headers ? { headers } : undefined);
  const frames = [];
  const raws = [];
  let wake = () => {};
  let ended = false;
  ws.on('message', (raw) => { raws.push(String(raw)); frames.push(JSON.parse(raw)); wake(); });
  ws.on('close', () => { ended = true; wake(); });
  ws.on('error', () => { ended = true; wake(); });
  const opened = new Promise((res) => { ws.once('open', () => res(true)); ws.once('error', () => res(false)); ws.once('close', () => res(false)); });
  const send = (frame) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame)); };
  const find = async (pred) => {
    for (;;) {
      const hit = frames.find(pred);
      if (hit || ended) return hit || null;
      await new Promise((r) => { wake = r; });
    }
  };
  let seq = 0;
  const invoke = async (channel, ...args) => {
    const id = `q${++seq}`;
    send({ t: 'invoke', id, channel, args });
    return find((f) => f.t === 'reply' && f.id === id);
  };
  return { ws, opened, send, find, invoke, frames, raws };
}

async function page(port, { token, workspaceId } = {}) {
  const c = dial(port, { url: token ? `?token=${token}` : '' });
  assert.strictEqual(await c.opened, true, 'ENTER: the socket opened');
  c.send({ t: 'hello', token, workspaceId });
  c.send({ t: 'invoke', id: 'fence', channel: 'messages:stats', args: [] });
  await c.find((f) => f.id === 'fence');
  assert.ok(c.frames.some((f) => f.t === 'welcome'), 'ENTER: the hello was accepted');
  return c;
}

const TOKENED = { token: 'sekret' };
const CONNECTIONS = [
  { label: 'verified token', node: TOKENED, url: '?token=sekret', hello: { t: 'hello', token: 'sekret' }, granted: true },
  { label: 'tokenless node, loopback listener', node: {}, url: '', hello: { t: 'hello' }, granted: true },
  { label: 'tokenless node, all-interfaces listener with the insecure override', node: { host: '0.0.0.0', insecure: true }, url: '', hello: { t: 'hello' }, granted: true },
  { label: 'tokenless node, all-interfaces listener reached by LAN address', node: { host: '0.0.0.0', insecure: true }, url: '', headers: { host: '192.168.1.20', origin: 'http://192.168.1.20' }, hello: { t: 'hello' }, granted: true },
  { label: 'tokenless node, all-interfaces listener without the override', node: { host: '0.0.0.0' }, url: '', hello: { t: 'hello' }, granted: false },
  { label: 'wrong token on the upgrade', node: TOKENED, url: '?token=wrong', hello: { t: 'hello', token: 'wrong' }, granted: false },
  { label: 'wrong token in the hello', node: TOKENED, url: '?token=sekret', hello: { t: 'hello', token: 'wrong' }, granted: false },
  { label: 'phone or operator-client key', node: TOKENED, url: `?token=opc_${'a'.repeat(64)}`, hello: { t: 'hello', token: `opc_${'a'.repeat(64)}` }, granted: false },
  { label: 'client-claimed capability in a refused hello', node: TOKENED, url: '?token=sekret', hello: { t: 'hello', surface: 'desktop', terminalWrite: true, viewerOnHost: true }, granted: false },
  { label: 'no hello', node: {}, url: '', hello: null, granted: false },
];

async function probe(r, row) {
  const c = dial(r.port, { url: row.url, headers: row.headers });
  await c.opened;
  if (row.hello) c.send(row.hello);
  c.send({ t: 'send', channel: 'pty-input', args: ['bob', 'ls\r'] });
  const search = await c.invoke('messages:search', {});
  const stats = await c.invoke('messages:stats');
  const get = await c.invoke('messages:get', r.id);
  const before = c.frames.length;
  r.store.record({ ...ROW, ts: T0 + 1, body: 'second' });
  await c.invoke('messages:stats');
  const event = c.frames.slice(before).some((f) => f.t === 'event' && f.channel === 'messages:changed');
  c.ws.close();
  return {
    types: r.typed.length > 0,
    reads: { search: !!(search && search.ok && search.value.ok), stats: !!(stats && stats.ok && stats.value.ok), get: !!(get && get.ok && get.value.ok), event },
  };
}

for (const row of CONNECTIONS) {
  test(`gate: ${row.label}: Messages is ${row.granted ? 'granted' : 'refused'}, exactly as terminal input is`, async (t) => {
    const r = await rig(t, row.node);
    r.id = r.store.record(ROW);
    assert.ok(r.id, 'ENTER: the row was stored');
    const got = await probe(r, row);
    assert.deepStrictEqual(got.reads, { search: row.granted, stats: row.granted, get: row.granted, event: row.granted });
    assert.strictEqual(got.types, row.granted, 'terminal input');
  });
}

test('gate: messages-capable equals terminal-write-capable for one connection as its capability changes', async (t) => {
  const r = await rig(t);
  r.store.record(ROW);
  const c = await page(r.port);
  const [conn] = [...r.web._workspaceConns.values()].flatMap((s) => [...s]);
  const search = r.web._handlers.get('messages:search');
  assert.strictEqual(search(conn.senderToken, {}).ok, true, 'ENTER: the live connection reads');
  conn.authed = false;
  assert.deepStrictEqual(search(conn.senderToken, {}), { ok: false, error: 'the message store is not readable from this connection' });
  c.send({ t: 'send', channel: 'pty-input', args: ['bob', 'ls\r'] });
  assert.strictEqual(await c.invoke('messages:stats'), null, 'the host closed the connection');
  assert.deepStrictEqual(r.typed, []);
  assert.strictEqual(search({}, {}).ok, false, 'a sender with no connection');
});

test('read: a page gets the whole node store whatever workspace it names, and a body only from the single-row read', async (t) => {
  const r = await rig(t);
  const a = r.store.record({ ...ROW, body: 'first body' });
  const b = r.store.record({ ...ROW, fromName: 'deleted-seat', ts: T0 + 1, body: `${'w'.repeat(300)} tail-word` });
  const c = await page(r.port, { workspaceId: 'some-other-workspace' });
  const list = (await c.invoke('messages:search', { workspaceId: 'default' })).value;
  assert.deepStrictEqual([list.ok, list.total, list.rows.map((x) => x.id)], [true, 2, [b, a]]);
  assert.ok(list.rows.every((x) => !('body' in x)));
  assert.ok(!JSON.stringify(list).includes('tail-word'));
  assert.strictEqual((await c.invoke('messages:get', b)).value.row.body, `${'w'.repeat(300)} tail-word`);
  assert.deepStrictEqual((await c.invoke('messages:search', { name: 'DELETED' })).value.rows.map((x) => x.id), [b]);
});

test('read-only: the page reaches three messages channels and none of them touches a store write', async (t) => {
  const calls = [];
  const trap = (name) => (...a) => { calls.push([name, ...a]); return null; };
  const r = await rig(t, { storeOver: { record: trap('record'), outcome: trap('outcome'), sweep: trap('sweep'), close: trap('close') } });
  const id = r.store.record(ROW);
  assert.deepStrictEqual([...r.web._handlers.keys()].filter((k) => k.startsWith('messages:')).sort(), ['messages:get', 'messages:search', 'messages:stats']);
  const c = await page(r.port);
  await c.invoke('messages:stats', { retainDays: 0 });
  await c.invoke('messages:search', { outcome: 'delivered', delete: true });
  await c.invoke('messages:get', id, { outcome: 'delivered' });
  for (const verb of ['delete', 'remove', 'outcome', 'record', 'sweep', 'clear']) {
    const reply = await c.invoke(`messages:${verb}`, id);
    assert.deepStrictEqual([reply.ok, reply.error], [false, `no handler: messages:${verb}`]);
  }
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(r.store.getAny(id).outcome, null);
});

test('limits: query length, page size and response bytes are capped on the server', async (t) => {
  const r = await rig(t);
  const ids = [];
  for (let i = 0; i < 230; i++) ids.push(r.store.record({ ...ROW, ts: T0 + i, body: `m${i}` }));
  const c = await page(r.port);
  const tooLong = { ok: false, error: 'the search text is too long' };
  for (const field of ['query', 'name', 'peer', 'kind', 'beforeId']) {
    assert.deepStrictEqual((await c.invoke('messages:search', { [field]: 'x'.repeat(4097) })).value, tooLong, field);
    assert.strictEqual((await c.invoke('messages:search', { [field]: 'x'.repeat(4096) })).value.ok, true, field);
  }
  const page1 = (await c.invoke('messages:search', { limit: 100000 })).value;
  assert.deepStrictEqual([page1.rows.length, page1.total], [200, 230]);
  assert.strictEqual((await c.invoke('messages:search', {})).value.rows.length, 50);
});

test('limits: a page over the byte cap drops its oldest rows and stays pageable; one oversize row is a fixed error', async (t) => {
  const big = (i) => ({ id: `b${i}`, ts: i, snippet: 'y'.repeat(300 * 1024) });
  const state = { rows: [big(1), big(2), big(3), big(4), big(5)] };
  const r = await rig(t, { storeOver: {
    searchAll: () => ({ rows: state.rows, total: 9 }),
    getAny: () => ({ id: 'huge', body: 'z'.repeat(1024 * 1024) }),
  } });
  const c = await page(r.port);
  const got = (await c.invoke('messages:search', {})).value;
  assert.deepStrictEqual([got.ok, got.total, got.rows.map((x) => x.id)], [true, 9, ['b1', 'b2', 'b3']]);
  const tooLarge = { ok: false, error: 'the message is too large to show' };
  state.rows = [{ id: 'one', snippet: 'y'.repeat(1024 * 1024) }];
  assert.deepStrictEqual((await c.invoke('messages:search', {})).value, tooLarge);
  assert.deepStrictEqual((await c.invoke('messages:get', 'huge')).value, tooLarge);
});

test('limits: the largest storable body still opens whole', async (t) => {
  const r = await rig(t);
  const body = '\u0001'.repeat(64 * 1024);
  const id = r.store.record({ ...ROW, body });
  const c = await page(r.port);
  const got = (await c.invoke('messages:get', id)).value;
  assert.strictEqual(got.ok, true);
  assert.strictEqual(got.row.body, body);
});

test('errors: a failed read answers a fixed string on the socket, never the exception text or a path', async (t) => {
  const boom = () => { throw new Error(`unable to open ${SECRET_PATH}`); };
  const r = await rig(t, { storeOver: { searchAll: boom, getAny: boom, stats: boom } });
  const c = await page(r.port);
  const fixed = { ok: false, error: 'the message store could not be read' };
  for (const [channel, arg] of [['messages:search', {}], ['messages:get', 'x'], ['messages:stats', undefined]]) {
    assert.deepStrictEqual((await c.invoke(channel, arg)).value, fixed, channel);
  }
  assert.ok(!c.raws.join('\n').includes(SECRET_PATH));
});

test('errors: a query the real store fails on answers the fixed error, not an empty list', async (t) => {
  const broken = createDmStore({ dbPath: path.join(mkTmpRoot('clx-msgweb-bad-'), 'dm-store.sqlite'), fs, maskSecrets, log: quietLog,
    openDatabase: () => ({ exec() {}, close() {}, prepare: (sql) => { if (/snippet|COUNT\(\*\) AS n FROM dm WHERE/.test(sql)) throw new Error(`disk I/O error ${SECRET_PATH}`); return { get: () => ({ n: 0, oldest: null }), run() {}, all: () => [] }; } }) });
  assert.strictEqual(broken.available, true, 'ENTER: the broken store opened');
  const r = await rig(t, { storeOver: { searchAll: broken.searchAll } });
  const c = await page(r.port);
  assert.deepStrictEqual(await c.invoke('messages:search', {}), { t: 'reply', id: 'q1', ok: true, value: { ok: false, error: 'the message store could not be read' } });
  assert.ok(!c.raws.join('\n').includes(SECRET_PATH));
});

test('event: every page of the node gets messages:changed as metadata, with no body on the socket frame', async (t) => {
  const r = await rig(t);
  const one = await page(r.port, { workspaceId: 'w1' });
  const two = await page(r.port, { workspaceId: 'w2' });
  const id = r.store.record(ROW);
  const want = { t: 'event', channel: 'messages:changed', args: [{ id, ts: T0, kind: 'dm', from: 'alice', fromPeer: null, to: 'bob', toPeer: null, outcome: null, bytes: 20 }] };
  for (const c of [one, two]) {
    await c.invoke('messages:stats');
    assert.deepStrictEqual(c.frames.filter((f) => f.t === 'event' && f.channel === 'messages:changed'), [want]);
    for (const word of ['zebra', 'quartz', 'lantern']) assert.ok(!c.raws.join('\n').includes(word), word);
  }
});

function routeOver(c) {
  const value = async (p) => { const f = await p; if (!f || !f.ok) throw new Error('refused'); return f.value; };
  return createDmRoute({ api: {
    messagesStats: () => value(c.invoke('messages:stats')),
    getSettings: async () => ({ [HINT_SETTING]: true }),
    setSettings: async () => {},
  } });
}

for (const [label, retainDays, stored, unstored] of [
  ['on', 90, 'hide', 'draw'],
  ['off', 0, 'draw', 'draw'],
]) {
  test(`traffic log: over the web socket, with the store ${label}, a stored dm is '${stored}' and an unstored one '${unstored}'`, async (t) => {
    const r = await rig(t, { retainDays });
    const route = routeOver(await page(r.port));
    await route.refresh();
    assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'x' }), stored);
    assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'x', unstored: true }), unstored);
    assert.strictEqual(route.decide({ type: 'notify', from: 'a', to: 'b', body: 'x' }), 'draw');
  });
}

test('traffic log: a connection the store refuses keeps drawing every dm', async () => {
  const route = createDmRoute({ api: {
    messagesStats: async () => ({ ok: false, error: 'the message store is not readable from this connection' }),
    getSettings: async () => ({}),
    setSettings: async () => { throw new Error('no hint is due'); },
  } });
  await route.refresh();
  assert.strictEqual(route.decide({ type: 'dm', from: 'a', to: 'b', body: 'x' }), 'draw');
  assert.strictEqual(route.storeOn(), false);
});
