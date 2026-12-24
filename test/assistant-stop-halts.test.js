'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createActs, statusTemplate } = require('../operator-assistant-acts');
const { ticketTitle } = require('../tickets-store');
const { createTools } = require('../operator-assistant-tools');

const T0 = Date.parse('2026-12-24T10:00:00.000Z');
const TRIGGER = { kind: 'operator', turn: 3 };
const SRC = { peer: 'murmur', team: 'a', node: 'p1', key: 'p1:1:a@0' };
const REMOTE = { node: 'p1', peer: 'murmur', team: 'a', seat: 'gull', source: 'p1:1:a@0', born: 1000 };
const BINDING = { n: 4, node: 'p1', peer: 'murmur', team: 'a', seat: 'gull', source: 'p1:1:a@0', incarnation: 1, id: 'h-1', fingerprint: 'fp', member: 'm1' };
const OFF = 'acting is off: stopped before it left; nothing was sent';
const ENDED = 'this job has ended or is from an older generation: stopped before it left; nothing was sent';

const job = (over = {}) => ({ id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'mm/x', trigger: TRIGGER, address: { ok: true, to: REMOTE }, mandate: { node: '', team: '', teams: [], peers: [SRC], verbs: ['request_status', 'message_lead', 'message_seat', 'answer_permission'] }, ...over });

