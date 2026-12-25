'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { PeerConnection } = require('../peer-client');

test('tickets(): asks for the board view and carries total and truncated beside the rows; a node without them answers rows only', async () => {
  const urls = [];
  const server = http.createServer((req, res) => {
    urls.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.includes('team=old')) return res.end(JSON.stringify({ ok: true, tickets: [{ id: 't1', team: 'old', state: 'open' }] }));
    res.end(JSON.stringify({ ok: true, tickets: [{ id: 't9', team: 'big', state: 'open' }], total: 3000, truncated: 2959, extra: 'ignored' }));
  });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const conn = new PeerConnection({ id: 'p', label: 'p', url: `http://127.0.0.1:${port}`, emit: () => {} });
  conn.online = true;
  const call = (fn) => new Promise((r) => fn(r));
  try {
    assert.deepStrictEqual(await call((cb) => conn.tickets({ team: 'big', state: 'all' }, cb)), { ok: true, value: [{ id: 't9', team: 'big', state: 'open' }], total: 3000, truncated: 2959 });
    assert.deepStrictEqual(await call((cb) => conn.tickets({ team: 'old' }, cb)), { ok: true, value: [{ id: 't1', team: 'old', state: 'open' }] });
    assert.deepStrictEqual(urls, ['/api/tickets?team=big&state=all&view=board', '/api/tickets?team=old&state=all&view=board']);
  } finally {
    conn.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
