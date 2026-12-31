'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorOps, OP_RE } = require('../operator-ops');
const { createOperatorEvents } = require('../operator-events');
const { createOperatorClient, FILE_NAME } = require('../operator-client');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0003';
const BOOT = 'abcdef0123456789';
const NODE = 'peer-x';

let dir, clients, events, server, port, base;
let reader, actor, gone, streamer;
const delivered = [];
const outputs = [];
const SECRETS = [];

function trackedRequest(log, hook = null) {
  return (opts, onRes) => {
    const { secure, ...rest } = opts;
    log.push({ method: opts.method, path: opts.path, headers: { ...opts.headers } });
    if (hook) {
      const out = hook(opts, onRes, rest);
      if (out) return out;
    }
    return http.request(rest, onRes);
  };
}

function mkClient(extra = {}) {
  const home = mkTmpRoot('op-client-home-');
  const c = createOperatorClient({ home: path.join(home, 'assistant'), fs, now: () => 4242, ...extra });
  return { c, home: path.join(home, 'assistant') };
}

const record = (x) => { outputs.push(JSON.stringify(x)); return x; };

function refusedRequest() {
  const req = new EventEmitter();
  req.write = () => {};
  req.destroy = () => {};
  req.end = () => setImmediate(() => req.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
  return req;
}

before(async () => {
  dir = mkTmpRoot('op-client-node-');
  clients = createOperatorClients({ dir, fs, crypto, now: () => 1 });
  reader = clients.create({ label: 'reader' });
  clients.setGrants(reader.id, [{ team: 'a', verbs: ['board', 'ticket', 'seats', 'seat_output', 'seat_files', 'message_lead'] }]);
  actor = clients.create({ label: 'actor' });
  clients.setGrants(actor.id, [{ team: 'a', verbs: ['board', 'message_lead', 'request_status'] }]);
  gone = clients.create({ label: 'gone' });
  clients.setGrants(gone.id, [{ team: 'a', verbs: ['board'] }]);
  clients.revoke(gone.id);
  streamer = clients.create({ label: 'streamer' });
  clients.setGrants(streamer.id, [{ team: 'a', verbs: ['events'] }]);
  SECRETS.push(reader.token, actor.token, gone.token, streamer.token);
  const ops = createOperatorOps({ dir, fs, now: () => 1000 });
  fs.writeFileSync(path.join(dir, 'operator-ops.jsonl'), JSON.stringify({
    client: actor.id, op: 'stale-op-0001', team: 'a', verb: 'message_lead', hash: ops.hashOf('hi'), len: 2, state: 'accepted', reason: null, time: 900,
  }) + '\n', { mode: 0o600 });
  events = createOperatorEvents({ crypto, now: () => 5000, ringSize: 3, bootId: BOOT });
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    hostLabel: 'node-x', version: '9.9.9', warn: () => {},
    getSessions: () => [{ name: 'a-hand', type: 'claude' }],
    getTranscript: async (name) => ({ ok: true, messages: [{ seq: 7, role: 'assistant', seat: name }] }),
    send: () => ({ ok: true }),
    getTeam: (name) => (name === 'a' ? { name, roles: [] } : null),
    listTickets: () => [{ id: 't1', team: 'a', state: 'open', spec: 'A\n' }],
    opClients: clients, opEvents: events, opOps: ops,
    resolveLead: async (team) => (team === 'a' ? 'a-lead' : null),
    deliverOperatorAct: (...args) => { delivered.push(args); return { ok: true }; },
    teamOfSeat: (seat) => (seat === 'a-hand' ? 'a' : null),
  });
  await server.start();
  port = server.port;
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  server.stop();
  const all = outputs.join('\n');
  for (const s of SECRETS) assert.ok(!all.includes(s), 'a token leaked into a return value');
});

beforeEach(() => { delivered.length = 0; });

