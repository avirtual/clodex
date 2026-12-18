'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorOps } = require('../operator-ops');
const { createOperatorEvents } = require('../operator-events');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-holds';
const SEAT_TEAM = { 'a-lead': 'a', 'a-hand': 'a', cx: 'a', 'b-hand': 'b', 'b-lead': 'b' };
const PERSISTED = { 'a-hand': { ticketId: 't9' }, 'a-worker': { spawnedBy: 'a-lead' }, 'b-worker': { spawnedBy: 'b-lead' } };
const BOOT = '0123456789abcdef';
const CODEX_REASON = "a permit cannot answer Codex's own startup prompt: the operator must answer it in the seat's terminal.";
const PLAIN = [{ id: 'allow', label: 'Allow', kind: 'allow' }, { id: 'allow-always', label: 'Always allow Bash(ls)', kind: 'allow-always' }, { id: 'deny', label: 'Deny', kind: 'deny' }];
const ALWAYS_ONLY = [{ id: 'allow-always', label: 'Always allow', kind: 'allow-always' }, { id: 'deny', label: 'Deny', kind: 'deny' }];

const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

let dir, clients, server, port, events, answerer, reader, noHolds;
let rig = null;

function mkRig() {
  const m = mk({
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    getPersistence: () => ({ list: () => [], get: (n) => PERSISTED[n] || null }),
    onPermissionHold: (name, ev) => { if (SEAT_TEAM[name]) events.pushHold(SEAT_TEAM[name], ev); },
  });
  const sends = [];
  const dms = [];
  m._gatedDeliver = (to, from, body, urgent, tag) => { dms.push({ to, from, body, urgent, tag }); return { queued: true }; };
  m._injectText = () => {};
  m._shadowLog = () => {};
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._streamSend = (s, obj) => sends.push([s.name, obj]);
  m.windowForSession = () => null;
  m._teamOfOrNull = (s) => (s && SEAT_TEAM[s.name] ? { name: SEAT_TEAM[s.name], lead: `${SEAT_TEAM[s.name]}-lead` } : null);
  const seat = (name, extra = {}) => {
    const s = {
      name, agentType: 'claude', io: 'stream', incarnation: `inc-${name}-1`,
      streamCodec: { encodePermission: (id, choiceId) => ({ answer: id, choiceId }) },
      ...extra,
    };
    m.sessions.set(name, s);
    return s;
  };
  seat('a-lead');
  const hand = seat('a-hand', { incarnation: 'inc-1' });
  seat('b-hand');
  const raise = (s, id, extra = {}) => m._onStreamPermission(s, { id, toolName: 'Bash', displayName: 'Run a command', preview: 'ls', input: { command: 'ls' }, choices: PLAIN, ...extra });
  return { m, hand, seat, raise, sends, dms };
}

function req(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });
const holds = (token, team = 'a') => req(`/api/op/v1/holds?team=${team}`, { headers: bearer(token) });
const answer = (token, body, team = 'a') => req(`/api/op/v1/teams/${team}/acts`, {
  method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify({ verb: 'answer_permission', team, ...body }),
});
const holdOf = async (id) => (await holds(answerer.token)).json.holds.find((h) => h.id === id);
const outcome = (op, state, reason) => ({ ok: true, op, team: 'a', verb: 'answer_permission', state, reason });
const evAfter = (cursor) => events.since(cursor).events;

before(async () => {
  dir = mkTmpRoot('op-holds-');
  clients = createOperatorClients({ dir, fs, crypto, now: () => 1 });
  answerer = clients.create({ label: 'answerer' });
  clients.setGrants(answerer.id, [{ team: 'a', verbs: ['holds', 'events', 'answer_permission'] }, { team: 'b', verbs: ['holds'] }]);
  reader = clients.create({ label: 'reader' });
  clients.setGrants(reader.id, [{ team: 'a', verbs: ['holds', 'events'] }]);
  noHolds = clients.create({ label: 'no-holds' });
  clients.setGrants(noHolds.id, [{ team: 'a', verbs: ['board'] }]);
  events = createOperatorEvents({ crypto, now: () => 7, bootId: BOOT });
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    hostLabel: 'node-x', version: '9.9.9', warn: () => {},
    getSessions: () => Object.keys(SEAT_TEAM).map((name) => ({ name, type: 'claude' })),
    getTranscript: async () => ({ ok: true, messages: [] }),
    send: () => ({ ok: true }),
    listTeams: () => [{ name: 'a' }, { name: 'b' }],
    opClients: clients,
    opEvents: events,
    opOps: createOperatorOps({ dir, fs, now: () => 1000 }),
    teamOfSeat: (seat) => SEAT_TEAM[seat] || null,
    permissionHolds: () => rig.m.permissionHoldRows(),
    permissionHoldTeams: (...a) => rig.m.permissionHoldTeams(...a),
    answerPermission: (...a) => rig.m.operatorPermit(...a),
  });
  await server.start();
  port = server.port;
});

