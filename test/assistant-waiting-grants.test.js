'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createLocalPorts } = require('../operator-assistant-ports');
const recordsLib = require('../scripts/clodex-records');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0003';
const NOW = Date.parse('2026-12-19T07:02:47Z');
const HOUR = 3600000;
const NOTES = [
  { id: 'esc1', from: 'Assistant · clodex', createdAt: NOW - HOUR, readAt: null, body: 't9844 (team clodex) was escalated to its lead.' },
  { id: 'open1', from: 'clodex', createdAt: NOW - 2 * HOUR, readAt: null, body: 'Ticket t9790 needs a call from you.' },
  { id: 'hook1', from: 'clodex', createdAt: NOW - 3 * HOUR, readAt: null, body: 'Open the contrarian terminal and trust the hooks.' },
  { id: 'perm1', from: 'clodex', createdAt: NOW - 4 * HOUR, readAt: null, body: 'Seat clodex-diag-1 (ticket t9790) is waiting on a permission dialog: Bash: ls. Allow or deny it in the attention view; it holds the ticket until you do.' },
  { id: 'gone1', from: 'clodex', createdAt: NOW - 5 * HOUR, readAt: null, body: 'Seat old-seat cannot start: a Claude Code boot dialog is up in its terminal.' },
];
const RECORD = 'clodex-20261217-aa01';
const LEAD_ACTOR = { kind: 'seat', seat: 'clodex', team: 'clodex', onBehalf: true };
const ASKS = [
  { id: 'ask1', from: 'clodex', createdAt: NOW - 40 * 24 * HOUR, readAt: NOW - HOUR, body: 'Ship the next release before the debian run? Say which.', ask: true, raisedBy: { seat: 'clodex', team: 'clodex', teamRoot: '/r/c', born: 7 } },
  { id: 'askc', from: 'clodex', createdAt: NOW - 3 * HOUR, readAt: null, body: 'Keep the old route? Say which.', ask: true, raisedBy: { seat: 'clodex', team: 'clodex', teamRoot: '/r/c', born: 7 },
    closedAt: NOW - HOUR, closedState: 'superseded', closedBy: LEAD_ACTOR, closedReason: 'the new route shipped', history: [{ event: 'close', at: NOW - HOUR, state: 'superseded', by: LEAD_ACTOR, reason: 'the new route shipped' }] },
];

let root, server, port, clients, inboxOnly, withTicket, withSeats, withAll;
const SEAT_MARKS = ['seat clodex-diag-1 live', 'seat old-seat archived'];

function req(pathname, token) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers: { authorization: `Bearer ${token}` } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, json: JSON.parse(data) }));
    });
    r.on('error', reject);
    r.end();
  });
}

before(async () => {
  root = mkTmpRoot('waiting-grants-');
  fs.mkdirSync(path.join(root, 'memory', 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'memory', 'clodex', 'records', `${RECORD}.md`), [
    `id: ${RECORD}`, 'scope: clodex', 'node: n', 'writer: cli', 'recorded_at: 2026-12-17T05:28:42Z', 'kind: decision', 'topics: sessions', 'taken_by: self',
    'source: inbox hook1', '', 'c1 statement: The operator trusted the hooks on contrarian.', '',
  ].join('\n'));
  const board = [
    { id: 't9844', team: 'clodex', state: 'done', events: [{ kind: 'merged', sha: 'abc' }] },
    { id: 't9790', team: 'clodex', state: 'open', events: [] },
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (r, rows) => rows },
    loadManifest: (n) => (n === 'clodex' ? { name: 'clodex', root: '/r/c', lead: 'clodex' } : null),
    teamOfSeat: (s) => (s === 'clodex' ? 'clodex' : null),
    sessions: () => [{ name: 'clodex', team: 'clodex' }, { name: 'clodex-diag-1', team: 'clodex' }],
    notifications: { list: () => [...NOTES, ...ASKS] },
    archivedSeats: () => [['old-seat', NOW - HOUR]],
    recordsLib, recordsRoot: path.join(root, 'memory'), fs, path, now: () => NOW,
  });
  clients = createOperatorClients({ dir: root, fs, crypto, now: () => 1 });
  inboxOnly = clients.create({ label: 'inbox only' });
  clients.setGrants(inboxOnly.id, [], { inbox: true });
  withTicket = clients.create({ label: 'inbox and ticket' });
  clients.setGrants(withTicket.id, [{ team: 'clodex', verbs: ['ticket'] }], { inbox: true });
  withAll = clients.create({ label: 'inbox, ticket and records' });
  clients.setGrants(withAll.id, [{ team: 'clodex', verbs: ['ticket', 'seats'] }], { inbox: true, records: ['clodex'] });
  withSeats = clients.create({ label: 'inbox and seats' });
  clients.setGrants(withSeats.id, [{ team: 'clodex', verbs: ['seats'] }], { inbox: true });
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    getSessions: () => [], getTranscript: async () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    opClients: clients,
    notifications: { page: () => ({ items: ASKS }), unreadCount: () => NOTES.length },
    getAssistant: () => ({ waitingInbox: (q) => ports.inbox({ team: q.team, unread: true, limit: q.limit, waiting: true, may: q.may || null }) }),
  });
  await server.start();
  port = server.port;
});

