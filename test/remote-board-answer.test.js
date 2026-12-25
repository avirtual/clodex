'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { RemoteServer, boardAnswer, BOARD_MAX_BYTES, BOARD_RECENT_CLOSED } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0002';
const READER_CAP = 1024 * 1024;

const big = (seed, kb = 11) => `${seed} `.repeat(Math.ceil(kb * 1024 / (seed.length + 1)));
const openRow = (n, kb) => ({ id: `t${n}`, team: 'big', state: n % 3 ? 'open' : 'in-progress', assignee: `hand-${n}`, spec: big(`open spec ${n}`, kb), events: [{ type: 'filed', at: n }], createdAt: n, secret: `leak-${n}` });
const closedRow = (n) => ({ id: `t${n}`, team: 'big', state: n % 2 ? 'done' : 'cancelled', spec: big(`closed spec ${n}`), report: big(`report ${n}`), createdAt: n, closedAt: n + 10, secret: `leak-${n}` });
const BIG = [];
for (let n = 1; n <= 3000; n++) BIG.push(n % 100 === 0 ? openRow(n) : closedRow(n));
const OPEN_IDS = BIG.filter((t) => !['done', 'cancelled'].includes(t.state)).map((t) => t.id).sort();
const SMALL = [
  { id: 't1', team: 'a', state: 'open', spec: 'A\n', createdAt: 1 },
  { id: 't2', team: 'a', state: 'done', spec: 'B\n', report: 'ok', createdAt: 2, closedAt: 5 },
  { id: 't3', team: 'b', state: 'open', spec: 'C\n', createdAt: 3 },
];
const ALL = [...SMALL, ...BIG];

let server, port, token;

function req(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(body.toString('utf8')); } catch {}
        resolve({ status: res.statusCode, bytes: body.length, json });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

before(async () => {
  const dir = mkTmpRoot('remote-board-answer-');
  const clients = createOperatorClients({ dir, fs: require('node:fs'), crypto: require('node:crypto'), now: () => 1 });
  const c = clients.create({ label: 'reader' });
  clients.setGrants(c.id, [{ team: 'a', verbs: ['board', 'ticket'] }, { team: 'big', verbs: ['board', 'ticket'] }]);
  token = c.token;
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    getSessions: () => [],
    listTeams: () => [{ name: 'a' }, { name: 'b' }, { name: 'big' }],
    getTeam: (name) => ({ name, roles: [], lead: `${name}-lead`, roster: [] }),
    listTickets: () => ALL,
    opClients: clients,
    teamOfSeat: () => null,
  });
  await server.start();
  port = server.port;
});

after(() => server.stop());

test('boardAnswer: a 3,000-row board fits the reader cap with every open row present and a truncated count', () => {
  const whole = Buffer.byteLength(JSON.stringify({ ok: true, team: 'big', tickets: BIG }));
  assert.ok(whole > 4 * READER_CAP, `the fixture must be over the 4 MB reader cap to prove anything: ${whole}`);
  const out = boardAnswer(BIG);
  const size = Buffer.byteLength(JSON.stringify(out));
  assert.ok(size <= BOARD_MAX_BYTES, `answer ${size} over the board bound ${BOARD_MAX_BYTES}`);
  assert.ok(size < READER_CAP, `answer ${size} not under the 1 MB peer reader cap`);
  assert.deepStrictEqual(out.tickets.filter((t) => !['done', 'cancelled'].includes(t.state)).map((t) => t.id).sort(), OPEN_IDS);
  assert.strictEqual(OPEN_IDS.length, 30, 'ENTER: the fixture has 30 open rows');
  const closed = out.tickets.filter((t) => ['done', 'cancelled'].includes(t.state));
  assert.ok(closed.length > 0 && closed.length <= BOARD_RECENT_CLOSED, `closed rows kept: ${closed.length}`);
  assert.deepStrictEqual(closed.map((t) => t.closedAt), closed.map((t) => t.closedAt).slice().sort((x, y) => y - x), 'most recently closed first');
  assert.strictEqual(closed[0].id, 't2999', 'the newest closed row leads');
  assert.strictEqual(out.total, 3000);
  assert.strictEqual(out.truncated, 3000 - out.tickets.length);
  assert.ok(out.truncated > 0);
  assert.ok(out.tickets.every((t) => t.secret === undefined && t.team === 'big'), 'rows cut to board fields, team kept');
  assert.ok(out.tickets.every((t) => t.spec.startsWith('open spec') || t.spec.startsWith('closed spec')), 'row text whole when the open set fits');
});

test('boardAnswer: a small board is unchanged apart from the counts', () => {
  const rows = SMALL.filter((t) => t.team === 'a');
  assert.deepStrictEqual(boardAnswer(rows), { tickets: rows, total: 2, truncated: 0 });
});

