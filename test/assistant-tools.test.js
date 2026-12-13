'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createChannel, SocketPathError } = require('../operator-assistant-channel');
const { createTools, CATALOG } = require('../operator-assistant-tools');

const TWO_ROWS = [
  { name: 'board', description: 'A board.', inputSchema: { type: 'object', properties: { team: { type: 'string' } }, additionalProperties: false } },
  { name: 'ticket', description: 'One ticket.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
];

const READ_VERBS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records'];

function send(sockPath, obj) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const c = net.createConnection(sockPath);
    c.on('connect', () => c.write(JSON.stringify(obj) + '\n'));
    c.on('data', (d) => { buf += d; });
    c.on('error', reject);
    c.on('close', () => { try { resolve(JSON.parse(buf.split('\n')[0])); } catch (e) { reject(e); } });
  });
}

function spyPorts(impl = {}) {
  const calls = [];
  const local = {};
  for (const name of ['board', 'ticket', 'team', 'seats', 'seatOutput', 'seatFiles', 'inbox', 'records']) {
    local[name] = async (a) => { calls.push([name, a]); return impl[name] ? impl[name](a) : []; };
  }
  local.seatTeam = impl.seatTeam || (() => null);
  return { ports: { local }, calls };
}

function rig({ job, impl, clock, teams } = {}) {
  const proc = { generation: 1 };
  const j = job === undefined ? { state: 'running', generation: 1, mandate: { node: '', team: 'a', verbs: READ_VERBS }, calls: [] } : job;
  const { ports, calls } = spyPorts(impl);
  let t = 1000;
  const now = clock || (() => (t += 5));
  const tools = createTools({ ports, jobOf: (p) => (p === proc ? j : null), now, teams });
  return { tools, proc, job: j, calls };
}

test('the channel writes the catalog file and serves the handler with the minted credential', async () => {
  const dir = path.join(mkTmpRoot('atools-'), 'desk');
  const seen = [];
  const ch = await createChannel({ net, fs, crypto, dir, catalog: TWO_ROWS, handle: async (req) => { seen.push(req.tool); return { ok: true, status: 'ok', reply: 'hi' }; } });
  try {
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'mcp-tools.json'), 'utf8')), {
      v: 1,
      rev: 'a408c394ce479a45',
      tools: [
        { name: 'board', description: 'A board.', inputSchema: { type: 'object', properties: { team: { type: 'string' } }, additionalProperties: false } },
        { name: 'ticket', description: 'One ticket.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
      ],
    });
    assert.deepStrictEqual(Object.keys(ch.env).sort(), ['CLODEX_INTENT_CRED', 'CLODEX_INTENT_SOCK']);
    assert.strictEqual(ch.env.CLODEX_INTENT_SOCK, path.join(dir, 'tools.sock'));
    assert.match(ch.env.CLODEX_INTENT_CRED, /^[0-9a-f]{64}$/);
    assert.ok(!fs.readFileSync(path.join(dir, 'mcp-tools.json'), 'utf8').includes(ch.env.CLODEX_INTENT_CRED));
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['mcp-tools.json', 'tools.sock']);
    assert.deepStrictEqual(await send(ch.env.CLODEX_INTENT_SOCK, { cred: ch.env.CLODEX_INTENT_CRED, tool: 'board', args: {} }), { ok: true, status: 'ok', reply: 'hi' });
    assert.deepStrictEqual(seen, ['board']);
  } finally {
    ch.stop();
  }
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('a wrong credential gets the server\'s unauthorized and the handler is not called', async () => {
  const dir = path.join(mkTmpRoot('atools-'), 'worker');
  let n = 0;
  const ch = await createChannel({ net, fs, crypto, dir, catalog: TWO_ROWS, handle: async () => { n += 1; return { ok: true }; } });
  try {
    assert.deepStrictEqual(await send(ch.env.CLODEX_INTENT_SOCK, { cred: 'f'.repeat(64), tool: 'board', args: {} }), { ok: false, error: 'unauthorized' });
    assert.strictEqual(n, 0);
  } finally {
    ch.stop();
  }
});

