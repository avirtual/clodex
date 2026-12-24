'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { PeerConnection } = require('../peer-client');

const HOST = 'http://proxy.example:7800';
const RAW_A = 'http://user:fakepass-a@proxy.example:7800';
const RAW_B = 'http://user:fakepass-b@proxy.example:7800';

async function box(t, state) {
  const got = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
      if (req.method !== 'GET') { got.push(JSON.parse(raw)); return send({ ok: true }); }
      got.gets = (got.gets || 0) + 1;
      if (state.fail) { res.statusCode = 500; return res.end('nope'); }
      if (req.url === '/api/catalogs') return send(state.catalogs);
      return send(state.args);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { got, url: `http://127.0.0.1:${server.address().port}` };
}

function connect(t, url) {
  const conn = new PeerConnection({ id: 'p', label: 'box', url, emit: () => {} });
  t.after(() => conn.stop());
  return conn;
}

const oldPeer = (proxy) => ({
  args: { ok: true, proxy, catalogs: { proxyUrl: proxy, proxyEnabled: true } },
  catalogs: { ok: true, catalogs: { proxyUrl: proxy, proxyEnabled: true } },
});

const read = (conn, name = 'alpha') => new Promise((r) => conn.sessionArgs(name, r));
const catalogs = (conn) => new Promise((r) => conn.getCatalogs(r));
const save = (conn, proxy) => new Promise((r) => conn.setSessionArgs('alpha', { proxy }, r));
const create = (conn, proxy) => new Promise((r) => conn.createSession({ name: 'n', proxy }, r));

test('sessionArgs: an old peer password never reaches the result and both flags are set', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const res = await read(connect(t, peer.url));
  assert.deepStrictEqual(res, {
    ok: true, proxy: HOST, proxyHasCredentials: true,
    catalogs: { proxyUrl: HOST, proxyEnabled: true, proxyUrlHasCredentials: true },
  });
});

test('getCatalogs: an old peer password never reaches the result and the flag is set', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const res = await catalogs(connect(t, peer.url));
  assert.deepStrictEqual(res, { ok: true, catalogs: { proxyUrl: HOST, proxyEnabled: true, proxyUrlHasCredentials: true } });
});

test('bodies without credentials pass through byte-identical', async (t) => {
  const state = {
    args: { ok: true, proxy: HOST, proxyHasCredentials: true, catalogs: { proxyUrl: null } },
    catalogs: { ok: true, catalogs: { proxyUrl: HOST, proxyUrlHasCredentials: true, agents: [] } },
  };
  const conn = connect(t, (await box(t, state)).url);
  assert.strictEqual(JSON.stringify(await read(conn)), JSON.stringify(state.args));
  assert.strictEqual(JSON.stringify(await catalogs(conn)), JSON.stringify(state.catalogs));
});

test('an unchanged save returns each peer its own stored value', async (t) => {
  const a = await box(t, oldPeer(RAW_A));
  const b = await box(t, oldPeer(RAW_B));
  const connA = connect(t, a.url);
  const connB = connect(t, b.url);
  await read(connA);
  await read(connB);
  await save(connA, HOST);
  await save(connB, HOST);
  assert.deepStrictEqual([a.got[0].proxy, b.got[0].proxy], [RAW_A, RAW_B]);
});

test('anything but the exact redacted form is sent as typed', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const conn = connect(t, peer.url);
  await read(conn);
  const typed = [`${HOST}/`, 'http://other.example:7800', 'http://@proxy.example:7800', 'http://u:fakenew@proxy.example:7800', false, null];
  for (const proxy of typed) await save(conn, proxy);
  assert.deepStrictEqual(peer.got.map((p) => p.proxy), typed);
});

test('a value kept for one session is not used for another', async (t) => {
  const state = oldPeer(RAW_A);
  const peer = await box(t, state);
  const conn = connect(t, peer.url);
  await read(conn, 'other');
  state.args = oldPeer(RAW_B).args;
  await save(conn, HOST);
  assert.strictEqual(peer.got[0].proxy, RAW_B);
});

test('after a change of address the old password is not sent to the new one', async (t) => {
  const a = await box(t, oldPeer(RAW_A));
  const b = await box(t, oldPeer(HOST));
  const conn = connect(t, a.url);
  await read(conn);
  await catalogs(conn);
  conn._helloLoop = () => {};
  conn.repoint(b.url);
  await save(conn, HOST);
  await create(conn, HOST);
  assert.deepStrictEqual(b.got.map((p) => p.proxy), [HOST, HOST]);
});

