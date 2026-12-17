'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorEvents } = require('../operator-events');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0002';
const BOOT = '0123456789abcdef';
const TITLE = 'Secret title written by a lead';
const ALLOWED_KEYS = ['cursor', 'kind', 'team', 'ticket', 'seat', 'attention', 'at', 'verdict', 'round'];

let dir, clients, events, server, port;
const tokens = [];

function mkClient(label, grants) {
  const c = clients.create({ label });
  tokens.push(c.token);
  clients.setGrants(c.id, grants);
  return c;
}

function parseFrames(text) {
  const out = [];
  for (const block of text.split('\n\n')) {
    let name = null;
    let id = null;
    let data = null;
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice(7);
      else if (line.startsWith('id: ')) id = line.slice(4);
      else if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (name) out.push({ name, id, raw: data, data: data ? JSON.parse(data) : null });
  }
  return out;
}

function openStream(token, after) {
  const q = after != null ? `?after=${encodeURIComponent(after)}` : '';
  const s = { text: '', frames: [], waiters: [], status: null, ended: null };
  let endResolve;
  s.ended = new Promise((r) => { endResolve = r; });
  const check = () => {
    s.frames = parseFrames(s.text.slice(0, s.text.lastIndexOf('\n\n') + 2));
    s.waiters = s.waiters.filter((w) => {
      const hit = s.frames.find(w.pred);
      if (hit) w.resolve(hit);
      return !hit;
    });
  };
  s.waitFor = (pred) => new Promise((resolve) => { s.waiters.push({ pred, resolve }); check(); });
  s.req = http.request({ host: '127.0.0.1', port, path: `/api/op/v1/events${q}`, headers: { authorization: `Bearer ${token}` } }, (res) => {
    s.status = res.statusCode;
    res.on('data', (d) => { s.text += d; check(); });
    res.on('end', () => endResolve(true));
    res.on('close', () => endResolve(true));
  });
  s.req.on('error', () => endResolve(true));
  s.req.end();
  s.ready = s.waitFor((f) => f.name === 'ping');
  return s;
}

const ticket = (team, n, kind, extra = {}) => ({
  root: '/r', team, ticket: `t${n}`, index: 0, kind, by: 'lead', at: 1000 + n, state: 'open', assignee: 'hand', title: TITLE, ...extra,
});

before(async () => {
  dir = mkTmpRoot('op-v1-events-');
  clients = createOperatorClients({ dir, fs, crypto, now: () => 1 });
  events = createOperatorEvents({ crypto, now: () => 5000, ringSize: 3, bootId: BOOT });
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    hostLabel: 'node-x', version: '9.9.9', warn: () => {},
    getSessions: () => [], send: () => ({ ok: true }),
    opClients: clients, opEvents: events,
    teamOfSeat: () => null,
  });
  await server.start();
  port = server.port;
});

after(() => {
  server.stop();
});