test('a socket path over 103 bytes throws SocketPathError and writes nothing', async () => {
  const root = mkTmpRoot('atools-');
  const dir = path.join(root, 'd'.repeat(110));
  await assert.rejects(createChannel({ net, fs, crypto, dir, catalog: TWO_ROWS, handle: async () => ({}) }), (e) => e instanceof SocketPathError && e.name === 'SocketPathError' && e.code === 'SOCKET_PATH_TOO_LONG');
  assert.strictEqual(fs.existsSync(dir), false);
});

test('the shipped catalog is exactly the eight read verbs, the two act verbs, consult and hand_over', () => {
  assert.deepStrictEqual(CATALOG.map((r) => r.name), ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'request_status', 'message_lead', 'consult', 'hand_over']);
  for (const r of CATALOG) assert.deepStrictEqual(Object.keys(r), ['name', 'description', 'inputSchema']);
});

test('board for a fixture store returns one open and one closed ticket as literal text', async () => {
  const { tools, proc, calls } = rig({ impl: { board: () => [
    { id: 't1', state: 'open', assignee: 'hand-1', spec: 'Fix the board\nmore lines' },
    { id: 't2', state: 'done', acceptedAt: 5, spec: '\n  Old work\n', report: 'done' },
  ] } });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: {} }), {
    ok: true, status: 'ok', reply: 'board a: 1 open, 0 in verify, 1 closed\nt1 open @hand-1 Fix the board\nt2 done Old work',
  });
  assert.deepStrictEqual(calls, [['board', { team: 'a' }]]);
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: { state: 'open' } }), {
    ok: true, status: 'ok', reply: 'board a: 1 open, 0 in verify, 0 closed (open)\nt1 open @hand-1 Fix the board',
  });
});

test('ticket returns fields, events, spec and the stored report', async () => {
  const { tools, proc } = rig({ impl: { ticket: () => ({ id: 't2', state: 'done', events: [{ at: 1, kind: 'done', by: 'h' }], spec: 'Do it', report: 'Did it' }) } });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'ticket', args: { id: 't2' } }), {
    ok: true, status: 'ok',
    reply: 'ticket t2 on team a\nfields: {"id":"t2","state":"done"}\nevents:\n  {"at":1,"kind":"done","by":"h"}\nspec:\nDo it\nreport:\nDid it',
  });
});

test('a project job on team a calling board for team b gets not your team and the binding is not run', async () => {
  const { tools, proc, calls } = rig();
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: { team: 'b' } }), {
    ok: false, status: 'not your team', error: 'not your team: this job is bound to team a',
  });
  assert.strictEqual(calls.length, 0);
});

test('a seat or records scope of another team is not your team', async () => {
  const { tools, proc, calls } = rig({ impl: { seatTeam: (s) => (s === 'mine' ? 'a' : 'b') } });
  for (const [tool, args] of [['seat_output', { seat: 'theirs' }], ['seat_files', { seat: 'theirs', kind: 'files' }], ['records', { scope: 'b' }]]) {
    assert.strictEqual((await tools.handle(proc, { tool, args })).status, 'not your team', tool);
  }
  assert.strictEqual(calls.length, 0);
  assert.strictEqual((await tools.handle(proc, { tool: 'seat_output', args: { seat: 'mine' } })).status, 'ok');
  assert.deepStrictEqual(calls, [['seatOutput', { seat: 'mine', limit: 20, after: undefined }]]);
});

test('an all-teams mandate may name any team', async () => {
  const job = { state: 'running', generation: 1, mandate: { node: '', team: '*', verbs: READ_VERBS }, calls: [] };
  const { tools, proc, calls } = rig({ job });
  assert.strictEqual((await tools.handle(proc, { tool: 'board', args: { team: 'b' } })).status, 'ok');
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: {} }), { ok: true, status: 'ok', reply: 'board: no team is visible to this job' });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'ticket', args: { id: 't1' } }), { ok: false, status: 'invalid', error: 'missing key: team' });
  assert.deepStrictEqual(calls, [['board', { team: 'b' }]]);
});