test('a reply that lands after the values were dropped is not kept', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const conn = connect(t, peer.url);
  const request = conn._request.bind(conn);
  conn._request = (method, path, body, cb) => request(method, path, body, (...out) => { conn.online = true; conn._setOnline(false); cb(...out); });
  await read(conn);
  await catalogs(conn);
  assert.deepStrictEqual([conn._kept.sessions.size, conn._kept.catalog], [0, undefined]);
});

test('stop and going offline each drop the kept values', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  for (const close of [(c) => c.stop(), (c) => { c.online = true; c._setOnline(false); }]) {
    const conn = connect(t, peer.url);
    await read(conn);
    await catalogs(conn);
    assert.deepStrictEqual(conn._kept.catalog, [RAW_A], 'ENTER: kept');
    close(conn);
    assert.deepStrictEqual([conn._kept.sessions.size, conn._kept.catalog], [0, undefined]);
  }
});

test('a save with nothing kept re-reads the peer first', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const res = await save(connect(t, peer.url), HOST);
  assert.deepStrictEqual([res.ok, peer.got.gets, peer.got[0].proxy], [true, 1, RAW_A]);
});

test('a save with nothing kept is refused when the re-read fails', async (t) => {
  const peer = await box(t, { ...oldPeer(RAW_A), fail: true });
  const conn = connect(t, peer.url);
  for (const res of [await save(conn, HOST), await create(conn, HOST)]) {
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /could not re-read the stored proxy/);
  }
  assert.strictEqual(peer.got.length, 0);
});

test('create: the shown catalog address goes back with the peer password', async (t) => {
  const peer = await box(t, oldPeer(RAW_A));
  const conn = connect(t, peer.url);
  await catalogs(conn);
  await create(conn, HOST);
  await create(conn, 'http://other.example:7800');
  assert.deepStrictEqual(peer.got.map((p) => p.proxy), [RAW_A, 'http://other.example:7800']);
});

test('the shown default address goes back with the peer password on a session without its own proxy', async (t) => {
  const peer = await box(t, { args: { ok: true, proxy: null, catalogs: { proxyUrl: RAW_A } } });
  const conn = connect(t, peer.url);
  await read(conn);
  await save(conn, HOST);
  assert.strictEqual(peer.got[0].proxy, RAW_A);
});

test('a session value without credentials wins over the peer default', async (t) => {
  const peer = await box(t, { args: { ok: true, proxy: HOST, catalogs: { proxyUrl: RAW_A } } });
  const conn = connect(t, peer.url);
  await read(conn);
  await save(conn, HOST);
  assert.strictEqual(peer.got[0].proxy, HOST);
});

test('a save drops the kept value, so a later stale save carries the new password', async (t) => {
  const state = oldPeer(RAW_A);
  const peer = await box(t, state);
  const conn = connect(t, peer.url);
  await read(conn);
  await save(conn, RAW_B);
  state.args = oldPeer(RAW_B).args;
  await save(conn, HOST);
  assert.deepStrictEqual(peer.got.map((p) => p.proxy), [RAW_B, RAW_B]);
});

test('telemetry: an old peer base password never reaches the event, a clean frame is unchanged', (t) => {
  const events = [];
  const conn = new PeerConnection({ id: 'p', label: 'box', url: 'http://127.0.0.1:1', emit: (...e) => events.push(e) });
  t.after(() => conn.stop());
  let onEvent;
  conn._sse = (path, handlers) => { onEvent = handlers.onEvent; };
  conn.online = true;
  conn.attach('alpha');
  const clean = { proxy: { base: HOST, linked: true }, ctx: null };
  onEvent('telemetry', { proxy: { base: RAW_A, linked: true }, ctx: null });
  onEvent('telemetry', clean);
  const sent = events.filter((e) => e[0] === 'peer-telemetry').map((e) => e[3]);
  assert.deepStrictEqual(sent[0], { proxy: { base: HOST, linked: true, baseHasCredentials: true }, ctx: null });
  assert.strictEqual(JSON.stringify(sent[1]), JSON.stringify(clean));
});
