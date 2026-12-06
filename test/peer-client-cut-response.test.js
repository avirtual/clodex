'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { PeerConnection } = require('../peer-client');

const cleanups = [];
test.afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const ticks = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function serve(handler) {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => handler(req, res)); });
  const sockets = new Set();
  let connections = 0;
  server.on('connection', (s) => { connections += 1; sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }));
  return { url: `http://127.0.0.1:${server.address().port}`, connections: () => connections };
}

function connect(url, extra = {}) {
  const logs = [];
  const conn = new PeerConnection({
    id: 'p-lead', label: 'lead', url, token: 'tok-secret', emit: () => {}, selfLabel: 'laptop',
    helloIntervalMs: 600000, log: (m) => logs.push(m), clock: () => 1000, ...extra,
  });
  cleanups.push(async () => conn.stop());
  return { conn, logs };
}

async function settle(start) {
  const out = { calls: 0, err: undefined, body: undefined, startedAt: Date.now(), ms: null };
  start((err, body) => {
    out.calls += 1;
    if (out.calls === 1) { out.err = err; out.body = body; out.ms = Date.now() - out.startedAt; }
  });
  for (let i = 0; i < 2000 && !out.calls; i++) await ticks(1);
  await ticks(20);
  return out;
}

const BODY = '{"ok":true,"pad":"xxxxxxxxxxxxxxxxxxxxxx"}';
const PARTIAL = '{"ok":true';
const CL = { 'Content-Type': 'application/json', 'Content-Length': String(BODY.length) };
const CHUNKED = { 'Content-Type': 'application/json' };
const RAW_CL = `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${BODY.length}\r\n\r\n`;
const RAW_CHUNKED = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n';

const ROWS = [
  { name: 'partial body then FIN, content-length', method: 'GET', h: (req, res) => { res.writeHead(200, CL); res.write(PARTIAL, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then FIN, chunked', method: 'GET', h: (req, res) => { res.writeHead(200, CHUNKED); res.write(PARTIAL, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then socket destroy, content-length', method: 'GET', h: (req, res) => { res.writeHead(200, CL); res.write(PARTIAL, () => req.socket.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then socket destroy, chunked', method: 'GET', h: (req, res) => { res.writeHead(200, CHUNKED); res.write(PARTIAL, () => req.socket.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then res.destroy, content-length', method: 'GET', h: (req, res) => { res.writeHead(200, CL); res.write(PARTIAL, () => res.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then res.destroy, chunked', method: 'GET', h: (req, res) => { res.writeHead(200, CHUNKED); res.write(PARTIAL, () => res.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'headers only then FIN, content-length', method: 'GET', h: (req) => { req.socket.write(RAW_CL, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'headers only then FIN, chunked', method: 'GET', h: (req) => { req.socket.write(RAW_CHUNKED, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'headers only then destroy, content-length', method: 'GET', h: (req) => { req.socket.write(RAW_CL, () => req.socket.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'headers only then destroy, chunked', method: 'GET', h: (req) => { req.socket.write(RAW_CHUNKED, () => req.socket.destroy()); }, want: 'ERESPONSECUT' },
  { name: 'POST partial body then FIN, content-length', method: 'POST', h: (req, res) => { res.writeHead(200, CL); res.write(PARTIAL, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'POST headers only then FIN, chunked', method: 'POST', h: (req) => { req.socket.write(RAW_CHUNKED, () => req.socket.end()); }, want: 'ERESPONSECUT' },
  { name: 'partial body then reset (control)', method: 'GET', h: (req, res) => { res.writeHead(200, CL); res.write(PARTIAL, () => req.socket.resetAndDestroy()); }, want: ['ECONNRESET', 'ERESPONSECUT'] },
  { name: 'complete response (control)', method: 'GET', h: (req, res) => { res.writeHead(200, CL); res.end(BODY); }, want: null },
];

for (const row of ROWS) {
  const wants = [].concat(row.want);
  test(`_request ${row.name}: the callback fires once with ${wants.join(' or ') || 'no error'}, well inside the request timeout`, async () => {
    const srv = await serve(row.h);
    const { conn, logs } = connect(srv.url);
    const out = await settle((cb) => conn._request(row.method, '/api/sessions', row.method === 'POST' ? {} : null, cb));
    const code = out.err ? out.err.code : null;
    assert.ok(wants.includes(code), `got ${code}, want ${wants.join(' or ')}`);
    assert.deepStrictEqual([out.calls, srv.connections()], [1, 1]);
    assert.ok(out.ms < 1000, `settled in ${out.ms} ms`);
    const line = code ? [`lead: request failed: ${row.method} /api/sessions ${code} reused=false idle=- after=0 timeout=5000`] : [];
    assert.deepStrictEqual(logs, line);
  });
}

test('_requestRaw: a PUT whose response is cut after its headers resolves with the cut error', async () => {
  const srv = await serve((req) => { req.socket.write(RAW_CL, () => req.socket.end()); });
  const { conn } = connect(srv.url);
  let calls = 0;
  const out = await settle((cb) => conn._requestRaw('PUT', '/api/suite/import', Buffer.from('abc'), {}, (...a) => { calls += 1; cb(...a); }));
  assert.deepStrictEqual([calls, out.err && out.err.code, out.err && out.err.message], [1, 'ERESPONSECUT', 'response cut short']);
});

test('_requestBytes: a blob whose body is cut short resolves with the cut error', async () => {
  const srv = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '100' });
    res.write('abc', () => req.socket.end());
  });
  const { conn } = connect(srv.url);
  const out = await settle((cb) => conn.suiteDeskBlob('c1', 'k1').then((r) => cb(r.error, r)));
  assert.deepStrictEqual([out.calls, out.err, out.body.status, out.body.bytes], [1, 'response cut short', 0, null]);
});

test('a hello cut after its headers re-arms the hello timer and leaves the peer offline', async () => {
  let hellos = 0;
  const srv = await serve((req) => { hellos += 1; req.socket.write(RAW_CL, () => req.socket.end()); });
  const { conn } = connect(srv.url, { helloIntervalMs: 600001 });
  conn._helloLoop();
  for (let i = 0; i < 2000 && !conn._helloTimer; i++) await ticks(1);
  assert.ok(conn._helloTimer, 'the hello timer was re-armed');
  assert.deepStrictEqual([hellos, conn._helloTimer._idleTimeout, conn.online, srv.connections()], [1, 600001, false, 1]);
});