const closedRow = (n) => ({ id: `t${n}`, state: 'done', acceptedAt: 1000 + n, spec: `Closed work number ${n} with a longer title to fill the board budget` });

test('a board of 2 open and 400 closed lists both open rows first, the newest closed next, and the literal omitted-count line', async () => {
  const rows = [];
  for (let n = 1; n <= 400; n++) rows.push(closedRow(n));
  rows.splice(17, 0, { id: 't401', state: 'open', spec: 'First open' });
  rows.push({ id: 't402', state: 'open', assignee: 'h2', spec: 'Second open' }, { id: 't403', state: 'done', loopStep: 'review', spec: 'Under review' });
  const { tools, proc } = rig({ impl: { board: () => rows } });
  const got = await tools.handle(proc, { tool: 'board', args: {} });
  const lines = got.reply.split('\n');
  assert.deepStrictEqual(lines.slice(0, 6), [
    'board a: 2 open, 1 in verify, 400 closed',
    't401 open First open',
    't402 open @h2 Second open',
    't403 done Under review',
    't400 done Closed work number 400 with a longer title to fill the board budget',
    't399 done Closed work number 399 with a longer title to fill the board budget',
  ]);
  const shownClosed = lines.filter((l) => / done Closed work/.test(l)).length;
  assert.strictEqual(lines[lines.length - 1], `[${400 - shownClosed} older closed tickets left out: ask ticket with an id for one]`);
  assert.ok(shownClosed > 100 && shownClosed < 400, String(shownClosed));
  assert.ok(Buffer.byteLength(got.reply) <= 12 * 1024);
  assert.ok(!got.reply.includes('[cut at 12 KB'));
});

test('rows shaped like the real store: only the done ticket the loop still holds is in verify', async () => {
  const rows = [
    { id: 't2704', state: 'open', assignee: 'hand-4', role: 'hand', spec: 'Wire it' },
    { id: 't2700', state: 'done', role: 'hand', acceptedAt: '2026-12-13T10:00:00Z', closedOut: true, loopClosedOut: true, closedBy: 'hand-0', spec: 'Merged work' },
    { id: 't2690', state: 'done', role: 'hand', acceptedAt: '2026-12-12T10:00:00Z', closedOut: true, closedBy: 'hand-9', spec: 'Accepted work' },
    { id: 't2680', state: 'cancelled', spec: 'Dropped' },
    { id: 't1702', state: 'done', role: 'designer', assignee: 'designer-1702', closedBy: 'designer-1702', reportedBy: 'designer-1702', rounds: 1, closedAt: '2026-11-01T10:00:00Z', spec: 'A design' },
    { id: 't12', state: 'done', closedAt: '2026-01-01T10:00:00Z', spec: 'Old work' },
    { id: 't2708', state: 'done', role: 'hand', loopStep: 'verify', verifyPhase: 'suite', closedBy: 'hand-8', spec: 'Being verified' },
  ];
  const { tools, proc } = rig({ impl: { board: () => rows } });
  const got = await tools.handle(proc, { tool: 'board', args: {} });
  assert.deepStrictEqual(got.reply.split('\n').slice(0, 3), ['board a: 1 open, 1 in verify, 5 closed', 't2704 open @hand-4 Wire it', 't2708 done Being verified']);
  const merging = rig({ impl: { board: () => [{ id: 't1', state: 'done', acceptedAt: 1, mergeWaiting: 'merging', spec: 'm' }, { id: 't2', state: 'done', acceptedAt: 1, spec: 'a' }, { id: 't3', state: 'parked', spec: 'p' }] } });
  assert.strictEqual((await merging.tools.handle(merging.proc, { tool: 'board', args: {} })).reply.split('\n')[0], 'board a: 0 open, 1 in verify, 2 closed');
});