test('the token file is 0600 in a 0700 dir, takes only the opc_ shape, and exposes presence only', () => {
  const { c, home } = mkClient();
  assert.deepStrictEqual(Object.keys(c).sort(), ['clearToken', 'forNode', 'has', 'probe', 'probed', 'setToken', 'stored']);
  assert.strictEqual(c.has(NODE), false);
  const bad = record(c.setToken(NODE, `${reader.token}0`));
  assert.strictEqual(bad.ok, false);
  assert.ok(!fs.existsSync(path.join(home, FILE_NAME)));
  for (const shape of ['opc_' + 'A'.repeat(64), 'opc_123', reader.token.slice(4), 42, null]) {
    assert.strictEqual(c.setToken(NODE, shape).ok, false, String(shape));
  }
  assert.deepStrictEqual(record(c.setToken(NODE, reader.token)), { ok: true });
  assert.strictEqual(fs.statSync(home).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(home, FILE_NAME)).mode & 0o777, 0o600);
  const doc = JSON.parse(fs.readFileSync(path.join(home, FILE_NAME), 'utf8'));
  assert.deepStrictEqual(doc, { v: 1, nodes: { [NODE]: { token: reader.token, added: 4242 } } });
  assert.strictEqual(c.has(NODE), true);
  const api = c.forNode(NODE, base);
  assert.deepStrictEqual(Object.keys(api).sort(), ['act', 'events', 'get', 'hello', 'outcome']);
  assert.deepStrictEqual(record(c.clearToken(NODE)), { ok: true, cleared: true });
  assert.strictEqual(c.has(NODE), false);
});

test('a token file open to other users is refused for reads and writes', async () => {
  const { c, home } = mkClient();
  assert.strictEqual(c.setToken(NODE, reader.token).ok, true);
  fs.chmodSync(path.join(home, FILE_NAME), 0o644);
  assert.strictEqual(c.has(NODE), false);
  const w = record(c.setToken('other', actor.token));
  assert.strictEqual(w.ok, false);
  assert.match(w.error, /0600/);
  assert.strictEqual(c.clearToken(NODE).ok, false);
  const r = record(await c.forNode(NODE, base).hello());
  assert.strictEqual(r.code, 'no token');
});

test('an unparseable token file reads as no tokens and refuses every write', () => {
  const { c, home } = mkClient();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, FILE_NAME), '{ nope', { mode: 0o600 });
  assert.strictEqual(c.has(NODE), false);
  assert.strictEqual(record(c.setToken(NODE, reader.token)).ok, false);
  assert.strictEqual(c.clearToken(NODE).ok, false);
  assert.strictEqual(fs.readFileSync(path.join(home, FILE_NAME), 'utf8'), '{ nope');
});

test('the token travels in the Authorization header only, never in the path or query', async () => {
  const log = [];
  const { c } = mkClient({ request: trackedRequest(log) });
  c.setToken(NODE, reader.token);
  const api = c.forNode(NODE, base);
  const hello = record(await api.hello());
  assert.strictEqual(hello.ok, true);
  assert.deepStrictEqual(hello.value.client, { id: reader.id, label: 'reader' });
  assert.strictEqual(record(await api.get('teams/a/board', { limit: 5 })).ok, true);
  assert.strictEqual(record(await api.get('hello', { token: 'x' })).code, 'malformed');
  assert.strictEqual(log.length, 2);
  for (const row of log) {
    assert.strictEqual(row.headers.Authorization, `Bearer ${reader.token}`);
    assert.ok(!row.path.includes(reader.token) && !/token/i.test(row.path), row.path);
  }
});

test('each failure resolves to its code: no token, unreachable, denied, unauthorized, not found, malformed, error', async () => {
  const { c } = mkClient();
  c.setToken(NODE, reader.token);
  c.setToken('revoked', gone.token);
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  const api = c.forNode(NODE, base);
  const rows = [
    ['no token', () => c.forNode('nobody', base).hello()],
    ['unreachable', () => c.forNode(NODE, `http://127.0.0.1:${deadPort}`).hello()],
    ['denied', () => api.get('teams/b/board')],
    ['unauthorized', () => c.forNode('revoked', base).hello()],
    ['not found', () => api.get('teams/a/tickets/t9')],
    ['malformed', () => api.act('a', { verb: 'nope', text: 'x' })],
    ['error', () => api.get('teams/a/seats/a-hand/files')],
  ];
  for (const [code, run] of rows) {
    const out = record(await run());
    assert.strictEqual(out.ok, false, code);
    assert.strictEqual(out.code, code, `${code}: ${JSON.stringify(out)}`);
    assert.strictEqual(typeof out.error, 'string', code);
  }
  const denied = record(await api.get('teams/b/board'));
  assert.deepStrictEqual({ team: denied.team, verb: denied.verb }, { team: 'b', verb: 'board' });
  const page = record(await api.get('teams/a/seats/a-hand/output', { limit: 10 }));
  assert.strictEqual(page.value.messages[0].seq, 7);
});

