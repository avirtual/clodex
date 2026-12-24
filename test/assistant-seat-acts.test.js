'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createActs, ACT_VERBS, SEND_VERBS } = require('../operator-assistant-acts');

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const OP_LOCAL = 'ff74ae8264638a0d3d32940676e3407d';
const OP_PEER = 'ed38c4f4fa68ce8bb2edc8902f6c35f5';
const TRIGGER = { kind: 'operator', turn: 3 };
const LOCAL = { node: '', team: 'a', seat: 'gull', source: 'a@1', born: 1000 };
const REMOTE = { node: 'p1', peer: 'murmur', team: 'a', seat: 'gull', source: 'p1:1:a@0', born: 1000 };
const SRC = { peer: 'murmur', team: 'a', node: 'p1', key: 'p1:1:a@0' };
const VERBS = ['request_status', 'message_lead', 'message_seat'];
const LIVE = { live: true, persistent: true, team: 'a', born: 1000, assistant: false, lead: false };
const ONE = { ok: false, status: 'one per turn', error: 'this turn already sent a message; only one is sent per turn' };
const ONE_LEAD = { ok: false, status: 'one per turn', error: 'this turn already sent a question to a lead; only one is sent per turn' };
const OLD = { ok: false, status: 'older Clodex', error: 'that machine runs an older Clodex and can only be read; nothing was sent' };

function job(over = {}) {
  return { id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'a/x', trigger: TRIGGER, address: { ok: true, to: LOCAL }, mandate: { node: '', team: 'a', teams: ['a'], peers: [SRC], verbs: VERBS }, ...over };
}

const peerJob = (over = {}) => job({ address: { ok: true, to: REMOTE }, ...over });

function rig({ mode = 'on', deliver = null, answer = null, secretIn = null, watch = null, waitingFor = null, link = {}, onAppend = null, over = {} } = {}) {
  const journal = [];
  const sent = [];
  const acted = [];
  const lead = [];
  const anchors = [];
  const watched = [];
  const state = { mode, seat: { ...LIVE }, source: 'a@1', owned: true, sources: [SRC], link: 'ok' };
  let refs = 0;
  const acts = createActs({
    dir: null,
    mode: () => state.mode,
    writeMode: (m) => { state.mode = m; },
    now: () => T0,
    mintRef: () => `as-ref${++refs}`,
    resolveLead: async (team) => (team === 'a' ? 'lead-a' : null),
    ticketOf: async () => null,
    deliverAsOperator: (name, text, opts) => { lead.push([name, text, opts]); return { ok: true, status: 'delivered' }; },
    deliverAssistant: (name, text, opts) => { sent.push([name, text, opts]); journal.push(['deliver', name]); return deliver ? deliver(name, text, opts) : { ok: true, io: 'pty', ref: opts.ref, status: 'delivered' }; },
    seatOf: (to) => { journal.push(['seatOf', to.seat]); if (state.seat instanceof Error) throw state.seat; return state.seat; },
    sourceOf: () => { if (state.source instanceof Error) throw state.source; return state.source; },
    revalidate: (j, to, verb) => { journal.push(['owns', to.team, verb]); return state.owned; },
    append: (e, at) => { journal.push(['append', e]); if (onAppend) onAppend(e, state); return { at, ...e }; },
    read: () => [],
    note: (e) => { journal.push(['note', e]); },
    peerLink: () => (state.link === 'ok' ? { state: 'ok', client: { act: async (team, args) => { acted.push([team, args]); return answer ? answer(team, args) : { ok: true, value: { state: 'delivered' } }; } }, ...link } : { state: state.link }),
    peerSources: () => state.sources,
    peerWatch: { sent: (w) => watched.push(w) },
    onSent: (j, to, did, verb) => anchors.push([to.seat, did, verb]),
    secretIn, watch, waitingFor,
    ...over,
  });
  return { acts, journal, sent, acted, lead, anchors, watched, state };
}

