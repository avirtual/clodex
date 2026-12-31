'use strict';
// client.test.js — the WireClient's header building + token scrub, without a
// real socket where possible (scrub is pure; header shape via a fake fetch).
const { test } = require('node:test');
const assert = require('node:assert');
const { WireClient, scrub, parseSseBlock } = require('../src/client');

test('scrub replaces the token everywhere', () => {
  assert.strictEqual(scrub('a TOK b TOK', 'TOK'), 'a *** b ***');
  assert.strictEqual(scrub('no secret', 'TOK'), 'no secret');
  assert.strictEqual(scrub('x', null), 'x');
});

test('Bearer header set only when a token is present', async () => {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, text: async () => '{"ok":true}' }; };
  try {
    await new WireClient('http://h', 'TOK').get('/api/x', 'x');
    assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer TOK');
    await new WireClient('http://h', null).get('/api/x', 'x');
    assert.strictEqual(calls[1].init.headers.Authorization, undefined);
  } finally { global.fetch = orig; }
});

test('non-2xx maps to a coded CliError with the server error text', async () => {
  const orig = global.fetch;
  global.fetch = async () => ({ ok: false, status: 404, text: async () => '{"ok":false,"error":"no such session"}' });
  try {
    await assert.rejects(new WireClient('http://h', 't').get('/api/x', 'logs'), (e) => {
      assert.strictEqual(e.exitCode, 5);
      assert.match(e.message, /logs failed: no such session/);
      return true;
    });
  } finally { global.fetch = orig; }
});

test('a network throw becomes EXIT.CONNECT', async () => {
  const orig = global.fetch;
  global.fetch = async () => { throw new Error('ECONNREFUSED'); };
  try {
    await assert.rejects(new WireClient('http://h', 'realistic-32char-tok').get('/api/x', 'info'), (e) => {
      assert.strictEqual(e.exitCode, 3);
      assert.match(e.message, /cannot reach the engine/);
      return true;
    });
  } finally { global.fetch = orig; }
});

test('a body-read failure after the headers arrived is EXIT.CONNECT, like any other transport death', async () => {
  const orig = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, text: async () => { const e = new TypeError('terminated'); e.cause = { code: 'UND_ERR_SOCKET' }; throw e; } });
  try {
    await assert.rejects(new WireClient('http://h', 'realistic-32char-tok').get('/api/x', 'info'), (e) => {
      assert.strictEqual(e.name, 'CliError');
      assert.strictEqual(e.exitCode, 3);
      assert.match(e.message, /connection lost reading the response: terminated/);
      return true;
    });
  } finally { global.fetch = orig; }
});

test('a caller abort during the body read is rethrown untouched', async () => {
  const orig = global.fetch;
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  global.fetch = async () => ({ ok: true, status: 200, text: async () => { throw abort; } });
  try {
    await assert.rejects(new WireClient('http://h', 't').get('/api/x', 'info'), (e) => e === abort);
  } finally { global.fetch = orig; }
});

test('parseSseBlock: event + data, comments and dataless blocks skipped', () => {
  assert.deepStrictEqual(parseSseBlock('event: output\ndata: {"b64":"aGk="}'), { event: 'output', data: '{"b64":"aGk="}' });
  // leading space after the colon is trimmed (SSE spec), one space only
  assert.deepStrictEqual(parseSseBlock('event:activity\ndata:  x'), { event: 'activity', data: ' x' });
  // multiple data lines join with \n; comment lines ignored
  assert.deepStrictEqual(parseSseBlock(': ping\ndata: a\ndata: b'), { event: null, data: 'a\nb' });
  // comment-only / dataless → null
  assert.strictEqual(parseSseBlock(': connected'), null);
  assert.strictEqual(parseSseBlock('event: x'), null);
});

test('a redirect to another origin never carries the token', async (t) => {
  const http = require('node:http');
  const listen = async (handler) => {
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
  };
  const elsewhere = [];
  const other = await listen((req, res) => { elsewhere.push([req.method, req.headers.authorization || null]); res.end('{"ok":true}'); });
  const first = [];
  const base = await listen((req, res) => { first.push(req.headers.authorization); res.writeHead(307, { Location: `${other}/x` }); res.end(); });
  const client = new WireClient(base, 'tok-made-up-2');
  await client.get('/api/x', 'x');
  await client.post('/api/x', 'x', {});
  assert.deepStrictEqual(elsewhere, [['GET', null], ['POST', null]]);
  const err = await new Promise((r) => client.openEventStream('/api/events', 'x', { onError: r }));
  assert.strictEqual(err.status, 307);
  assert.strictEqual(elsewhere.length, 2, 'the event stream does not follow');
  assert.deepStrictEqual(first, ['Bearer tok-made-up-2', 'Bearer tok-made-up-2', 'Bearer tok-made-up-2']);
});