test('a reply that never comes is unreachable after the timeout', async () => {
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { pending.push({ fn, ms }); return pending.length; }, clearTimeout: () => {} };
  const silent = net.createServer(() => {});
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const { c } = mkClient({ timers });
  c.setToken(NODE, reader.token);
  const call = c.forNode(NODE, `http://127.0.0.1:${silent.address().port}`).hello();
  await waitFor(() => pending.length === 1);
  assert.deepStrictEqual(pending.map((p) => p.ms), [8000]);
  pending[0].fn();
  const out = record(await call);
  assert.strictEqual(out.code, 'unreachable');
  await new Promise((r) => silent.close(r));
});

test('a 200 answer over the 4 MB reader cap is too large, never malformed', async () => {
  const huge = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(`{"ok":true,"tickets":[${JSON.stringify({ spec: 'x'.repeat(4 * 1024 * 1024 + 1024) })}]}`);
  });
  await new Promise((r) => huge.listen(0, '127.0.0.1', r));
  const { c } = mkClient();
  c.setToken(NODE, reader.token);
  try {
    const out = record(await c.forNode(NODE, `http://127.0.0.1:${huge.address().port}`).get('teams/a/board'));
    assert.deepStrictEqual(out, { ok: false, code: 'too large', error: 'the answer was too large', status: 200 });
    const act = record(await c.forNode(NODE, `http://127.0.0.1:${huge.address().port}`).act('a', { verb: 'message_lead', text: 'hi', op: 'a'.repeat(32) }));
    assert.deepStrictEqual(act, { ok: false, code: 'too large', error: 'the answer was too large', status: 200, op: 'a'.repeat(32), sent: 'unknown' }, 'an act the node may have taken is unknown, never refused');
  } finally {
    huge.closeAllConnections();
    await new Promise((r) => huge.close(r));
  }
});

test('an act is delivered once and its outcome passes through, unknown included', async () => {
  const { c } = mkClient();
  c.setToken(NODE, actor.token);
  const api = c.forNode(NODE, base);
  const out = record(await api.act('a', { verb: 'message_lead', text: 'hello lead' }));
  assert.strictEqual(out.ok, true);
  assert.match(out.value.op, OP_RE);
  assert.deepStrictEqual({ ...out.value, op: null }, { op: null, team: 'a', verb: 'message_lead', state: 'delivered', reason: null });
  assert.deepStrictEqual(delivered, [['a-lead', 'hello lead']]);
  const again = record(await api.outcome(out.value.op));
  assert.strictEqual(again.value.state, 'delivered');
  const stale = record(await api.act('a', { op: 'stale-op-0001', verb: 'message_lead', text: 'hi' }));
  assert.strictEqual(stale.ok, true);
  assert.strictEqual(stale.value.state, 'unknown');
  assert.strictEqual(delivered.length, 1);
});

test('a lost act reply is resolved by outcome lookup on the same op, with one POST and one delivery', async () => {
  const log = [];
  let drop = true;
  const request = trackedRequest(log, (opts, onRes, rest) => {
    if (opts.method !== 'POST' || !drop) return null;
    drop = false;
    const req = http.request(rest, (res) => {
      res.resume();
      res.on('end', () => req.emit('error', Object.assign(new Error(`socket hang up ${actor.token}`), { code: 'ECONNRESET' })));
    });
    return req;
  });
  const { c } = mkClient({ request });
  c.setToken(NODE, actor.token);
  const out = record(await c.forNode(NODE, base).act('a', { op: 'lost-op-0001', verb: 'message_lead', text: 'once' }));
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.value.state, 'delivered');
  assert.strictEqual(out.value.op, 'lost-op-0001');
  assert.deepStrictEqual(log.map((r) => `${r.method} ${r.path}`), [
    'POST /api/op/v1/teams/a/acts',
    'GET /api/op/v1/ops/lost-op-0001',
  ]);
  assert.strictEqual(delivered.length, 1);
});

