'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { RemoteServer } = require('../remote');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0003';
const BAD = { toString: 1 };
const SECRET_FIELD = 'body-secret-9f8e7d';

let server, port;
const warned = [];
let uncaught = 0;
const onUncaught = () => { uncaught += 1; };

function post(pathname, body) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(JSON.stringify(body));
    const r = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { authorization: `Bearer ${OP}`, 'content-type': 'application/json', 'content-length': buf.length },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    r.setTimeout(2000, () => r.destroy(new Error('no answer')));
    r.end(buf);
  });
}

before(async () => {
  process.on('uncaughtException', onUncaught);
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    warn: (m) => warned.push(String(m)),
    getSessions: () => [{ name: 'alice', type: 'claude' }],
    getAttachInfo: () => ({ ok: true }),
    sendInput: () => ({ ok: true }),
    resizePty: () => ({ ok: true }),
    send: () => ({ ok: true }),
    deliverDm: () => ({ ok: true }),
    claimDms: () => [],
    receiveRoster: () => ({ ok: true }),
  });
  await server.start();
  port = server.port;
});

after(() => {
  process.removeListener('uncaughtException', onUncaught);
  server.stop();
});

const BODIES = [
  ['/api/sessions/alice/control', { action: 'acquire', client: BAD, note: SECRET_FIELD }],
  ['/api/sessions/alice/input', { token: BAD, data: SECRET_FIELD }],
  ['/api/sessions/alice/resize', { token: BAD, cols: 80, rows: 24, note: SECRET_FIELD }],
  ['/api/sessions/alice/dm', { text: BAD, note: SECRET_FIELD }],
  ['/api/dm', { to: BAD, text: SECRET_FIELD }],
  ['/api/dm/claim', { origin: BAD, note: SECRET_FIELD }],
  ['/api/peer/roster', { via: BAD, roster: [], note: SECRET_FIELD }],
];

test('a body whose string field is an object answers 500 on every body route, is logged once without the body, and the next request is served', async () => {
  for (const [p, body] of BODIES) {
    warned.length = 0;
    const r = await post(p, body);
    assert.deepStrictEqual([p, r.status, r.json], [p, 500, { ok: false, error: 'request failed' }]);
    assert.strictEqual(warned.length, 1, `${p}: one log line, got ${warned.length}`);
    assert.match(warned[0], /body handler threw TypeError at \S*remote\.js:\d+:\d+$/);
    assert.ok(warned[0].includes(p), `${p}: the log names the route: ${warned[0]}`);
    assert.ok(!warned[0].includes(SECRET_FIELD), `${p}: the log carries the body: ${warned[0]}`);
    const next = await post('/api/dm/claim', { origin: 'alice' });
    assert.deepStrictEqual([p, next.status, next.json], [p, 200, { ok: true, messages: [] }], `${p}: the server stopped serving after the throw`);
  }
  assert.strictEqual(uncaught, 0, 'the throw reached the process');
});

test('a body that is well typed still takes its route', async () => {
  warned.length = 0;
  const r = await post('/api/sessions/alice/control', { action: 'acquire', client: 'tester' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(typeof r.json.token, 'string');
  assert.deepStrictEqual(warned, []);
});