test('board with no team under an all-teams mandate returns one count line per visible team', async () => {
  const job = { state: 'running', generation: 1, mandate: { node: '', team: '*', verbs: READ_VERBS }, calls: [] };
  const boards = {
    a: [{ id: 't1', state: 'open', spec: 'x' }, { id: 't2', state: 'open', spec: 'y' }, { id: 't3', state: 'done', spec: 'z' }, ...[4, 5, 6].map(closedRow)],
    b: [{ id: 't9', state: 'cancelled', spec: 'gone' }],
  };
  const { tools, proc, calls } = rig({ job, teams: () => ['b', 'a', 'a'], impl: { board: ({ team }) => boards[team] } });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: {} }), {
    ok: true, status: 'ok', reply: 'board a: 2 open, 0 in verify, 4 closed\nboard b: 0 open, 0 in verify, 1 closed',
  });
  assert.deepStrictEqual(calls, [['board', { team: 'a' }], ['board', { team: 'b' }]]);
});

test('each mandate refusal is a literal status and runs no binding', async () => {
  const cases = [
    ['no job', null, { generation: 1 }, { ok: false, status: 'no job', error: 'no job runs on this process' }],
    ['ended', { state: 'ended', generation: 1, mandate: { node: '', team: 'a', verbs: READ_VERBS } }, null, { ok: false, status: 'job ended', error: 'this job has ended' }],
    ['aborted', { state: 'aborted', generation: 1, mandate: { node: '', team: 'a', verbs: READ_VERBS } }, null, { ok: false, status: 'job aborted', error: 'this job was aborted' }],
    ['older generation', { state: 'running', generation: 2, mandate: { node: '', team: 'a', verbs: READ_VERBS } }, null, { ok: false, status: 'stale generation', error: 'this call is from an older generation of the job' }],
    ['outside verbs', { state: 'running', generation: 1, mandate: { node: '', team: 'a', verbs: ['ticket'] } }, null, { ok: false, status: 'not in mandate', error: 'board is not in this job\'s mandate' }],
    ['peer node', { state: 'running', generation: 1, mandate: { node: 'peer1', team: 'a', verbs: READ_VERBS } }, null, { ok: false, status: 'not this node', error: 'this job is bound to node peer1, which has no binding here' }],
  ];
  for (const [label, job, otherProc, want] of cases) {
    const { tools, proc, calls } = rig({ job });
    assert.deepStrictEqual(await tools.handle(otherProc || proc, { tool: 'board', args: {} }), want, label);
    assert.strictEqual(calls.length, 0, label);
  }
});

test('the mandate is read at call time: ending the job refuses the next call', async () => {
  const { tools, proc, job, calls } = rig();
  assert.strictEqual((await tools.handle(proc, { tool: 'board', args: {} })).status, 'ok');
  job.state = 'ended';
  assert.strictEqual((await tools.handle(proc, { tool: 'board', args: {} })).status, 'job ended');
  assert.strictEqual(calls.length, 1);
});

test('args are validated against the row schema', async () => {
  const { tools, proc, calls } = rig();
  const cases = [
    [{ tool: 'board', args: { team: 'a', colour: 'red' } }, 'unknown key: colour'],
    [{ tool: 'ticket', args: {} }, 'missing key: id'],
    [{ tool: 'seat_output', args: { seat: 's', limit: '5' } }, 'limit must be integer'],
    [{ tool: 'seat_output', args: { seat: 's', limit: 101 } }, 'limit must be at most 100'],
    [{ tool: 'seat_files', args: { seat: 's', kind: 'all' } }, 'kind must be one of files, fileDiff, filePeek'],
    [{ tool: 'inbox', args: { unread: 'yes' } }, 'unread must be boolean'],
  ];
  for (const [req, error] of cases) assert.deepStrictEqual(await tools.handle(proc, req), { ok: false, status: 'invalid', error });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'permit', args: {} }), { ok: false, status: 'unknown tool', error: 'no tool named permit' });
  assert.strictEqual(calls.length, 0);
});

