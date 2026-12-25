'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isDeepStrictEqual } = require('node:util');
const http = require('http');
const { PeerConnection } = require('../peer-client');
const { mk } = require('./lib/session-fixtures');

const QUIET = { info() {}, warn() {}, error() {}, debug() {} };
const cleanups = [];
test.afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const ticks = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const json = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

async function serveDm(actions) {
  const seen = [];
  let socketIds = 0;
  let dms = 0;
  let connections = 0;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.socket.cid === undefined) req.socket.cid = ++socketIds;
    seen.push(`${req.method} ${req.url} socket=${req.socket.cid}`);
    if (req.method === 'GET') { req.resume(); req.on('end', () => json(res, { ok: true, sessions: [] })); return; }
    const action = actions[dms++] || 'ok';
    if (action === 'destroy') { req.socket.destroy(); return; }
    if (action === 'die') { req.resume(); req.on('end', () => { server.close(); req.socket.destroy(); }); return; }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const { ref } = JSON.parse(raw);
      if (action === 'ok') return json(res, { ok: true, delivered: true, ...(ref ? { ref } : {}) });
      if (action === 'dup') return json(res, { ok: true, delivered: true, duplicate: true, ref });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
      res.write('{', () => req.socket.resetAndDestroy());
    });
  });
  server.keepAliveTimeout = 60000;
  server.on('connection', (s) => { connections += 1; sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, connections: () => connections };
}

async function sendDm({ version, ref, actions, warm = true }) {
  const srv = await serveDm(actions);
  const conn = new PeerConnection({
    id: 'p-debian', label: 'debian', url: srv.url, token: 't', emit: () => {}, selfLabel: 'laptop',
    helloIntervalMs: 600000, log: () => {}, clock: () => 1000,
  });
  cleanups.push(async () => conn.stop());
  conn.hello = version === null ? null : { version };
  if (warm) {
    await new Promise((r) => conn._request('GET', '/api/sessions', null, r));
    await ticks();
  }
  const sender = mk({ log: QUIET });
  const notices = [];
  sender._injectText = (_s, text) => notices.push(text);
  let result = null;
  const settled = new Promise((resolve) => {
    const realDm = conn.dm.bind(conn);
    const observed = { hello: conn.hello, dm: (msg, cb) => realDm(msg, (r) => { result = r; cb(r); resolve(); }) };
    sender._sendFederatedDm(observed, 'debian', { to: 'root', from: 'clodex', body: 'hi', urgent: false, target: 'root@debian', ...(ref ? { ref } : {}) }, () => ({ name: 'clodex' }));
  });
  await settled;
  await ticks(10);
  return { srv, conn, notices, result, posts: srv.seen.filter((l) => l.startsWith('POST /api/dm')) };
}

const ROWS = [
  { name: 'ref + 5.126.0, stale reused socket', version: '5.126.0', ref: 'r1', actions: ['destroy', 'ok'],
    posts: ['POST /api/dm socket=1', 'POST /api/dm socket=2'], notices: [], result: { ok: true, delivered: true, ref: 'r1' } },
  { name: 'ref + 5.125.0', version: '5.125.0', ref: 'r2', actions: ['destroy', 'ok'],
    posts: ['POST /api/dm socket=1'], notices: ['[agent:dm] the connection to debian was cut after the message was sent (socket hang up) — your dm to root@debian may have arrived. Its Clodex does not remove repeats, so sending it again can deliver it twice. (ref r2)'], result: { ok: false, error: 'socket hang up', sent: true } },
  { name: 'ref + version unknown', version: null, ref: 'r3', actions: ['destroy', 'ok'],
    posts: ['POST /api/dm socket=1'], notices: ['[agent:dm] the connection to debian was cut after the message was sent (socket hang up) — your dm to root@debian may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm root@debian ref:r3] <message>`. (ref r3)'], result: { ok: false, error: 'socket hang up', sent: true } },
  { name: 'no ref + 5.126.0', version: '5.126.0', ref: null, actions: ['destroy', 'ok'],
    posts: ['POST /api/dm socket=1'], notices: ['[agent:dm] the connection to debian was cut after the message was sent (socket hang up) — your dm to root@debian may have arrived.'], result: { ok: false, error: 'socket hang up', sent: true } },
  { name: 'retry answered duplicate', version: '5.126.0', ref: 'r5', actions: ['destroy', 'dup'],
    posts: ['POST /api/dm socket=1', 'POST /api/dm socket=2'], notices: [], result: { ok: true, delivered: true, ref: 'r5' } },
  { name: 'first attempt answered duplicate', version: '5.126.0', ref: 'r6', actions: ['dup'],
    posts: ['POST /api/dm socket=1'], notices: ['[agent:dm] debian already had ref r6 from you — not redelivered (its first result stands).'],
    result: { ok: true, delivered: true, duplicate: true, ref: 'r6' } },
  { name: 'retry fails too', version: '5.126.0', ref: 'r7', actions: ['destroy', 'destroy'],
    posts: ['POST /api/dm socket=1', 'POST /api/dm socket=2'], notices: ['[agent:dm] the connection to debian was cut after the message was sent (socket hang up) — your dm to root@debian may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm root@debian ref:r7] <message>`. (ref r7)'], result: { ok: false, error: 'socket hang up', sent: true } },
  { name: 'retry refused after the first body was sent', version: '5.126.0', ref: 'r9', actions: ['die'],
    posts: ['POST /api/dm socket=1'], notices: ['[agent:dm] the connection to debian was cut after the message was sent (socket hang up) — your dm to root@debian may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm root@debian ref:r9] <message>`. (ref r9)'], result: { ok: false, error: 'socket hang up', sent: true } },
  { name: 'a reset after a response began', version: '5.126.0', ref: 'r8', actions: ['cut'],
    posts: ['POST /api/dm socket=1'], either: [
      { notices: ['[agent:dm] the connection to debian was cut after the message was sent (read ECONNRESET) — your dm to root@debian may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm root@debian ref:r8] <message>`. (ref r8)'], result: { ok: false, error: 'read ECONNRESET', sent: true } },
      { notices: ['[agent:dm] the connection to debian was cut after the message was sent (response cut short) — your dm to root@debian may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm root@debian ref:r8] <message>`. (ref r8)'], result: { ok: false, error: 'response cut short', sent: true } },
    ] },
];