function rig({ holdAt, local = false, onAuthorize = null }) {
  const journal = [];
  const acted = [];
  const state = { mode: 'on', sources: [SRC], authorized: 0 };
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
    peerSources: () => state.sources,
    permits: { authorize: () => { state.authorized += 1; if (onAuthorize) onAuthorize(state); return { binding: { ...BINDING, ...(local ? { node: '', peer: undefined } : {}) } }; }, settle: () => {}, waiting: () => null },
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

test('a local permission answer is rechecked right before the seat is told: Off landing after the claim halts it, and the control case answers once', async () => {
  const halted = rig({ holdAt: 0, local: true, onAuthorize: (s) => { if (s.authorized === 3) s.mode = 'off'; } });
  const out = await halted.acts.run(RUNS[1][2](job()));
  assert.deepStrictEqual(out, { ok: false, status: 'stopped', error: OFF });
  assert.deepStrictEqual(halted.acted, []);
  assert.deepStrictEqual(halted.journal.map((e) => [e.state, e.code]), [['pending', undefined], ['refused', 'not-dispatched']]);
  const r = rig({ holdAt: 0, local: true });
  const ok = await r.acts.run(RUNS[1][2](job()));
  assert.strictEqual(ok.status, 'delivered', JSON.stringify(ok));
  assert.deepStrictEqual(r.acted, [['local', { seat: 'gull', id: 'h-1', fp: 'fp', answer: 'allow' }]]);
});

test('an assignment dropped while the last hello is open keeps its own reason: not stopped, nothing sent', async () => {
  const r = rig({ holdAt: 2 });
  const run = r.acts.run(RUNS[0][2](job()));
  await r.atHold;
  r.state.sources = [];
  r.release();
  assert.deepStrictEqual(await run, { ok: false, status: 'not your team', error: 'not your team: team a on murmur is not assigned to this member: claimed, not dispatched; nothing was sent' });
  assert.deepStrictEqual(r.acted, []);
  assert.deepStrictEqual(r.journal.map((e) => [e.state, e.code]), [['pending', undefined], ['refused', 'not-dispatched']]);
});

const LIVE = { live: true, persistent: true, team: 'a', born: 1000, assistant: false, lead: false };
const LOCAL = { node: '', team: 'a', seat: 'gull', source: 'a@1', born: 1000 };
const ONE_LEAD = { ok: false, status: 'one per turn', error: 'this turn already sent a question to a lead; only one is sent per turn' };

function localRig({ waitingFor = null } = {}) {
  const delivered = [];
  const acts = createActs({
    dir: null,
    mode: () => 'on',
    now: () => T0,
    mintRef: () => `as-ref${delivered.length + 1}`,
    resolveLead: async (team) => `lead-${team}`,
    ticketOf: async ({ id }) => ({ id, state: 'open', spec: `${id} title`, version: 1 }),
    deliverAsOperator: (name) => { delivered.push(name); return { ok: true, status: 'delivered' }; },
    deliverAssistant: (name) => { delivered.push(name); return { ok: true, status: 'delivered' }; },
    seatOf: () => LIVE,
    sourceOf: () => 'a@1',
    revalidate: () => true,
    append: (e) => e,
    read: () => [],
    note: () => {},
    waitingFor,
    watch: { sent: () => {}, written: () => {}, parked: () => {} },
  });
  return { acts, delivered };
}

const localJob = () => ({ id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'mm/x', trigger: TRIGGER, address: { ok: true, to: LOCAL }, mandate: { node: '', team: 'a', verbs: ['board', 'request_status', 'message_lead', 'message_seat'] } });

test('a second status request in the same turn is refused as one per turn, on another ticket too', async () => {
  const { acts, delivered } = localRig();
  const j = localJob();
  const first = await acts.run({ job: j, generation: 1, verb: 'request_status', args: { ticket: 't1' } });
  const second = await acts.run({ job: j, generation: 1, verb: 'request_status', args: { ticket: 't2' } });
  const lead = await acts.run({ job: j, generation: 1, verb: 'message_lead', args: { team: 'a', text: 'and this' } });
  assert.strictEqual(first.status, 'delivered');
  assert.deepStrictEqual(second, ONE_LEAD);
  assert.strictEqual(lead.status, 'one per turn');
  assert.deepStrictEqual(delivered, ['lead-a']);
});

test('a status request whose equal question is still unanswered is refused as waiting, like a lead message', async () => {
  const { acts, delivered } = localRig({ waitingFor: () => [{ node: '', question: statusTemplate('t1', ticketTitle('t1 title')), sentAt: T0 }] });
  const out = await acts.run({ job: localJob(), generation: 1, verb: 'request_status', args: { ticket: 't1' } });
  assert.deepStrictEqual(out, { ok: false, status: 'waiting', error: 'lead-a on team a has not yet answered the same question, asked at 2026-12-24T10:00:00.000Z; not sent again' });
  assert.deepStrictEqual(delivered, []);
});

function toolsRig({ answer }) {
  const { acts, delivered } = localRig();
  const proc = { name: 'mm', generation: 1 };
  const j = { ...localJob(), calls: [] };
  const views = [];
  const jobOf = (p) => { if (p !== proc) return null; const v = Object.create(j, { mandate: { value: j.mandate, enumerable: true } }); views.push(v); return v; };
  const local = { board: async () => [], seatTeam: () => null };
  const tools = createTools({ ports: { local }, acts, jobOf, now: () => 0, awaitReply: async ({ op }) => answer(op) });
  return { tools, acts, proc, j, views, delivered };
}

test('after a delivered status request whose reply came back, every send in the turn is one per turn while a read still works, through a fresh job view per call', async () => {
  const r = toolsRig({ answer: (op) => `the lead says, on ${op}: nearly done` });
  const first = await r.tools.handle(r.proc, { tool: 'request_status', args: { ticket: 't1' } });
  assert.deepStrictEqual(first, { ok: true, status: 'delivered', reply: `the lead says, on ${r.acts.claims()[0].op}: nearly done` });
  const status = await r.tools.handle(r.proc, { tool: 'request_status', args: { ticket: 't2' } });
  const lead = await r.tools.handle(r.proc, { tool: 'message_lead', args: { team: 'a', text: 'thanks' } });
  const want = (tool) => `${tool} refused (one per turn): this turn already sent a question to a lead, and only one is sent per turn; tell the operator what is still open. Nothing was sent.`;
  assert.deepStrictEqual([status, lead], [{ ok: false, status: 'one per turn', error: want('request_status') }, { ok: false, status: 'one per turn', error: want('message_lead') }]);
  const seat = await r.acts.run({ job: r.views[0], generation: 1, verb: 'message_seat', args: { seat: 'gull', text: 'hi' } });
  assert.deepStrictEqual(seat, { ok: false, status: 'one per turn', error: 'this turn already sent a message; only one is sent per turn' });
  assert.strictEqual((await r.tools.handle(r.proc, { tool: 'board', args: {} })).ok, true);
  assert.deepStrictEqual(r.delivered, ['lead-a']);
  assert.ok(r.views.length >= 4 && new Set(r.views).size === r.views.length);
  assert.deepStrictEqual(r.j.calls.map((c) => [c.tool, c.ok, c.status]), [['request_status', true, 'delivered'], ['request_status', false, 'one per turn'], ['message_lead', false, 'one per turn'], ['board', true, 'ok']]);
});

test('a wait that ends with the host\'s not-answered text leaves the turn under the same one-per-turn rule', async () => {
  const late = 'delivered to lead-a on team a (ref as-ref1); the lead has not answered yet. The host will deliver the answer to the operator when it arrives. Tell the operator only that; do not retry and do not check for the reply yourself.';
  const r = toolsRig({ answer: () => late });
  assert.deepStrictEqual(await r.tools.handle(r.proc, { tool: 'message_lead', args: { team: 'a', text: 'q' } }), { ok: true, status: 'delivered', reply: late });
  assert.strictEqual((await r.tools.handle(r.proc, { tool: 'message_lead', args: { team: 'a', text: 'again' } })).status, 'one per turn');
  assert.deepStrictEqual(r.delivered, ['lead-a']);
});
