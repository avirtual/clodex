'use strict';

const { test, mock, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const https = require('https');
const net = require('net');
const { PeerConnection, PeerManager } = require('../peer-client');
const { createPeerWiring } = require('../peer-wiring');

const TOKEN = 'tok-made-up-1';
const BEARER = `Bearer ${TOKEN}`;
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); mock.restoreAll(); mock.timers.reset(); });

const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
async function until(cond, what) {
  for (let i = 0; i < 5000 && !cond(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), what);
}

function countDials() {
  const seen = { requests: 0, sockets: 0, headers: 0 };
  for (const mod of [http, https]) {
    const real = mod.request;
    mock.method(mod, 'request', (...a) => { seen.requests += 1; return real(...a); });
  }
  const connect = net.Socket.prototype.connect;
  mock.method(net.Socket.prototype, 'connect', function (...a) { seen.sockets += 1; return connect.apply(this, a); });
  const headers = PeerConnection.prototype._authHeaders;
  mock.method(PeerConnection.prototype, '_authHeaders', function () { seen.headers += 1; return headers.call(this); });
  return seen;
}

const NOTHING = { requests: 0, sockets: 0, headers: 0 };

async function listen(handler) {
  const seen = [];
  const sockets = new Set();
  let connections = 0;
  const server = http.createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization]);
    handler(req, res);
  });
  server.on('connection', (s) => { connections += 1; sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); });
  cleanups.push(close);
  return { url: `http://127.0.0.1:${server.address().port}`, seen, connections: () => connections, open: () => sockets.size, close };
}

const json = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const HELLO = { ok: true, app: 'clodex', host: 'h', version: '1', caps: ['resources'] };

function peerNode(req, res) {
  if (req.url === '/api/peer/hello') return json(res, HELLO);
  if (req.url === '/api/events' || req.url.endsWith('/attach')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': open\n\n');
    return undefined;
  }
  if (req.url === '/api/resources') return json(res, { ok: true, resources: [{ name: 'sessions', subresources: { attach: ['get'] } }] });
  if (req.url === '/api/hold') return undefined;
  return json(res, { ok: true, sessions: [] });
}

function connection(url, extra = {}) {
  const emits = [];
  const conn = new PeerConnection({ id: 'box', label: 'box', url, token: TOKEN, emit: (...e) => emits.push(e), helloIntervalMs: 1000, ...extra });
  cleanups.push(async () => conn.stop());
  return { conn, emits };
}

const CALLS = [
  ['_request', (c, cb) => c._request('POST', '/api/sessions', { a: 1 }, cb)],
  ['_requestRaw', (c, cb) => c._requestRaw('POST', '/api/import', Buffer.from('x'), null, cb)],
  ['_requestBytes', (c, cb) => c._requestBytes('/api/blob', cb, 5000, 1000)],
];

function wired(peers, urlFor) {
  const store = { peers, peerAttached: {}, peerControlled: {}, peerVisible: {} };
  const emits = [];
  const synced = [];
  const mgr = new PeerManager({ emit: (...e) => emits.push(e) });
  const wiring = createPeerWiring({
    manager: { _broadcast() {}, _deliverClaimedDms() {} },
    log: { info() {}, error() {}, warn() {} },
    SELF_LABEL: 'self',
    scheduleAppMenuRefresh: () => {},
    getUiSettings: () => ({ get: () => store, set: (p) => Object.assign(store, p) }),
    getPeerManager: () => ({ sync: (rows) => { synced.push(rows); mgr.sync(rows); } }),
    setPeerManager: () => {},
    getTunnelManager: () => ({ sync() {}, urlFor, statuses: () => [] }),
    setTunnelManager: () => {},
  });
  cleanups.push(async () => mgr.stopAll());
  return { wiring, mgr, emits, synced };
}