after(() => server.stop());

test('holds lists a pending request with every field, only for seats on the team; the lead\'s own hold is listed', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-1');
  rig.raise(rig.m.sessions.get('a-lead'), 'lead-1');
  rig.raise(rig.m.sessions.get('b-hand'), 'b-1');
  const r = await holds(answerer.token);
  assert.strictEqual(r.status, 200);
  const ts = rig.hand.streamPermissions.get('req-1').ts;
  assert.deepStrictEqual(r.json.holds.find((h) => h.id === 'req-1'), {
    seat: 'a-hand', incarnation: 'inc-1', id: 'req-1', tool: 'Bash', title: 'Run a command',
    detail: '{\n  "command": "ls"\n}', truncated: false,
    choices: [{ id: 'allow', label: 'Allow' }, { id: 'allow-always', label: 'Always allow Bash(ls)' }, { id: 'deny', label: 'Deny' }],
    ts, fingerprint: sha('{"id":"req-1","incarnation":"inc-1","input":{"command":"ls"},"seat":"a-hand","toolName":"Bash"}'),
    answerable: true, via: 'role',
  });
  assert.deepStrictEqual(r.json.holds.map((h) => [h.seat, h.id]).sort(), [['a-hand', 'req-1'], ['a-lead', 'lead-1']]);
  assert.deepStrictEqual((await holds(answerer.token, 'b')).json.holds.map((h) => h.id), ['b-1']);
  assert.deepStrictEqual(rig.sends, []);
});

test('detail over 4000 bytes is cut with truncated true, while the fingerprint covers the full input', async () => {
  rig = mkRig();
  const big = 'x'.repeat(5000);
  rig.raise(rig.hand, 'req-big', { input: { command: big } });
  const h = await holdOf('req-big');
  assert.deepStrictEqual([h.truncated, Buffer.byteLength(h.detail), h.detail.startsWith('{\n  "command": "xxx')], [true, 4000, true]);
  assert.strictEqual(h.fingerprint, sha(`{"id":"req-big","incarnation":"inc-1","input":{"command":"${big}"},"seat":"a-hand","toolName":"Bash"}`));
});

for (const [said, choiceId, verb] of [['allow', 'allow', 'allowed'], ['deny', 'deny', 'denied']]) {
  test(`answer_permission ${said} reaches the seat once with the single-use ${choiceId} choice and tells the lead once`, async () => {
    rig = mkRig();
    rig.raise(rig.hand, 'req-1');
    rig.dms.length = 0;
    const h = await holdOf('req-1');
    const r = await answer(answerer.token, { op: `op-${said}-0001`, seat: 'a-hand', id: 'req-1', fingerprint: h.fingerprint, answer: said });
    assert.deepStrictEqual([r.status, r.json], [200, outcome(`op-${said}-0001`, 'delivered', null)]);
    assert.deepStrictEqual(rig.sends, [['a-hand', { answer: 'req-1', choiceId }]]);
    assert.deepStrictEqual(rig.dms, [{
      to: 'a-lead', from: 'permission', urgent: false, tag: '[permission a-hand req-1]',
      body: `[permission a-hand req-1] the operator ${verb} this request through the operator protocol; nothing is left for you to answer.`,
    }]);
    assert.strictEqual(rig.hand.streamPermissions.size, 0);
  });
}

test('a request whose only allow is persistent is listed unanswerable and an allow is refused with nothing sent', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-p', { choices: ALWAYS_ONLY });
  const h = await holdOf('req-p');
  assert.deepStrictEqual([h.answerable, h.reason], [false, 'the request offers no single-use allow and deny']);
  const r = await answer(answerer.token, { op: 'op-persist-0001', seat: 'a-hand', id: 'req-p', fingerprint: h.fingerprint, answer: 'allow' });
  assert.deepStrictEqual(r.json, outcome('op-persist-0001', 'refused', 'no allow choice — available: allow-always, deny'));
  assert.deepStrictEqual(rig.sends, []);
  assert.ok(rig.hand.streamPermissions.has('req-p'));
});

