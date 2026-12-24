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

test('boardAnswer: open rows alone over the bound are kept, their text cut', () => {
  const rows = [];
  for (let n = 1; n <= 80; n++) rows.push(openRow(n, 20));
  const out = boardAnswer(rows);
  assert.strictEqual(out.tickets.length, 80);
  assert.strictEqual(out.truncated, 0);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= BOARD_MAX_BYTES);
  assert.ok(out.tickets.every((t) => t.spec.endsWith('… [cut]')));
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