test('lookups that all fail give unreachable with sent unknown after three tries a second apart', async () => {
  const log = [];
  const waits = [];
  const request = trackedRequest(log, (opts, onRes, rest) => {
    const req = http.request(rest, (res) => {
      res.resume();
      res.on('end', () => req.emit('error', new Error('socket hang up')));
    });
    return req;
  });
  const { c } = mkClient({ request, sleepFn: async (ms) => { waits.push(ms); } });
  c.setToken(NODE, actor.token);
  const out = record(await c.forNode(NODE, base).act('a', { op: 'lost-op-0002', verb: 'message_lead', text: 'twice?' }));
  assert.deepStrictEqual({ ...out, error: null }, { ok: false, code: 'unreachable', error: null, op: 'lost-op-0002', sent: 'unknown' });
  assert.deepStrictEqual(log.map((r) => r.method), ['POST', 'GET', 'GET', 'GET']);
  assert.ok(log.slice(1).every((r) => r.path === '/api/op/v1/ops/lost-op-0002'));
  assert.deepStrictEqual(waits, [1000, 1000]);
  assert.strictEqual(delivered.length, 1);
});

test('an act refused at connect is not looked up, and a 403 is returned once and never retried', async () => {
  const log = [];
  const { c } = mkClient({ request: trackedRequest(log, (opts) => (opts.hostname === 'dead.invalid' ? refusedRequest() : null)) });
  c.setToken(NODE, reader.token);
  c.setToken('dead', reader.token);
  const cut = record(await c.forNode('dead', 'http://dead.invalid:9').act('a', { op: 'dead-op-0001', verb: 'message_lead', text: 'x' }));
  assert.deepStrictEqual({ code: cut.code, sent: cut.sent }, { code: 'unreachable', sent: 'no' });
  const denied = record(await c.forNode(NODE, base).act('a', { op: 'deny-op-0001', verb: 'request_status', ticket: 't1' }));
  assert.deepStrictEqual({ code: denied.code, team: denied.team, verb: denied.verb }, { code: 'denied', team: 'a', verb: 'request_status' });
  assert.deepStrictEqual(log.map((r) => r.method), ['POST', 'POST']);
  assert.strictEqual(delivered.length, 0);
});

test('no error text carries the token, even one the transport echoed', async () => {
  const request = () => {
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(() => req.emit('error', new Error(`boom Bearer ${reader.token}`)));
    return req;
  };
  const { c } = mkClient({ request });
  c.setToken(NODE, reader.token);
  const out = record(await c.forNode(NODE, base).hello());
  assert.strictEqual(out.code, 'unreachable');
  assert.ok(!out.error.includes(reader.token), out.error);
  assert.match(out.error, /boom/);
});

function fakeStream(chunks) {
  const log = [];
  const request = (opts, onRes) => {
    log.push(opts.path);
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const res = new PassThrough();
      res.statusCode = 200;
      onRes(res);
      for (const ch of chunks) res.write(ch);
    });
    return req;
  };
  return { request, log };
}

test('the event reader parses frames split across chunks and multi-line data; a ping moves lastSeen only', async () => {
  const { request } = fakeStream([
    'id: b.1\nevent: ticket-op',
    'ened\ndata: {"cursor":"b.1",\ndata: "kind":"ticket-opened","team":"a"}\n',
    '\nevent: ping\ndata: {"cursor":"b.9"}\n\n',
  ]);
  let at = 10;
  const { c } = mkClient({ request, now: () => at });
  c.setToken(NODE, streamer.token);
  const seen = [];
  const done = new Promise((resolve) => {
    const h = c.forNode(NODE, base).events({ onEvent: (name, data) => { seen.push([name, data]); at = 20; } });
    const tick = () => (h.lastSeen() === 20 ? resolve(h) : setImmediate(tick));
    tick();
  });
  const h = await done;
  assert.deepStrictEqual(seen, [['ticket-opened', { cursor: 'b.1', kind: 'ticket-opened', team: 'a' }]]);
  assert.strictEqual(h.cursor(), 'b.1');
  h.close();
});

function waitFor(pred) {
  return new Promise((resolve) => { const tick = () => (pred() ? resolve() : setImmediate(tick)); tick(); });
}