after(() => { server.stop(); fs.rmSync(root, { recursive: true, force: true }); });

const marks = (w) => Object.fromEntries(w.notes.map((n) => [n.id, [n.closed, n.subjects, n.settledBy || null]]));
const read = async (token) => {
  const r = await req('/api/op/v1/inbox?waiting=1&team=clodex&listed=20', token);
  assert.strictEqual(r.status, 200, r.body);
  assert.ok(r.json.waiting, r.body);
  return r;
};

test('an inbox-only client gets every ticket-, record- and seat-derived mark as not checked, with no ticket state, record id or seat liveness in the body', async () => {
  const r = await read(inboxOnly.token);
  assert.deepStrictEqual(marks(r.json.waiting), { esc1: [null, null, null], open1: [null, null, null], hook1: [null, null, null], perm1: [null, null, null], gone1: [null, null, null] });
  assert.deepStrictEqual(r.json.waiting.tally, { open: 0, unknown: 5, settled: 0 });
  for (const leak of ['t9844 merged', 't9790 open', RECORD, ...SEAT_MARKS]) assert.ok(!r.body.includes(leak), `${leak}\n${r.body}`);
});

test('a client with inbox and the ticket read gets the ticket marks but no record id and no seat liveness', async () => {
  const r = await read(withTicket.token);
  assert.deepStrictEqual(marks(r.json.waiting), { esc1: [true, ['t9844 merged'], null], open1: [false, ['t9790 open'], null], hook1: [null, null, null], perm1: [false, ['t9790 open'], null], gone1: [null, null, null] });
  assert.deepStrictEqual(r.json.waiting.tally, { open: 2, unknown: 2, settled: 1 });
  for (const leak of [RECORD, ...SEAT_MARKS]) assert.ok(!r.body.includes(leak), `${leak}\n${r.body}`);
});

test('a client with inbox and the seats read gets the seat marks but no ticket state and no record id', async () => {
  const r = await read(withSeats.token);
  assert.deepStrictEqual(marks(r.json.waiting), { esc1: [null, null, null], open1: [null, null, null], hook1: [null, null, null], perm1: [false, ['seat clodex-diag-1 live'], null], gone1: [true, ['seat old-seat archived'], null] });
  assert.deepStrictEqual(r.json.waiting.tally, { open: 1, unknown: 3, settled: 1 });
  for (const leak of ['t9844 merged', 't9790 open', RECORD]) assert.ok(!r.body.includes(leak), `${leak}\n${r.body}`);
});

test('a client with inbox and the ticket, seats and records reads gets the full marks, as the peer principal does', async () => {
  const want = {
    esc1: [true, ['t9844 merged'], null], open1: [false, ['t9790 open'], null], hook1: [true, [`record ${RECORD}`], RECORD],
    perm1: [false, ['t9790 open', 'seat clodex-diag-1 live'], null], gone1: [true, ['seat old-seat archived'], null],
  };
  assert.deepStrictEqual(marks((await read(withAll.token)).json.waiting), want);
  assert.deepStrictEqual(marks((await read(OP)).json.waiting), want);
});

test('the questions ride the inbox grant alone; the seat that closed one, and the raiser\'s team, need the seats read; no host path leaves the machine', async () => {
  const only = await read(inboxOnly.token);
  const w = only.json.waiting;
  assert.deepStrictEqual([w.questions.total, w.questions.rows.map((r) => r.id), w.closedForYou.rows.map((r) => [r.id, r.by, r.onBehalf])], [1, ['ask1'], [['askc', null, true]]]);
  assert.deepStrictEqual(only.json.notes.map((n) => [n.id, n.raisedBy, n.closedBy || null, (n.history || []).map((e) => e.by)]), [
    ['ask1', { seat: 'clodex' }, null, []],
    ['askc', { seat: 'clodex' }, { kind: 'seat', onBehalf: true }, [{ kind: 'seat', onBehalf: true }]],
  ]);
  assert.ok(!only.body.includes('/r/c'), only.body);
  const seats = await read(withSeats.token);
  assert.deepStrictEqual(seats.json.waiting.closedForYou.rows.map((r) => [r.id, r.by]), [['askc', 'clodex']]);
  assert.deepStrictEqual(seats.json.notes.map((n) => [n.id, n.raisedBy, n.closedBy || null]), [
    ['ask1', { seat: 'clodex', team: 'clodex' }, null],
    ['askc', { seat: 'clodex', team: 'clodex' }, LEAD_ACTOR],
  ]);
  assert.ok(!seats.body.includes('/r/c'), seats.body);
});