test('acceptance: A answered by the lead, B appears; A\'s id is no such request, B\'s id with A\'s fingerprint is request changed, B stays pending', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-A');
  const a = await holdOf('req-A');
  rig.m._handlePermit(rig.m.sessions.get('a-lead'), { type: 'permit', seat: 'a-hand', id: 'req-A', choice: 'allow' });
  assert.deepStrictEqual(rig.sends, [['a-hand', { answer: 'req-A', choiceId: 'allow' }]]);
  rig.raise(rig.hand, 'req-B', { input: { command: 'rm -rf build' }, preview: 'rm -rf build' });
  const first = await answer(answerer.token, { op: 'op-accept-0001', seat: 'a-hand', id: 'req-A', fingerprint: a.fingerprint, answer: 'allow' });
  const second = await answer(answerer.token, { op: 'op-accept-0002', seat: 'a-hand', id: 'req-B', fingerprint: a.fingerprint, answer: 'allow' });
  assert.deepStrictEqual([first.json, second.json], [
    outcome('op-accept-0001', 'refused', 'no such request'),
    outcome('op-accept-0002', 'refused', 'request changed'),
  ]);
  assert.strictEqual(rig.sends.length, 1);
  assert.deepStrictEqual((await holds(answerer.token)).json.holds.map((h) => h.id), ['req-B']);
});

test('a replaced seat with a request of the same id refuses the old fingerprint', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-same');
  const old = await holdOf('req-same');
  const fresh = rig.seat('a-hand', { incarnation: 'inc-2' });
  rig.raise(fresh, 'req-same');
  const now = await holdOf('req-same');
  assert.deepStrictEqual([now.incarnation, now.fingerprint === old.fingerprint], ['inc-2', false]);
  const r = await answer(answerer.token, { op: 'op-replaced-0001', seat: 'a-hand', id: 'req-same', fingerprint: old.fingerprint, answer: 'allow' });
  assert.deepStrictEqual(r.json, outcome('op-replaced-0001', 'refused', 'request changed'));
  assert.deepStrictEqual(rig.sends, []);
});

test('two concurrent answers with different op ids: one delivered, one no such request, exactly one send', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-c');
  const h = await holdOf('req-c');
  const body = { seat: 'a-hand', id: 'req-c', fingerprint: h.fingerprint, answer: 'allow' };
  const both = await Promise.all([answer(answerer.token, { op: 'op-conc-0001', ...body }), answer(answerer.token, { op: 'op-conc-0002', ...body })]);
  assert.deepStrictEqual(both.map((r) => [r.json.state, r.json.reason]).sort(), [['delivered', null], ['refused', 'no such request']]);
  assert.deepStrictEqual(rig.sends, [['a-hand', { answer: 'req-c', choiceId: 'allow' }]]);
});

test('a replayed op id answers the recorded outcome and sends nothing a second time', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-r');
  const h = await holdOf('req-r');
  const body = { op: 'op-replay-0001', seat: 'a-hand', id: 'req-r', fingerprint: h.fingerprint, answer: 'deny' };
  const first = await answer(answerer.token, body);
  rig.raise(rig.hand, 'req-r');
  const again = await answer(answerer.token, body);
  assert.deepStrictEqual([first.json, again.json], [outcome('op-replay-0001', 'delivered', null), outcome('op-replay-0001', 'delivered', null)]);
  assert.deepStrictEqual(rig.sends, [['a-hand', { answer: 'req-r', choiceId: 'deny' }]]);
  assert.ok(rig.hand.streamPermissions.has('req-r'));
});

test('a client without answer_permission is 403 and one without holds cannot list; nothing reaches the seat', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-ro');
  const h = await holdOf('req-ro');
  const r = await answer(reader.token, { op: 'op-ro-0001', seat: 'a-hand', id: 'req-ro', fingerprint: h.fingerprint, answer: 'allow' });
  assert.deepStrictEqual([r.status, r.json], [403, { ok: false, error: 'not granted', team: 'a', verb: 'answer_permission' }]);
  const l = await holds(noHolds.token);
  assert.deepStrictEqual([l.status, l.json], [403, { ok: false, error: 'not granted', team: 'a', verb: 'holds' }]);
  assert.deepStrictEqual(rig.sends, []);
});