test('a gap reaches onGap before any later event, with the cursor to continue from', async () => {
  const first = events.pushTicket({ team: 'a', ticket: 't1', kind: 'add', at: 1 });
  for (let i = 0; i < 4; i++) events.pushTicket({ team: 'a', ticket: 't1', kind: 'done', at: 2 });
  const now = events.cursor();
  const { c } = mkClient();
  c.setToken(NODE, streamer.token);
  const order = [];
  let closed = null;
  const h = c.forNode(NODE, base).events({ after: first.cursor, onGap: (cur) => order.push(`onGap ${cur}`), onEvent: (name, d) => order.push(`${name} ${d.cursor}`), onClose: (r) => { closed = r; } });
  await waitFor(() => h.lastSeen() != null);
  const next = events.pushTicket({ team: 'a', ticket: 't1', kind: 'merged', at: 3 });
  await waitFor(() => order.length === 2);
  assert.deepStrictEqual(order, [`onGap ${now}`, `ticket-merged ${next.cursor}`]);
  assert.strictEqual(h.cursor(), next.cursor);
  h.close();
  assert.strictEqual(closed, 'closed');
});

test('a dropped stream reconnects after a backoff and resumes from the last cursor without repeats', async () => {
  const log = [];
  let release = null;
  const waits = [];
  const sleepFn = (ms) => { waits.push(ms); return new Promise((r) => { release = r; }); };
  const { c } = mkClient({ request: trackedRequest(log), sleepFn });
  c.setToken(NODE, streamer.token);
  const seen = [];
  const h = c.forNode(NODE, base).events({ onEvent: (name, d) => seen.push(d.cursor) });
  await waitFor(() => h.lastSeen() != null);
  const one = events.pushTicket({ team: 'a', ticket: 't1', kind: 'add', at: 1 });
  await waitFor(() => seen.length === 1);
  for (const close of [...server._opStreams]) close();
  await waitFor(() => release != null);
  const two = events.pushTicket({ team: 'a', ticket: 't1', kind: 'done', at: 2 });
  release();
  await waitFor(() => seen.length === 2);
  assert.deepStrictEqual(seen, [one.cursor, two.cursor]);
  assert.deepStrictEqual(log.map((r) => r.path), ['/api/op/v1/events', `/api/op/v1/events?after=${encodeURIComponent(one.cursor)}`]);
  assert.deepStrictEqual(waits, [1000]);
  h.close();
});

test('reconnect backoff doubles from 1 s to a 60 s ceiling while the node is down', async () => {
  const waits = [];
  let h = null;
  const sleepFn = async (ms) => { waits.push(ms); if (waits.length === 9) h.close(); };
  const { c } = mkClient({ sleepFn, request: () => refusedRequest() });
  c.setToken(NODE, streamer.token);
  let closedWith = null;
  h = c.forNode(NODE, base).events({ onClose: (r) => { closedWith = r; } });
  await waitFor(() => closedWith != null);
  assert.deepStrictEqual(waits, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.strictEqual(closedWith, 'closed');
});

test('a node that pings and drops does not reset the backoff; a delivered event does', async () => {
  const waits = [];
  let h = null;
  let n = 0;
  const request = (opts, onRes) => {
    n++;
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const res = new PassThrough();
      res.statusCode = 200;
      onRes(res);
      res.write(n === 3 ? `event: ticket-done\ndata: {"cursor":"b.${n}","kind":"ticket-done"}\n\n` : `event: ping\ndata: {"cursor":"b.${n}"}\n\n`);
      res.end();
    });
    return req;
  };
  const sleepFn = async (ms) => { waits.push(ms); if (waits.length === 5) h.close(); };
  const { c } = mkClient({ sleepFn, request });
  c.setToken(NODE, streamer.token);
  let closedWith = null;
  h = c.forNode(NODE, base).events({ onClose: (r) => { closedWith = r; } });
  await waitFor(() => closedWith != null);
  assert.deepStrictEqual(waits, [1000, 2000, 1000, 2000, 4000]);
});