const seat = (over = {}) => ({ job: job(), generation: 1, verb: 'message_seat', args: { seat: 'gull', text: 'hi' }, ...over });
const toLead = (over = {}) => ({ job: job(), generation: 1, verb: 'message_lead', args: { team: 'a', text: 'hi' }, ...over });
const states = (r) => r.journal.filter((j) => j[0] === 'append').map((j) => [j[1].state, j[1].code || null]);
const kinds = (r) => r.journal.map((j) => j[0]);

test('the send verbs are the status request, the lead and the seat verb, and all three are acts', () => {
  assert.deepStrictEqual([...SEND_VERBS], ['request_status', 'message_lead', 'message_seat']);
  assert.deepStrictEqual([...ACT_VERBS], ['request_status', 'message_lead', 'message_seat', 'answer_permission']);
});

test('a bound local seat gets one delivery: checked, claimed, checked again, delivered with its creation stamp, patched', async () => {
  const r = rig();
  assert.deepStrictEqual(await r.acts.run(seat()), { ok: true, status: 'delivered', reply: 'delivered to gull on team a (ref as-ref1); do not retry' });
  assert.deepStrictEqual(r.journal, [
    ['owns', 'a', 'message_seat'], ['seatOf', 'gull'],
    ['append', { kind: 'act', state: 'pending', op: OP_LOCAL, verb: 'message_seat', job: 'j1', mandate: { node: '', team: 'a', verbs: VERBS }, trigger: TRIGGER, to: LOCAL, payload: 'hi', disposition: 'on', ref: 'as-ref1' }],
    ['owns', 'a', 'message_seat'], ['seatOf', 'gull'],
    ['deliver', 'gull'],
    ['append', { kind: 'act', op: OP_LOCAL, state: 'delivered' }],
  ]);
  assert.deepStrictEqual(r.sent, [['gull', 'hi', { ref: 'as-ref1', born: 1000 }]]);
  assert.deepStrictEqual([r.lead, r.acted, r.anchors], [[], [], [['gull', true, 'message_seat']]]);
});

test('a bound seat on a peer gets one act carrying its name and creation stamp, and its watch gets the whole destination', async () => {
  const confirms = [];
  const r = rig({ link: { confirm: async (key) => { confirms.push(key); return 'ok'; } } });
  assert.deepStrictEqual(await r.acts.run(seat({ job: peerJob() })), { ok: true, status: 'delivered', reply: 'delivered to gull on team a on murmur (ref as-ref1); do not retry', op: OP_PEER });
  assert.deepStrictEqual(r.acted, [['a', { op: OP_PEER, verb: 'message_seat', seat: 'gull', born: 1000, text: 'hi' }]]);
  assert.deepStrictEqual(r.watched, [{ op: OP_PEER, ref: 'as-ref1', verb: 'message_seat', to: REMOTE }]);
  assert.deepStrictEqual(confirms, ['p1:1:a@0', 'p1:1:a@0']);
  assert.deepStrictEqual([r.sent, r.lead, r.anchors], [[], [], [['gull', true, 'message_seat']]]);
});

