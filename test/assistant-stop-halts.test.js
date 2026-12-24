'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createActs } = require('../operator-assistant-acts');
const { createTools } = require('../operator-assistant-tools');

const T0 = Date.parse('2026-12-24T10:00:00.000Z');
const TRIGGER = { kind: 'operator', turn: 3 };
const SRC = { peer: 'murmur', team: 'a', node: 'p1', key: 'p1:1:a@0' };
const REMOTE = { node: 'p1', peer: 'murmur', team: 'a', seat: 'gull', source: 'p1:1:a@0', born: 1000 };
const BINDING = { n: 4, node: 'p1', peer: 'murmur', team: 'a', seat: 'gull', source: 'p1:1:a@0', incarnation: 1, id: 'h-1', fingerprint: 'fp', member: 'm1' };
const OFF = 'acting is off: stopped before it left; nothing was sent';
const ENDED = 'this job has ended or is from an older generation: stopped before it left; nothing was sent';

const job = (over = {}) => ({ id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'mm/x', trigger: TRIGGER, address: { ok: true, to: REMOTE }, mandate: { node: '', team: '', teams: [], peers: [SRC], verbs: ['request_status', 'message_lead', 'message_seat', 'answer_permission'] }, ...over });

function rig({ holdAt, local = false }) {
  const journal = [];
  const acted = [];
  const state = { mode: 'on' };
  let hellos = 0;
  let release;
  let reached;
  const held = new Promise((r) => { release = r; });
  const atHold = new Promise((r) => { reached = r; });
  const confirm = async () => {
    hellos += 1;
    if (hellos !== holdAt) return 'ok';
    reached();
    await held;
    return 'ok';
  };
  const client = { act: async (team, args) => { acted.push([team, args]); return { ok: true, value: { op: args.op, team, verb: args.verb, state: 'delivered', reason: null } }; } };
  const acts = createActs({
    dir: null,
    mode: () => state.mode,
    writeMode: (m) => { state.mode = m; },
    now: () => T0,
    mintRef: () => 'as-ref1',
    resolveLead: async () => null,
    ticketOf: async () => null,
    deliverAsOperator: () => ({ ok: true, status: 'delivered' }),
    append: (e) => { journal.push(e); return e; },
    read: () => [],
    note: () => {},
    peerLink: () => ({ state: 'ok', client, confirm }),
    peerSources: (j) => j.mandate.peers,
    permits: { authorize: () => ({ binding: { ...BINDING, ...(local ? { node: '', peer: undefined } : {}) } }), settle: () => {}, waiting: () => null },
    answerPermission: (seat, id, fp, answer) => { acted.push(['local', { seat, id, fp, answer }]); return { ok: true }; },
  });
  return { acts, journal, acted, state, release, atHold };
}

const RUNS = [
  ['peerRun', 2, (j) => ({ job: j, generation: 1, verb: 'message_lead', args: { peer: 'murmur', team: 'a', text: 'hi' } })],
  ['permitRun', 1, (j) => ({ job: j, generation: 1, verb: 'answer_permission', args: { handle: 4, answer: 'allow' } })],
  ['seatRun', 2, (j) => ({ job: j, generation: 1, verb: 'message_seat', args: { seat: 'gull', text: 'hi' } })],
];

for (const [name, holdAt, call] of RUNS) {
  test(`${name}: acting switched off while the last hello is open halts the act, and nothing goes to the node`, async () => {
    const r = rig({ holdAt });
    const run = r.acts.run(call(job()));
    await r.atHold;
    assert.strictEqual(await r.acts.setMode('off'), 'off');
    r.release();
    const out = await run;
    assert.deepStrictEqual(out, { ok: false, status: 'stopped', error: OFF });
    assert.deepStrictEqual(r.acted, []);
    assert.deepStrictEqual(r.journal.map((e) => [e.state, e.code]), [['pending', undefined], ['refused', 'not-dispatched']]);
  });

  test(`${name}: a job stopped while the last hello is open halts the act, and nothing goes to the node`, async () => {
    const r = rig({ holdAt });
    const j = job();
    const run = r.acts.run(call(j));
    await r.atHold;
    j.state = 'aborted';
    r.release();
    const out = await run;
    assert.deepStrictEqual(out, { ok: false, status: 'stopped', error: ENDED });
    assert.deepStrictEqual(r.acted, []);
    assert.deepStrictEqual(r.journal.map((e) => [e.state, e.code]), [['pending', undefined], ['refused', 'not-dispatched']]);
  });

  test(`${name}: with neither Off nor Stop the act goes to the node exactly once`, async () => {
    const r = rig({ holdAt });
    const run = r.acts.run(call(job()));
    await r.atHold;
    r.release();
    const out = await run;
    assert.strictEqual(out.status, 'delivered', JSON.stringify(out));
    assert.strictEqual(r.acted.length, 1);
    assert.deepStrictEqual(r.journal.map((e) => e.state), ['pending', 'delivered']);
  });
}

test('a halted send frees the turn\'s one send, so acting back on lets the operator ask again', async () => {
  const r = rig({ holdAt: 2 });
  const run = r.acts.run(RUNS[0][2](job()));
  await r.atHold;
  await r.acts.setMode('off');
  r.release();
  assert.strictEqual((await run).status, 'stopped');
  await r.acts.setMode('on');
  const again = await r.acts.run({ job: job(), generation: 1, verb: 'message_lead', args: { peer: 'murmur', team: 'a', text: 'again' } });
  assert.strictEqual(again.status, 'delivered');
  assert.strictEqual(r.acted.length, 1);
});