test('an unknown key, answer "always", a team unlike the path or another verb naming a seat is 400 with nothing sent', async () => {
  rig = mkRig();
  rig.raise(rig.hand, 'req-k');
  const h = await holdOf('req-k');
  const base = { seat: 'a-hand', id: 'req-k', fingerprint: h.fingerprint, answer: 'allow' };
  const rows = [
    [{ op: 'op-bad-0001', ...base, choice: 'allow' }, 'unknown key: choice'],
    [{ op: 'op-bad-0002', ...base, answer: 'always' }, 'answer must be allow or deny'],
    [{ op: 'op-bad-0003', ...base, team: 'b' }, 'team must name the team in the path'],
    [{ op: 'op-bad-0004', ...base, fingerprint: 'abc' }, 'bad fingerprint'],
  ];
  for (const [body, error] of rows) {
    const r = await answer(answerer.token, body);
    assert.deepStrictEqual([r.status, r.json], [400, { ok: false, error }]);
  }
  const steer = await req('/api/op/v1/teams/a/acts', { method: 'POST', headers: { ...bearer(answerer.token), 'content-type': 'application/json' }, body: JSON.stringify({ op: 'op-bad-0005', verb: 'message_lead', text: 'x', seat: 'a-hand' }) });
  assert.deepStrictEqual([steer.status, steer.json], [400, { ok: false, error: 'the destination is chosen by the node, not the client', key: 'seat' }]);
  assert.deepStrictEqual(rig.sends, []);
});

test('a seat of another team is refused at dispatch and nothing is sent', async () => {
  rig = mkRig();
  rig.raise(rig.m.sessions.get('b-hand'), 'b-1');
  const fp = rig.m._holdFingerprint(rig.m.sessions.get('b-hand'), rig.m.sessions.get('b-hand').streamPermissions.get('b-1'));
  const r = await answer(answerer.token, { op: 'op-team-0001', seat: 'b-hand', id: 'b-1', fingerprint: fp, answer: 'allow' });
  assert.deepStrictEqual(r.json, outcome('op-team-0001', 'refused', 'seat b-hand is not on team a'));
  assert.deepStrictEqual(rig.sends, []);
});

test('events: hold then hold_resolved for the lead, the operator act and the seat exit, carrying only host-built fields', async () => {
  rig = mkRig();
  const fp = (id) => sha(`{"id":"${id}","incarnation":"inc-1","input":{"command":"ls"},"seat":"a-hand","toolName":"Bash"}`);
  const row = (seq, kind, id, extra = {}) => ({ cursor: `${BOOT}.${seq}`, seq, kind, team: 'a', seat: 'a-hand', incarnation: 'inc-1', id, fingerprint: fp(id), ...extra, at: 7 });
  const start = events.cursor();
  const base = Number(start.split('.')[1]);
  rig.raise(rig.hand, 'ev-lead');
  rig.m._handlePermit(rig.m.sessions.get('a-lead'), { type: 'permit', seat: 'a-hand', id: 'ev-lead', choice: 'deny' });
  rig.raise(rig.hand, 'ev-op');
  const r = await answer(answerer.token, { op: 'op-ev-0001', seat: 'a-hand', id: 'ev-op', fingerprint: fp('ev-op'), answer: 'allow' });
  assert.strictEqual(r.json.state, 'delivered');
  rig.raise(rig.hand, 'ev-exit');
  rig.m._onStreamEvent(rig.hand, { close: { code: 0 } }, () => {}, () => {});
  assert.deepStrictEqual(evAfter(start), [
    row(base + 1, 'hold', 'ev-lead'),
    row(base + 2, 'hold_resolved', 'ev-lead', { outcome: 'denied', by: 'lead' }),
    row(base + 3, 'hold', 'ev-op'),
    row(base + 4, 'hold_resolved', 'ev-op', { outcome: 'allowed', by: 'operator' }),
    row(base + 5, 'hold', 'ev-exit'),
    row(base + 6, 'hold_resolved', 'ev-exit', { outcome: 'gone', by: 'exit' }),
  ]);
});