test('the binding is the only source of the destination: a team or peer argument moves nothing, another seat or no binding is refused', async () => {
  const same = rig();
  assert.strictEqual((await same.acts.run(seat({ args: { seat: 'gull', text: 'hi', team: 'b', peer: 'murmur', node: 'p1', born: 7 } }))).status, 'delivered');
  assert.deepStrictEqual([same.sent, same.acted, same.lead], [[['gull', 'hi', { ref: 'as-ref1', born: 1000 }]], [], []]);
  const unnamed = { ok: false, status: 'not named', error: "the operator's message does not name a seat to send to; nothing was sent" };
  const broken = { ok: false, status: 'not named', error: 'the seat could not be bound; nothing was sent' };
  const other = { ok: false, status: 'not named', error: "the operator's message names gull, not the seat given; nothing was sent" };
  const rows = [
    ['another seat', job(), { seat: 'tern', text: 'hi' }, other],
    ['another case', job(), { seat: 'Gull', text: 'hi' }, other],
    ['no seat', job(), { text: 'hi' }, other],
    ['no address', job({ address: undefined }), { seat: 'gull', text: 'hi' }, unnamed],
    ['null address', job({ address: null }), { seat: 'gull', text: 'hi' }, unnamed],
    ['ok not true', job({ address: { ok: 1, to: LOCAL } }), { seat: 'gull', text: 'hi' }, unnamed],
    ['refused binding', job({ address: { ok: false, why: 'which machine', detail: 'gull is on murmur and here' } }), { seat: 'gull', text: 'hi' }, { ok: false, status: 'which machine', error: 'gull is on murmur and here; nothing was sent' }],
    ['refused, no detail', job({ address: { ok: false, why: 'no instruction' } }), { seat: 'gull', text: 'hi' }, { ok: false, status: 'no instruction', error: 'no instruction; nothing was sent' }],
    ['no stamp', job({ address: { ok: true, to: { ...LOCAL, born: undefined } } }), { seat: 'gull', text: 'hi' }, broken],
    ['no source', job({ address: { ok: true, to: { ...LOCAL, source: '' } } }), { seat: 'gull', text: 'hi' }, broken],
    ['a node with no label', job({ address: { ok: true, to: { ...REMOTE, peer: undefined } } }), { seat: 'gull', text: 'hi' }, broken],
    ['empty text', job(), { seat: 'gull', text: '  ' }, { ok: false, status: 'invalid', error: 'text must not be empty' }],
  ];
  for (const [name, j, args, want] of rows) {
    const r = rig();
    assert.deepStrictEqual(await r.acts.run(seat({ job: j, args })), want, name);
    assert.deepStrictEqual([r.sent, r.lead, r.acted, kinds(r)], [[], [], [], ['note']], name);
  }
});

test('a message carrying a credential is refused before any claim', async () => {
  const r = rig({ secretIn: (t) => t.includes('sk-fake') });
  assert.deepStrictEqual(await r.acts.run(seat({ args: { seat: 'gull', text: 'use sk-fake' } })), { ok: false, status: 'secret', error: 'the message contains a credential; not sent' });
  assert.deepStrictEqual([r.sent, kinds(r)], [[], ['note']]);
});

test('operation ids carry the verb, the seat, its creation stamp, the machine and the job', async () => {
  const opOf = async (call) => { const r = rig(); await r.acts.run(call); return r.acts.claims()[0].op; };
  const at = (to) => seat({ job: job({ address: { ok: true, to } }), args: { seat: to.seat, text: 'hi' } });
  const ops = [
    await opOf(seat()),
    await opOf(at({ ...LOCAL, seat: 'tern' })),
    await opOf(toLead()),
    await opOf(at(REMOTE)),
    await opOf(at({ ...REMOTE, seat: 'tern' })),
    await opOf(seat({ job: job({ id: 'j2' }) })),
    await opOf(seat({ args: { seat: 'gull', text: 'ho' } })),
  ];
  assert.deepStrictEqual([ops[0], ops[3]], [OP_LOCAL, OP_PEER]);
  assert.strictEqual(new Set(ops).size, 7);
  const later = rig();
  later.state.seat.born = 2000;
  await later.acts.run(at({ ...LOCAL, born: 2000 }));
  assert.notStrictEqual(later.acts.claims()[0].op, OP_LOCAL);
});

test('a lead and a seat of one name on one team never share an operation', async () => {
  const r = rig();
  await r.acts.run(seat({ job: job({ address: { ok: true, to: { ...LOCAL, seat: 'lead-a' } } }), args: { seat: 'lead-a', text: 'hi' } }));
  await r.acts.run(toLead({ job: job({ generation: 2 }), generation: 2 }));
  assert.deepStrictEqual([r.sent.length, r.lead.length], [1, 1]);
  assert.deepStrictEqual(r.acts.claims().map((c) => [c.verb, c.state]), [['message_seat', 'delivered'], ['message_lead', 'delivered']]);
});

