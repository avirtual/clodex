'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createPeerPorts, createRemotePorts, choosePeerPorts, reachVia, NOT_YET } = require('../operator-assistant-ports.js');
const { peerDest } = require('../operator-assistant-members.js');
const { CATALOG } = require('../operator-assistant-tools.js');
const { createService } = require('../operator-assistant-service.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { createOperatorClient } = require('../operator-client.js');

const NODE = 'n0123456789abcdef';
const PEER = 'b6c1f0de-0000-4000-8000-00000000aa01';
const WIRE = 'peer-token-7f3a9c1e5b2d';
const OPC = `opc_${'cd34'.repeat(16)}`;
const KEY = 'sk-ant-api03-FAKE-peeract-key-1a2b3c';
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const TOOLS = CATALOG.map((r) => `mcp__clodex__${r.name}`);
const EVERY = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'events', 'message_lead', 'request_status'];
const PEER_HELLO = { protocol: 1, node: 'murmur', bootId: 'b', version: '2', startedAt: 1, packaged: false, client: { id: 'peer', label: 'peer link' }, unscoped: true, grants: [{ team: 'alpha', verbs: EVERY, teamId: null, gone: false }], records: [], inbox: true };
const OLD_HELLO = { protocol: 1, node: 'murmur', bootId: 'b', version: '1', startedAt: 1, packaged: false, client: null, grants: null, records: null };
const CLIENT_HELLO = { protocol: 1, node: 'murmur', bootId: 'b', version: '2', startedAt: 1, packaged: false, client: { id: 'c1', label: 'assistant' }, grants: [{ team: 'alpha', verbs: ['board'] }], records: [], inbox: false };
const ACTIVITY = {
  since: '2026-12-11T12:00:00.000Z', until: '2026-12-18T12:00:00.000Z', kind: null, from: 0, total: 1, truncated: false, next: null,
  counts: { filed: 3, merged: 2, doneWithoutMerge: 0, cancelled: 0, escalated: 1, rejected: 1, openNow: 4 },
  rows: [{ id: 't7', title: 'Ship the widget', role: 'hand', state: 'accepted', closedAt: '2026-12-17T10:00:00.000Z', rounds: 3, rejects: [{ at: '2026-12-16T10:00:00.000Z', why: 'tests red' }], escalations: [], cancel: null, merged: 'abcdef1234567' }],
};
const COST = { since: '2026-12-11T12:00:00.000Z', until: '2026-12-18T12:00:00.000Z', usd: { total: 12.5, tickets: 10, reviews: 2, seats: 0.5 }, counts: { tickets: 2, reviews: 3, seats: 1, unattributed: 0, unpriced: 0 }, top: [{ ticket: 't7', usd: 8 }], malformed: 0 };
const WINDOW = { since: ACTIVITY.since, until: ACTIVITY.until };
const CALLS = [{ tool: 'activity', args: { peer: 'murmur', team: 'alpha', ...WINDOW } }, { tool: 'cost', args: { peer: 'murmur', team: 'alpha', ...WINDOW } }];

function conn(url, token) {
  const c = {
    label: 'murmur', online: true, url, _token: token, sessions: [],
    answer(value, cb) { cb({ ok: true, value }); },
    teams(cb) { c.answer([{ name: 'alpha' }], cb); },
    tickets(q, cb) { c.answer([], cb); },
    ticket(q, cb) { cb({ ok: false, code: 'not found' }); },
    teamGet(name, cb) { c.answer({ name, lead: 'lead', roster: [] }, cb); },
    transcript(name, o, cb) { c.answer([], cb); },
  };
  return c;
}

function fakeRequest(log, answer) {
  return (opts, onRes) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(async () => {
      log.push({ method: opts.method, path: opts.path, auth: opts.headers.Authorization });
      const out = await answer(opts);
      if (out === 'unreachable') return req.emit('error', new Error('connect ECONNREFUSED'));
      const res = new PassThrough();
      res.statusCode = out.status;
      res.complete = true;
      onRes(res);
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    });
    return req;
  };
}

const served = (o) => {
  if (/^\/api\/op\/v1\/teams\/alpha\/activity\?/.test(o.path)) return { status: 200, body: { ok: true, activity: ACTIVITY } };
  if (/^\/api\/op\/v1\/teams\/alpha\/cost\?/.test(o.path)) return { status: 200, body: { ok: true, cost: COST } };
  return { status: 404, body: { ok: false, error: 'not found' } };
};