test('a managed row resolves with no address while its tunnel is down and with the tunnel address while it is up; a direct row keeps its own', () => {
  let up = null;
  const { wiring, synced } = wired([
    { id: 's', label: 'S', sshHost: 'box-a', token: TOKEN },
    { id: 'k', label: 'K', kubectl: { target: 'svc/a' }, token: TOKEN },
    { id: 'd', label: 'D', url: 'http://127.0.0.1:9', token: TOKEN },
  ], (id) => (up ? up[id] : null));
  const SSH = '{"sshHost":"box-a","cloud":null,"remotePort":7900}';
  const K8S = '{"sshHost":null,"cloud":{"kind":"kubectl","block":{"target":"svc/a"}},"remotePort":7900}';
  const rows = (s, k) => [
    { id: 's', label: 'S', url: s, token: TOKEN, inbox: undefined, direct: false, managed: true, dest: SSH },
    { id: 'k', label: 'K', url: k, token: TOKEN, inbox: undefined, direct: false, managed: true, dest: K8S },
    { id: 'd', label: 'D', url: 'http://127.0.0.1:9', token: TOKEN, inbox: undefined, direct: true },
  ];
  wiring.resolvePeerUrls();
  up = { s: 'http://127.0.0.1:3', k: 'http://127.0.0.1:4' };
  wiring.resolvePeerUrls();
  up = null;
  wiring.resolvePeerUrls();
  assert.deepStrictEqual(synced, [rows(null, null), rows('http://127.0.0.1:3', 'http://127.0.0.1:4'), rows(null, null)]);
});

test('a managed peer whose tunnel is down has a connection that dials nothing, whatever is asked of it', async () => {
  const seen = countDials();
  const { wiring, mgr } = wired([{ id: 's', label: 'S', sshHost: 'box-a', token: TOKEN }], () => null);
  wiring.resolvePeerUrls();
  const conn = mgr.get('s');
  assert.ok(conn, 'ENTER: the row has a connection object');
  for (const [, call] of CALLS) call(conn, () => {});
  conn._sse('/api/events', { onClose: () => {} });
  await ticks();
  assert.deepStrictEqual(seen, NOTHING);
  assert.deepStrictEqual([conn.status().url, conn.status().urlHasCredentials, conn.status().online, conn.status().direct], [null, false, false, false]);
});

test('each request function with no address answers later with the error of a refused connection, and builds no header', async () => {
  const dead = await listen(peerNode);
  await dead.close();
  for (const [name, call] of CALLS) {
    const real = await new Promise((r) => call(connection(dead.url).conn, r));
    assert.strictEqual(real.code, 'ECONNREFUSED', `ENTER: ${name} on a refused connection`);
    const seen = countDials();
    const { conn } = connection(null);
    let sync = true;
    const got = await new Promise((r) => call(conn, (...a) => r({ args: a, sync })) || (sync = false));
    assert.deepStrictEqual([name, got.args.length, got.args[0] instanceof Error, got.args[0].code, got.args[0].message, got.args[0].bodySent, got.sync],
      [name, 1, true, 'ECONNREFUSED', 'connect ECONNREFUSED', undefined, false]);
    assert.deepStrictEqual(seen, NOTHING, name);
    mock.restoreAll();
  }
});

test('a stream with no address closes once, later, without opening or being refused', async () => {
  const seen = countDials();
  const { conn } = connection(null);
  const calls = [];
  conn._sse('/api/events', { onOpen: () => calls.push('open'), onRefused: () => calls.push('refused'), onStable: () => calls.push('stable'), onClose: () => calls.push('close') });
  assert.deepStrictEqual(calls, []);
  await ticks();
  assert.deepStrictEqual([calls, seen], [['close'], NOTHING]);
});

test('the public calls read an unaddressed peer as an unreachable one', async () => {
  const { conn } = connection(null, { selfLabel: 'laptop' });
  assert.deepStrictEqual(await conn.suiteDeskClaim('sess-00000001'), { status: 0, body: null, error: 'connect ECONNREFUSED' });
  assert.deepStrictEqual(await new Promise((r) => conn.getCatalogs(r)), { ok: false, error: 'connect ECONNREFUSED' });
});

test('the hello loop with no address keeps its interval, sends nothing and stays offline', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const seen = countDials();
  const { conn, emits } = connection(null);
  let hellos = 0;
  const request = conn._request;
  conn._request = function (...a) { hellos += 1; return request.apply(this, a); };
  conn.start();
  await ticks();
  const at = [hellos];
  for (const ms of [999, 1, 999, 1]) { mock.timers.tick(ms); await ticks(); at.push(hellos); }
  assert.deepStrictEqual(at, [1, 1, 2, 2, 3]);
  assert.deepStrictEqual([seen, conn.online, emits], [NOTHING, false, []]);
});