test('a lookup answered 401 stops at once with unauthorized and sent unknown', async () => {
  const log = [];
  const request = trackedRequest(log, (opts, onRes, rest) => {
    if (opts.method === 'POST') {
      const req = http.request(rest, (res) => {
        res.resume();
        res.on('end', () => req.emit('error', new Error('socket hang up')));
      });
      return req;
    }
    return http.request({ ...rest, headers: { ...rest.headers, Authorization: `Bearer ${gone.token}` } }, onRes);
  });
  const waits = [];
  const { c } = mkClient({ request, sleepFn: async (ms) => { waits.push(ms); } });
  c.setToken(NODE, actor.token);
  const out = record(await c.forNode(NODE, base).act('a', { op: 'lost-op-0003', verb: 'message_lead', text: 'gone?' }));
  assert.deepStrictEqual({ code: out.code, op: out.op, sent: out.sent }, { code: 'unauthorized', op: 'lost-op-0003', sent: 'unknown' });
  assert.deepStrictEqual(log.map((r) => r.method), ['POST', 'GET']);
  assert.deepStrictEqual(waits, []);
});

test('peer data keeps opc_ words and loses only a token-shaped string', async () => {
  const fake = `opc_${'ab'.repeat(32)}`;
  const body = JSON.stringify({ ok: true, text: `opc_feed opc_deadline ${fake} ${reader.token}` });
  const request = (opts, onRes) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const res = new PassThrough();
      res.statusCode = 200;
      onRes(res);
      res.end(body);
    });
    return req;
  };
  const { c } = mkClient({ request });
  c.setToken(NODE, reader.token);
  const out = record(await c.forNode(NODE, base).get('teams/a/board'));
  assert.deepStrictEqual(out, { ok: true, value: { text: 'opc_feed opc_deadline [token] [token]' } });
});

test('an existing home open to others is tightened to 0700 on write', () => {
  const { c, home } = mkClient();
  fs.mkdirSync(home, { recursive: true, mode: 0o755 });
  fs.chmodSync(home, 0o755);
  assert.strictEqual(c.setToken(NODE, reader.token).ok, true);
  assert.strictEqual(fs.statSync(home).mode & 0o777, 0o700);
});

test('a revoked client stream stops for good with onClose unauthorized', async () => {
  const extra = clients.create({ label: 'to-revoke' });
  clients.setGrants(extra.id, [{ team: 'a', verbs: ['events'] }]);
  SECRETS.push(extra.token);
  const log = [];
  const { c } = mkClient({ request: trackedRequest(log), sleepFn: async () => {} });
  c.setToken(NODE, extra.token);
  let closedWith = null;
  const h = c.forNode(NODE, base).events({ onClose: (r) => { closedWith = r; } });
  await waitFor(() => h.lastSeen() != null);
  clients.revoke(extra.id);
  await waitFor(() => closedWith != null);
  assert.strictEqual(closedWith, 'unauthorized');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(log.length, 2);
});

test('onOpen fires on a 200 stream answer and never on a 401 or a 400', async () => {
  for (const [status, opens, closes] of [[200, 1, 'closed'], [401, 0, 'unauthorized'], [400, 0, 'malformed']]) {
    let h = null;
    const request = (opts, onRes) => {
      const req = new EventEmitter();
      req.write = () => {};
      req.destroy = () => {};
      req.end = () => setImmediate(() => {
        const res = new PassThrough();
        res.statusCode = status;
        onRes(res);
        if (status === 200) setImmediate(() => h.close());
        else res.end('');
      });
      return req;
    };
    const { c } = mkClient({ sleepFn: async () => {}, request });
    c.setToken(NODE, streamer.token);
    let opened = 0;
    let closedWith = null;
    h = c.forNode(NODE, base).events({ onOpen: () => { opened += 1; }, onClose: (r) => { closedWith = r; } });
    await waitFor(() => closedWith != null);
    assert.deepStrictEqual([status, opened, closedWith], [status, opens, closes]);
  }
});

