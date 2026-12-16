'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0001';
const SUITE = 'suite-secret-made-up-0001';
const SEAT_TEAM = { 'a-lead': 'a', 'a-hand': 'a', 'b-lead': 'b', loose: null };
const TICKETS = [
  { id: 't1', team: 'a', state: 'open', spec: 'A\n' },
  { id: 't2', team: 'b', state: 'open', spec: 'B\n' },
];

const seen = [];
const warned = [];
let dir, clients, server, port, sse;
let full, boardOnly, revoked;

function req(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        seen.push(JSON.stringify(res.headers), data);
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

before(async () => {
  dir = mkTmpRoot('op-v1-');
  clients = createOperatorClients({ dir, fs, crypto, now: () => 1 });
  full = clients.create({ label: 'full-a' });
  clients.setGrants(full.id, [{ team: 'a', verbs: ['board', 'ticket', 'team', 'seats', 'seat_output'] }]);
  boardOnly = clients.create({ label: 'board-a' });
  clients.setGrants(boardOnly.id, [{ team: 'a', verbs: ['board'] }]);
  revoked = clients.create({ label: 'gone' });
  clients.setGrants(revoked.id, [{ team: 'a', verbs: ['board'] }]);
  clients.revoke(revoked.id);
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP, suiteToken: SUITE,
    hostLabel: 'node-x', version: '9.9.9',
    warn: (m) => warned.push(String(m)),
    getSessions: () => Object.keys(SEAT_TEAM).map((name) => ({ name, type: 'claude' })),
    getTranscript: async (name, limit) => ({ ok: true, messages: [{ seat: name, limit }] }),
    send: () => ({ ok: true }),
    listTeams: () => [{ name: 'a' }, { name: 'b' }],
    getTeam: (name) => (name === 'a' || name === 'b' ? { name, roles: [] } : null),
    listTickets: () => TICKETS,
    opClients: clients,
    teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
  });
  await server.start();
  port = server.port;
  sse = await new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/events', headers: bearer(OP) }, (res) => {
      res.on('data', (d) => seen.push(String(d)));
      resolve(r);
    });
    r.end();
  });
});

after(() => {
  sse.destroy();
  server.stop();
});

test('a client token reads the six op routes of its granted team', async () => {
  const rows = [
    ['/api/op/v1/hello', 200],
    ['/api/op/v1/teams/a/board', 200],
    ['/api/op/v1/teams/a/tickets/t1', 200],
    ['/api/op/v1/teams/a', 200],
    ['/api/op/v1/teams/a/seats', 200],
    ['/api/op/v1/teams/a/seats/a-hand/output?limit=5', 200],
  ];
  const got = [];
  for (const [p] of rows) got.push([p, (await req(p, { headers: bearer(full.token) })).status]);
  assert.deepStrictEqual(got, rows);
  const hello = (await req('/api/op/v1/hello', { headers: bearer(full.token) })).json;
  assert.deepStrictEqual({ ...hello, bootId: typeof hello.bootId }, {
    ok: true, protocol: 1, node: 'node-x', bootId: 'string', version: '9.9.9',
    client: { id: full.id, label: 'full-a' },
    grants: [{ team: 'a', verbs: ['board', 'ticket', 'team', 'seats', 'seat_output'] }],
  });
  assert.deepStrictEqual((await req('/api/op/v1/teams/a/board', { headers: bearer(full.token) })).json.tickets.map((t) => t.id), ['t1']);
  assert.deepStrictEqual((await req('/api/op/v1/teams/a/seats/a-hand/output?limit=5', { headers: bearer(full.token) })).json.messages, [{ seat: 'a-hand', limit: 5 }]);
});

test('a team with no grant row refuses every op route, naming team and verb', async () => {
  const rows = [
    ['/api/op/v1/teams/b/board', 'board'],
    ['/api/op/v1/teams/b/tickets/t2', 'ticket'],
    ['/api/op/v1/teams/b', 'team'],
    ['/api/op/v1/teams/b/seats', 'seats'],
    ['/api/op/v1/teams/b/seats/b-lead/output', 'seat_output'],
    ['/api/op/v1/teams/created-later/board', 'board'],
  ];
  for (const [p, verb] of rows) {
    const r = await req(p, { headers: bearer(full.token) });
    const team = p.split('/')[5];
    assert.deepStrictEqual([r.status, r.json], [403, { ok: false, error: 'not granted', team, verb }], p);
  }
});

test('a verb outside the grant is refused on a granted team', async () => {
  const rows = [
    ['/api/op/v1/teams/a/board', 200],
    ['/api/op/v1/teams/a/seats', 403],
    ['/api/op/v1/teams/a/tickets/t1', 403],
    ['/api/op/v1/teams/a/seats/a-hand/output', 403],
  ];
  const got = [];
  for (const [p] of rows) got.push([p, (await req(p, { headers: bearer(boardOnly.token) })).status]);
  assert.deepStrictEqual(got, rows);
});

test('a client token is refused on every route outside /api/op/v1', async () => {
  const scoped = { ok: false, error: 'this token is scoped to the operator protocol' };
  const json = { 'content-type': 'application/json' };
  const rows = [
    ['GET', '/api/sessions'],
    ['POST', '/api/sessions/x/dm'],
    ['POST', '/api/sessions/x/input'],
    ['POST', '/api/sessions/x/control'],
    ['POST', '/api/restart'],
    ['GET', '/api/assistant/snapshot'],
    ['GET', '/api/events'],
    ['GET', '/'],
    ['GET', '/api/teams/a'],
  ];
  for (const [method, p] of rows) {
    const r = await req(p, { method, headers: { ...bearer(full.token), ...json }, body: method === 'POST' ? '{"text":"hi"}' : undefined });
    assert.deepStrictEqual([r.status, r.json], [403, scoped], `${method} ${p}`);
  }
});