test('store kinds map to the nine ticket kinds and attention to seat-attention, ids and enums only', () => {
  const ev = createOperatorEvents({ crypto, now: () => 7, bootId: BOOT });
  const rows = [
    [{ kind: 'add' }, { kind: 'ticket-opened' }],
    [{ kind: 'done', round: 2 }, { kind: 'ticket-done', round: 2 }],
    [{ kind: 'verdict', verdict: 'REWORK', round: 1 }, { kind: 'review-verdict', verdict: 'REWORK', round: 1 }],
    [{ kind: 'merged' }, { kind: 'ticket-merged' }],
    [{ kind: 'escalated' }, { kind: 'ticket-escalated' }],
    [{ kind: 'verify-hold', step: 'verify: box' }, { kind: 'ticket-held' }],
    [{ kind: 'permission-hold' }, { kind: 'ticket-blocked' }],
    [{ kind: 'permission-released' }, { kind: 'ticket-unblocked' }],
    [{ kind: 'cancel' }, { kind: 'ticket-cancelled' }],
    [{ kind: 'note' }, null],
    [{ kind: 'verdict', verdict: 'free text' }, null],
  ];
  for (const [input, want] of rows) {
    const out = ev.pushTicket({ team: 'a', ticket: 't9', at: 42, title: TITLE, by: 'x', ...input });
    if (!want) { assert.strictEqual(out, null, input.kind); continue; }
    const { cursor, seq, ...rest } = out;
    assert.strictEqual(cursor, `${BOOT}.${seq}`);
    assert.deepStrictEqual(rest, { team: 'a', ticket: 't9', at: 42, ...want }, input.kind);
  }
  const att = ev.pushAttention('a-hand', 'a', { kind: 'permission', ts: 1, message: TITLE });
  assert.deepStrictEqual({ ...att, cursor: null, seq: null }, { cursor: null, seq: null, kind: 'seat-attention', team: 'a', seat: 'a-hand', attention: 'permission', at: 7 });
  assert.strictEqual(ev.pushAttention('a-hand', 'a', null).attention, null);
  assert.strictEqual(ev.pushAttention('a-hand', null, { kind: 'permission' }), null);
  assert.strictEqual(ev.pushTicket({ kind: 'add', team: null, ticket: 't1' }), null);
});

test('an event of a team the client holds no events grant on is never sent', async () => {
  const c = mkClient('ev-a', [{ team: 'a', verbs: ['events'] }, { team: 'b', verbs: ['board'] }]);
  const s = openStream(c.token);
  await s.ready;
  events.pushTicket(ticket('b', 11, 'add'));
  events.pushAttention('b-hand', 'b', { kind: 'permission' });
  events.pushTicket(ticket('a', 12, 'add'));
  const hit = await s.waitFor((f) => f.name === 'ticket-opened');
  assert.strictEqual(hit.data.ticket, 't12', 'ENTER: the granted team\'s event arrived');
  assert.deepStrictEqual(s.frames.filter((f) => f.data && f.data.team === 'b'), []);
  s.req.destroy();
});

test('a grant removed mid-stream stops that team\'s events on the open stream', async () => {
  const c = mkClient('ev-ab', [{ team: 'a', verbs: ['events'] }, { team: 'b', verbs: ['events'] }]);
  const s = openStream(c.token);
  await s.ready;
  events.pushTicket(ticket('a', 21, 'add'));
  await s.waitFor((f) => f.data && f.data.ticket === 't21');
  clients.setGrants(c.id, [{ team: 'a', verbs: ['board'] }, { team: 'b', verbs: ['events'] }]);
  events.pushTicket(ticket('a', 22, 'add'));
  events.pushTicket(ticket('b', 23, 'add'));
  await s.waitFor((f) => f.data && f.data.ticket === 't23');
  assert.deepStrictEqual(s.frames.filter((f) => f.data && f.data.ticket === 't22'), []);
  s.req.destroy();
});

test('revoking a client closes its open stream at once', async () => {
  const c = mkClient('ev-rev', [{ team: 'a', verbs: ['events'] }]);
  const s = openStream(c.token);
  await s.ready;
  const before = server._opStreams.size;
  clients.revoke(c.id);
  assert.strictEqual(server._opStreams.size, before - 1, 'the stream was closed by the revoke, not by a later event');
  assert.strictEqual(await s.ended, true);
});