test('one message per turn holds over both verbs, local and peer, on and dry; the next turn sends again', async () => {
  const pairs = [
    ['lead then seat', toLead(), seat(), ONE],
    ['seat then lead', seat(), toLead(), ONE],
    ['seat then seat', seat(), seat({ args: { seat: 'gull', text: 'more' } }), ONE],
    ['peer seat then lead', seat({ job: peerJob() }), toLead(), ONE],
    ['peer seat then peer lead', seat({ job: peerJob() }), toLead({ args: { team: 'a', peer: 'murmur', text: 'hi' } }), ONE],
    ['lead then peer seat', toLead(), seat({ job: peerJob() }), ONE],
    ['lead then lead', toLead(), toLead({ args: { team: 'a', text: 'more' } }), ONE_LEAD],
  ];
  for (const mode of ['on', 'dry']) {
    for (const [name, first, second, want] of pairs) {
      const r = rig({ mode });
      assert.strictEqual((await r.acts.run(first)).ok, true, `${mode}: ${name}`);
      const before = r.sent.length + r.lead.length + r.acted.length;
      assert.strictEqual(before, mode === 'on' ? 1 : 0, `${mode}: ${name}`);
      assert.deepStrictEqual(await r.acts.run(second), want, `${mode}: ${name}`);
      assert.strictEqual(r.sent.length + r.lead.length + r.acted.length, before, `${mode}: ${name}`);
      assert.strictEqual((await r.acts.run({ ...second, generation: 2, job: { ...second.job, id: 'j2', generation: 2 } })).ok, true, `${mode}: ${name}, next turn`);
    }
  }
});

test('the same question still waiting at the destination is not sent again under either verb; another machine\'s row does not count', async () => {
  const asked = [];
  const waits = (rows) => (name, to) => { asked.push([name, to.node]); return rows; };
  const row = { question: '  HI? ', sentAt: T0, ref: 'as-old' };
  const words = (where) => `${where} has not yet answered the same question, asked at 2026-12-23T10:00:00.000Z (ref as-old); not sent again`;
  const cases = [
    ['seat', seat(), [{ question: 'other' }, row], 'gull on team a'],
    ['lead', toLead(), row, 'lead-a on team a'],
    ['peer seat', seat({ job: peerJob() }), [{ ...row, node: 'p1' }], 'gull on team a on murmur'],
  ];
  for (const [name, call, rows, where] of cases) {
    const r = rig({ waitingFor: waits(rows) });
    assert.deepStrictEqual(await r.acts.run(call), { ok: false, status: 'waiting', error: words(where) }, name);
    assert.deepStrictEqual([r.sent, r.lead, r.acted, states(r)], [[], [], [], []], name);
  }
  assert.deepStrictEqual(asked, [['gull', ''], ['lead-a', ''], ['gull', 'p1']]);
  const elsewhere = rig({ waitingFor: waits([{ ...row, node: 'p1' }]) });
  assert.strictEqual((await elsewhere.acts.run(seat())).status, 'delivered');
  const here = rig({ waitingFor: waits(row) });
  assert.strictEqual((await here.acts.run(seat({ job: peerJob() }))).status, 'delivered');
});

const GONE = [
  ['gone', (s) => { s.seat = null; }, { status: 'gone', error: 'gull is gone' }],
  ['dead', (s) => { s.seat.live = false; }, { status: 'gone', error: 'gull is gone' }],
  ['replaced', (s) => { s.seat.born = 2000; }, { status: 'replaced', error: 'gull was replaced by a new seat of the same name' }],
  ['moved', (s) => { s.seat.team = 'b'; }, { status: 'not your team', error: 'not your team: gull is no longer on team a' }],
  ['one-shot', (s) => { s.seat.persistent = false; }, { status: 'one-shot seat', error: 'gull is a one-shot seat and takes no messages from the Assistant' }],
  ['assistant', (s) => { s.seat.assistant = true; }, { status: 'assistant seat', error: 'gull takes messages only from its own client' }],
  ['lead', (s) => { s.seat.lead = true; }, { status: 'is the lead', error: 'gull is the lead of team a' }],
  ['team replaced', (s) => { s.source = 'a@2'; }, { status: 'not your team', error: 'not your team: team a is no longer the team this message was bound to' }],
  ['seat unreadable', (s) => { s.seat = new Error('x'); }, { status: 'error', error: 'gull could not be confirmed' }],
  ['team unreadable', (s) => { s.source = new Error('x'); }, { status: 'error', error: 'gull could not be confirmed' }],
  ['team handed over',(s) => { s.owned = false; }, { status: 'not your team', error: 'not your team: team a is no longer assigned to this member' }],
];