const envelope = (out) => Buffer.byteLength(JSON.stringify({ ok: true, team: 'big', ...out }));
const heavyOpen = (n) => ({
  ...openRow(n, 20), report: big(`report ${n}`, 20), parked: n % 7 === 0,
  events: Array.from({ length: 12 }, (_, i) => ({ type: `step-${i}`, at: n * 100 + i })),
  reworkReasons: [1, 2, 3].map((k) => ({ round: k, reason: big(`reason ${n}/${k}`, 6) })),
});

test('boardAnswer: open rows alone over the bound are kept, their text cut from the budget and their tails kept', () => {
  const rows = [];
  for (let n = 1; n <= 80; n++) rows.push(openRow(n, 20));
  const out = boardAnswer(rows);
  assert.strictEqual(out.tickets.length, 80);
  assert.strictEqual(out.truncated, 0);
  assert.ok(envelope(out) <= BOARD_MAX_BYTES, `${envelope(out)}`);
  assert.ok(out.tickets.every((t) => t.spec.endsWith('… [cut]') && t.spec.startsWith('open spec')));
  assert.deepStrictEqual(out.tickets[0].events, [{ type: 'filed', at: 1 }], 'a short tail is kept whole');
});

test('boardAnswer: 600 heavy open rows (20 KB spec, 20 KB report, three long reasons, 12 events) all arrive within the bound', () => {
  const rows = [];
  for (let n = 1; n <= 600; n++) rows.push(heavyOpen(n));
  const whole = Buffer.byteLength(JSON.stringify(rows));
  assert.ok(whole > 16 * 1024 * 1024, `ENTER: the fixture is ${whole} bytes, past every reader cap`);
  const out = boardAnswer(rows);
  assert.ok(envelope(out) <= BOARD_MAX_BYTES, `answer ${envelope(out)} over ${BOARD_MAX_BYTES}`);
  assert.deepStrictEqual(out.tickets.map((t) => t.id), rows.map((t) => t.id), 'every open id present, in order');
  assert.strictEqual(out.truncated, 0);
  assert.deepStrictEqual(Object.keys(out.tickets[6]).sort(), ['assignee', 'id', 'parked', 'spec', 'state', 'team'], 'stub rows past the text cut');
  assert.strictEqual(out.tickets[6].parked, true);
  assert.ok(out.tickets[6].spec.startsWith('open spec 7 ') && out.tickets[6].spec.endsWith('… [cut]') && Buffer.byteLength(out.tickets[6].spec) <= 256 + Buffer.byteLength('… [cut]'), out.tickets[6].spec);
});

test('boardAnswer: 150 heavy open rows keep their text heads and the last three events and reasons', () => {
  const rows = [];
  for (let n = 1; n <= 150; n++) rows.push(heavyOpen(n));
  const out = boardAnswer(rows);
  assert.ok(envelope(out) <= BOARD_MAX_BYTES, `answer ${envelope(out)} over ${BOARD_MAX_BYTES}`);
  assert.strictEqual(out.tickets.length, 150);
  const t = out.tickets[0];
  assert.ok(t.spec.endsWith('… [cut]') && t.report.endsWith('… [cut]'));
  assert.deepStrictEqual(t.events.map((e) => e.type), ['step-9', 'step-10', 'step-11']);
  assert.deepStrictEqual(t.reworkReasons.map((r) => r.round), [1, 2, 3]);
  assert.ok(t.reworkReasons.every((r) => r.reason.endsWith('… [cut]') && Buffer.byteLength(r.reason) < 2 * 1024));
});

test('boardAnswer: past the stub step, open rows drop from the tail into truncated', () => {
  const rows = [];
  for (let n = 1; n <= 300; n++) rows.push(openRow(n, 1));
  const out = boardAnswer(rows, { maxBytes: 8 * 1024 });
  assert.ok(out.tickets.length > 0 && out.tickets.length < 300);
  assert.strictEqual(out.truncated, 300 - out.tickets.length);
  assert.deepStrictEqual(out.tickets.map((t) => t.id), rows.slice(0, out.tickets.length).map((t) => t.id));
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 8 * 1024 - 256 + 40);
});