test('a node whose connection has no address gets nothing: neither the stored token, a given one nor the wire token is sent', async () => {
  const WIRE = 'tok-made-up-1';
  const NO = { ok: false, code: 'unreachable', error: 'that machine has no address right now; nothing was sent' };
  const GONE = { ok: false, code: 'gone', error: 'the connection to that machine was removed or changed; nothing was sent' };
  const act = { op: 'none-op-0001', verb: 'message_lead', text: 'x' };
  for (const [name, setup, opts, start, code] of [
    ['stored token', (c) => c.setToken(NODE, reader.token), {}, null, NO],
    ['stored token, address lost after the handle was made', (c) => c.setToken(NODE, reader.token), {}, base, NO],
    ['given token', () => {}, { token: reader.token }, null, NO],
    ['wire token', () => {}, {}, null, NO],
    ['wire token, address lost after the handle was made', () => {}, {}, base, GONE],
  ]) {
    const log = [];
    const conn = { url: start, _token: WIRE };
    const { c } = mkClient({ request: trackedRequest(log), sleepFn: async () => {}, connection: () => conn });
    setup(c);
    const api = c.forNode(NODE, conn.url, opts);
    conn.url = null;
    assert.deepStrictEqual(record(await api.hello()), code, name);
    assert.deepStrictEqual(record(await api.get('teams/a/board')), code, name);
    assert.deepStrictEqual(record(await api.act('a', act)), code, name);
    assert.deepStrictEqual(record(await api.outcome('none-op-0001')), code, name);
    let closedWith = null;
    api.events({ onClose: (r) => { closedWith = r; } });
    await waitFor(() => closedWith != null);
    assert.strictEqual(closedWith, code.code, name);
    assert.deepStrictEqual(log, [], name);
  }
});

test('a stored token is not sent to an empty address even where no connection is wired', async () => {
  const log = [];
  const { c } = mkClient({ request: trackedRequest(log) });
  c.setToken(NODE, reader.token);
  for (const none of [null, undefined, '']) assert.strictEqual(record(await c.forNode(NODE, none).hello()).code, 'unreachable');
  assert.deepStrictEqual(log, []);
});

test('a probe of a node with no address reads unreachable without asking, and asks once the address is back', async () => {
  const log = [];
  const conn = { url: null, _token: OP };
  const { c } = mkClient({ request: trackedRequest(log), connection: () => conn });
  assert.deepStrictEqual([await c.probe(NODE), c.probed(NODE), log], [{ state: 'unreachable' }, null, []]);
  conn.url = base;
  assert.strictEqual((await c.probe(NODE)).state, 'unscoped');
  assert.deepStrictEqual(log.map((l) => [l.path, l.headers.Authorization]), [['/api/op/v1/hello', `Bearer ${OP}`]]);
});

test('an event stream that loses its address closes as unreachable instead of dialling the old one', async () => {
  const log = [];
  const conn = { url: base, _token: OP };
  let h = null;
  const { c } = mkClient({ request: trackedRequest(log), sleepFn: async () => { conn.url = null; if (log.length > 3) h.close(); }, connection: () => conn });
  c.setToken(NODE, streamer.token);
  let closedWith = null;
  h = c.forNode(NODE, base).events({ onOpen: () => { for (const close of [...server._opStreams]) close(); }, onClose: (r) => { closedWith = r; } });
  await waitFor(() => closedWith != null);
  assert.deepStrictEqual([closedWith, log.length], ['unreachable', 1]);
  h.close();
});

async function standIn(onRequest) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push([req.method, req.url, typeof req.headers.authorization === 'string']);
    onRequest(req, res);
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return { seen, base: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((resolve) => { srv.close(resolve); srv.closeAllConnections(); }) };
}

const answerHello = (req, res) => { req.resume(); res.end(JSON.stringify({ ok: true, node: 'made-up' })); };
const GONE_NOW = { ok: false, code: 'gone', error: 'the connection to that machine was removed or changed; nothing was sent' };
const NO_ADDRESS_NOW = { ok: false, code: 'unreachable', error: 'that machine has no address right now; nothing was sent' };