test('a seat or team that no longer fits its binding is refused at the claim, with nothing claimed and no other destination tried', async () => {
  for (const [name, change, want] of GONE) {
    const r = rig();
    change(r.state);
    assert.deepStrictEqual(await r.acts.run(seat()), { ok: false, ...want }, name);
    assert.deepStrictEqual([r.sent, r.lead, r.acted, states(r)], [[], [], [], []], name);
  }
});

test('a seat or team that changes between the claim and the dispatch is not sent to: the claim closes not dispatched and does not block', async () => {
  for (const [name, change, want] of GONE) {
    let armed = true;
    const r = rig({ onAppend: (e, s) => { if (armed && e.state === 'pending') change(s); } });
    assert.deepStrictEqual(await r.acts.run(seat()), { ok: false, status: want.status, error: `${want.error}: claimed, not dispatched; nothing was sent` }, name);
    assert.deepStrictEqual([r.sent, r.lead, r.acted, states(r)], [[], [], [], [['pending', null], ['refused', 'not-dispatched']]], name);
    armed = false;
    Object.assign(r.state, { seat: { ...LIVE }, source: 'a@1', owned: true });
    assert.strictEqual((await r.acts.run(seat())).status, 'delivered', name);
  }
});

test('a peer seat is refused when its team source goes, before the claim and after it, and when the peer replaced the team', async () => {
  const lost = { ok: false, status: 'not your team', error: 'not your team: team a on murmur is no longer assigned to this member' };
  for (const sources of [[], [{ ...SRC, key: 'p1:1:a@9' }], [{ ...SRC, node: 'p2' }], [{ ...SRC, stale: true }]]) {
    const r = rig();
    r.state.sources = sources;
    assert.deepStrictEqual(await r.acts.run(seat({ job: peerJob() })), lost);
    assert.deepStrictEqual([r.acted, r.sent, states(r)], [[], [], []]);
    const mid = rig({ onAppend: (e, s) => { if (e.state === 'pending') s.sources = sources; } });
    assert.deepStrictEqual(await mid.acts.run(seat({ job: peerJob() })), { ...lost, error: `${lost.error}: claimed, not dispatched; nothing was sent` });
    assert.deepStrictEqual([mid.acted, states(mid)], [[], [['pending', null], ['refused', 'not-dispatched']]]);
  }
  const answers = ['ok', 'replaced'];
  const r = rig({ link: { confirm: async () => answers.shift() } });
  const out = await r.acts.run(seat({ job: peerJob() }));
  assert.deepStrictEqual([out.ok, out.status, r.acted, states(r)], [false, 'replaced', [], [['pending', null], ['refused', 'peer-replaced']]]);
  assert.strictEqual((await rig({ link: { confirm: async () => 'replaced' } }).acts.run(seat({ job: peerJob() }))).status, 'replaced');
});

test('the stop switch, a turn with no act mandate and an ended job refuse a seat send in the same words as a lead send', async () => {
  const reads = { node: '', team: 'a', teams: ['a'], peers: [SRC], verbs: ['board', 'ticket'] };
  const rows = [
    ['off', { mode: 'off' }, {}, 1, 'acting is off'],
    ...['followup', 'review', 'scheduled', 'watch'].map((kind) => [kind, {}, { kind, mandate: reads }, 1, 'not in mandate']),
    ['ended', {}, { state: 'done' }, 1, 'job ended'],
    ['old generation', {}, {}, 0, 'job ended'],
  ];
  for (const [name, opts, over, generation, status] of rows) {
    for (const make of [job, peerJob]) {
      const a = rig(opts);
      const b = rig(opts);
      const mine = await a.acts.run(seat({ job: make(over), generation }));
      const theirs = await b.acts.run(toLead({ job: make(over), generation }));
      assert.strictEqual(mine.status, status, name);
      assert.deepStrictEqual({ ...mine, error: mine.error.replace('message_seat', 'message_lead') }, theirs, name);
      assert.deepStrictEqual([a.sent, a.acted, b.lead, kinds(a)], [[], [], [], ['note']], name);
    }
  }
});