test('boardAnswer: a done row still in verify rides with the open rows, whatever its closedAt', () => {
  const closed = [];
  for (let n = 1; n <= 60; n++) closed.push({ id: `c${n}`, team: 'v', state: 'done', closedOut: true, spec: `closed ${n}`, createdAt: n, closedAt: 1000 + n });
  const verifying = [
    { id: 'v-loop', team: 'v', state: 'done', loopStep: 'verify', spec: 'held in verify', createdAt: 0, closedAt: 1 },
    { id: 'v-merge', team: 'v', state: 'done', mergeWaiting: 'trunk-held', spec: 'queued on trunk', createdAt: 0, closedAt: 2 },
    { id: 'v-review', team: 'v', state: 'done', loopStep: 'review', mergeWaiting: 'suite-in-flight', spec: 'in review', createdAt: 0, closedAt: 3 },
  ];
  const settled = [
    { id: 'c-plain', team: 'v', state: 'done', spec: 'done, no loop step', createdAt: 0, closedAt: 4 },
    { id: 'c-out', team: 'v', state: 'done', closedOut: true, loopStep: 'verify', spec: 'closed out keeps a stale step', createdAt: 0, closedAt: 5 },
    { id: 'c-cancel', team: 'v', state: 'cancelled', loopStep: 'verify', spec: 'cancelled', createdAt: 0, closedAt: 6 },
  ];
  const out = boardAnswer([...settled, ...verifying, ...closed]);
  const ids = out.tickets.map((t) => t.id);
  assert.deepStrictEqual(ids.slice(0, 3), ['v-loop', 'v-merge', 'v-review'], 'the in-verify rows lead, oldest closedAt notwithstanding');
  assert.strictEqual(out.tickets.length, 3 + BOARD_RECENT_CLOSED);
  assert.ok(!ids.includes('c-plain') && !ids.includes('c-out') && !ids.includes('c-cancel'), 'settled rows older than the 40 newest closes are the ones dropped');
  assert.strictEqual(out.truncated, 66 - ids.length);
});

test('boardAnswer: an oversized newest closed row is cut or skipped, not a wall before older ones', () => {
  const rows = [
    { id: 'o1', team: 'w', state: 'open', spec: 'tiny', createdAt: 1 },
    { id: 'huge', team: 'w', state: 'done', closedOut: true, spec: big('huge closed', 60), createdAt: 2, closedAt: 99 },
    { id: 'older', team: 'w', state: 'done', closedOut: true, spec: 'older closed', createdAt: 3, closedAt: 50 },
  ];
  const out = boardAnswer(rows, { maxBytes: 20 * 1024 });
  assert.deepStrictEqual(out.tickets.map((t) => t.id), ['o1', 'huge', 'older']);
  assert.ok(out.tickets[1].spec.endsWith('… [cut]'));
  const tight = boardAnswer(rows, { maxBytes: 1024 });
  assert.deepStrictEqual(tight.tickets.map((t) => t.id), ['o1', 'older']);
  assert.strictEqual(tight.truncated, 1);
});

test('GET /api/op/v1/teams/:team/board answers the board, not the history; small boards and the ticket route whole', async () => {
  const bearer = { authorization: `Bearer ${token}` };
  const bigBoard = await req('/api/op/v1/teams/big/board', bearer);
  assert.strictEqual(bigBoard.status, 200);
  assert.ok(bigBoard.bytes < READER_CAP, `wire answer ${bigBoard.bytes}`);
  assert.deepStrictEqual(bigBoard.json.tickets.filter((t) => !['done', 'cancelled'].includes(t.state)).map((t) => t.id).sort(), OPEN_IDS);
  assert.strictEqual(bigBoard.json.team, 'big');
  assert.strictEqual(bigBoard.json.total, 3000);
  assert.ok(bigBoard.json.truncated > 0);
  const small = await req('/api/op/v1/teams/a/board', bearer);
  assert.deepStrictEqual(small.json, { ok: true, team: 'a', tickets: SMALL.filter((t) => t.team === 'a'), total: 2, truncated: 0 });
  const one = await req('/api/op/v1/teams/big/tickets/t2999', bearer);
  assert.deepStrictEqual(one.json, { ok: true, ticket: BIG[2998] }, 'the ticket route stays whole, secret field included');
});

test('GET /api/tickets: whole by default, the board cut with view=board', async () => {
  const bearer = { authorization: `Bearer ${OP}` };
  const whole = await req('/api/tickets?team=big&state=all', bearer);
  assert.strictEqual(whole.status, 200);
  assert.strictEqual(whole.json.tickets.length, 3000);
  assert.strictEqual(whole.json.total, undefined);
  assert.ok(whole.bytes > 4 * READER_CAP, `the whole history is ${whole.bytes} bytes`);
  const board = await req('/api/tickets?team=big&state=all&view=board', bearer);
  assert.strictEqual(board.status, 200);
  assert.ok(board.bytes < READER_CAP, `board view ${board.bytes}`);
  assert.deepStrictEqual(board.json.tickets.filter((t) => !['done', 'cancelled'].includes(t.state)).map((t) => t.id).sort(), OPEN_IDS);
  assert.strictEqual(board.json.total, 3000);
  assert.ok(board.json.truncated > 0);
  const open = await req('/api/tickets?team=big&state=open&view=board', bearer);
  assert.deepStrictEqual(open.json.tickets.map((t) => t.id).sort(), OPEN_IDS.filter((id) => BIG[Number(id.slice(1)) - 1].state === 'open').sort());
  assert.strictEqual(open.json.truncated, 0);
});