for (const row of ROWS) {
  test(`stale-socket dm retry: ${row.name}`, async () => {
    const out = await sendDm(row);
    const got = { posts: out.posts, notices: out.notices, result: out.result };
    const wants = (row.either || [row]).map((o) => ({ posts: row.posts, notices: o.notices, result: o.result }));
    assert.deepStrictEqual(got, wants.find((w) => isDeepStrictEqual(w, got)) || wants[0]);
  });
}

const PUSH_ROWS = [
  { name: 'roster push is retried', push: (conn, cb) => conn.pushRoster([], cb),
    posts: ['POST /api/peer/roster socket=1', 'POST /api/peer/roster socket=2'], ok: true },
  { name: 'offers push is not retried', push: (conn, cb) => conn.pushOffers(null, cb),
    posts: ['POST /api/peer/offers socket=1'], ok: false },
];

for (const row of PUSH_ROWS) {
  test(`stale-socket push: ${row.name}`, async () => {
    const srv = await serveDm(['destroy', 'ok']);
    const conn = new PeerConnection({
      id: 'p-debian', label: 'debian', url: srv.url, token: 't', emit: () => {}, selfLabel: 'laptop',
      helloIntervalMs: 600000, log: () => {}, clock: () => 1000,
    });
    cleanups.push(async () => conn.stop());
    await new Promise((r) => conn._request('GET', '/api/sessions', null, r));
    await ticks();
    const resp = await new Promise((r) => row.push(conn, r));
    await ticks(10);
    assert.deepStrictEqual([srv.seen.filter((l) => l.startsWith('POST')), resp.ok], [row.posts, row.ok]);
  });
}

test('an idle pooled socket is armed to close at 4000 ms on the client, and the next dm opens a new connection with one POST', async () => {
  const srv = await serveDm(['ok']);
  const conn = new PeerConnection({
    id: 'p-debian', label: 'debian', url: srv.url, token: 't', emit: () => {}, selfLabel: 'laptop',
    helloIntervalMs: 600000, log: () => {}, clock: () => 1000,
  });
  cleanups.push(async () => conn.stop());
  conn.hello = { version: '5.126.0' };
  await new Promise((r) => conn._request('GET', '/api/sessions', null, r));
  await ticks();
  const free = Object.values(conn._reqAgent.freeSockets).flat();
  assert.deepStrictEqual(free.map((s) => s.timeout), [4000]);
  const closed = new Promise((r) => free[0].once('close', r));
  free[0].emit('timeout');
  await closed;
  const result = await new Promise((r) => conn.dm({ to: 'root', from: 'clodex', body: 'hi', ref: 'r9' }, r));
  assert.deepStrictEqual([result, srv.connections(), srv.seen.filter((l) => l.startsWith('POST'))],
    [{ ok: true, delivered: true, ref: 'r9' }, 2, ['POST /api/dm socket=2']]);
});