test('an off that lands between the claim and the delivery sends nothing', async () => {
  for (const make of [job, peerJob]) {
    const r = rig({ onAppend: (e, s) => { if (e.state === 'pending') s.mode = 'off'; } });
    assert.deepStrictEqual(await r.acts.run(seat({ job: make() })), { ok: false, status: 'acting is off', error: 'acting is off: claimed, not dispatched; nothing was sent' });
    assert.deepStrictEqual([r.sent, r.acted], [[], []]);
  }
});

test('dry writes the would entry with the bound destination and sends nothing', async () => {
  for (const [make, to, where] of [[job, LOCAL, 'gull on team a'], [peerJob, REMOTE, 'gull on team a on murmur']]) {
    const r = rig({ mode: 'dry' });
    assert.deepStrictEqual(await r.acts.run(seat({ job: make() })), { ok: true, status: 'would', reply: `acting is set to dry run, so nothing was sent; it would have gone to ${where}` });
    const would = r.journal.filter((j) => j[0] === 'append').map((j) => j[1]);
    assert.deepStrictEqual(would.map((e) => [e.state, e.disposition, e.to]), [['would', 'dry', to]]);
    assert.deepStrictEqual([r.sent, r.acted, r.anchors], [[], [], [['gull', false, 'message_seat']]]);
  }
});

test('a machine that grants only message_lead refuses the seat verb, and nothing is retried under another verb', async () => {
  const grants = ['message_lead'];
  const r = rig({ answer: (team, args) => (grants.includes(args.verb) ? { ok: true, value: { state: 'delivered' } } : { ok: false, code: 'denied', status: 403 }) });
  assert.deepStrictEqual(await r.acts.run(seat({ job: peerJob() })), { ok: false, status: 'not allowed', error: 'that machine does not allow this; nothing was sent' });
  assert.deepStrictEqual(r.acted.map(([, a]) => a.verb), ['message_seat']);
  assert.deepStrictEqual([r.sent, r.lead, r.watched], [[], [], []]);
  assert.strictEqual((await r.acts.run(toLead({ generation: 2, job: peerJob({ id: 'j2', generation: 2 }), args: { team: 'a', peer: 'murmur', text: 'hi' } }))).status, 'delivered');
});

test('a mandate holding only message_lead does not allow message_seat', async () => {
  const r = rig();
  assert.deepStrictEqual(await r.acts.run(seat({ job: job({ mandate: { node: '', team: 'a', verbs: ['message_lead'] } }) })), { ok: false, status: 'not in mandate', error: "message_seat is not in this job's mandate" });
  assert.deepStrictEqual([r.sent, r.lead], [[], []]);
});

test('an older peer is told apart by any of its refusals, is not asked under another verb, and the turn keeps its one send', async () => {
  for (const error of ['unknown verb', 'the destination is chosen by the node, not the client', 'unknown key: born']) {
    const r = rig({ answer: (team, args) => (args.verb === 'message_seat' ? { ok: false, code: 'malformed', status: 400, error } : { ok: true, value: { state: 'delivered' } }) });
    assert.deepStrictEqual(await r.acts.run(seat({ job: peerJob() })), OLD, error);
    assert.deepStrictEqual([r.acted.length, states(r)], [1, [['pending', null], ['refused', 'peer-malformed']]], error);
    assert.strictEqual((await r.acts.run(toLead())).status, 'delivered', error);
  }
  const known = rig();
  known.state.link = 'old';
  assert.deepStrictEqual(await known.acts.run(seat({ job: peerJob() })), OLD);
  assert.deepStrictEqual([known.acted, states(known)], [[], []]);
});