function nodeAt({ hello = PEER_HELLO, wire = served, client = () => ({ status: 404, body: { ok: false, error: 'not found' } }) } = {}) {
  return (o) => {
    if (o.headers.Authorization === `Bearer ${OPC}`) return o.path === '/api/op/v1/hello' ? { status: 200, body: { ok: true, ...CLIENT_HELLO } } : client(o);
    if (o.headers.Authorization !== `Bearer ${WIRE}`) return { status: 401, body: 'unauthorized' };
    if (o.path === '/api/op/v1/hello') return { status: 200, body: { ok: true, ...hello } };
    return wire(o);
  };
}

function world(answer, { gated = false } = {}) {
  const root = mkTmpRoot('apeer-act-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = path.join(root, 'rec');
  fs.mkdirSync(recordsRoot, { recursive: true });
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'node.json'), JSON.stringify({ id: NODE, gen: 1 }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'on' }));
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: TOOLS, calls: [], memberCalls: [CALLS] }));
  fs.writeFileSync(path.join(home, 'members.json'), JSON.stringify({ rev: 1, members: { mm: { label: 'mm', scope: 'mm', sources: [{ node: PEER, nodeGen: 1, team: 'alpha@0', peer: true }] } } }));
  const rows = [{ id: PEER, label: 'murmur', url: 'http://m:7900', token: WIRE }];
  const links = { [PEER]: conn('http://m:7900', WIRE) };
  const http = [];
  let open = () => {};
  const gate = new Promise((resolve) => { open = resolve; });
  const opClient = createOperatorClient({
    home, fs, request: fakeRequest(http, gated ? async (o) => { if (o.path === '/api/op/v1/hello') await gate; return answer(o); } : answer), timers: { setTimeout: () => 1, clearTimeout: () => {} }, sleepFn: async () => {},
    destOf: (id) => { const r = rows.find((x) => x.id === id); return r ? peerDest(r) : null; }, connection: (id) => links[id] || null,
  });
  const svc = createService({
    home, accountDir, bin: FAKE, recordsRoot, records, log: null, opClient,
    ports: {
      local: { board: async () => [], seatTeam: () => null },
      peer: choosePeerPorts({ peer: createPeerPorts({ connection: (id) => links[id] || null }), remote: createRemotePorts({ client: opClient, baseUrlOf: (id) => (rows.find((r) => r.id === id) || {}).url }), connected: (id) => opClient.stored(id) || opClient.probed(id) === 'unscoped', probe: async (id) => { open(); return reachVia(opClient)(id); } }),
    },
    deliverAsOperator: () => ({ ok: true, status: 'delivered' }),
    resolveLead: async () => 'lead',
    ticketOf: async () => null,
    hasTeam: () => false,
    listTeams: () => [],
    teamStamp: () => 7,
    leadOf: () => 'lead',
    peerRows: () => rows,
    peerConnection: (id) => links[id] || null,
    peerTimers: { setInterval: () => 1, clearInterval: () => {} },
    onTicketEvent: () => () => {},
    routerOptions: { ask: null },
    createSupervisor: (o) => createSupervisor(o),
    supervisorOptions: { env: { PATH: process.env.PATH } },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
  });
  const replies = () => {
    try { return fs.readFileSync(path.join(home, 'clodent-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.call).map((l) => (l.reply && (l.reply.reply || l.reply.error)) || JSON.stringify(l)); } catch { return []; }
  };
  const reads = () => http.filter((h) => /\/teams\/alpha\/(activity|cost)\?/.test(h.path)).map((h) => [h.path.split('?')[0], h.auth]);
  return { svc, http, replies, reads };
}

async function ask(w, { refresh = true } = {}) {
  if (refresh) await w.svc.membersRefresh();
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
  w.http.length = 0;
  await w.svc.send({ text: '@mm what happened on alpha this week and what did it cost?' });
  return w.replies();
}

test('a machine reached over the peer link with no stored client token serves activity and cost under the peer credential', async () => {
  for (const [refresh, gated] of [[true, false], [false, false], [false, true]]) {
    const w = world(nodeAt(), { gated });
    try {
      const out = await ask(w, { refresh });
      assert.strictEqual(out.length, 2, JSON.stringify(out));
      const [act, cost] = out;
      assert.ok(act.includes('t7, accepted, hand, closed_at 2026-12-17T10:00:00.000Z, merge_sha abcdef123456, 3 review rounds < < < Ship the widget > > >'), act);
      assert.ok(act.includes('3 filed, 2 merged, 0 done without a merge, 0 cancelled, 1 escalated, 1 rejected at least once; 4 open now'), act);
      assert.ok(cost.includes('total 12.50 USD'), cost);
      assert.ok(cost.includes('top tickets by hand and review cost in the window: t7 8.00 USD'), cost);
      assert.deepStrictEqual(w.reads(), [['/api/op/v1/teams/alpha/activity', `Bearer ${WIRE}`], ['/api/op/v1/teams/alpha/cost', `Bearer ${WIRE}`]], `refresh ${refresh} gated ${gated}`);
    } finally {
      w.svc.dispose();
    }
  }
});

test('an older machine answers activity and cost as cannot answer that yet, with no fallback read of its board', async () => {
  const cases = [
    ['peer link to a Clodex older than the unscoped peer principal', nodeAt({ hello: OLD_HELLO })],
    ['unscoped peer principal without the activity and cost routes', nodeAt({ wire: () => ({ status: 404, body: { ok: false, error: 'not found' } }) })],
  ];
  for (const [label, answer] of cases) {
    const w = world(answer);
    try {
      const out = await ask(w);
      assert.strictEqual(out.length, 2, label);
      for (const e of out) {
        assert.ok(String(e).includes('team alpha on murmur: that machine cannot answer that yet'), `${label}: ${e}`);
        assert.ok(String(e).includes(NOT_YET), `${label}: ${e}`);
      }
      assert.deepStrictEqual(w.http.filter((h) => /\/board|\/tickets/.test(h.path)), [], label);
    } finally {
      w.svc.dispose();
    }
  }
});

test('a stored client token the machine refuses is not retried under the peer credential', async () => {
  const client = () => ({ status: 401, body: { ok: false, error: 'unauthorized' } });
  const w = world(nodeAt({ client }));
  try {
    assert.strictEqual((await w.svc.nodeConnect({ node: PEER, token: OPC }, { desktop: true })).ok, true);
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
    w.http.length = 0;
    const out = await ask(w, { refresh: false });
    assert.strictEqual(out.length, 2, JSON.stringify(out));
    for (const e of out) assert.ok(String(e).includes('this machine no longer accepts the Assistant'), e);
    assert.deepStrictEqual(w.reads(), [['/api/op/v1/teams/alpha/activity', `Bearer ${OPC}`], ['/api/op/v1/teams/alpha/cost', `Bearer ${OPC}`]]);
    assert.deepStrictEqual(w.http.filter((h) => h.auth === `Bearer ${WIRE}`), []);
  } finally {
    w.svc.dispose();
  }
});

test('a tokenless machine that is down reads as offline for activity and cost, never as an older Clodex', async () => {
  const w = world((o) => (o.path === '/api/op/v1/hello' ? 'unreachable' : served(o)));
  try {
    const out = await ask(w);
    assert.strictEqual(out.length, 2, JSON.stringify(out));
    for (const e of out) {
      assert.ok(String(e).includes('team alpha on murmur: that machine is offline'), e);
      assert.ok(!String(e).includes('cannot answer that yet'), e);
    }
    assert.deepStrictEqual(w.reads(), []);
  } finally {
    w.svc.dispose();
  }
});

test('the peer ports say cannot answer that yet only over a live link, offline for a link that is down and gone for none', async () => {
  const links = { up: conn('http://m:7900', WIRE), down: { ...conn('http://m:7900', WIRE), online: false } };
  const p = createPeerPorts({ connection: (id) => links[id] || null });
  const table = [['up', NOT_YET], ['down', 'that machine is offline'], ['none', 'this peer is no longer configured']];
  for (const [node, want] of table) {
    for (const k of ['activity', 'cost', 'releases']) assert.strictEqual((await p[k]({ node, team: 'alpha' })).reason, want, `${node} ${k}`);
  }
});