test('a local permission answer rechecks before the seat is told: the control case answers once', async () => {
  const r = rig({ holdAt: 0, local: true });
  const out = await r.acts.run(RUNS[1][2](job()));
  assert.strictEqual(out.status, 'delivered', JSON.stringify(out));
  assert.deepStrictEqual(r.acted, [['local', { seat: 'gull', id: 'h-1', fp: 'fp', answer: 'allow' }]]);
});

function localRig() {
  const delivered = [];
  const acts = createActs({
    dir: null,
    mode: () => 'on',
    now: () => T0,
    mintRef: () => `as-ref${delivered.length + 1}`,
    resolveLead: async (team) => `lead-${team}`,
    ticketOf: async ({ id }) => ({ id, state: 'open', spec: `${id} title`, version: 1 }),
    deliverAsOperator: (name) => { delivered.push(name); return { ok: true, status: 'delivered' }; },
    append: (e) => e,
    read: () => [],
    note: () => {},
  });
  return { acts, delivered };
}

test('a second status request in the same turn is refused as one per turn, on another ticket too', async () => {
  const { acts, delivered } = localRig();
  const j = { id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'mm/x', trigger: TRIGGER, mandate: { node: '', team: 'a', verbs: ['request_status', 'message_lead'] } };
  const first = await acts.run({ job: j, generation: 1, verb: 'request_status', args: { ticket: 't1' } });
  const second = await acts.run({ job: j, generation: 1, verb: 'request_status', args: { ticket: 't2' } });
  const lead = await acts.run({ job: j, generation: 1, verb: 'message_lead', args: { team: 'a', text: 'and this' } });
  assert.strictEqual(first.status, 'delivered');
  assert.deepStrictEqual(second, { ok: false, status: 'one per turn', error: 'this turn already sent a question to a lead; only one is sent per turn' });
  assert.strictEqual(lead.status, 'one per turn');
  assert.deepStrictEqual(delivered, ['lead-a']);
});

test('once a lead\'s reply has come back into the turn, every send is refused with a reason to show the operator, while a read still works', async () => {
  const runs = [];
  const acts = { run: async ({ verb }) => { runs.push(verb); return { ok: true, status: 'delivered', reply: 'delivered to lead-a (ref as-ref1); do not retry', op: `op-${runs.length}` }; } };
  const proc = { generation: 1 };
  const j = { state: 'running', generation: 1, mandate: { node: '', team: 'a', verbs: ['board', 'request_status', 'message_lead'] }, calls: [] };
  const local = { board: async () => [], seatTeam: () => null };
  const tools = createTools({ ports: { local }, acts, jobOf: (p) => (p === proc ? j : null), now: () => 0, awaitReply: async ({ op }) => `the lead says, on ${op}: nearly done` });
  const first = await tools.handle(proc, { tool: 'request_status', args: { ticket: 't1' } });
  assert.deepStrictEqual(first, { ok: true, status: 'delivered', reply: 'the lead says, on op-1: nearly done' });
  const after = [];
  for (const req of [{ tool: 'request_status', args: { ticket: 't2' } }, { tool: 'message_lead', args: { team: 'a', text: 'thanks' } }]) {
    const out = await tools.handle(proc, req);
    after.push([req.tool, out.ok, out.status]);
    assert.ok(out.error.startsWith(`${req.tool} refused (replied): a lead already answered this turn, and a turn that has a reply sends nothing more`), out.error);
  }
  assert.deepStrictEqual(after, [['request_status', false, 'replied'], ['message_lead', false, 'replied']]);
  assert.deepStrictEqual(runs, ['request_status']);
  const read = await tools.handle(proc, { tool: 'board', args: {} });
  assert.strictEqual(read.ok, true);
  assert.deepStrictEqual(j.calls.map((c) => [c.tool, c.ok, c.status]), [['request_status', true, 'delivered'], ['request_status', false, 'replied'], ['message_lead', false, 'replied'], ['board', true, 'ok']]);
});

test('a send whose reply never came back leaves the turn free to send, and a new generation starts clean', async () => {
  const acts = { run: async () => ({ ok: true, status: 'delivered', reply: 'delivered', op: 'op-1' }) };
  const proc = { generation: 1 };
  const j = { state: 'running', generation: 1, mandate: { node: '', team: 'a', verbs: ['request_status', 'message_lead'] }, calls: [] };
  let answer = null;
  const tools = createTools({ ports: { local: {} }, acts, jobOf: (p) => (p === proc ? j : null), now: () => 0, awaitReply: async () => answer });
  assert.strictEqual((await tools.handle(proc, { tool: 'message_lead', args: { team: 'a', text: 'a' } })).status, 'delivered');
  assert.strictEqual((await tools.handle(proc, { tool: 'message_lead', args: { team: 'a', text: 'b' } })).status, 'delivered');
  answer = 'the lead answers';
  assert.strictEqual((await tools.handle(proc, { tool: 'message_lead', args: { team: 'a', text: 'c' } })).reply, 'the lead answers');
  assert.strictEqual((await tools.handle(proc, { tool: 'message_lead', args: { team: 'a', text: 'd' } })).status, 'replied');
  proc.generation = 2;
  j.generation = 2;
  assert.strictEqual((await tools.handle(proc, { tool: 'message_lead', args: { team: 'a', text: 'e' } })).reply, 'the lead answers');
});