test('repoint from no address to an address says hello there with the token and comes online', async () => {
  const node = await listen(peerNode);
  const { conn } = connection(null);
  conn.attach('sess');
  conn.start();
  await ticks();
  assert.deepStrictEqual([conn.online, node.seen], [false, []]);
  conn.repoint(node.url);
  await until(() => conn._attachments.get('sess').req && conn._eventsReq, 'the streams open');
  assert.deepStrictEqual(node.seen[0], ['GET', '/api/peer/hello', BEARER]);
  assert.strictEqual(conn.online, true);
});

test('repoint from an address to none closes the streams, goes offline and sends nothing afterwards', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const node = await listen(peerNode);
  const { conn } = connection(node.url);
  conn.attach('sess');
  conn.start();
  await until(() => conn._attachments.get('sess').req && conn._eventsReq, 'ENTER: the streams are open');
  await ticks();
  conn.repoint(null);
  assert.deepStrictEqual([conn.url, conn.online, conn._eventsReq, conn._attachments.get('sess').req, conn._attachments.get('sess').wanted], [null, false, null, null, true]);
  await until(() => node.open() === 0, 'every socket closed');
  const before = [node.seen.length, node.connections()];
  const seen = countDials();
  for (const [, call] of CALLS) await new Promise((r) => call(conn, r));
  for (let i = 0; i < 5; i++) { mock.timers.tick(30000); await ticks(); }
  assert.deepStrictEqual([node.seen.length, node.connections()], before);
  assert.deepStrictEqual([seen, conn.online], [NOTHING, false]);
});

for (const [how, close] of [['repoint to no address', (c) => c.repoint(null)], ['stop', (c) => c.stop()]]) {
  test(`${how} settles the requests still waiting for a socket instead of sending them to the old address`, async () => {
    const node = await listen(peerNode);
    const { conn } = connection(node.url);
    const errs = [];
    for (let i = 0; i < 11; i++) conn._request('GET', '/api/hold', null, (e) => errs.push([e && e.code, e && e.bodySent]));
    await until(() => node.seen.length === 8, 'ENTER: the pool is full');
    await ticks();
    assert.deepStrictEqual([node.seen.length, errs.length], [8, 0], 'ENTER: three requests wait');
    close(conn);
    await until(() => errs.length === 11 && node.open() === 0, 'every request answered');
    await ticks(50);
    assert.deepStrictEqual([node.seen.length, node.connections(), errs.length], [8, 8, 11]);
    assert.strictEqual(errs.filter(([code, sent]) => code === 'ECONNRESET' && !sent).length, 3);
  });
}

test('sync moves one connection object from no address to an address and back, and keeps its direct and managed flags', async () => {
  const node = await listen(peerNode);
  let url = null;
  const { wiring, mgr, emits, synced } = wired([{ id: 's', label: 'S', sshHost: 'box-a', token: TOKEN }], () => url);
  wiring.resolvePeerUrls();
  const conn = mgr.get('s');
  conn.attach('sess');
  url = node.url;
  wiring.resolvePeerUrls();
  await until(() => conn.online, 'online at the tunnel address');
  url = null;
  wiring.resolvePeerUrls();
  wiring.resolvePeerUrls();
  await ticks();
  assert.strictEqual(mgr.get('s'), conn);
  assert.deepStrictEqual([mgr.connections().length, conn.url, conn.online, conn._attachments.size, conn._direct], [1, null, false, 1, false]);
  assert.deepStrictEqual(synced.map(([r]) => [r.url, r.direct, r.managed]), [[null, false, true], [node.url, false, true], [null, false, true], [null, false, true]]);
  assert.deepStrictEqual(emits.filter(([ch]) => ch === 'peer-removed'), []);
  const states = emits.filter(([ch]) => ch === 'peer-state').map(([, , st]) => [st.url, st.online]);
  assert.deepStrictEqual([states[0], states.at(-1)], [[null, false], [null, false]]);
});

test('a row with no address that is not managed still gets no connection', () => {
  const mgr = new PeerManager({ emit: () => {} });
  mgr.sync([{ id: 'd', label: 'D', url: '', token: TOKEN, direct: true }, { id: 'n', label: 'N', url: null, token: TOKEN }]);
  assert.deepStrictEqual(mgr.connections(), []);
});