test('a hold event reaches a client on the op SSE stream with no tool, title or detail', async () => {
  rig = mkRig();
  const frames = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/op/v1/events', headers: bearer(reader.token) }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        if (buf.includes('event: ping') && !buf.includes('event: hold')) rig.raise(rig.hand, 'ev-sse', { displayName: 'SECRET-TITLE', input: { command: 'SECRET-CMD' } });
        if (buf.includes('event: hold\n')) { r.destroy(); resolve(buf); }
      });
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    r.end();
  });
  const hold = frames.split('\n\n').find((f) => f.includes('event: hold\n'));
  const data = JSON.parse(hold.split('\n').find((l) => l.startsWith('data: ')).slice(6));
  assert.deepStrictEqual(Object.keys(data).sort(), ['at', 'cursor', 'fingerprint', 'id', 'incarnation', 'kind', 'seat', 'team']);
  assert.ok(!frames.includes('SECRET'), frames);
});

test('a Codex-prompt seat is listed unanswerable, an answer is refused and nothing is sent', async () => {
  rig = mkRig();
  rig.seat('cx', { agentType: 'codex', io: 'pty', incarnation: 'inc-cx', _codexPrompt: { id: 'trust', kind: 'blocked', ts: 5 } });
  assert.deepStrictEqual((await holds(answerer.token)).json.holds, [
    { seat: 'cx', incarnation: 'inc-cx', id: null, ts: 5, answerable: false, reason: CODEX_REASON, via: 'role' },
  ]);
  const r = await answer(answerer.token, { op: 'op-cx-0001', seat: 'cx', id: 'trust', fingerprint: 'a'.repeat(64), answer: 'allow' });
  assert.deepStrictEqual(r.json, outcome('op-cx-0001', 'refused', 'no such request'));
  rig.hand._codexPrompt = { id: 'trust', kind: 'blocked', ts: 6 };
  rig.raise(rig.hand, 'req-cx');
  const h = await holdOf('req-cx');
  assert.deepStrictEqual([h.answerable, h.reason], [false, CODEX_REASON]);
  const s = await answer(answerer.token, { op: 'op-cx-0002', seat: 'a-hand', id: 'req-cx', fingerprint: h.fingerprint, answer: 'allow' });
  assert.deepStrictEqual(s.json, outcome('op-cx-0002', 'refused', CODEX_REASON));
  assert.deepStrictEqual(rig.sends, []);
});

test('a seat its team\'s lead spawned outside a role is listed for that team only, with via lead, and is answerable; one spawned by another team\'s lead is refused here', async () => {
  rig = mkRig();
  const worker = rig.seat('a-worker');
  rig.seat('b-lead');
  const stranger = rig.seat('b-worker');
  rig.raise(worker, 'w-1');
  rig.raise(stranger, 'bw-1');
  const listed = await holds(answerer.token);
  assert.deepStrictEqual(listed.json.holds.map((h) => [h.seat, h.id, h.via]), [['a-worker', 'w-1', 'lead']]);
  assert.deepStrictEqual((await holds(answerer.token, 'b')).json.holds.map((h) => [h.seat, h.id, h.via]), [['b-worker', 'bw-1', 'lead']]);
  const fp = (s, id) => rig.m._holdFingerprint(s, s.streamPermissions.get(id));
  const refused = await answer(answerer.token, { op: 'op-lead-0001', seat: 'b-worker', id: 'bw-1', fingerprint: fp(stranger, 'bw-1'), answer: 'allow' });
  assert.deepStrictEqual(refused.json, outcome('op-lead-0001', 'refused', 'seat b-worker is not on team a'));
  assert.deepStrictEqual(rig.sends, []);
  const sent = await answer(answerer.token, { op: 'op-lead-0002', seat: 'a-worker', id: 'w-1', fingerprint: fp(worker, 'w-1'), answer: 'allow' });
  assert.deepStrictEqual(sent.json, outcome('op-lead-0002', 'delivered', null));
  assert.deepStrictEqual(rig.sends.map(([name]) => name), ['a-worker']);
});

test('the rule is one predicate: a role seat is via role, a lead-spawned seat via lead, a seat with neither is on no team', () => {
  rig = mkRig();
  rig.seat('a-worker');
  rig.seat('b-lead');
  rig.seat('loose');
  const roleOf = (s) => SEAT_TEAM[s] || null;
  assert.deepStrictEqual(['a-hand', 'a-worker', 'loose'].map((s) => [s, rig.m.permissionHoldTeams(s, roleOf)]), [
    ['a-hand', [{ team: 'a', via: 'role' }]],
    ['a-worker', [{ team: 'a', via: 'lead' }]],
    ['loose', []],
  ]);
});