test('a 40 KB result is cut to 12 KB ending with the narrowing line', async () => {
  const { tools, proc } = rig({ impl: { records: () => 'x'.repeat(40 * 1024) } });
  const r = await tools.handle(proc, { tool: 'records', args: { scope: 'a', text: 'x' } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(Buffer.byteLength(r.reply), 12288);
  assert.ok(r.reply.endsWith('\n[cut at 12 KB: narrow the call with state, id, limit, after, path or text for the rest]'));
});

test('a slow binding extends the socket timeout', async () => {
  const { tools, proc } = rig({ impl: { seatTeam: () => 'a', seatFiles: () => 'a.js' } });
  const ext = [];
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'seat_files', args: { seat: 's', kind: 'files' } }, { extend: (ms) => ext.push(ms) }), { ok: true, status: 'ok', reply: 'a.js' });
  await tools.handle(proc, { tool: 'board', args: {} }, { extend: (ms) => ext.push(ms) });
  assert.deepStrictEqual(ext, [60000]);
});

test('consult extends the socket timeout to 480 s before its binding runs', async () => {
  const proc = { generation: 1 };
  const job = { state: 'running', generation: 1, mandate: { node: '', team: null, verbs: ['consult'] }, calls: [] };
  const order = [];
  const tools = createTools({ ports: { local: {} }, jobOf: (p) => (p === proc ? job : null), now: () => 1000, consult: async () => { order.push('consult'); return { ok: true, status: 'ok', reply: 'answer' }; } });
  const r = await tools.handle(proc, { tool: 'consult', args: { scope: 'a', question: 'q' } }, { extend: (ms) => order.push(['extend', ms]) });
  assert.deepStrictEqual(r, { ok: true, status: 'ok', reply: 'answer' });
  assert.deepStrictEqual(order, [['extend', 480000], 'consult']);
});

test('the calls recorded on the job equal a literal array', async () => {
  let t = 100;
  const { tools, proc, job } = rig({ clock: () => (t += 10), impl: { inbox: () => [{ id: 'n1', text: 'hi' }], board: () => { throw new Error('store gone'); } } });
  await tools.handle(proc, { tool: 'inbox', args: { limit: 5 } });
  await tools.handle(proc, { tool: 'board', args: { team: 'b' } });
  await tools.handle(proc, { tool: 'board', args: {} });
  assert.deepStrictEqual(job.calls, [
    { tool: 'inbox', args: { limit: 5 }, at: 110, ms: 10, bytes: 20, ok: true },
    { tool: 'board', args: { team: 'b' }, at: 130, ms: 10, bytes: 0, ok: false },
    { tool: 'board', args: {}, at: 150, ms: 10, bytes: 0, ok: false },
  ]);
});

test('a port returning null is not found for every read verb', async () => {
  const nul = () => null;
  const { tools, proc } = rig({ impl: { board: nul, ticket: nul, team: nul, seats: nul, seatOutput: nul, seatFiles: nul, inbox: nul, records: nul, seatTeam: () => 'a' } });
  const cases = [
    ['board', {}, 'board: nothing found for {"team":"a"}'],
    ['ticket', { id: 't1' }, 'ticket: nothing found for {"id":"t1","team":"a"}'],
    ['team', {}, 'team: nothing found for {"team":"a"}'],
    ['seats', {}, 'seats: nothing found for {"team":"a"}'],
    ['seat_output', { seat: 's' }, 'seat_output: nothing found for {"seat":"s"}'],
    ['seat_files', { seat: 's', kind: 'files' }, 'seat_files: nothing found for {"seat":"s","kind":"files"}'],
    ['inbox', {}, 'inbox: nothing found for {"team":"a"}'],
    ['records', { scope: 'a' }, 'records: nothing found for {"scope":"a"}'],
  ];
  for (const [tool, args, error] of cases) assert.deepStrictEqual(await tools.handle(proc, { tool, args }), { ok: false, status: 'not found', error }, tool);
});