test('revoked, query-string and cookie client tokens are 401, and no cookie is ever set', async () => {
  const rows = [
    ['revoked bearer', '/api/op/v1/teams/a/board', bearer(revoked.token)],
    ['query', `/api/op/v1/teams/a/board?token=${full.token}`, {}],
    ['cookie', '/api/op/v1/teams/a/board', { cookie: `clodex_remote_token=${full.token}` }],
    ['unknown opc_', '/api/op/v1/teams/a/board', bearer(`opc_${'f'.repeat(64)}`)],
  ];
  for (const [label, p, headers] of rows) {
    const r = await req(p, { headers });
    assert.strictEqual(r.status, 401, label);
    assert.strictEqual(r.headers['set-cookie'], undefined, label);
  }
  const ok = await req('/api/op/v1/teams/a/board', { headers: bearer(full.token) });
  assert.deepStrictEqual([ok.status, ok.headers['set-cookie']], [200, undefined]);
});

test('the operator token reads op routes at full scope; the suite token stays suite-scoped', async () => {
  const op = [
    ['/api/op/v1/hello', 200],
    ['/api/op/v1/teams/b/board', 200],
    ['/api/op/v1/teams/b/seats', 200],
    ['/api/op/v1/teams/b/seats/b-lead/output', 200],
  ];
  const got = [];
  for (const [p] of op) got.push([p, (await req(p, { headers: bearer(OP) })).status]);
  assert.deepStrictEqual(got, op);
  const hello = (await req('/api/op/v1/hello', { headers: bearer(OP) })).json;
  assert.deepStrictEqual([hello.client, hello.grants], [null, null]);
  const suite = await req('/api/op/v1/teams/a/board', { headers: bearer(SUITE) });
  assert.deepStrictEqual([suite.status, suite.json], [403, { ok: false, error: 'this token is scoped to suite jobs' }]);
  assert.strictEqual((await req('/api/sessions', { headers: bearer(OP) })).status, 200);
});

test('a grant removed between two requests refuses the second without a restart', async () => {
  const c = clients.create({ label: 'flip' });
  clients.setGrants(c.id, [{ team: 'a', verbs: ['board'] }]);
  assert.strictEqual((await req('/api/op/v1/teams/a/board', { headers: bearer(c.token) })).status, 200);
  clients.setGrants(c.id, []);
  assert.strictEqual((await req('/api/op/v1/teams/a/board', { headers: bearer(c.token) })).status, 403);
  clients.revoke(c.id);
  assert.strictEqual((await req('/api/op/v1/teams/a/board', { headers: bearer(c.token) })).status, 401);
});

test('seats are filtered to the team, and another team\'s or a teamless seat is 404 on output', async () => {
  const list = await req('/api/op/v1/teams/a/seats', { headers: bearer(full.token) });
  assert.deepStrictEqual(list.json.seats.map((s) => s.name), ['a-lead', 'a-hand']);
  for (const seat of ['b-lead', 'loose', 'nobody']) {
    const r = await req(`/api/op/v1/teams/a/seats/${seat}/output`, { headers: bearer(full.token) });
    assert.deepStrictEqual([r.status, r.json], [404, { ok: false, error: 'Seat not found' }], seat);
  }
});

test('a ticket of another team is 404 under a granted team\'s path', async () => {
  const r = await req('/api/op/v1/teams/a/tickets/t2', { headers: bearer(full.token) });
  assert.deepStrictEqual([r.status, r.json], [404, { ok: false, error: 'Ticket not found' }]);
});

test('with no operator token on loopback, a client token is still scoped and a revoked one is 401', async () => {
  const open = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: async () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    listTickets: () => TICKETS, opClients: clients, teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
  });
  await open.start();
  const was = port;
  port = open.port;
  try {
    assert.deepStrictEqual([
      (await req('/api/sessions', { headers: bearer(full.token) })).status,
      (await req('/api/op/v1/teams/b/board', { headers: bearer(full.token) })).status,
      (await req('/api/op/v1/teams/a/board', { headers: bearer(revoked.token) })).status,
      (await req(`/api/op/v1/teams/a/board?token=${full.token}`)).status,
      (await req('/api/op/v1/teams/a/board', { headers: { cookie: `clodex_remote_token=${full.token}` } })).status,
      (await req('/api/op/v1/teams/b/board')).status,
    ], [403, 403, 401, 401, 401, 200]);
  } finally {
    port = was;
    open.stop();
  }
});

test('no client token appears in any reply, header, log line or broadcast of this file', async () => {
  server.notifySessions();
  await new Promise((r) => setImmediate(r));
  const all = seen.concat(warned).join('\n');
  assert.ok(seen.length > 40, `ENTER: ${seen.length} captured outputs`);
  assert.ok(all.includes(full.id), 'ENTER: the capture holds client replies');
  for (const tok of [full.token, boardOnly.token, revoked.token]) {
    assert.strictEqual(all.split(tok).length - 1, 0);
    assert.strictEqual(all.split(tok.slice(4)).length - 1, 0);
  }
});