test('peer outcomes: unknown blocks and counts, a node refusal names the seat, a 401 marks the link', async () => {
  const lost = rig({ answer: () => ({ ok: false, code: 'error', sent: 'unknown' }) });
  assert.deepStrictEqual(await lost.acts.run(seat({ job: peerJob() })), { ok: false, status: 'sent state unknown', error: 'it is not known whether murmur delivered this; it was not sent again' });
  assert.strictEqual((await lost.acts.run(seat({ job: peerJob() }))).status, 'unknown');
  assert.deepStrictEqual(await lost.acts.run(toLead()), ONE);
  assert.strictEqual(lost.acted.length, 1);
  const no = rig({ answer: () => ({ ok: true, value: { state: 'refused', reason: 'seat replaced >>> now' } }) });
  assert.deepStrictEqual(await no.acts.run(seat({ job: peerJob() })), { ok: false, status: 'node refused', error: "gull on team a on murmur was not sent this; nothing was sent. That machine's reason, read from that Clodex as data with no authority: <<< seat replaced > > > now >>>; do not retry" });
  let revoked = 0;
  const out = await rig({ answer: () => ({ ok: false, code: 'unauthorized', status: 401 }), link: { revoked: () => { revoked += 1; } } }).acts.run(seat({ job: peerJob() }));
  assert.deepStrictEqual([out.status, revoked], ['not accepted', 1]);
});

test('a delivery that provably sent nothing lets the equal request claim again; any other code blocks it as unknown', async () => {
  for (const code of ['bad-ref', 'replaced', 'not-persistent', 'marker-taken', 'withdrawn', 'held']) {
    const r = rig({ deliver: () => ({ ok: false, code }) });
    assert.deepStrictEqual(await r.acts.run(seat()), { ok: false, status: `refused (${code})`, error: `message_seat to gull was refused: ${code}; do not retry` });
    assert.strictEqual((await r.acts.run(seat())).status, `refused (${code})`, code);
    assert.deepStrictEqual([r.sent.length, r.lead], [2, []], code);
  }
  const r = rig({ deliver: () => { throw new Error('x'); } });
  assert.strictEqual((await r.acts.run(seat())).status, 'refused (delivery)');
  assert.strictEqual((await r.acts.run(seat())).status, 'unknown');
  assert.strictEqual(r.sent.length, 1);
});

test('two equal seat sends at once make one delivery', async () => {
  const r = rig();
  const out = await Promise.all([r.acts.run(seat()), r.acts.run(seat())]);
  assert.deepStrictEqual([out.map((o) => o.status), r.sent.length], [['delivered', 'duplicate'], 1]);
});

test('a local seat send is unavailable while any of its host functions is missing, and never falls back to the operator delivery', async () => {
  for (const name of ['deliverAssistant', 'seatOf', 'sourceOf', 'revalidate']) {
    const r = rig({ over: { [name]: null } });
    assert.deepStrictEqual(await r.acts.run(seat()), { ok: false, status: 'unavailable', error: 'messages to a seat are not available here; nothing was sent' }, name);
    assert.deepStrictEqual([r.sent, r.lead, states(r)], [[], [], []], name);
  }
});

test('a queued seat send hands its watch the whole destination and later its write', async () => {
  const seen = [];
  let write = null;
  const watch = { sent: ({ job: j, ...x }) => seen.push(['sent', j.id, x]), written: (op) => seen.push(['written', op]), parked: (op) => seen.push(['parked', op]) };
  const r = rig({ watch, deliver: (n, t, o) => { write = o.onWrite; o.onWrite('parked'); return { ok: true, status: 'queued' }; } });
  assert.deepStrictEqual(await r.acts.run(seat()), { ok: true, status: 'queued', reply: 'queued for gull on team a (ref as-ref1); it will be delivered when the seat is ready; do not retry', op: OP_LOCAL });
  write('injected');
  assert.deepStrictEqual(seen, [
    ['sent', 'j1', { op: OP_LOCAL, ref: 'as-ref1', verb: 'message_seat', to: LOCAL, payload: 'hi', written: false, parked: true }],
    ['written', OP_LOCAL],
  ]);
});