test('a revoke or grant change written by another store instance closes or filters an open stream', async () => {
  const wdir = mkTmpRoot('op-v1-events-watch-');
  const timers = { fns: [] };
  const mine = createOperatorClients({
    dir: wdir, fs, crypto, now: () => 1, pollMs: 1000,
    setIntervalFn: (fn) => { timers.fns.push(fn); return { unref() {} }; }, clearIntervalFn: () => {},
  });
  const owner = createOperatorClients({ dir: wdir, fs, crypto, now: () => 2 });
  const ev = createOperatorEvents({ crypto, now: () => 5000, ringSize: 3, bootId: BOOT });
  const srv = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP, hostLabel: 'node-w', version: '9.9.9', warn: () => {},
    getSessions: () => [], send: () => ({ ok: true }), opClients: mine, opEvents: ev, teamOfSeat: () => null,
  });
  await srv.start();
  const savedPort = port;
  port = srv.port;
  try {
    const c = owner.create({ label: 'outside' });
    owner.setGrants(c.id, [{ team: 'a', verbs: ['events'] }, { team: 'b', verbs: ['events'] }]);
    const s = openStream(c.token);
    await s.ready;
    owner.setGrants(c.id, [{ team: 'b', verbs: ['events'] }]);
    for (const fn of timers.fns) fn();
    ev.pushTicket(ticket('a', 31, 'add'));
    ev.pushTicket(ticket('b', 32, 'add'));
    await s.waitFor((f) => f.data && f.data.ticket === 't32');
    assert.deepStrictEqual(s.frames.filter((f) => f.data && f.data.ticket === 't31'), []);
    const before = srv._opStreams.size;
    owner.revoke(c.id);
    assert.strictEqual(srv._opStreams.size, before, 'not closed before the poll');
    for (const fn of timers.fns) fn();
    assert.strictEqual(srv._opStreams.size, before - 1);
    assert.strictEqual(await s.ended, true);
  } finally {
    port = savedPort;
    srv.stop();
  }
});

test('a cursor older than the ring or from another boot answers gap first; a served cursor replays without gap', async () => {
  const c = mkClient('ev-gap', [{ team: 'a', verbs: ['events'] }]);
  const first = events.pushTicket(ticket('a', 31, 'add'));
  for (let i = 32; i <= 35; i++) events.pushTicket(ticket('a', i, 'add'));
  const cases = [
    [first.cursor, 'gap'],
    ['fedcba9876543210.1', 'gap'],
    [`${BOOT}.999999`, 'gap'],
  ];
  for (const [after, want] of cases) {
    const s = openStream(c.token, after);
    await s.ready;
    assert.strictEqual(s.frames[0].name, want, after);
    assert.strictEqual(s.frames[0].data.cursor, events.cursor());
    s.req.destroy();
  }
  const recent = events.cursor();
  const seq = Number(recent.split('.')[1]);
  const s = openStream(c.token, `${BOOT}.${seq - 1}`);
  await s.ready;
  assert.deepStrictEqual(s.frames.map((f) => f.name), ['ticket-opened', 'ping']);
  assert.strictEqual(s.frames[0].data.ticket, 't35');
  assert.strictEqual(s.frames[0].id, recent);
  s.req.destroy();
  const bad = openStream(c.token, 'not-a-cursor');
  await bad.ended;
  assert.strictEqual(bad.status, 400);
});

test('no frame carries a title, free text or a token', async () => {
  const c = mkClient('ev-text', [{ team: 'a', verbs: ['events'] }]);
  const s = openStream(c.token);
  await s.ready;
  events.pushTicket(ticket('a', 41, 'verdict', { verdict: 'ACCEPT', round: 1, message: TITLE, note: TITLE }));
  events.pushAttention('a-hand', 'a', { kind: 'permission', ts: 1, message: TITLE });
  await s.waitFor((f) => f.name === 'seat-attention');
  const enter = s.frames.find((f) => f.name === 'review-verdict');
  assert.ok(enter, 'ENTER: the verdict frame arrived');
  for (const f of s.frames.filter((x) => x.data && x.name !== 'ping')) {
    assert.deepStrictEqual(Object.keys(f.data).filter((k) => !ALLOWED_KEYS.includes(k)), [], f.name);
  }
  assert.ok(!s.text.includes(TITLE), 'no title text');
  for (const t of tokens) assert.ok(!s.text.includes(t), 'no token');
  s.req.destroy();
});