test('a handle with a stored or given client token sends only while the connection still has the address it was made for', async () => {
  const a = await standIn(answerHello);
  const b = await standIn(answerHello);
  const act = { op: 'moved-op-0001', verb: 'message_lead', text: 'x' };
  try {
    for (const [how, opts] of [['stored', {}], ['given', { token: reader.token }]]) {
      for (const [name, change, want] of [
        ['repointed', (l) => { l.conn.url = b.base; }, GONE_NOW],
        ['replaced by a connection elsewhere', (l) => { l.conn = { url: b.base, _token: 'tok-made-up-2' }; }, GONE_NOW],
        ['no address', (l) => { l.conn.url = null; }, NO_ADDRESS_NOW],
        ['row disabled or removed', (l) => { l.conn = null; l.dest = null; }, NO_ADDRESS_NOW],
      ]) {
        const l = { conn: { url: a.base, _token: 'tok-made-up-1' }, dest: 'made-up dest' };
        const deps = { sleepFn: async () => {}, destOf: () => l.dest, connection: () => l.conn };
        const { c } = mkClient(deps);
        if (how === 'stored') c.setToken(NODE, reader.token);
        const api = c.forNode(NODE, a.base, opts);
        change(l);
        const got = [await api.hello(), await api.get('teams/a/board'), await api.outcome('moved-op-0001'), await api.act('a', act)];
        assert.deepStrictEqual(record(got), [want, want, want, want], `${how}, ${name}`);
        const closed = [];
        api.events({ onClose: (r) => closed.push(r) });
        await waitFor(() => closed.length);
        assert.deepStrictEqual([closed, a.seen, b.seen], [[want.code], [], []], `${how}, ${name}`);
      }
    }
    const l = { conn: { url: a.base, _token: 'tok-made-up-1' } };
    const { c } = mkClient({ sleepFn: async () => {}, connection: () => l.conn });
    c.setToken(NODE, reader.token);
    const api = c.forNode(NODE, `${a.base}/`);
    assert.strictEqual(record(await api.hello()).ok, true);
    l.conn = { url: a.base, _token: 'tok-made-up-2' };
    assert.strictEqual(record(await api.hello()).ok, true, 'a new connection at the same address keeps the handle');
    assert.deepStrictEqual([a.seen, b.seen], [[['GET', '/api/op/v1/hello', true], ['GET', '/api/op/v1/hello', true]], []]);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('an event stream on a stored token whose address moved closes as gone and the old address is not asked again', async () => {
  const conn = { url: null };
  const b = await standIn(answerHello);
  const a = await standIn((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    conn.url = b.base;
    res.end('id: b.1\nevent: ticket-opened\ndata: {"cursor":"b.1"}\n\n');
  });
  try {
    conn.url = a.base;
    const waits = [];
    let h = null;
    const { c } = mkClient({ sleepFn: async (ms) => { waits.push(ms); if (waits.length > 3) h.close(); }, connection: () => conn });
    c.setToken(NODE, streamer.token);
    const closed = [];
    h = c.forNode(NODE, a.base).events({ onClose: (r) => closed.push(r) });
    await waitFor(() => closed.length);
    assert.deepStrictEqual([closed, waits, h.cursor()], [['gone'], [1000], 'b.1']);
    assert.deepStrictEqual([a.seen, b.seen], [[['GET', '/api/op/v1/events', true]], []]);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test('a lost act reply on a stored token is looked up only while the address stands: otherwise nothing more is sent and the outcome is unknown', async () => {
  const POST = ['POST', '/api/op/v1/teams/a/acts', true];
  const LOOKUP = ['GET', '/api/op/v1/ops/moved-op-0002', true];
  const l = { conn: null };
  let change = null;
  const b = await standIn(answerHello);
  const a = await standIn((req, res) => {
    req.resume();
    if (req.method === 'POST') return req.on('end', () => { change(); req.socket.destroy(); });
    res.statusCode = 404;
    res.end('{"ok":false,"error":"not found"}');
  });
  try {
    for (const [name, fn, seen] of [
      ['kept', () => {}, [POST, LOOKUP, LOOKUP, LOOKUP]],
      ['repointed', () => { l.conn.url = b.base; }, [POST]],
      ['replaced by a connection elsewhere', () => { l.conn = { url: b.base }; }, [POST]],
      ['no address', () => { l.conn.url = null; }, [POST]],
      ['row disabled or removed', () => { l.conn = null; }, [POST]],
    ]) {
      l.conn = { url: a.base };
      change = fn;
      a.seen.length = 0;
      const { c } = mkClient({ sleepFn: async () => {}, connection: () => l.conn });
      c.setToken(NODE, actor.token);
      const out = record(await c.forNode(NODE, a.base).act('a', { op: 'moved-op-0002', verb: 'message_lead', text: 'x' }));
      assert.deepStrictEqual(out, { ok: false, code: 'unreachable', error: 'the reply was lost and the outcome could not be read', op: 'moved-op-0002', sent: 'unknown' }, name);
      assert.deepStrictEqual([a.seen, b.seen], [seen, []], name);
    }
  } finally {
    await a.stop();
    await b.stop();
  }
});
