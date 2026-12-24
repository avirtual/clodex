'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorOps, RETENTION_MS } = require('../operator-ops');
const { statusTemplate } = require('../operator-assistant-acts');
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
let full, boardOnly, revoked, actor;
const LEADS = { a: 'a-lead', b: 'b-lead' };
const delivered = [];
let leadHook = null;
let deliverResult = { ok: true, status: 'delivered' };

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

function actDeps() {
  return {
    opOps: createOperatorOps({ dir, fs, now: () => 1000 }),
    resolveLead: async (team) => {
      if (leadHook) await leadHook(team);
      return LEADS[team] || null;
    },
    deliverOperatorAct: (...args) => {
      delivered.push(args);
      return deliverResult;
    },
  };
}

const act = (token, team, body) => req(`/api/op/v1/teams/${team}/acts`, {
  method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const opsRows = () => {
  let raw = '';
  try { raw = fs.readFileSync(path.join(dir, 'operator-ops.jsonl'), 'utf8'); } catch {}
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
};

const reset = () => {
  delivered.length = 0;
  leadHook = null;
  deliverResult = { ok: true, status: 'delivered' };
};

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
  actor = clients.create({ label: 'actor' });
  clients.setGrants(actor.id, [{ team: 'a', verbs: ['board', 'message_lead', 'request_status'] }, { team: 'nolead', verbs: ['message_lead'] }]);
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP, suiteToken: SUITE,
    hostLabel: 'node-x', version: '9.9.9',
    warn: (m) => warned.push(String(m)),
    getSessions: () => Object.keys(SEAT_TEAM).map((name) => ({ name, type: 'claude' })),
    getTranscript: async (name, limit) => ({ ok: true, messages: [{ seat: name, limit }] }),
    send: () => ({ ok: true }),
    listTeams: () => [{ name: 'a' }, { name: 'b' }],
    getTeam: (name) => (name === 'a' || name === 'b' ? { name, roles: [], lead: 'a-lead', roster: [{ seat: 'a-lead', role: 'lead' }], root: '/abs/root', file: '/abs/team.json', dir: '/abs', sharedRoot: '/abs/shared', kit: { dir: '/abs/kit' } } : null),
    listTickets: () => TICKETS,
    opClients: clients,
    teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
    ...actDeps(),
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

test('the team route gives a client names, roles and roster and no filesystem path; the operator token sees the manifest as before', async () => {
  const r = await req('/api/op/v1/teams/a', { headers: bearer(full.token) });
  assert.deepStrictEqual(r.json, { ok: true, team: { name: 'a', roles: [], lead: 'a-lead', roster: [{ seat: 'a-lead', role: 'lead' }], teamId: null } });
  assert.ok(!/\/abs/.test(JSON.stringify(r.json)));
  const op = await req('/api/op/v1/teams/a', { headers: bearer(OP) });
  assert.strictEqual(op.json.team.root, '/abs/root');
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
    ok: true, protocol: 1, node: 'node-x', bootId: 'string', version: '9.9.9', startedAt: null, packaged: false,
    client: { id: full.id, label: 'full-a' },
    grants: [{ team: 'a', verbs: ['board', 'ticket', 'team', 'seats', 'seat_output'], teamId: null, gone: false }], records: [], inbox: false,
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

test('the peer credential reads op routes as the unscoped peer principal; the same token from a cookie gets nothing new; the suite token stays suite-scoped', async () => {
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
  const every = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'events', 'holds', 'message_lead', 'request_status', 'answer_permission'];
  assert.deepStrictEqual([hello.client, hello.unscoped, hello.grants, hello.records, hello.inbox], [
    { id: 'peer', label: 'peer link' }, true,
    [{ team: 'a', verbs: every, teamId: null, gone: false }, { team: 'b', verbs: every, teamId: null, gone: false }],
    [], true,
  ]);
  const seeded = await req(`/api/op/v1/hello?token=${OP}`);
  const query = seeded.json;
  const session = String(seeded.headers['set-cookie'][0]).split(';')[0];
  const cookie = (await req('/api/op/v1/hello', { headers: { cookie: session } })).json;
  assert.deepStrictEqual([cookie.client, cookie.grants, Object.hasOwn(cookie, 'unscoped')], [null, null, false]);
  assert.strictEqual((await req('/api/op/v1/hello', { headers: { cookie: `clodex_remote_token=${OP}` } })).status, 401);
  assert.deepStrictEqual([query.client, Object.hasOwn(query, 'unscoped')], [null, false]);
  const suite = await req('/api/op/v1/teams/a/board', { headers: bearer(SUITE) });
  assert.deepStrictEqual([suite.status, suite.json], [403, { ok: false, error: 'this token is scoped to suite jobs' }]);
  assert.strictEqual((await req('/api/sessions', { headers: bearer(OP) })).status, 200);
});

test('a web or other credential that is not the peer credential is 401 on op routes and acts', async () => {
  reset();
  const web = 'web-secret-made-up-0001';
  assert.deepStrictEqual([
    (await req('/api/op/v1/hello', { headers: bearer(web) })).status,
    (await req('/api/op/v1/teams/a/board', { headers: { cookie: `clodex_remote_token=${web}` } })).status,
    (await act(web, 'a', { op: 'op-web-00001', verb: 'message_lead', text: 'web' })).status,
  ], [401, 401, 401]);
  assert.deepStrictEqual(delivered, []);
});

test('the peer principal delivers both act verbs on any team, dedupes by op id, answers 409 on reuse and records peer in the ops file', async () => {
  reset();
  const body = { op: 'op-peer-00001', verb: 'message_lead', text: 'from the peer link' };
  const first = await act(OP, 'b', body);
  const again = await act(OP, 'b', body);
  const status = await act(OP, 'a', { op: 'op-peer-00002', verb: 'request_status', ticket: 't1' });
  assert.deepStrictEqual([first.json, again.json], [
    { ok: true, op: 'op-peer-00001', team: 'b', verb: 'message_lead', state: 'delivered', reason: null },
    { ok: true, op: 'op-peer-00001', team: 'b', verb: 'message_lead', state: 'delivered', reason: null },
  ]);
  assert.strictEqual(status.json.state, 'delivered');
  assert.deepStrictEqual(delivered, [['b-lead', 'from the peer link'], ['a-lead', statusTemplate('t1', 'A')]]);
  const reused = await act(OP, 'b', { ...body, text: 'other' });
  assert.deepStrictEqual([reused.status, reused.json], [409, { ok: false, error: 'operation id reused' }]);
  const named = await act(OP, 'b', { ...body, op: 'op-peer-00003', client: 'actor' });
  assert.deepStrictEqual([named.status, named.json], [400, { ok: false, error: 'unknown key: client' }]);
  assert.strictEqual(delivered.length, 2);
  const look = await req('/api/op/v1/ops/op-peer-00001', { headers: bearer(OP) });
  assert.deepStrictEqual([look.status, look.json], [200, first.json]);
  assert.strictEqual((await req('/api/op/v1/ops/op-peer-00001', { headers: bearer(actor.token) })).status, 404);
  const rows = opsRows().filter((r) => r.op.startsWith('op-peer-'));
  assert.deepStrictEqual(rows.map((r) => [r.client, r.op, r.state]), [
    ['peer', 'op-peer-00001', 'accepted'], ['peer', 'op-peer-00001', 'delivered'],
    ['peer', 'op-peer-00002', 'accepted'], ['peer', 'op-peer-00002', 'delivered'],
  ]);
});

test('for the peer principal client administration is no route at all', async () => {
  const before = JSON.stringify(clients.list());
  for (const [method, p] of [['GET', '/api/op/v1/clients'], ['POST', '/api/op/v1/clients'], ['POST', '/api/op/v1/clients/x/grants'], ['POST', '/api/op/v1/clients/x/revoke']]) {
    const r = await req(p, { method, headers: { ...bearer(OP), 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.ok(r.status === 404 || r.status === 405, `${method} ${p} ${r.status}`);
  }
  assert.strictEqual(JSON.stringify(clients.list()), before);
});

test('a revoked or unknown client token is 401 on an op route and on an ordinary peer route, never served as the peer', async () => {
  reset();
  const dm = (t) => req('/api/dm', { method: 'POST', headers: { ...bearer(t), 'content-type': 'application/json' }, body: '{"to":"a-lead","from":"x","body":"hi"}' });
  for (const t of [revoked.token, `opc_${'e'.repeat(64)}`]) {
    assert.deepStrictEqual([
      (await req('/api/op/v1/hello', { headers: bearer(t) })).status,
      (await act(t, 'a', { op: 'op-revoked-01', verb: 'message_lead', text: 'x' })).status,
      (await dm(t)).status,
    ], [401, 401, 401]);
  }
  assert.strictEqual((await dm(full.token)).status, 403);
  assert.deepStrictEqual(delivered, []);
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

test('with no operator token on loopback, a client token is still scoped, a revoked one is 401, and a cookie is not read as one', async () => {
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
    ], [403, 403, 401, 401, 200, 200]);
    const hello = (await req('/api/op/v1/hello')).json;
    assert.deepStrictEqual([hello.client, hello.unscoped], [{ id: 'peer', label: 'peer link' }, true]);
  } finally {
    port = was;
    open.stop();
  }
});

test('with no operator token and no client store, a client token in the bearer is not served as the peer', async () => {
  const bare = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: async () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    listTickets: () => TICKETS, teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
  });
  await bare.start();
  const was = port;
  port = bare.port;
  try {
    const hello = (await req('/api/op/v1/hello', { headers: bearer(`opc_${'e'.repeat(64)}`) })).json;
    assert.deepStrictEqual([hello.client, Object.hasOwn(hello, 'unscoped')], [null, false]);
  } finally {
    port = was;
    bare.stop();
  }
});

test('a granted message_lead delivers once to the team lead the node resolves, and request_status sends the status text', async () => {
  reset();
  const r = await act(actor.token, 'a', { op: 'op-first-0001', verb: 'message_lead', text: 'hello lead' });
  assert.deepStrictEqual([r.status, r.json], [200, { ok: true, op: 'op-first-0001', team: 'a', verb: 'message_lead', state: 'delivered', reason: null }]);
  const s = await act(actor.token, 'a', { op: 'op-status-0001', verb: 'request_status', ticket: 't1' });
  assert.deepStrictEqual([s.status, s.json], [200, { ok: true, op: 'op-status-0001', team: 'a', verb: 'request_status', state: 'delivered', reason: null, ticket: 't1' }]);
  assert.deepStrictEqual(delivered, [
    ['a-lead', 'hello lead'],
    ['a-lead', 'Status update requested on ticket t1 "A": where does it stand, and what is it waiting on?'],
  ]);
  assert.strictEqual(delivered[1][1], statusTemplate('t1', 'A'));
});

test('a replayed act is not delivered again and answers the first outcome; the lookup returns it to its own client only', async () => {
  reset();
  const body = { op: 'op-replay-0001', verb: 'message_lead', text: 'only once' };
  const first = await act(actor.token, 'a', body);
  const again = await act(actor.token, 'a', body);
  const both = await Promise.all([act(actor.token, 'a', body), act(actor.token, 'a', body)]);
  assert.strictEqual(first.json.state, 'delivered');
  assert.deepStrictEqual([again.json, both[0].json, both[1].json], [first.json, first.json, first.json]);
  assert.deepStrictEqual(delivered, [['a-lead', 'only once']]);
  const look = await req('/api/op/v1/ops/op-replay-0001', { headers: bearer(actor.token) });
  assert.deepStrictEqual([look.status, look.json], [200, first.json]);
  const other = await req('/api/op/v1/ops/op-replay-0001', { headers: bearer(full.token) });
  assert.deepStrictEqual([other.status, other.json], [404, { ok: false, error: 'Operation not found' }]);
});

test('an operation id reused with another text, verb or team is 409 and delivers nothing', async () => {
  reset();
  await act(actor.token, 'a', { op: 'op-reuse-0001', verb: 'message_lead', text: 'one' });
  delivered.length = 0;
  const rows = [
    ['a', { op: 'op-reuse-0001', verb: 'message_lead', text: 'two' }],
    ['a', { op: 'op-reuse-0001', verb: 'request_status', ticket: 't1' }],
    ['nolead', { op: 'op-reuse-0001', verb: 'message_lead', text: 'one' }],
  ];
  for (const [team, body] of rows) {
    const r = await act(actor.token, team, body);
    assert.deepStrictEqual([r.status, r.json], [409, { ok: false, error: 'operation id reused' }], JSON.stringify(body));
  }
  assert.deepStrictEqual(delivered, []);
});

test('a grant removed after the act is accepted refuses it at dispatch', async () => {
  reset();
  const c = clients.create({ label: 'ungranted-mid' });
  clients.setGrants(c.id, [{ team: 'a', verbs: ['message_lead'] }]);
  leadHook = () => {
    assert.deepStrictEqual(opsRows().filter((x) => x.client === c.id).map((x) => x.state), ['accepted']);
    clients.setGrants(c.id, []);
  };
  const r = await act(c.token, 'a', { op: 'op-ungrant-0001', verb: 'message_lead', text: 'late' });
  assert.deepStrictEqual([r.status, r.json], [200, { ok: true, op: 'op-ungrant-0001', team: 'a', verb: 'message_lead', state: 'refused', reason: 'not granted' }]);
  assert.deepStrictEqual(delivered, []);
  assert.deepStrictEqual(opsRows().filter((x) => x.client === c.id).map((x) => x.state), ['accepted', 'refused']);
});

test('a client revoked after the act is accepted is refused at dispatch', async () => {
  reset();
  const c = clients.create({ label: 'revoked-mid' });
  clients.setGrants(c.id, [{ team: 'a', verbs: ['message_lead'] }]);
  leadHook = () => { clients.revoke(c.id); };
  const r = await act(c.token, 'a', { op: 'op-revoke-0001', verb: 'message_lead', text: 'late' });
  assert.deepStrictEqual([r.status, r.json], [200, { ok: true, op: 'op-revoke-0001', team: 'a', verb: 'message_lead', state: 'refused', reason: 'client revoked' }]);
  assert.deepStrictEqual(delivered, []);
});

test('a read-only grant is 403 on both act verbs and writes no row', async () => {
  reset();
  for (const body of [
    { op: 'op-readonly-0001', verb: 'message_lead', text: 'hi' },
    { op: 'op-readonly-0002', verb: 'request_status', ticket: 't1' },
  ]) {
    const r = await act(boardOnly.token, 'a', body);
    assert.deepStrictEqual([r.status, r.json], [403, { ok: false, error: 'not granted', team: 'a', verb: body.verb }]);
  }
  const b = await act(actor.token, 'b', { op: 'op-readonly-0003', verb: 'message_lead', text: 'hi' });
  assert.deepStrictEqual([b.status, b.json], [403, { ok: false, error: 'not granted', team: 'b', verb: 'message_lead' }]);
  assert.deepStrictEqual(delivered, []);
  assert.deepStrictEqual(opsRows().filter((x) => x.client === boardOnly.id || x.op === 'op-readonly-0003'), []);
});

test('a new server over the same file still dedupes, and an accepted act with no outcome is never dispatched again', async () => {
  reset();
  const first = await act(actor.token, 'a', { op: 'op-restart-0001', verb: 'message_lead', text: 'before restart' });
  createOperatorOps({ dir, fs, now: () => 1000 }).accept({ client: actor.id, op: 'op-crashed-0001', team: 'a', verb: 'message_lead', subject: 'cut off', len: 7 });
  delivered.length = 0;
  const next = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    getSessions: () => [], getTranscript: async () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    listTickets: () => TICKETS, opClients: clients, teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
    ...actDeps(),
  });
  await next.start();
  const was = port;
  port = next.port;
  try {
    const again = await act(actor.token, 'a', { op: 'op-restart-0001', verb: 'message_lead', text: 'before restart' });
    assert.deepStrictEqual([again.status, again.json], [200, first.json]);
    const cut = await act(actor.token, 'a', { op: 'op-crashed-0001', verb: 'message_lead', text: 'cut off' });
    const unknown = {
      ok: true, op: 'op-crashed-0001', team: 'a', verb: 'message_lead', state: 'unknown', reason: 'accepted before the node restarted; delivery not confirmed; it will never be sent',
    };
    assert.deepStrictEqual([cut.status, cut.json], [200, unknown]);
    const look = await req('/api/op/v1/ops/op-crashed-0001', { headers: bearer(actor.token) });
    assert.deepStrictEqual([look.status, look.json], [200, unknown]);
    assert.deepStrictEqual(delivered, []);
  } finally {
    port = was;
    next.stop();
  }
});

test('a body naming a seat, to or lead is 400 and the destination stays the node\'s choice', async () => {
  reset();
  for (const key of ['seat', 'to', 'lead']) {
    const r = await act(actor.token, 'a', { op: `op-steer-${key}-01`, verb: 'message_lead', text: 'hi', [key]: 'b-lead' });
    assert.deepStrictEqual([r.status, r.json], [400, { ok: false, error: 'the destination is chosen by the node, not the client', key }]);
  }
  assert.deepStrictEqual(delivered, []);
  assert.deepStrictEqual(opsRows().filter((x) => x.op.startsWith('op-steer-')), []);
});

test('no lead, a refused delivery, a bad op id and an oversized text are answered without a queue', async () => {
  reset();
  const none = await act(actor.token, 'nolead', { op: 'op-nolead-0001', verb: 'message_lead', text: 'hi' });
  assert.deepStrictEqual(none.json, { ok: true, op: 'op-nolead-0001', team: 'nolead', verb: 'message_lead', state: 'refused', reason: 'team nolead has no lead' });
  deliverResult = { ok: false, code: 'gone' };
  const gone = await act(actor.token, 'a', { op: 'op-gone-0001', verb: 'message_lead', text: 'hi' });
  assert.deepStrictEqual(gone.json, { ok: true, op: 'op-gone-0001', team: 'a', verb: 'message_lead', state: 'refused', reason: 'the lead did not take it: gone' });
  deliverResult = { ok: true, status: 'delivered' };
  const retry = await act(actor.token, 'a', { op: 'op-gone-0001', verb: 'message_lead', text: 'hi' });
  assert.deepStrictEqual(retry.json, gone.json);
  assert.deepStrictEqual(delivered, [['a-lead', 'hi']]);
  const bad = await act(actor.token, 'a', { op: 'short', verb: 'message_lead', text: 'hi' });
  assert.deepStrictEqual([bad.status, bad.json], [400, { ok: false, error: 'bad operation id' }]);
  const big = await act(actor.token, 'a', { op: 'op-big-00001', verb: 'message_lead', text: 'x'.repeat(16 * 1024 + 1) });
  assert.deepStrictEqual([big.status, big.json], [413, { ok: false, error: 'text too large' }]);
  const fits = await act(actor.token, 'a', { op: 'op-fits-00001', verb: 'message_lead', text: 'x'.repeat(16 * 1024) });
  assert.strictEqual(fits.json.state, 'delivered');
});

test('the ops file holds no act text and no token, and rows older than 30 days are pruned on load', () => {
  const raw = fs.readFileSync(path.join(dir, 'operator-ops.jsonl'), 'utf8');
  assert.ok(raw.includes('op-first-0001'), 'ENTER: the file holds the act rows');
  for (const needle of ['hello lead', 'only once', 'before restart', 'cut off', 'xxxxxxxx', actor.token, full.token, actor.token.slice(4)]) {
    assert.strictEqual(raw.includes(needle), false, needle);
  }
  const pdir = mkTmpRoot('op-ops-prune-');
  const t0 = 5 * RETENTION_MS;
  const old = createOperatorOps({ dir: pdir, fs, now: () => t0 - RETENTION_MS - 1 });
  old.accept({ client: 'c', op: 'op-old-00001', team: 'a', verb: 'message_lead', subject: 's', len: 1 });
  const edge = createOperatorOps({ dir: pdir, fs, now: () => t0 - RETENTION_MS });
  edge.accept({ client: 'c', op: 'op-edge-00001', team: 'a', verb: 'message_lead', subject: 's', len: 1 });
  const later = createOperatorOps({ dir: pdir, fs, now: () => t0 });
  assert.deepStrictEqual([later.lookup('c', 'op-old-00001'), !!later.lookup('c', 'op-edge-00001')], [null, true]);
  const kept = fs.readFileSync(path.join(pdir, 'operator-ops.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).op);
  assert.deepStrictEqual(kept, ['op-edge-00001']);
});

test('no client token appears in any reply, header, log line or broadcast of this file', async () => {
  server.notifySessions();
  await new Promise((r) => setImmediate(r));
  const all = seen.concat(warned).join('\n');
  assert.ok(seen.length > 40, `ENTER: ${seen.length} captured outputs`);
  assert.ok(all.includes(full.id), 'ENTER: the capture holds client replies');
  for (const tok of [full.token, boardOnly.token, revoked.token, actor.token]) {
    assert.strictEqual(all.split(tok).length - 1, 0);
    assert.strictEqual(all.split(tok.slice(4)).length - 1, 0);
  }
});
